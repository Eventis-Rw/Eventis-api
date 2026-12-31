import { createHmac, randomBytes } from "node:crypto";

import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable } from "@nestjs/common";
import { SignJWT } from "jose";
import type { Server } from "socket.io";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";
import { ExpoPushService } from "../../../infrastructure/push/expo-push.service.js";
import {
  StorageService,
  type UploadedFile,
} from "../../../infrastructure/storage/storage.service.js";
import {
  LookupUsersService,
  type PublicUserProfile,
} from "../../identity/index.js";
import { SettingsService } from "../../settings/index.js";
import {
  CALL_RATE,
  CONTACT_SYNC_MAX,
  CONTACT_SYNC_RATE,
  INVITATION_RATE,
  INVITATION_TTL_MS,
  MESSAGE_RATE,
  MESSAGE_REACTIONS,
  PolicyViolationError,
  assertPolicyAllowed,
  canTransitionCall,
  canTransitionParticipantStatus,
  directPairKey,
  generateInvitationToken,
  hashInvitationToken,
  normalizeContactPhone,
} from "../domain/chat.js";
import type {
  CallStatus,
  CallType,
  ConversationRecord,
  ConversationStatus,
  ConversationType,
  ListEntryRecord,
  ListEntryStatus,
  ListRecord,
  MessageRecord,
  StoryReplySnapshot,
  MessageType,
  ParticipantRole,
  ParticipantStatus,
  ReportCategory,
} from "../domain/chat.js";
import { groupCallTokenSchema } from "../domain/group-call.js";
import type { MessagingService } from "../domain/messaging-policy.js";
import { DEFAULT_MESSAGING_SERVICE } from "../domain/messaging-policy.js";
import { messagingPolicies } from "../domain/policies.js";
import { ChatRateLimiter } from "../infrastructure/chat-rate-limiter.js";
import { ChatRealtimePublisher } from "../infrastructure/chat-realtime.publisher.js";
import { ChatRepository } from "../infrastructure/chat.repository.js";
import {
  toAttachmentResponse,
  toCallResponse,
  toConversationResponse,
  toInvitationResponse,
  toMessageResponse,
  type ChatPublicProfile,
} from "../mappers/chat.mapper.js";

const CALL_RING_TIMEOUT_MS = 45_000;
const USER_SEARCH_MAX_PER_MINUTE = 30;

export interface ContactInput {
  name?: string | undefined;
  phoneNumber: string;
}

@Injectable()
export class ChatService {
  constructor(
    private readonly chat: ChatRepository,
    private readonly users: LookupUsersService,
    private readonly storage: StorageService,
    private readonly clock: Clock,
    private readonly rateLimiter: ChatRateLimiter,
    private readonly realtime: ChatRealtimePublisher,
    private readonly settings: SettingsService,
    private readonly push: ExpoPushService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async groupCallToken(
    userId: string,
    input: { roomName: string; conversationId?: string | undefined },
  ) {
    const parsed = groupCallTokenSchema.safeParse(input);
    if (!parsed.success) {
      throw AppError.validation({
        groupCall: parsed.error.issues.map((issue) => issue.message),
      });
    }
    const { roomName, conversationId } = parsed.data;
    if (conversationId) await this.requireConversation(userId, conversationId);
    const user = await this.chat.findGroupCallUser(userId);
    if (!user) throw AppError.unauthenticated();
    if (
      !this.env.LIVEKIT_URL ||
      !this.env.LIVEKIT_API_KEY ||
      !this.env.LIVEKIT_API_SECRET
    ) {
      throw AppError.forbidden("Group calling is not configured yet.");
    }
    const now = Math.floor(this.clock.now().getTime() / 1000);
    const participantToken = await new SignJWT({
      name: user.displayName || user.username || userId,
      video: {
        room: roomName,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
      },
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(this.env.LIVEKIT_API_KEY)
      .setSubject(userId)
      .setIssuedAt(now)
      .setNotBefore(now)
      .setExpirationTime(now + 2 * 60 * 60)
      .sign(new TextEncoder().encode(this.env.LIVEKIT_API_SECRET));
    return { serverUrl: this.env.LIVEKIT_URL, participantToken };
  }

  async notifyAvatarChanged(userId: string): Promise<void> {
    const peers = await this.chat.findDirectEventisPeers(userId);
    this.realtime.emitToUsers(peers, "chat:avatar:updated", {});
  }

  /**
   * Called once when a brand-new user finishes registering: tells everyone
   * who already has that phone number saved as a contact, in real time
   * (socket) for whoever's online and via a queued push/in-app notification
   * (Notification row -> push_deliveries trigger) for everyone else.
   */
  async notifyContactsOfNewUser(newUserId: string): Promise<void> {
    const [profile] = await this.users.byIds([newUserId]);
    if (!profile) return;
    const name = profile.displayName || profile.firstName || "Someone";
    const ownerIds = await this.chat.notifyAliasOwnersOfNewUser({
      phone: profile.phone,
      newUserId,
      title: `${name} joined Eventis!`,
      body: `${name} is now on Eventis. Say hello!`,
      data: { type: "contact_joined", contactId: newUserId },
    });
    if (ownerIds.length) {
      this.realtime.emitToUsers(ownerIds, "chat:contact:joined", {
        userId: newUserId,
        firstName: profile.firstName,
        lastName: profile.lastName,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl,
      });
    }
  }

  attachRealtimeServer(server: Server): void {
    this.realtime.attach(server);
  }

  registerRealtimeSocket(userId: string, socketId: string): void {
    const becameOnline = this.realtime.register(userId, socketId);
    if (becameOnline) {
      void this.broadcastPresence(userId, true);
    }
  }

  unregisterRealtimeSocket(socketId: string): void {
    const result = this.realtime.unregister(socketId);
    if (result?.becameOffline) {
      void this.broadcastPresence(result.userId, false);
    }
  }

  private async broadcastPresence(userId: string, isOnline: boolean): Promise<void> {
    if (typeof this.chat.findDirectEventisPeers !== "function") return;
    try {
      const peers = await this.chat.findDirectEventisPeers(userId);
      if (!peers.length) return;
      this.realtime.emitToUsers(peers, "chat:presence", {
        userId,
        isOnline,
        lastSeenAt: this.realtime.lastSeenAt(userId),
      });
    } catch {
      // Best-effort presence broadcast should never break socket lifecycle.
    }
  }

  async syncContacts(userId: string, contacts: ContactInput[]) {
    this.rateLimiter.consume(
      `contacts:${userId}`,
      this.clock.now(),
      CONTACT_SYNC_RATE.max,
      CONTACT_SYNC_RATE.windowMs,
    );
    if (contacts.length > CONTACT_SYNC_MAX) {
      throw AppError.validation({
        contacts: [`Submit no more than ${CONTACT_SYNC_MAX} contacts`],
      });
    }
    const [self] = await this.users.byIds([userId]);
    const normalized = contacts.map((contact) => ({
      name: contact.name?.trim() || null,
      originalPhoneNumber: contact.phoneNumber,
      phoneNumber: normalizeContactPhone(contact.phoneNumber),
    }));
    const phoneNumbers = [
      ...new Set(
        normalized.flatMap((contact) =>
          contact.phoneNumber ? [contact.phoneNumber] : [],
        ),
      ),
    ];
    const profiles = await this.users.byPhones(phoneNumbers);
    const byPhone = new Map(
      profiles.map((profile) => [profile.phone, profile]),
    );
    await this.chat.upsertContactAliases(
      userId,
      normalized.flatMap((contact) => {
        if (!contact.phoneNumber) return [];
        const matched = byPhone.get(contact.phoneNumber);
        if (contact.phoneNumber === self?.phone || matched?.id === userId) {
          return [];
        }
        const fallback = splitName(contact.name);
        return [
          {
            phone: contact.phoneNumber,
            contactUserId: matched?.id ?? null,
            firstName: matched?.firstName ?? fallback.firstName ?? "Contact",
            lastName: matched?.lastName ?? fallback.lastName,
          },
        ];
      }),
    );
    return {
      contacts: normalized.map((contact) => {
        const isSelf =
          contact.phoneNumber !== null && contact.phoneNumber === self?.phone;
        const matched = contact.phoneNumber
          ? (byPhone.get(contact.phoneNumber) ?? null)
          : null;
        const profile = matched ? toChatPublicProfile(matched) : null;
        return {
          name: contact.name,
          phoneNumber: contact.phoneNumber ?? contact.originalPhoneNumber,
          isRegistered: profile !== null,
          userId: profile?.id ?? null,
          action:
            profile && !isSelf
              ? ("MESSAGE" as const)
              : contact.phoneNumber && !isSelf
                ? ("INVITE" as const)
                : ("INVALID" as const),
          profile,
        };
      }),
    };
  }

  async searchUsers(
    userId: string,
    input: { query: string; page: number; limit: number },
  ) {
    this.rateLimiter.consume(
      `user-search:${userId}`,
      this.clock.now(),
      USER_SEARCH_MAX_PER_MINUTE,
      60_000,
    );
    const query = input.query.trim().replace(/^@+/, "");
    if (query.length === 1) {
      throw AppError.validation({
        query: ["Search with at least 2 characters"],
      });
    }
    return this.users.searchByUsername({ ...input, query, viewerId: userId });
  }

  async createConversation(
    userId: string,
    input: {
      userIds: string[];
      service?: MessagingService | undefined;
      contextId?: string | null | undefined;
      type?: ConversationType | undefined;
      title?: string | null | undefined;
      description?: string | null | undefined;
      category?: string | null | undefined;
      isPublic?: boolean | undefined;
      requiresApproval?: boolean | undefined;
    },
  ) {
    const requested = [...new Set(input.userIds)];
    const type = input.type ?? "DIRECT";
    if (
      requested.includes(userId) &&
      (type !== "DIRECT" || requested.length !== 1)
    ) {
      throw AppError.validation({
        userIds: ["You can only include yourself in a direct conversation"],
      });
    }
    if (requested.length > 99) {
      throw AppError.validation({
        userIds: ["A conversation can include at most 99 other users"],
      });
    }
    if (type === "DIRECT" && requested.length !== 1) {
      throw AppError.validation({
        userIds: ["Direct conversations require exactly one user ID"],
      });
    }
    if (requested.length > 0) {
      const profiles = await this.users.byIds(requested);
      if (profiles.length !== requested.length) {
        throw AppError.validation({
          userIds: ["One or more users are unavailable"],
        });
      }
    }
    const service = input.service ?? DEFAULT_MESSAGING_SERVICE;
    const peerId = type === "DIRECT" ? requested[0]! : (requested[0] ?? null);
    const pairKey =
      type === "DIRECT" ? directPairKey(service, userId, peerId!) : null;
    if (pairKey) {
      const existing = await this.chat.findDirectByPairKey(pairKey);
      if (existing) return this.presentConversation(existing);
    }
    const contextId = service === "EVENTIS" ? (input.contextId ?? null) : null;
    await this.assertCanStart({
      service,
      source: "CONVERSATION",
      actorId: userId,
      peerId,
      contextId,
      conversationType: type,
      conversationId: null,
    });
    let conversation;
    try {
      conversation = await this.chat.createConversation({
        type,
        service,
        contextId,
        title: type === "GROUP" ? input.title?.trim() || null : null,
        directPairKey: pairKey,
        participantUserIds: [...new Set([userId, ...requested])],
        ...(service === "FINDLOVE" && type === "DIRECT" && peerId !== userId
          ? { connection: { requesterId: userId, recipientId: peerId! } }
          : {}),
        ...(type === "GROUP"
          ? {
              group: {
                description: input.description?.trim() || null,
                category: input.category?.trim() || null,
                isPublic: input.isPublic ?? false,
                requiresApproval: input.requiresApproval ?? false,
                avatarKey: null,
                createdBy: userId,
                inviteCode: generateGroupInviteCode(),
              },
            }
          : {}),
      });
    } catch (error) {
      if (pairKey) {
        const existing = await this.chat.findDirectByPairKey(pairKey);
        if (existing) return this.presentConversation(existing);
      }
      throw error;
    }
    return this.presentConversation(conversation);
  }

  // ---------- Groups ----------

  async searchGroups(
    userId: string,
    input: {
      query?: string | undefined;
      category?: string | undefined;
      service?: MessagingService | undefined;
      page: number;
      limit: number;
    },
  ) {
    const result = await this.chat.searchPublicGroups({
      query: input.query?.trim() || undefined,
      category: input.category?.trim() || undefined,
      service: input.service ?? DEFAULT_MESSAGING_SERVICE,
      viewerId: userId,
      page: input.page,
      limit: input.limit,
    });
    const counts = await Promise.all(
      result.items.map((item) => this.chat.countActiveMembers(item.id)),
    );
    return {
      items: result.items.map((item, index) => ({
        ...this.toGroupSummary(item),
        memberCount: counts[index],
        isMember: item.participants.some(
          (p) => p.userId === userId && p.status === "ACTIVE",
        ),
        hasPendingRequest: item.participants.some(
          (p) => p.userId === userId && p.status === "PENDING_APPROVAL",
        ),
      })),
      page: input.page,
      limit: input.limit,
      total: result.total,
    };
  }

  private toGroupSummary(conversation: ConversationRecord) {
    return {
      id: conversation.id,
      title: conversation.title,
      description: conversation.description,
      category: conversation.category,
      isPublic: conversation.isPublic,
      requiresApproval: conversation.requiresApproval,
      avatarUrl: this.storage.getPublicUrl(conversation.avatarKey),
      createdAt: conversation.createdAt.toISOString(),
    };
  }

  async joinGroup(userId: string, conversationId: string) {
    const conversation = await this.chat.findConversationById(conversationId);
    if (
      !conversation ||
      conversation.type !== "GROUP" ||
      conversation.status !== "ACTIVE"
    ) {
      throw AppError.notFound("Group");
    }
    if (!conversation.isPublic) {
      throw new PolicyViolationError("GROUP_JOIN_NOT_ALLOWED");
    }
    const existing = conversation.participants.find((p) => p.userId === userId);
    if (existing?.status === "BANNED")
      throw new PolicyViolationError("GROUP_BANNED");
    if (existing?.status === "ACTIVE")
      throw new PolicyViolationError("ALREADY_MEMBER");
    if (existing?.status === "PENDING_APPROVAL") {
      return this.presentConversation(conversation);
    }
    const status = conversation.requiresApproval
      ? "PENDING_APPROVAL"
      : "ACTIVE";
    await this.chat.upsertParticipant({ conversationId, userId, status });
    const updated = await this.chat.findConversationById(conversationId);
    return this.presentConversation(updated!);
  }

  async joinGroupByInviteCode(userId: string, inviteCode: string) {
    const conversation = await this.chat.findConversationByInviteCode(
      inviteCode.trim().toUpperCase(),
    );
    if (
      !conversation ||
      conversation.type !== "GROUP" ||
      conversation.status !== "ACTIVE"
    ) {
      throw AppError.notFound("Group");
    }
    const existing = conversation.participants.find((p) => p.userId === userId);
    if (existing?.status === "BANNED")
      throw new PolicyViolationError("GROUP_BANNED");
    if (existing?.status === "ACTIVE")
      throw new PolicyViolationError("ALREADY_MEMBER");
    await this.chat.upsertParticipant({
      conversationId: conversation.id,
      userId,
      status: "ACTIVE",
    });
    const updated = await this.chat.findConversationById(conversation.id);
    return this.presentConversation(updated!);
  }

  async listJoinRequests(userId: string, conversationId: string) {
    const conversation = await this.requireConversation(userId, conversationId);
    this.requireGroupAdmin(conversation, userId);
    const pending = await this.chat.listPendingRequests(conversationId);
    const profiles = await this.users.byIds(pending.map((p) => p.userId));
    const profileMap = new Map(
      profiles.map((p) => [p.id, toChatPublicProfile(p)]),
    );
    return pending.map((p) => ({
      userId: p.userId,
      requestedAt: p.joinedAt.toISOString(),
      profile: profileMap.get(p.userId) ?? null,
    }));
  }

  async approveJoinRequest(
    userId: string,
    conversationId: string,
    requestUserId: string,
  ) {
    const conversation = await this.requireConversation(userId, conversationId);
    this.requireGroupAdmin(conversation, userId);
    const request = conversation.participants.find(
      (p) => p.userId === requestUserId,
    );
    if (!request) throw AppError.notFound("Join request");
    this.assertParticipantTransition(request.status, "ACTIVE");
    await this.chat.setParticipantStatus({
      conversationId,
      userId: requestUserId,
      status: "ACTIVE",
      approvedBy: userId,
    });
    return this.presentConversation(
      (await this.chat.findConversationById(conversationId))!,
    );
  }

  async rejectJoinRequest(
    userId: string,
    conversationId: string,
    requestUserId: string,
  ) {
    const conversation = await this.requireConversation(userId, conversationId);
    this.requireGroupAdmin(conversation, userId);
    const request = conversation.participants.find(
      (p) => p.userId === requestUserId,
    );
    if (!request) throw AppError.notFound("Join request");
    this.assertParticipantTransition(request.status, "REMOVED");
    await this.chat.setParticipantStatus({
      conversationId,
      userId: requestUserId,
      status: "REMOVED",
    });
    return this.presentConversation(
      (await this.chat.findConversationById(conversationId))!,
    );
  }

  async addGroupMembers(
    userId: string,
    conversationId: string,
    userIds: string[],
  ) {
    const conversation = await this.requireConversation(userId, conversationId);
    if (conversation.type !== "GROUP")
      throw AppError.validation({ userIds: ["Not a group"] });
    this.requireGroupAdmin(conversation, userId);
    const requested = [...new Set(userIds)].filter((id) => id !== userId);
    const profiles = await this.users.byIds(requested);
    if (profiles.length !== requested.length) {
      throw AppError.validation({
        userIds: ["One or more users are unavailable"],
      });
    }
    // Each member is an independent row; upsert them concurrently instead of
    // one DB round-trip per member in sequence.
    await Promise.all(
      requested.map(async (memberId) => {
        const existing = conversation.participants.find(
          (p) => p.userId === memberId,
        );
        if (existing?.status === "BANNED") return;
        if (existing)
          this.assertParticipantTransition(existing.status, "ACTIVE");
        await this.chat.upsertParticipant({
          conversationId,
          userId: memberId,
          status: "ACTIVE",
        });
      }),
    );
    return this.presentConversation(
      (await this.chat.findConversationById(conversationId))!,
    );
  }

  async removeGroupMember(
    userId: string,
    conversationId: string,
    targetUserId: string,
  ) {
    const conversation = await this.requireConversation(userId, conversationId);
    const actor = this.requireGroupAdmin(conversation, userId);
    const target = conversation.participants.find(
      (p) => p.userId === targetUserId,
    );
    if (!target) throw AppError.notFound("Member");
    if (target.role === "OWNER") {
      throw AppError.validation({
        userId: ["The group owner cannot be removed"],
      });
    }
    if (target.role === "ADMIN" && actor.role !== "OWNER") {
      throw new PolicyViolationError("NOT_GROUP_ADMIN");
    }
    this.assertParticipantTransition(target.status, "REMOVED");
    await this.chat.setParticipantStatus({
      conversationId,
      userId: targetUserId,
      status: "REMOVED",
    });
    return this.presentConversation(
      (await this.chat.findConversationById(conversationId))!,
    );
  }

  async setGroupMemberBan(
    userId: string,
    conversationId: string,
    targetUserId: string,
    banned: boolean,
  ) {
    const conversation = await this.requireConversation(userId, conversationId);
    const actor = this.requireGroupAdmin(conversation, userId);
    const target = conversation.participants.find(
      (p) => p.userId === targetUserId,
    );
    if (!target) throw AppError.notFound("Member");
    if (target.role === "OWNER") {
      throw AppError.validation({
        userId: ["The group owner cannot be banned"],
      });
    }
    if (target.role === "ADMIN" && actor.role !== "OWNER") {
      throw new PolicyViolationError("NOT_GROUP_ADMIN");
    }
    if (banned) {
      this.assertParticipantTransition(target.status, "BANNED");
      await this.chat.setParticipantStatus({
        conversationId,
        userId: targetUserId,
        status: "BANNED",
      });
    } else {
      this.assertParticipantTransition(target.status, "REMOVED");
      await this.chat.setParticipantStatus({
        conversationId,
        userId: targetUserId,
        status: "REMOVED",
      });
    }
    return this.presentConversation(
      (await this.chat.findConversationById(conversationId))!,
    );
  }

  async setGroupMemberRole(
    userId: string,
    conversationId: string,
    targetUserId: string,
    role: Extract<ParticipantRole, "ADMIN" | "MEMBER">,
  ) {
    const conversation = await this.requireConversation(userId, conversationId);
    const actor = conversation.participants.find(
      (p) => p.userId === userId && p.status === "ACTIVE",
    );
    if (!actor || actor.role !== "OWNER") {
      throw new PolicyViolationError("NOT_GROUP_ADMIN");
    }
    const target = conversation.participants.find(
      (p) => p.userId === targetUserId,
    );
    if (!target || target.status !== "ACTIVE")
      throw AppError.notFound("Member");
    if (target.role === "OWNER") {
      throw AppError.validation({
        userId: ["The group owner's role cannot be changed this way"],
      });
    }
    await this.chat.setParticipantRole(conversationId, targetUserId, role);
    return this.presentConversation(
      (await this.chat.findConversationById(conversationId))!,
    );
  }

  async transferGroupOwnership(
    userId: string,
    conversationId: string,
    toUserId: string,
  ) {
    const conversation = await this.requireConversation(userId, conversationId);
    const owner = conversation.participants.find(
      (p) => p.userId === userId && p.status === "ACTIVE",
    );
    if (!owner || owner.role !== "OWNER")
      throw new PolicyViolationError("NOT_GROUP_ADMIN");
    const target = conversation.participants.find(
      (p) => p.userId === toUserId && p.status === "ACTIVE",
    );
    if (!target) throw AppError.notFound("Member");
    await this.chat.transferOwnership(conversationId, userId, toUserId);
    return this.presentConversation(
      (await this.chat.findConversationById(conversationId))!,
    );
  }

  async leaveGroup(userId: string, conversationId: string) {
    const conversation = await this.requireConversation(userId, conversationId);
    if (conversation.type !== "GROUP")
      throw AppError.validation({ id: ["Not a group"] });
    const self = conversation.participants.find(
      (p) => p.userId === userId && p.status === "ACTIVE",
    )!;
    if (self.role === "OWNER") {
      const successor = conversation.participants
        .filter((p) => p.userId !== userId && p.status === "ACTIVE")
        .sort((a, b) => {
          const rank = (role: typeof a.role) => (role === "ADMIN" ? 0 : 1);
          return (
            rank(a.role) - rank(b.role) ||
            a.joinedAt.getTime() - b.joinedAt.getTime()
          );
        })[0];
      if (successor)
        await this.chat.transferOwnership(
          conversationId,
          userId,
          successor.userId,
        );
    }
    await this.chat.setParticipantStatus({
      conversationId,
      userId,
      status: "LEFT",
    });
    return { id: conversationId, left: true };
  }

  async updateGroupSettings(
    userId: string,
    conversationId: string,
    input: {
      title?: string | undefined;
      description?: string | null | undefined;
      category?: string | null | undefined;
      isPublic?: boolean | undefined;
      requiresApproval?: boolean | undefined;
    },
  ) {
    const conversation = await this.requireConversation(userId, conversationId);
    if (conversation.type !== "GROUP")
      throw AppError.validation({ id: ["Not a group"] });
    this.requireGroupAdmin(conversation, userId);
    await this.chat.updateGroupSettings({
      conversationId,
      ...(input.title !== undefined
        ? { title: input.title.trim() || null }
        : {}),
      ...(input.description !== undefined
        ? { description: input.description?.trim() || null }
        : {}),
      ...(input.category !== undefined
        ? { category: input.category?.trim() || null }
        : {}),
      ...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
      ...(input.requiresApproval !== undefined
        ? { requiresApproval: input.requiresApproval }
        : {}),
    });
    return this.presentConversation(
      (await this.chat.findConversationById(conversationId))!,
    );
  }

  async updateGroupAvatar(
    userId: string,
    conversationId: string,
    file: { mimetype: string; data: Buffer; filename: string },
  ) {
    const conversation = await this.requireConversation(userId, conversationId);
    if (conversation.type !== "GROUP")
      throw AppError.validation({ id: ["Not a group"] });
    this.requireGroupAdmin(conversation, userId);
    const key = await this.storage.uploadGroupAvatar(conversationId, file);
    const previousKey = conversation.avatarKey;
    await this.chat.updateGroupSettings({ conversationId, avatarKey: key });
    if (previousKey)
      await this.storage.deleteFile(previousKey).catch(() => undefined);
    return this.presentConversation(
      (await this.chat.findConversationById(conversationId))!,
    );
  }

  // ---------- Admin (Chat Management dashboard) ----------
  // These skip the normal participant-membership checks: platform staff act on
  // conversations they are not a member of. Route-level ConsoleAccess guards are
  // the actual authorization boundary here, not conversation membership.

  async adminOverview(service: MessagingService = DEFAULT_MESSAGING_SERVICE) {
    return this.chat.adminChatOverview(service);
  }

  async adminListConversations(input: {
    type?: ConversationType | undefined;
    status?: ConversationStatus | undefined;
    query?: string | undefined;
    service?: MessagingService | undefined;
    page: number;
    limit: number;
  }) {
    const result = await this.chat.adminListConversations({
      type: input.type,
      status: input.status,
      query: input.query?.trim() || undefined,
      service: input.service ?? DEFAULT_MESSAGING_SERVICE,
      page: input.page,
      limit: input.limit,
    });
    const profiles = await this.users.byIds(
      result.items.flatMap((item) => item.participants.map((p) => p.userId)),
    );
    const profileMap = new Map(
      profiles.map((p) => [p.id, toChatPublicProfile(p)]),
    );
    return {
      items: result.items.map((item) =>
        toConversationResponse(item, profileMap, 0, (key) =>
          this.storage.getPublicUrl(key),
        ),
      ),
      page: input.page,
      limit: input.limit,
      total: result.total,
    };
  }

  async adminGetConversation(conversationId: string) {
    const conversation = await this.chat.findConversationById(conversationId);
    if (!conversation) throw AppError.notFound("Conversation");
    return this.presentConversation(conversation);
  }

  async adminSetConversationStatus(
    conversationId: string,
    status: ConversationStatus,
  ) {
    const updated = await this.chat.setConversationStatus(
      conversationId,
      status,
    );
    this.realtime.emitToUsers(
      updated.participants.map((p) => p.userId),
      "chat:conversation:updated",
      { id: updated.id, status: updated.status, service: updated.service },
    );
    return this.presentConversation(updated);
  }

  async adminRemoveMember(conversationId: string, targetUserId: string) {
    const conversation = await this.chat.findConversationById(conversationId);
    if (!conversation) throw AppError.notFound("Conversation");
    const target = conversation.participants.find(
      (p) => p.userId === targetUserId,
    );
    if (!target) throw AppError.notFound("Member");
    this.assertParticipantTransition(target.status, "REMOVED");
    await this.chat.setParticipantStatus({
      conversationId,
      userId: targetUserId,
      status: "REMOVED",
    });
    return this.presentConversation(
      (await this.chat.findConversationById(conversationId))!,
    );
  }

  async adminTransferOwnership(conversationId: string, toUserId: string) {
    const conversation = await this.chat.findConversationById(conversationId);
    if (!conversation) throw AppError.notFound("Conversation");
    const owner = conversation.participants.find((p) => p.role === "OWNER");
    const target = conversation.participants.find(
      (p) => p.userId === toUserId && p.status === "ACTIVE",
    );
    if (!target) throw AppError.notFound("Member");
    if (owner)
      await this.chat.transferOwnership(conversationId, owner.userId, toUserId);
    else await this.chat.setParticipantRole(conversationId, toUserId, "OWNER");
    return this.presentConversation(
      (await this.chat.findConversationById(conversationId))!,
    );
  }

  async listConversations(
    userId: string,
    input: {
      page: number;
      limit: number;
      archived: boolean;
      service?: MessagingService | undefined;
    },
  ) {
    const result = await this.chat.listConversationsForUser({
      userId,
      service: input.service ?? DEFAULT_MESSAGING_SERVICE,
      archived: input.archived,
      page: input.page,
      limit: input.limit,
    });
    const profiles = await this.users.byIds(
      result.items.flatMap((item) => item.participants.map((p) => p.userId)),
    );
    const profileMap = new Map(
      profiles.map((profile) => [profile.id, toChatPublicProfile(profile)]),
    );
    return {
      items: result.items.map((item) =>
        this.withPresence(
          toConversationResponse(item, profileMap, 0, (key) =>
            this.storage.getPublicUrl(key),
          ),
        ),
      ),
      page: input.page,
      limit: input.limit,
      total: result.total,
    };
  }

  async getConversation(userId: string, conversationId: string) {
    return this.presentConversation(
      await this.requireConversation(userId, conversationId),
    );
  }

  async updateConversationSettings(
    userId: string,
    conversationId: string,
    input: {
      isArchived?: boolean | undefined;
      isMuted?: boolean | undefined;
    },
  ) {
    await this.requireConversation(userId, conversationId);
    await this.chat.updateParticipantSettings({
      conversationId,
      userId,
      ...(input.isArchived !== undefined
        ? { isArchived: input.isArchived }
        : {}),
      ...(input.isMuted !== undefined ? { isMuted: input.isMuted } : {}),
    });
    const updated = await this.chat.findConversationById(conversationId);
    if (!updated) throw AppError.notFound("Conversation");
    return this.presentConversation(updated);
  }

  async listMessages(
    userId: string,
    conversationId: string,
    input: { limit: number; beforeId?: string | undefined },
  ) {
    const conversation = await this.requireConversation(userId, conversationId);
    if (input.beforeId) {
      const cursor = await this.chat.findMessageById(input.beforeId);
      if (!cursor || cursor.conversationId !== conversationId) {
        throw AppError.validation({
          beforeId: ["Cursor does not belong to this conversation"],
        });
      }
    }
    const participant = conversation.participants.find(
      (item) => item.userId === userId,
    );
    let after: Date | undefined;
    if (participant?.clearedBeforeMessageId) {
      const cleared = await this.chat.findMessageById(
        participant.clearedBeforeMessageId,
      );
      after = cleared?.createdAt;
    }
    const rows = await this.chat.listMessages({
      conversationId,
      limit: input.limit + 1,
      ...(input.beforeId ? { beforeId: input.beforeId } : {}),
      ...(after ? { after } : {}),
    });
    const hasMore = rows.length > input.limit;
    const messages = hasMore ? rows.slice(1) : rows;
    const profiles = await this.hydrateListProfiles(messages);
    return {
      items: messages.map((message) => toMessageResponse(message, profiles)),
      nextBeforeId: hasMore ? (messages[0]?.id ?? null) : null,
      limit: input.limit,
    };
  }

  async sendMessage(
    userId: string,
    conversationId: string,
    input: {
      content: string;
      storyReply?:
        { storyId: string; reaction?: string | undefined } | undefined;
      replyToId?: string | undefined;
      clientMessageId?: string | undefined;
    },
  ) {
    this.rateLimiter.consume(
      `message:${userId}`,
      this.clock.now(),
      MESSAGE_RATE.max,
      MESSAGE_RATE.windowMs,
    );
    const conversation = await this.requireConversation(userId, conversationId);
    const sendFacts = await this.assertCanSend(userId, conversation);
    if (input.replyToId) {
      const reply = await this.chat.findMessageById(input.replyToId);
      if (
        !reply ||
        reply.conversationId !== conversationId ||
        reply.deletedAt
      ) {
        throw AppError.validation({
          replyToId: ["Reply target is unavailable in this conversation"],
        });
      }
    }
    if (input.clientMessageId) {
      const existing = await this.chat.findMessageByClientId(
        userId,
        input.clientMessageId,
      );
      if (existing) {
        if (existing.conversationId !== conversationId) {
          throw AppError.conflict(
            ERROR_CODES.VALIDATION_FAILED,
            "clientMessageId was already used for another conversation",
          );
        }
        return toMessageResponse(existing);
      }
    }
    let storyReply: StoryReplySnapshot | undefined;
    if (input.storyReply) {
      const story = await this.chat.findStoryReplyTarget(
        input.storyReply.storyId,
      );
      if (
        !story ||
        conversation.type !== "DIRECT" ||
        conversation.service !== "EVENTIS" ||
        story.userId === userId ||
        !conversation.participants.some((p) => p.userId === story.userId)
      ) {
        throw AppError.validation({
          storyReply: ["Story is unavailable in this conversation"],
        });
      }
      storyReply = {
        storyId: story.id,
        ownerName:
          story.organisation?.name ||
          story.user.displayName ||
          [story.user.firstName, story.user.lastName]
            .filter(Boolean)
            .join(" ") ||
          "Organiser",
        mediaType:
          story.mediaType === "video"
            ? "video"
            : story.mediaType === "text"
              ? "text"
              : "image",
        ...(story.mediaUrl ? { mediaUrl: story.mediaUrl } : {}),
        ...(input.storyReply.reaction
          ? { reaction: input.storyReply.reaction }
          : {}),
      };
    }
    const recipients = conversation.participants
      .filter((p) => p.userId !== userId)
      .map((p) => p.id);
    const now = this.clock.now();
    let message: MessageRecord;
    try {
      message = await this.chat.createMessage({
        conversationId,
        senderId: userId,
        type: "TEXT",
        content: input.content.trim(),
        ...(storyReply ? { storyReply } : {}),
        replyToId: input.replyToId ?? null,
        clientMessageId: input.clientMessageId ?? null,
        recipientParticipantIds: recipients,
        now,
        ...(sendFacts.connection?.status === "PENDING"
          ? { pendingSenderLimit: 1 }
          : {}),
      });
    } catch (error) {
      if (input.clientMessageId && isUniqueConstraintError(error)) {
        const existing = await this.chat.findMessageByClientId(
          userId,
          input.clientMessageId,
        );
        if (existing?.conversationId === conversationId)
          return toMessageResponse(existing);
      }
      throw error;
    }
    this.publishMessage(conversation, message);
    return toMessageResponse(message);
  }

  async createPoll(
    userId: string,
    conversationId: string,
    input: { question: string; options: string[] },
  ) {
    this.rateLimiter.consume(
      `message:${userId}`,
      this.clock.now(),
      MESSAGE_RATE.max,
      MESSAGE_RATE.windowMs,
    );
    const conversation = await this.requireConversation(userId, conversationId);
    await this.assertCanSend(userId, conversation);
    const recipients = conversation.participants
      .filter((p) => p.userId !== userId)
      .map((p) => p.id);
    const message = await this.chat.createPollMessage({
      conversationId,
      senderId: userId,
      question: input.question.trim(),
      options: input.options.map((option) => option.trim()),
      recipientParticipantIds: recipients,
      now: this.clock.now(),
    });
    this.publishMessage(conversation, message);
    return toMessageResponse(message);
  }

  async votePoll(userId: string, pollId: string, pollOptionId: string) {
    const owner = await this.chat.findPollOwningMessage(pollId);
    if (!owner?.poll) throw AppError.notFound("Poll");
    const conversation = await this.requireConversation(
      userId,
      owner.conversationId,
    );
    if (!owner.poll.options.some((option) => option.id === pollOptionId)) {
      throw AppError.validation({
        pollOptionId: ["That option does not belong to this poll"],
      });
    }
    const updated = await this.chat.castPollVote({
      pollId,
      pollOptionId,
      userId,
      now: this.clock.now(),
    });
    if (!updated) throw AppError.notFound("Poll");
    this.realtime.emitToUsers(
      conversation.participants.map((p) => p.userId),
      "chat:message:updated",
      { ...toMessageResponse(updated), service: conversation.service },
    );
    return toMessageResponse(updated);
  }

  async retractPollVote(userId: string, pollId: string) {
    const owner = await this.chat.findPollOwningMessage(pollId);
    if (!owner?.poll) throw AppError.notFound("Poll");
    const conversation = await this.requireConversation(
      userId,
      owner.conversationId,
    );
    const updated = await this.chat.retractPollVote({ pollId, userId });
    if (!updated) throw AppError.notFound("Poll");
    this.realtime.emitToUsers(
      conversation.participants.map((p) => p.userId),
      "chat:message:updated",
      { ...toMessageResponse(updated), service: conversation.service },
    );
    return toMessageResponse(updated);
  }

  async createList(
    userId: string,
    conversationId: string,
    input: {
      title: string;
      currency: string;
      targetAmount: number | null;
      includeSelf: boolean;
      selfAmount: number | null;
      selfStatus: ListEntryStatus;
    },
  ) {
    this.rateLimiter.consume(
      `message:${userId}`,
      this.clock.now(),
      MESSAGE_RATE.max,
      MESSAGE_RATE.windowMs,
    );
    const conversation = await this.requireConversation(userId, conversationId);
    await this.assertCanSend(userId, conversation);
    const recipients = conversation.participants
      .filter((p) => p.userId !== userId)
      .map((p) => p.id);
    const selfEntry = input.includeSelf
      ? {
          userId,
          displayName: await this.resolveDisplayName(userId),
          amount: input.selfAmount,
          status: input.selfStatus,
        }
      : undefined;
    const message = await this.chat.createListMessage({
      conversationId,
      senderId: userId,
      title: input.title.trim(),
      currency: input.currency,
      targetAmount: input.targetAmount,
      recipientParticipantIds: recipients,
      now: this.clock.now(),
      ...(selfEntry ? { selfEntry } : {}),
    });
    const profiles = await this.hydrateListProfiles([message]);
    this.publishMessage(conversation, message, profiles);
    return toMessageResponse(message, profiles);
  }

  async upsertOwnListEntry(
    userId: string,
    listId: string,
    input: { amount: number | null; status: ListEntryStatus; note: string | null },
  ) {
    const { conversation } = await this.requireListAccess(userId, listId);
    const displayName = await this.resolveDisplayName(userId);
    const updated = await this.chat.upsertOwnListEntry({
      listId,
      userId,
      displayName,
      amount: input.amount,
      status: input.status,
      note: input.note,
      now: this.clock.now(),
    });
    if (!updated) throw AppError.notFound("List");
    return this.publishListUpdate(conversation, updated);
  }

  async updateListEntry(
    userId: string,
    listId: string,
    entryId: string,
    input: {
      amount?: number | null | undefined;
      status?: ListEntryStatus | undefined;
      note?: string | null | undefined;
    },
  ) {
    const { conversation, list } = await this.requireListAccess(
      userId,
      listId,
    );
    const entry = list.entries.find((item) => item.id === entryId);
    if (!entry) throw AppError.notFound("Entry");
    this.assertListEntryAccess(conversation, list, entry, userId);
    const updated = await this.chat.updateListEntry({
      entryId,
      ...(input.amount !== undefined ? { amount: input.amount } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
      now: this.clock.now(),
    });
    if (!updated) throw AppError.notFound("Entry");
    return this.publishListUpdate(conversation, updated);
  }

  async deleteListEntry(userId: string, listId: string, entryId: string) {
    const { conversation, list } = await this.requireListAccess(
      userId,
      listId,
    );
    const entry = list.entries.find((item) => item.id === entryId);
    if (!entry) throw AppError.notFound("Entry");
    this.assertListEntryAccess(conversation, list, entry, userId);
    const updated = await this.chat.deleteListEntry(entryId, this.clock.now());
    if (!updated) throw AppError.notFound("List");
    return this.publishListUpdate(conversation, updated);
  }

  private async requireListAccess(
    userId: string,
    listId: string,
  ): Promise<{ conversation: ConversationRecord; list: ListRecord }> {
    const message = await this.chat.findListOwningMessage(listId);
    if (!message?.list) throw AppError.notFound("List");
    const conversation = await this.requireConversation(
      userId,
      message.conversationId,
    );
    return { conversation, list: message.list };
  }

  private assertListEntryAccess(
    conversation: ConversationRecord,
    list: ListRecord,
    entry: ListEntryRecord,
    userId: string,
  ): void {
    const participant = conversation.participants.find(
      (p) => p.userId === userId && p.status === "ACTIVE",
    );
    const isOwner = entry.userId === userId;
    const isCreator = list.createdById === userId;
    const isGroupAdmin =
      participant?.role === "OWNER" || participant?.role === "ADMIN";
    if (!isOwner && !isCreator && !isGroupAdmin) throw AppError.forbidden();
  }

  private async publishListUpdate(
    conversation: ConversationRecord,
    message: MessageRecord,
  ) {
    const profiles = await this.hydrateListProfiles([message]);
    this.realtime.emitToUsers(
      conversation.participants.map((p) => p.userId),
      "chat:message:updated",
      { ...toMessageResponse(message, profiles), service: conversation.service },
    );
    return toMessageResponse(message, profiles);
  }

  private async resolveDisplayName(userId: string): Promise<string> {
    const [profile] = await this.users.byIds([userId]);
    return (
      profile?.displayName ||
      [profile?.firstName, profile?.lastName].filter(Boolean).join(" ") ||
      "Member"
    );
  }

  private async hydrateListProfiles(
    messages: MessageRecord[],
  ): Promise<Map<string, ChatPublicProfile>> {
    const userIds = new Set<string>();
    for (const message of messages) {
      for (const entry of message.list?.entries ?? []) {
        if (entry.userId) userIds.add(entry.userId);
      }
      for (const receipt of message.receipts ?? []) {
        if (receipt.userId) userIds.add(receipt.userId);
      }
    }
    if (userIds.size === 0) return new Map();
    const profiles = await this.users.byIds([...userIds]);
    return new Map(profiles.map((p) => [p.id, toChatPublicProfile(p)]));
  }

  async reactToMessage(
    userId: string,
    messageId: string,
    emoji: string | null,
  ) {
    if (
      emoji !== null &&
      !(MESSAGE_REACTIONS as readonly string[]).includes(emoji)
    ) {
      throw AppError.validation({ emoji: ["Choose a supported reaction"] });
    }
    this.rateLimiter.consume(
      `reaction:${userId}`,
      this.clock.now(),
      MESSAGE_RATE.max,
      MESSAGE_RATE.windowMs,
    );
    const message = await this.chat.findMessageById(messageId);
    if (!message || message.deletedAt) throw AppError.notFound("Message");
    const conversation = await this.requireConversation(
      userId,
      message.conversationId,
    );
    await this.assertCanSend(userId, conversation);
    const reactions = await this.chat.setMessageReaction(
      messageId,
      userId,
      emoji,
    );
    if (!reactions) throw AppError.notFound("Message");
    const result = {
      messageId,
      conversationId: message.conversationId,
      reactions,
      service: conversation.service,
    };
    this.realtime.emitToUsers(
      conversation.participants
        .filter((p) => p.status === "ACTIVE")
        .map((p) => p.userId),
      "chat:message:reactions",
      result,
    );
    return result;
  }

  async editMessage(userId: string, messageId: string, content: string) {
    const message = await this.chat.findMessageById(messageId);
    if (!message) throw AppError.notFound("Message");
    const conversation = await this.requireConversation(
      userId,
      message.conversationId,
    );
    if (message.senderId !== userId) throw AppError.forbidden();
    await this.assertCanSend(userId, conversation);
    if (message.deletedAt)
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "Deleted messages cannot be edited",
      );
    if (message.type !== "TEXT")
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "Only text messages can be edited",
      );
    const updated = await this.chat.updateMessage({
      id: messageId,
      content: content.trim(),
      editedAt: this.clock.now(),
    });
    this.realtime.emitToUsers(
      conversation.participants.map((p) => p.userId),
      "chat:message:updated",
      { ...toMessageResponse(updated), service: conversation.service },
    );
    return toMessageResponse(updated);
  }

  async deleteMessage(userId: string, messageId: string) {
    const message = await this.chat.findMessageById(messageId);
    if (!message) throw AppError.notFound("Message");
    const conversation = await this.requireConversation(
      userId,
      message.conversationId,
    );
    if (message.senderId !== userId) throw AppError.forbidden();
    await this.assertCanSend(userId, conversation);
    if (!message.deletedAt) {
      const updated = await this.chat.updateMessage({
        id: messageId,
        deletedAt: this.clock.now(),
      });
      this.realtime.emitToUsers(
        conversation.participants.map((p) => p.userId),
        "chat:message:deleted",
        { ...toMessageResponse(updated), service: conversation.service },
      );
    }
    return { id: messageId, deleted: true };
  }

  async markRead(userId: string, conversationId: string) {
    const conversation = await this.requireConversation(userId, conversationId);
    const participant = conversation.participants.find(
      (item) => item.userId === userId,
    )!;
    const at = this.clock.now();
    const updatedCount = await this.chat.markReceipts({
      participantId: participant.id,
      conversationId,
      status: "READ",
      at,
    });
    this.realtime.emitToUsers(
      conversation.participants
        .filter((item) => item.userId !== userId)
        .map((item) => item.userId),
      "chat:receipts:read",
      {
        conversationId,
        userId,
        service: conversation.service,
        readAt: at.toISOString(),
      },
    );
    return { conversationId, readAt: at.toISOString(), updatedCount };
  }

  async markDelivered(
    userId: string,
    conversationId: string,
    messageId?: string,
  ) {
    const conversation = await this.requireConversation(userId, conversationId);
    const participant = conversation.participants.find(
      (item) => item.userId === userId,
    )!;
    if (messageId) {
      const message = await this.chat.findMessageById(messageId);
      if (
        !message ||
        message.conversationId !== conversationId ||
        message.senderId === userId
      ) {
        throw AppError.notFound("Message");
      }
    }
    const at = this.clock.now();
    const updatedCount = await this.chat.markReceipts({
      participantId: participant.id,
      conversationId,
      status: "DELIVERED",
      at,
      ...(messageId ? { messageId } : {}),
    });
    this.realtime.emitToUsers(
      conversation.participants
        .filter((item) => item.userId !== userId)
        .map((item) => item.userId),
      "chat:receipts:delivered",
      {
        conversationId,
        userId,
        service: conversation.service,
        messageId: messageId ?? null,
        deliveredAt: at.toISOString(),
      },
    );
    return { conversationId, deliveredAt: at.toISOString(), updatedCount };
  }

  async addAttachment(
    userId: string,
    conversationId: string,
    file: UploadedFile & {
      content?: string | undefined;
      replyToId?: string | undefined;
      clientMessageId?: string | undefined;
      durationMs?: number | undefined;
      width?: number | undefined;
      height?: number | undefined;
    },
  ) {
    this.rateLimiter.consume(
      `message:${userId}`,
      this.clock.now(),
      MESSAGE_RATE.max,
      MESSAGE_RATE.windowMs,
    );
    const conversation = await this.requireConversation(userId, conversationId);
    const sendFacts = await this.assertCanSend(userId, conversation);
    if (file.replyToId) {
      const reply = await this.chat.findMessageById(file.replyToId);
      if (
        !reply ||
        reply.conversationId !== conversationId ||
        reply.deletedAt
      ) {
        throw AppError.validation({
          replyToId: ["Reply target is unavailable in this conversation"],
        });
      }
    }
    if (file.clientMessageId) {
      const existing = await this.chat.findMessageByClientId(
        userId,
        file.clientMessageId,
      );
      if (existing) {
        if (existing.conversationId !== conversationId) {
          throw AppError.conflict(
            ERROR_CODES.VALIDATION_FAILED,
            "clientMessageId was already used for another conversation",
          );
        }
        return toMessageResponse(existing);
      }
    }
    this.storage.validateChatFile(file);
    const type: MessageType = file.mimetype.startsWith("image/")
      ? "IMAGE"
      : file.mimetype.startsWith("audio/")
        ? "VOICE"
        : "FILE";
    const message = await this.chat.createMessage({
      conversationId,
      senderId: userId,
      type,
      content: file.content?.trim() || null,
      replyToId: file.replyToId ?? null,
      clientMessageId: file.clientMessageId ?? null,
      recipientParticipantIds: conversation.participants
        .filter((p) => p.userId !== userId)
        .map((p) => p.id),
      now: this.clock.now(),
      ...(sendFacts.connection?.status === "PENDING"
        ? { pendingSenderLimit: 1 }
        : {}),
    });
    let storageKey: string | undefined;
    try {
      storageKey = await this.storage.uploadChatAttachment(
        conversationId,
        message.id,
        file,
      );
      const attachment = await this.chat.addAttachment({
        messageId: message.id,
        fileName: file.filename.replace(/[\\/]/g, "_").slice(0, 255),
        mimeType: file.mimetype,
        sizeBytes: file.data.length,
        storageKey,
        durationMs: file.durationMs ?? null,
        width: file.width ?? null,
        height: file.height ?? null,
      });
      const result = { ...message, attachments: [attachment] };
      this.publishMessage(conversation, result);
      return toMessageResponse(result);
    } catch (error) {
      const cleanupErrors: unknown[] = [];
      if (storageKey) {
        try {
          await this.storage.deleteFile(storageKey);
        } catch (cleanupError) {
          cleanupErrors.push(cleanupError);
        }
      }
      try {
        await this.chat.hardDeleteMessage(message.id);
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
      if (cleanupErrors.length > 0) {
        throw new AggregateError(
          cleanupErrors,
          "Attachment upload failed and cleanup was incomplete",
          { cause: error },
        );
      }
      throw error;
    }
  }

  async downloadAttachment(userId: string, attachmentId: string) {
    const attachment = await this.chat.findAttachmentById(attachmentId);
    if (!attachment) throw AppError.notFound("Attachment");
    const message = await this.chat.findMessageById(attachment.messageId);
    if (!message || message.deletedAt) throw AppError.notFound("Attachment");
    await this.requireConversation(userId, attachment.conversationId);
    const object = await this.storage.getPrivateObject(attachment.storageKey);
    if (!object) throw AppError.notFound("Attachment");
    return {
      ...object,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
    };
  }

  async listContactAliases(userId: string) {
    const rows = await this.chat.listContactAliases(userId);
    return {
      items: rows
        .filter((row) => row.contactUserId !== userId)
        .map((row) => ({
          phone: row.phone,
          contactUserId: row.contactUserId,
          firstName: row.firstName,
          lastName: row.lastName,
          updatedAt: row.updatedAt.toISOString(),
        })),
    };
  }

  async updateContactAlias(
    userId: string,
    input: {
      phoneNumber: string;
      firstName: string;
      lastName?: string | undefined;
      newPhoneNumber?: string | undefined;
    },
  ) {
    const phone = normalizeContactPhone(input.phoneNumber);
    if (!phone) {
      throw AppError.validation({
        phoneNumber: ["Enter a valid phone number"],
      });
    }
    const existing = (await this.chat.listContactAliases(userId)).find(
      (alias) => alias.phone === phone,
    );
    if (!existing) throw AppError.notFound("Contact");
    const nextPhone = input.newPhoneNumber
      ? normalizeContactPhone(input.newPhoneNumber)
      : phone;
    if (!nextPhone) {
      throw AppError.validation({
        newPhoneNumber: ["Enter a valid phone number"],
      });
    }
    const [matched] = await this.users.byPhones([nextPhone]);
    const alias = await this.chat.updateContactAlias(userId, phone, {
      phone: nextPhone,
      contactUserId: matched?.id ?? null,
      firstName: input.firstName.trim(),
      lastName: input.lastName?.trim() || null,
    });
    return {
      phone: alias.phone,
      contactUserId: alias.contactUserId,
      firstName: alias.firstName,
      lastName: alias.lastName,
      updatedAt: alias.updatedAt.toISOString(),
    };
  }

  async forwardMessage(
    userId: string,
    messageId: string,
    conversationIds: string[],
  ) {
    const source = await this.chat.findMessageById(messageId);
    if (!source || source.deletedAt) throw AppError.notFound("Message");
    await this.requireConversation(userId, source.conversationId);
    const targets = [...new Set(conversationIds)];
    if (!targets.length || targets.length > 10) {
      throw AppError.validation({
        conversationIds: ["Choose between 1 and 10 conversations"],
      });
    }
    const forwarded = [];
    for (const conversationId of targets) {
      this.rateLimiter.consume(
        `message:${userId}`,
        this.clock.now(),
        MESSAGE_RATE.max,
        MESSAGE_RATE.windowMs,
      );
      const conversation = await this.requireConversation(
        userId,
        conversationId,
      );
      const sendFacts = await this.assertCanSend(userId, conversation);
      let message = await this.chat.createMessage({
        conversationId,
        senderId: userId,
        type: source.type,
        content: source.content,
        replyToId: null,
        clientMessageId: null,
        forwardedFromId: source.id,
        recipientParticipantIds: conversation.participants
          .filter((participant) => participant.userId !== userId)
          .map((participant) => participant.id),
        now: this.clock.now(),
        ...(sendFacts.connection?.status === "PENDING"
          ? { pendingSenderLimit: 1 }
          : {}),
      });
      for (const attachment of source.attachments) {
        await this.chat.addAttachment({
          messageId: message.id,
          fileName: attachment.fileName,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
          storageKey: attachment.storageKey,
          durationMs: attachment.durationMs,
          width: attachment.width,
          height: attachment.height,
        });
      }
      if (source.attachments.length) {
        message = (await this.chat.findMessageById(message.id)) ?? message;
      }
      this.publishMessage(conversation, message);
      forwarded.push(toMessageResponse(message));
    }
    return { items: forwarded };
  }

  async clearConversation(userId: string, conversationId: string) {
    await this.requireConversation(userId, conversationId);
    const latest = await this.chat.findLatestMessage(conversationId);
    await this.chat.clearConversation({
      conversationId,
      userId,
      hiddenAt: this.clock.now(),
      clearedBeforeMessageId: latest?.id ?? null,
    });
    return { conversationId, cleared: true };
  }

  async unhideConversation(userId: string, conversationId: string) {
    await this.requireConversation(userId, conversationId);
    await this.chat.unhideConversation({ conversationId, userId });
    return { conversationId, hidden: false };
  }

  async updateAttachmentMetadata(
    userId: string,
    attachmentId: string,
    input: {
      durationMs?: number | null | undefined;
      width?: number | null | undefined;
      height?: number | null | undefined;
    },
  ) {
    const attachment = await this.chat.findAttachmentById(attachmentId);
    if (!attachment) throw AppError.notFound("Attachment");
    const message = await this.chat.findMessageById(attachment.messageId);
    if (!message || message.deletedAt) throw AppError.notFound("Attachment");
    const conversation = await this.requireConversation(
      userId,
      attachment.conversationId,
    );
    if (message.senderId !== userId) throw AppError.forbidden();
    const updated = await this.chat.updateAttachmentMetadata({
      id: attachmentId,
      ...(input.durationMs !== undefined
        ? { durationMs: input.durationMs }
        : {}),
      ...(input.width !== undefined ? { width: input.width } : {}),
      ...(input.height !== undefined ? { height: input.height } : {}),
    });
    if (!updated) throw AppError.notFound("Attachment");
    return {
      ...toAttachmentResponse(updated),
      conversationId: conversation.id,
    };
  }

  async createInvitation(
    userId: string,
    phoneNumber: string,
    service: MessagingService = DEFAULT_MESSAGING_SERVICE,
  ) {
    this.rateLimiter.consume(
      `invite:${userId}`,
      this.clock.now(),
      INVITATION_RATE.max,
      INVITATION_RATE.windowMs,
    );
    const normalized = normalizeContactPhone(phoneNumber);
    if (!normalized)
      throw AppError.validation({
        phoneNumber: ["Enter a valid international phone number"],
      });
    const [profile] = await this.users.byIds([userId]);
    if (!profile) throw AppError.notFound("User");
    if (profile.phone === normalized) {
      throw AppError.validation({
        phoneNumber: ["You cannot invite your own phone number"],
      });
    }
    await this.assertCanStart({
      service,
      source: "INVITE",
      actorId: userId,
      peerId: null,
      contextId: null,
      conversationType: "DIRECT",
      conversationId: null,
    });
    const registered = await this.users.byPhones([normalized]);
    if (registered.length > 0) {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "This phone number already belongs to a registered user",
      );
    }
    const existing = await this.chat.findPendingInvitation(
      userId,
      normalized,
      this.clock.now(),
    );
    if (existing) {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "An invitation is already pending for this phone number",
      );
    }
    const token = generateInvitationToken();
    const invitation = await this.chat.createInvitation({
      inviterId: userId,
      phoneNumber: normalized,
      tokenHash: hashInvitationToken(token, this.env.JWT_REFRESH_SECRET),
      expiresAt: new Date(this.clock.now().getTime() + INVITATION_TTL_MS),
    });
    return toInvitationResponse(
      invitation,
      `${this.env.MOBILE_APP_SCHEME}://invite/${token}`,
    );
  }

  async listInvitations(userId: string) {
    await this.chat.expireInvitations(this.clock.now());
    const invitations = await this.chat.listInvitations(userId);
    return invitations.map((item) =>
      toInvitationResponse(item, `${this.env.MOBILE_APP_SCHEME}://invite`),
    );
  }

  async acceptInvitation(userId: string, token: string) {
    const [profile] = await this.users.byIds([userId]);
    if (!profile) throw AppError.notFound("User");
    const tokenHash = hashInvitationToken(token, this.env.JWT_REFRESH_SECRET);
    const invitation = await this.chat.findInvitationByTokenHash(
      tokenHash,
      this.clock.now(),
    );
    if (!invitation || invitation.phoneNumber !== profile.phone) {
      throw AppError.notFound("Invitation");
    }
    const conversation = await this.getOrCreateDirect(
      DEFAULT_MESSAGING_SERVICE,
      invitation.inviterId,
      userId,
    );
    const accepted = await this.chat.acceptInvitation(
      invitation.id,
      this.clock.now(),
    );
    if (!accepted)
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "Invitation has already been used or expired",
      );
    return { invitationId: invitation.id, conversation };
  }

  async createCall(userId: string, conversationId: string, type: CallType) {
    this.rateLimiter.consume(
      `call:${userId}`,
      this.clock.now(),
      CALL_RATE.max,
      CALL_RATE.windowMs,
    );
    const conversation = await this.requireConversation(userId, conversationId);
    await this.assertCanSend(userId, conversation);
    if (conversation.type !== "DIRECT") {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "Calls are currently supported only in direct conversations",
      );
    }
    const recipientIds = conversation.participants
      .filter((p) => p.userId !== userId)
      .map((p) => p.userId);
    // A pre-existing direct conversation can outlive the other person's
    // account (deactivated or permanently deleted); don't let it ring them.
    const activeRecipients = await this.users.byIds(recipientIds);
    if (activeRecipients.length < recipientIds.length) {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "This person's account is no longer available.",
      );
    }
    const call = await this.chat.createCall({
      conversationId,
      callerId: userId,
      type,
      status: "RINGING",
    });
    this.realtime.emitToUsers(recipientIds, "chat:call:incoming", {
      ...toCallResponse(call),
      service: conversation.service,
    });
    void this.notifyIncomingCall(userId, recipientIds, call);
    return toCallResponse(call);
  }

  /**
   * Best-effort push alert for a backgrounded recipient. The live socket
   * event above is the primary channel while the app is open; this just
   * reaches a recipient whose app is backgrounded (not killed) and has no
   * live socket connection right now.
   */
  private async notifyIncomingCall(
    callerId: string,
    recipientIds: string[],
    call: { id: string; conversationId: string; type: CallType },
  ): Promise<void> {
    if (!recipientIds.length) return;
    const [[caller], tokens] = await Promise.all([
      this.users.byIds([callerId]),
      this.settings.getPushTokensForUsers(recipientIds),
    ]);
    if (!tokens.length) return;
    const callerName =
      caller?.displayName ||
      [caller?.firstName, caller?.lastName].filter(Boolean).join(" ") ||
      "Someone";
    const kind = call.type === "VIDEO" ? "video call" : "call";
    await this.push.send(
      tokens.map((t) => ({
        to: t.token,
        title: `Incoming ${kind}`,
        body: `${callerName} is calling you`,
        data: {
          type: "incoming_call",
          callId: call.id,
          conversationId: call.conversationId,
        },
      })),
    );
  }

  getCallIceServers(userId: string) {
    const stunUrls = (this.env.CALL_STUN_URLS ?? "stun:stun.l.google.com:19302")
      .split(",")
      .map((url) => url.trim())
      .filter(Boolean);
    const iceServers: Array<Record<string, unknown>> = stunUrls.length
      ? [{ urls: stunUrls }]
      : [];
    const turnUrls = (this.env.CALL_TURN_URLS ?? "")
      .split(",")
      .map((url) => url.trim())
      .filter(Boolean);
    const turnSecret = this.env.CALL_TURN_SHARED_SECRET;
    if (turnUrls.length && turnSecret) {
      const expiresAt = Math.floor(this.clock.now().getTime() / 1000) + 3600;
      const username = `${expiresAt}:${userId}`;
      const credential = createHmac("sha1", turnSecret)
        .update(username)
        .digest("base64");
      iceServers.push({ urls: turnUrls, username, credential });
      return { iceServers, expiresAt };
    }
    return { iceServers, expiresAt: null };
  }

  /** Lets a client re-fetch a call's live status, e.g. after resuming from a push-notification tap. */
  async getCall(userId: string, callId: string) {
    const call = await this.chat.findCallById(callId);
    if (!call) throw AppError.notFound("Call");
    const conversation = await this.requireConversation(
      userId,
      call.conversationId,
    );
    return { ...toCallResponse(call), service: conversation.service };
  }

  async transitionCall(userId: string, callId: string, status: CallStatus) {
    const call = await this.chat.findCallById(callId);
    if (!call) throw AppError.notFound("Call");
    const conversation = await this.requireConversation(
      userId,
      call.conversationId,
    );
    const isCaller = call.callerId === userId;
    const canAnswer = !isCaller && conversation.type === "DIRECT";
    if (status === "ACCEPTED" || status === "REJECTED" || status === "MISSED") {
      if (!canAnswer) throw AppError.forbidden();
    } else if (!isCaller && status !== "ENDED") {
      throw AppError.forbidden();
    }
    if (
      status === "MISSED" &&
      this.clock.now().getTime() - call.startedAt.getTime() <
        CALL_RING_TIMEOUT_MS
    ) {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "A call cannot be marked missed before its ring timeout",
      );
    }
    if (!canTransitionCall(call.status, status)) {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        `Call cannot transition from ${call.status} to ${status}`,
      );
    }
    const at = this.clock.now();
    const updated = await this.chat.updateCall({
      id: callId,
      expectedStatus: call.status,
      status,
      ...(status === "ACCEPTED" ? { answeredAt: at } : {}),
      ...(["ENDED", "REJECTED", "MISSED", "CANCELLED"].includes(status)
        ? { endedAt: at }
        : {}),
    });
    if (!updated) {
      throw AppError.conflict(
        ERROR_CODES.FORBIDDEN,
        "Call state changed; refresh before retrying",
      );
    }
    this.realtime.emitToUsers(
      conversation.participants.map((p) => p.userId),
      "chat:call:updated",
      { ...toCallResponse(updated), service: conversation.service },
    );
    if (status === "MISSED") {
      void this.notifyMissedCall(userId, call.callerId, callId, call.conversationId);
    }
    return toCallResponse(updated);
  }

  /**
   * Best-effort missed-call notification for the person who missed it (the
   * only one allowed to make this transition — see canAnswer above). Lets a
   * call declined or timed out from the lock screen, with the app otherwise
   * backgrounded, still leave a push + in-app notification to call back.
   */
  private async notifyMissedCall(
    userId: string,
    callerId: string,
    callId: string,
    conversationId: string,
  ): Promise<void> {
    try {
      const [caller] = await this.users.byIds([callerId]);
      const callerName =
        caller?.displayName ||
        [caller?.firstName, caller?.lastName].filter(Boolean).join(" ") ||
        "Someone";
      await this.chat.createMissedCallNotification({
        userId,
        callId,
        conversationId,
        title: "Missed call",
        body: `You missed a call from ${callerName}`,
        data: { type: "missed_call", callId, conversationId },
      });
    } catch {
      // Best-effort; a notification failure must never surface to the caller.
    }
  }

  async listCalls(
    userId: string,
    input: {
      page: number;
      limit: number;
      service?: MessagingService | undefined;
    },
  ) {
    const result = await this.chat.listCallsForUser({
      userId,
      service: input.service ?? DEFAULT_MESSAGING_SERVICE,
      page: input.page,
      limit: input.limit,
    });
    return {
      items: result.items.map(toCallResponse),
      page: input.page,
      limit: input.limit,
      total: result.total,
    };
  }

  async authorizeCallSignal(userId: string, callId: string) {
    const call = await this.chat.findCallById(callId);
    if (!call) throw AppError.notFound("Call");
    if (call.status !== "RINGING" && call.status !== "ACCEPTED") {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "Call signaling is unavailable for this call",
      );
    }
    const conversation = await this.requireConversation(
      userId,
      call.conversationId,
    );
    return {
      service: conversation.service,
      recipientIds: conversation.participants
        .filter((p) => p.userId !== userId)
        .map((p) => p.userId),
    };
  }

  async relayCallSignal(
    userId: string,
    callId: string,
    signal: Record<string, unknown>,
  ) {
    const { recipientIds, service } = await this.authorizeCallSignal(
      userId,
      callId,
    );
    this.realtime.emitToUsers(recipientIds, "chat:call:signal", {
      callId,
      fromUserId: userId,
      service,
      signal,
    });
  }

  async blockUser(userId: string, blockedId: string) {
    if (userId === blockedId) {
      throw AppError.validation({ userId: ["You cannot block yourself"] });
    }
    const profiles = await this.users.byIds([blockedId]);
    if (profiles.length !== 1) throw AppError.notFound("User");
    await this.chat.createBlock(userId, blockedId);
    return { blocked: true, userId: blockedId };
  }

  async unblockUser(userId: string, blockedId: string) {
    if (userId === blockedId) {
      throw AppError.validation({ userId: ["You cannot unblock yourself"] });
    }
    await this.chat.deleteBlock(userId, blockedId);
    return { blocked: false, userId: blockedId };
  }

  async listBlockedUsers(userId: string) {
    const userIds = await this.chat.listBlockedIds(userId);
    return { userIds };
  }

  async reportUser(
    userId: string,
    input: {
      userId?: string | undefined;
      reason: string;
      conversationId?: string | undefined;
      messageId?: string | undefined;
      category?: ReportCategory | undefined;
      details?: string | undefined;
    },
  ) {
    if (!input.userId && !input.conversationId) {
      throw AppError.validation({
        conversationId: ["Report a user, a conversation, or both"],
      });
    }
    if (input.userId) {
      if (userId === input.userId) {
        throw AppError.validation({ userId: ["You cannot report yourself"] });
      }
      const profiles = await this.users.byIds([input.userId]);
      if (profiles.length !== 1) throw AppError.notFound("User");
    }
    if (input.conversationId) {
      await this.requireConversation(userId, input.conversationId);
    }
    const report = await this.chat.createReport({
      reporterId: userId,
      reportedUserId: input.userId ?? null,
      conversationId: input.conversationId ?? null,
      messageId: input.messageId ?? null,
      category: input.category ?? null,
      reason: input.reason,
      details: input.details ?? null,
    });
    return { id: report.id, reported: true };
  }

  async updateConnection(
    userId: string,
    conversationId: string,
    status: "ACCEPTED" | "REJECTED" | "CANCELLED",
  ) {
    const conversation = await this.requireConversation(userId, conversationId);
    if (conversation.service !== "FINDLOVE") {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "Connection requests exist only on FindLove conversations",
      );
    }
    const updated = await this.chat.updateConnectionStatus({
      conversationId,
      actorId: userId,
      status,
    });
    if (!updated) throw AppError.notFound("Connection request");
    return this.presentConversation(
      (await this.chat.findConversationById(conversationId))!,
    );
  }

  private async getOrCreateDirect(
    service: MessagingService,
    firstUserId: string,
    secondUserId: string,
  ) {
    const key = directPairKey(service, firstUserId, secondUserId);
    const existing = await this.chat.findDirectByPairKey(key);
    if (existing) return this.presentConversation(existing);
    try {
      const created = await this.chat.createConversation({
        type: "DIRECT",
        service,
        contextId: null,
        title: null,
        directPairKey: key,
        participantUserIds: [firstUserId, secondUserId],
      });
      return this.presentConversation(created);
    } catch (error) {
      const raced = await this.chat.findDirectByPairKey(key);
      if (raced) return this.presentConversation(raced);
      throw error;
    }
  }

  private async presentConversation(
    conversation: NonNullable<
      Awaited<ReturnType<ChatRepository["findConversationById"]>>
    >,
  ) {
    const profiles = await this.users.byIds(
      conversation.participants.map((p) => p.userId),
    );
    return this.withPresence(
      toConversationResponse(
        conversation,
        new Map(
          profiles.map((profile) => [profile.id, toChatPublicProfile(profile)]),
        ),
        0,
        (key) => this.storage.getPublicUrl(key),
      ),
    );
  }

  private withPresence<
    T extends { participants: { userId: string; lastReadAt?: string | null }[] },
  >(conversation: T) {
    return {
      ...conversation,
      participants: conversation.participants.map((participant) => ({
        ...participant,
        isOnline: this.realtime.isOnline(participant.userId),
        lastSeenAt:
          this.realtime.lastSeenAt(participant.userId) ??
          participant.lastReadAt ??
          null,
      })),
    };
  }

  private async requireConversation(userId: string, conversationId: string) {
    const conversation = await this.chat.findConversationById(conversationId);
    if (!conversation) throw AppError.notFound("Conversation");
    if (
      !conversation.participants.some(
        (participant) =>
          participant.userId === userId && participant.status === "ACTIVE",
      )
    ) {
      throw AppError.forbidden();
    }
    return conversation;
  }

  /** Like requireConversation, but for group-management actions that require OWNER/ADMIN. */
  private requireGroupAdmin(conversation: ConversationRecord, userId: string) {
    const participant = conversation.participants.find(
      (p) => p.userId === userId && p.status === "ACTIVE",
    );
    if (
      !participant ||
      (participant.role !== "OWNER" && participant.role !== "ADMIN")
    ) {
      throw new PolicyViolationError("NOT_GROUP_ADMIN");
    }
    return participant;
  }

  private assertParticipantTransition(
    from: ParticipantStatus,
    to: ParticipantStatus,
  ) {
    if (!canTransitionParticipantStatus(from, to)) {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        `Cannot move a member from ${from} to ${to}`,
      );
    }
  }

  private publishMessage(
    conversation: ConversationRecord,
    message: Parameters<typeof toMessageResponse>[0],
    profiles?: Map<string, ChatPublicProfile>,
  ) {
    this.realtime.emitToUsers(
      conversation.participants.map((p) => p.userId),
      "chat:message:new",
      {
        ...toMessageResponse(message, profiles),
        service: conversation.service,
      },
    );
  }

  private async assertCanStart(input: {
    service: MessagingService;
    source: "CONVERSATION" | "INVITE";
    actorId: string;
    peerId: string | null;
    contextId: string | null;
    conversationType: ConversationType;
    conversationId: string | null;
  }) {
    const facts = await this.chat.loadMessagingFacts({
      service: input.service,
      actorId: input.actorId,
      peerId: input.peerId,
      contextId: input.contextId,
      conversationId: input.conversationId,
      now: this.clock.now(),
    });
    assertPolicyAllowed(
      await messagingPolicies[input.service].canStart({
        service: input.service,
        source: input.source,
        actorId: input.actorId,
        peerId: input.peerId ?? input.actorId,
        contextId: input.contextId,
        conversationType: input.conversationType,
        now: this.clock.now(),
        blocked: facts.blocked,
        actor: facts.actor,
        peer: facts.peer,
        connection: facts.connection,
        event: facts.event,
      }),
    );
    return facts;
  }

  async relayActivity(
    userId: string,
    conversationId: string,
    activity: "typing" | "recording" | "recording_video" | "idle",
  ): Promise<void> {
    const conversation = await this.requireConversation(userId, conversationId);
    const recipients = conversation.participants
      .filter((p) => p.userId !== userId && p.status === "ACTIVE")
      .map((p) => p.userId);
    if (!recipients.length) return;
    const [profile] = await this.users.byIds([userId]);
    const userName = profile?.displayName || profile?.firstName || undefined;
    this.realtime.emitToUsers(recipients, "chat:activity", {
      conversationId,
      userId,
      ...(userName ? { userName } : {}),
      activity,
      service: conversation.service,
      at: this.clock.now().toISOString(),
    });
  }

  private async assertCanSend(
    userId: string,
    conversation: ConversationRecord,
  ) {
    const isDirect = conversation.type === "DIRECT";
    const peerId = isDirect
      ? (conversation.participants.find((item) => item.userId !== userId)
          ?.userId ?? userId)
      : userId;
    const facts = await this.chat.loadMessagingFacts({
      service: conversation.service,
      actorId: userId,
      peerId,
      contextId: conversation.contextId,
      conversationId: conversation.id,
      now: this.clock.now(),
    });
    assertPolicyAllowed(
      await messagingPolicies[conversation.service].canSend({
        service: conversation.service,
        actorId: userId,
        peerId,
        contextId: conversation.contextId,
        now: this.clock.now(),
        blocked: isDirect ? facts.blocked : false,
        actor: facts.actor,
        connection: facts.connection,
        event: facts.event,
      }),
    );
    return facts;
  }
}

function splitName(name: string | null): {
  firstName: string | null;
  lastName: string | null;
} {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: null, lastName: null };
  return {
    firstName: parts[0] ?? null,
    lastName: parts.slice(1).join(" ") || null,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2002"
  );
}

function toChatPublicProfile(profile: PublicUserProfile): ChatPublicProfile {
  const { phone: _phone, ...publicProfile } = profile;
  return publicProfile;
}

function generateGroupInviteCode(): string {
  return randomBytes(5).toString("hex").toUpperCase();
}
