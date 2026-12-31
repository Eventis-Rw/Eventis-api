import { Injectable } from "@nestjs/common";
import type {
  Call as PrismaCall,
  ChatInvitation as PrismaInvitation,
  ChatList as PrismaList,
  ChatListEntry as PrismaListEntry,
  ConnectionRequest as PrismaConnection,
  Conversation as PrismaConversation,
  ConversationParticipant as PrismaParticipant,
  MessageAttachment as PrismaAttachment,
  MessageReceipt as PrismaReceipt,
  Poll as PrismaPoll,
  PollOption as PrismaPollOption,
  PollVote as PrismaPollVote,
  Prisma,
} from "@prisma/client";

import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import { adult } from "../../findlove/domain/admin-membership.js";
import type {
  AttachmentRecord,
  CallRecord,
  CallStatus,
  CallType,
  ConnectionRequestRecord,
  ConversationListItem,
  ConversationRecord,
  ConversationStatus,
  ConversationType,
  InvitationRecord,
  ListEntryRecord,
  ListEntryStatus,
  ListRecord,
  MessageRecord,
  StoryReplySnapshot,
  MessageType,
  ParticipantRecord,
  ParticipantRole,
  ParticipantStatus,
  PollOptionRecord,
  ReportCategory,
  PollRecord,
  PollVoteRecord,
  ReceiptRecord,
  ReceiptStatus,
} from "../domain/chat.js";
import {
  CONTACT_SYNC_MAX,
  GROUP_MEMBER_LIMIT,
  PolicyViolationError,
} from "../domain/chat.js";
import type {
  ConnectionFacts,
  EventFacts,
  MessagingService,
  PolicyActor,
} from "../domain/messaging-policy.js";

const conversationInclude = {
  participants: true,
  connectionRequest: true,
} as const;

const messageInclude = {
  reactions: {
    select: { userId: true, emoji: true },
    orderBy: { userId: "asc" },
  },
  attachments: true,
  receipts: {
    include: {
      participant: {
        select: { userId: true },
      },
    },
  },
  poll: {
    include: {
      options: { include: { votes: true }, orderBy: { position: "asc" } },
    },
  },
  list: {
    include: {
      entries: { orderBy: { createdAt: "asc" } },
    },
  },
} satisfies Prisma.MessageInclude;

type MessageRow = Prisma.MessageGetPayload<{ include: typeof messageInclude }>;

@Injectable()
export class ChatRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findGroupCallUser(userId: string) {
    return this.prisma.user.findFirst({
      where: { id: userId, status: "ACTIVE", deletedAt: null },
      select: { displayName: true, username: true },
    });
  }

  async findDirectEventisPeers(userId: string): Promise<string[]> {
    const peers = await this.prisma.conversationParticipant.findMany({
      where: {
        userId: { not: userId },
        hiddenAt: null,
        conversation: {
          type: "DIRECT",
          service: "EVENTIS",
          participants: { some: { userId } },
        },
        user: {
          blocksCreated: { none: { blockedId: userId } },
          blocksReceived: { none: { blockerId: userId } },
        },
      },
      select: { userId: true },
      distinct: ["userId"],
    });
    return peers.map((peer) => peer.userId);
  }

  async findConversationById(id: string): Promise<ConversationRecord | null> {
    const row = await this.prisma.conversation.findUnique({
      where: { id },
      include: conversationInclude,
    });
    return row ? toConversation(row) : null;
  }

  async findDirectByPairKey(
    directPairKey: string,
  ): Promise<ConversationRecord | null> {
    const row = await this.prisma.conversation.findUnique({
      where: { directPairKey },
      include: conversationInclude,
    });
    return row ? toConversation(row) : null;
  }

  async createConversation(input: {
    type: ConversationType;
    service: MessagingService;
    contextId: string | null;
    title: string | null;
    directPairKey: string | null;
    participantUserIds: string[];
    connection?: { requesterId: string; recipientId: string };
    group?: {
      description: string | null;
      category: string | null;
      isPublic: boolean;
      requiresApproval: boolean;
      avatarKey: string | null;
      createdBy: string;
      inviteCode: string;
    };
  }): Promise<ConversationRecord> {
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.conversation.create({
        data: {
          type: input.type,
          service: input.service,
          contextId: input.contextId,
          title: input.title,
          directPairKey: input.directPairKey,
          ...(input.group
            ? {
                description: input.group.description,
                category: input.group.category,
                isPublic: input.group.isPublic,
                requiresApproval: input.group.requiresApproval,
                avatarKey: input.group.avatarKey,
                createdBy: input.group.createdBy,
                inviteCode: input.group.inviteCode,
              }
            : {}),
          participants: {
            create: input.participantUserIds.map((userId) => ({
              userId,
              ...(input.group && userId === input.group.createdBy
                ? { role: "OWNER" as const }
                : {}),
            })),
          },
        },
        include: conversationInclude,
      });
      if (!input.connection) return created;
      const request = await tx.connectionRequest.create({
        data: {
          requesterId: input.connection.requesterId,
          recipientId: input.connection.recipientId,
          conversationId: created.id,
          status: "PENDING",
        },
      });
      return tx.conversation.update({
        where: { id: created.id },
        data: { contextId: request.id },
        include: conversationInclude,
      });
    });
    return toConversation(row);
  }

  async listConversationsForUser(input: {
    userId: string;
    service: MessagingService;
    archived: boolean;
    page: number;
    limit: number;
  }): Promise<{ items: ConversationListItem[]; total: number }> {
    const where: Prisma.ConversationWhereInput = {
      service: input.service,
      status: { not: "DELETED" },
      participants: {
        some: {
          userId: input.userId,
          isArchived: input.archived,
          hiddenAt: null,
          status: "ACTIVE",
        },
      },
    };
    const skip = (input.page - 1) * input.limit;
    const [rows, total] = await Promise.all([
      this.prisma.conversation.findMany({
        where,
        include: {
          ...conversationInclude,
          messages: {
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 1,
            include: messageInclude,
          },
        },
        orderBy: { updatedAt: "desc" },
        skip,
        take: input.limit,
      }),
      this.prisma.conversation.count({ where }),
    ]);

    if (!rows.length) return { items: [], total };
    const unreadCounts = await this.prisma.message.groupBy({
      by: ["conversationId"],
      where: {
        deletedAt: null,
        senderId: { not: input.userId },
        OR: rows.map((row) => {
          const lastReadAt = row.participants.find(
            (p) => p.userId === input.userId,
          )?.lastReadAt;
          return {
            conversationId: row.id,
            ...(lastReadAt ? { createdAt: { gt: lastReadAt } } : {}),
          };
        }),
      },
      _count: { _all: true },
    });
    const unreadByConversation = new Map(
      unreadCounts.map((row) => [row.conversationId, row._count._all]),
    );
    const items = rows.map((row) => ({
      ...toConversation(row),
      lastMessage: row.messages[0] ? toMessage(row.messages[0]) : null,
      unreadCount: unreadByConversation.get(row.id) ?? 0,
    }));
    return { items, total };
  }

  async updateParticipantSettings(input: {
    conversationId: string;
    userId: string;
    isArchived?: boolean;
    isMuted?: boolean;
    lastReadAt?: Date;
  }): Promise<ParticipantRecord> {
    const row = await this.prisma.conversationParticipant.update({
      where: {
        conversationId_userId: {
          conversationId: input.conversationId,
          userId: input.userId,
        },
      },
      data: {
        ...(input.isArchived !== undefined
          ? { isArchived: input.isArchived }
          : {}),
        ...(input.isMuted !== undefined ? { isMuted: input.isMuted } : {}),
        ...(input.lastReadAt !== undefined
          ? { lastReadAt: input.lastReadAt }
          : {}),
      },
    });
    return toParticipant(row);
  }

  // ---------- Groups ----------

  async searchPublicGroups(input: {
    query?: string | undefined;
    category?: string | undefined;
    service: MessagingService;
    viewerId: string;
    page: number;
    limit: number;
  }): Promise<{ items: ConversationRecord[]; total: number }> {
    const where: Prisma.ConversationWhereInput = {
      type: "GROUP",
      service: input.service,
      isPublic: true,
      status: "ACTIVE",
      ...(input.category
        ? { category: { equals: input.category, mode: "insensitive" } }
        : {}),
      ...(input.query
        ? {
            OR: [
              { title: { contains: input.query, mode: "insensitive" } },
              { description: { contains: input.query, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const skip = (input.page - 1) * input.limit;
    const [rows, total] = await Promise.all([
      this.prisma.conversation.findMany({
        where,
        include: conversationInclude,
        orderBy: [{ updatedAt: "desc" }],
        skip,
        take: input.limit,
      }),
      this.prisma.conversation.count({ where }),
    ]);
    return { items: rows.map(toConversation), total };
  }

  async findConversationByInviteCode(
    inviteCode: string,
  ): Promise<ConversationRecord | null> {
    const row = await this.prisma.conversation.findUnique({
      where: { inviteCode },
      include: conversationInclude,
    });
    return row ? toConversation(row) : null;
  }

  async countActiveMembers(conversationId: string): Promise<number> {
    return this.prisma.conversationParticipant.count({
      where: { conversationId, status: "ACTIVE" },
    });
  }

  async findParticipant(
    conversationId: string,
    userId: string,
  ): Promise<ParticipantRecord | null> {
    const row = await this.prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId } },
    });
    return row ? toParticipant(row) : null;
  }

  async listParticipants(conversationId: string): Promise<ParticipantRecord[]> {
    const rows = await this.prisma.conversationParticipant.findMany({
      where: { conversationId, status: { not: "REMOVED" } },
      orderBy: [{ role: "asc" }, { joinedAt: "asc" }],
    });
    return rows.map(toParticipant);
  }

  async listPendingRequests(
    conversationId: string,
  ): Promise<ParticipantRecord[]> {
    const rows = await this.prisma.conversationParticipant.findMany({
      where: { conversationId, status: "PENDING_APPROVAL" },
      orderBy: { joinedAt: "asc" },
    });
    return rows.map(toParticipant);
  }

  /** Adds (or reactivates/re-requests) a participant row; respects GROUP_MEMBER_LIMIT on brand-new rows. */
  async upsertParticipant(input: {
    conversationId: string;
    userId: string;
    role?: ParticipantRole;
    status: ParticipantStatus;
    approvedBy?: string | null;
  }): Promise<ParticipantRecord> {
    const existing = await this.prisma.conversationParticipant.findUnique({
      where: {
        conversationId_userId: {
          conversationId: input.conversationId,
          userId: input.userId,
        },
      },
    });
    if (!existing) {
      const activeCount = await this.countActiveMembers(input.conversationId);
      if (input.status === "ACTIVE" && activeCount >= GROUP_MEMBER_LIMIT) {
        throw new PolicyViolationError("GROUP_FULL");
      }
      const row = await this.prisma.conversationParticipant.create({
        data: {
          conversationId: input.conversationId,
          userId: input.userId,
          role: input.role ?? "MEMBER",
          status: input.status,
          approvedBy: input.approvedBy ?? null,
        },
      });
      return toParticipant(row);
    }
    if (input.status === "ACTIVE" && existing.status !== "ACTIVE") {
      const activeCount = await this.countActiveMembers(input.conversationId);
      if (activeCount >= GROUP_MEMBER_LIMIT) {
        throw new PolicyViolationError("GROUP_FULL");
      }
    }
    const row = await this.prisma.conversationParticipant.update({
      where: { id: existing.id },
      data: {
        status: input.status,
        ...(input.role ? { role: input.role } : {}),
        ...(input.approvedBy !== undefined
          ? { approvedBy: input.approvedBy }
          : {}),
      },
    });
    return toParticipant(row);
  }

  async setParticipantStatus(input: {
    conversationId: string;
    userId: string;
    status: ParticipantStatus;
    approvedBy?: string | null;
  }): Promise<ParticipantRecord> {
    const row = await this.prisma.conversationParticipant.update({
      where: {
        conversationId_userId: {
          conversationId: input.conversationId,
          userId: input.userId,
        },
      },
      data: {
        status: input.status,
        ...(input.approvedBy !== undefined
          ? { approvedBy: input.approvedBy }
          : {}),
      },
    });
    return toParticipant(row);
  }

  async setParticipantRole(
    conversationId: string,
    userId: string,
    role: ParticipantRole,
  ): Promise<ParticipantRecord> {
    const row = await this.prisma.conversationParticipant.update({
      where: { conversationId_userId: { conversationId, userId } },
      data: { role },
    });
    return toParticipant(row);
  }

  /** Atomically swaps OWNER between two participants. */
  async transferOwnership(
    conversationId: string,
    fromUserId: string,
    toUserId: string,
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.conversationParticipant.update({
        where: {
          conversationId_userId: { conversationId, userId: fromUserId },
        },
        data: { role: "ADMIN" },
      }),
      this.prisma.conversationParticipant.update({
        where: { conversationId_userId: { conversationId, userId: toUserId } },
        data: { role: "OWNER" },
      }),
    ]);
  }

  async updateGroupSettings(input: {
    conversationId: string;
    title?: string | null;
    description?: string | null;
    category?: string | null;
    isPublic?: boolean;
    requiresApproval?: boolean;
    avatarKey?: string | null;
  }): Promise<ConversationRecord> {
    const row = await this.prisma.conversation.update({
      where: { id: input.conversationId },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined
          ? { description: input.description }
          : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
        ...(input.requiresApproval !== undefined
          ? { requiresApproval: input.requiresApproval }
          : {}),
        ...(input.avatarKey !== undefined
          ? { avatarKey: input.avatarKey }
          : {}),
      },
      include: conversationInclude,
    });
    return toConversation(row);
  }

  async setConversationStatus(
    conversationId: string,
    status: ConversationStatus,
  ): Promise<ConversationRecord> {
    const row = await this.prisma.conversation.update({
      where: { id: conversationId },
      data: { status },
      include: conversationInclude,
    });
    return toConversation(row);
  }

  // ---------- Admin (Chat Management dashboard) ----------

  async adminChatOverview(service: MessagingService) {
    const [
      totalConversations,
      totalDirect,
      totalGroup,
      activeGroups,
      publicGroups,
      privateGroups,
      suspendedGroups,
      registeredGroupMembers,
      totalMessages,
      reportedConversations,
    ] = await Promise.all([
      this.prisma.conversation.count({
        where: { service, status: { not: "DELETED" } },
      }),
      this.prisma.conversation.count({
        where: { service, type: "DIRECT", status: { not: "DELETED" } },
      }),
      this.prisma.conversation.count({
        where: { service, type: "GROUP", status: { not: "DELETED" } },
      }),
      this.prisma.conversation.count({
        where: { service, type: "GROUP", status: "ACTIVE" },
      }),
      this.prisma.conversation.count({
        where: {
          service,
          type: "GROUP",
          isPublic: true,
          status: { not: "DELETED" },
        },
      }),
      this.prisma.conversation.count({
        where: {
          service,
          type: "GROUP",
          isPublic: false,
          status: { not: "DELETED" },
        },
      }),
      this.prisma.conversation.count({
        where: { service, type: "GROUP", status: "SUSPENDED" },
      }),
      this.prisma.conversationParticipant.count({
        where: { status: "ACTIVE", conversation: { service, type: "GROUP" } },
      }),
      this.prisma.message.count({
        where: { deletedAt: null, conversation: { service } },
      }),
      this.prisma.userReport
        .findMany({
          where: { conversationId: { not: null }, conversation: { service } },
          select: { conversationId: true },
          distinct: ["conversationId"],
        })
        .then((rows) => rows.length),
    ]);
    return {
      totalConversations,
      totalDirect,
      totalGroup,
      activeGroups,
      publicGroups,
      privateGroups,
      suspendedGroups,
      registeredGroupMembers,
      totalMessages,
      reportedConversations,
    };
  }

  async adminListConversations(input: {
    type?: ConversationType | undefined;
    status?: ConversationStatus | undefined;
    query?: string | undefined;
    service: MessagingService;
    page: number;
    limit: number;
  }): Promise<{ items: ConversationRecord[]; total: number }> {
    const isUuid = input.query
      ? /^[0-9a-f-]{32,36}$/i.test(input.query)
      : false;
    const where: Prisma.ConversationWhereInput = {
      service: input.service,
      ...(input.type ? { type: input.type } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.query
        ? isUuid
          ? { id: input.query }
          : {
              OR: [
                { title: { contains: input.query, mode: "insensitive" } },
                { description: { contains: input.query, mode: "insensitive" } },
                {
                  participants: {
                    some: {
                      user: {
                        OR: [
                          {
                            displayName: {
                              contains: input.query,
                              mode: "insensitive",
                            },
                          },
                          {
                            username: {
                              contains: input.query,
                              mode: "insensitive",
                            },
                          },
                          {
                            phone: {
                              contains: input.query,
                              mode: "insensitive",
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              ],
            }
        : {}),
    };
    const skip = (input.page - 1) * input.limit;
    const [rows, total] = await Promise.all([
      this.prisma.conversation.findMany({
        where,
        include: conversationInclude,
        orderBy: { updatedAt: "desc" },
        skip,
        take: input.limit,
      }),
      this.prisma.conversation.count({ where }),
    ]);
    return { items: rows.map(toConversation), total };
  }

  async findLatestMessage(
    conversationId: string,
  ): Promise<{ id: string; createdAt: Date } | null> {
    const row = await this.prisma.message.findFirst({
      where: { conversationId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, createdAt: true },
    });
    return row;
  }

  async clearConversation(input: {
    conversationId: string;
    userId: string;
    hiddenAt: Date;
    clearedBeforeMessageId: string | null;
  }): Promise<void> {
    await this.prisma.conversationParticipant.update({
      where: {
        conversationId_userId: {
          conversationId: input.conversationId,
          userId: input.userId,
        },
      },
      data: {
        hiddenAt: input.hiddenAt,
        clearedBeforeMessageId: input.clearedBeforeMessageId,
      },
    });
  }

  async unhideConversation(input: {
    conversationId: string;
    userId: string;
  }): Promise<void> {
    await this.prisma.conversationParticipant.update({
      where: {
        conversationId_userId: {
          conversationId: input.conversationId,
          userId: input.userId,
        },
      },
      data: { hiddenAt: null },
    });
  }

  async upsertContactAliases(
    ownerId: string,
    contacts: Array<{
      phone: string;
      contactUserId: string | null;
      firstName: string;
      lastName: string | null;
    }>,
  ): Promise<void> {
    if (!contacts.length) return;
    await this.prisma.$transaction(
      contacts.map((contact) =>
        this.prisma.contactAlias.upsert({
          where: {
            ownerId_phone: { ownerId, phone: contact.phone },
          },
          create: {
            ownerId,
            phone: contact.phone,
            contactUserId: contact.contactUserId,
            firstName: contact.firstName,
            lastName: contact.lastName,
          },
          update: {
            contactUserId: contact.contactUserId,
            firstName: contact.firstName,
            lastName: contact.lastName,
          },
        }),
      ),
    );
  }

  /**
   * Called once a phone number becomes a real registered user: points every
   * owner's existing ContactAlias row for that phone at the new account and
   * queues one deduped "X joined Eventis" notification per owner (dedupeKey
   * is unique per (ownerId, newUserId), so re-processing is a no-op). Returns
   * the ownerIds so the caller can also push a live "contact:joined" event.
   */
  async notifyAliasOwnersOfNewUser(input: {
    phone: string;
    newUserId: string;
    title: string;
    body: string;
    data: Prisma.InputJsonValue;
  }): Promise<string[]> {
    return this.prisma.$transaction(async (tx) => {
      const aliases = await tx.contactAlias.findMany({
        where: { phone: input.phone, ownerId: { not: input.newUserId } },
        select: { ownerId: true },
      });
      if (!aliases.length) return [];
      await tx.contactAlias.updateMany({
        where: { phone: input.phone },
        data: { contactUserId: input.newUserId },
      });
      await tx.notification.createMany({
        data: aliases.map((alias) => ({
          userId: alias.ownerId,
          category: "ACTIVITY" as const,
          type: "CONTACT_JOINED",
          title: input.title,
          body: input.body,
          data: input.data,
          dedupeKey: `contact-joined:${input.newUserId}`,
        })),
        skipDuplicates: true,
      });
      return aliases.map((alias) => alias.ownerId);
    });
  }

  /**
   * Persists an in-app "missed call" Notification for the person who missed
   * it, deduped per call so a retried/duplicate transition never double-queues
   * a push (the `notification_push` trigger fans this out to their devices).
   */
  async createMissedCallNotification(input: {
    userId: string;
    callId: string;
    conversationId: string;
    title: string;
    body: string;
    data: Prisma.InputJsonValue;
  }): Promise<void> {
    await this.prisma.notification.createMany({
      data: [
        {
          userId: input.userId,
          category: "ACTIVITY" as const,
          type: "CALL_MISSED",
          title: input.title,
          body: input.body,
          data: input.data,
          dedupeKey: `missed-call:${input.callId}`,
        },
      ],
      skipDuplicates: true,
    });
  }

  async listContactAliases(ownerId: string) {
    return this.prisma.contactAlias.findMany({
      where: { ownerId },
      orderBy: [{ firstName: "asc" }, { phone: "asc" }],
      take: CONTACT_SYNC_MAX,
    });
  }

  async updateContactAlias(
    ownerId: string,
    currentPhone: string,
    input: {
      phone: string;
      contactUserId: string | null;
      firstName: string;
      lastName: string | null;
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      if (input.phone !== currentPhone) {
        await tx.contactAlias.delete({
          where: { ownerId_phone: { ownerId, phone: currentPhone } },
        });
      }
      return tx.contactAlias.upsert({
        where: { ownerId_phone: { ownerId, phone: input.phone } },
        create: {
          ownerId,
          phone: input.phone,
          contactUserId: input.contactUserId,
          firstName: input.firstName,
          lastName: input.lastName,
        },
        update: {
          contactUserId: input.contactUserId,
          firstName: input.firstName,
          lastName: input.lastName,
        },
      });
    });
  }

  async findMessageById(id: string): Promise<MessageRecord | null> {
    const row = await this.prisma.message.findUnique({
      where: { id },
      include: messageInclude,
    });
    return row ? toMessage(row) : null;
  }

  async findMessageByClientId(
    senderId: string,
    clientMessageId: string,
  ): Promise<MessageRecord | null> {
    const row = await this.prisma.message.findUnique({
      where: {
        senderId_clientMessageId: { senderId, clientMessageId },
      },
      include: messageInclude,
    });
    return row ? toMessage(row) : null;
  }

  async findStoryReplyTarget(storyId: string) {
    return this.prisma.status.findUnique({
      where: { id: storyId },
      select: {
        id: true,
        userId: true,
        mediaUrl: true,
        mediaType: true,
        organisation: { select: { name: true } },
        user: {
          select: { displayName: true, firstName: true, lastName: true },
        },
      },
    });
  }

  async createMessage(input: {
    conversationId: string;
    senderId: string;
    type: MessageType;
    content: string | null;
    storyReply?: StoryReplySnapshot;
    replyToId: string | null;
    clientMessageId: string | null;
    forwardedFromId?: string | null;
    recipientParticipantIds: string[];
    now: Date;
    pendingSenderLimit?: number;
  }): Promise<MessageRecord> {
    const row = await this.prisma.$transaction(async (tx) => {
      if (input.pendingSenderLimit !== undefined) {
        await tx.$queryRaw`
          SELECT id FROM connection_requests
          WHERE conversation_id = ${input.conversationId}::uuid
          FOR UPDATE`;
        const sent = await tx.message.count({
          where: {
            conversationId: input.conversationId,
            senderId: input.senderId,
          },
        });
        if (sent >= input.pendingSenderLimit) {
          throw new PolicyViolationError("PENDING_LIMIT_REACHED");
        }
      }
      const created = await tx.message.create({
        data: {
          conversationId: input.conversationId,
          senderId: input.senderId,
          type: input.type,
          content: input.content,
          ...(input.storyReply ? { storyReply: { ...input.storyReply } } : {}),
          replyToId: input.replyToId,
          clientMessageId: input.clientMessageId,
          forwardedFromId: input.forwardedFromId ?? null,
          createdAt: input.now,
          updatedAt: input.now,
          receipts: {
            create: input.recipientParticipantIds.map((participantId) => ({
              participantId,
              status: "SENT",
            })),
          },
        },
        include: messageInclude,
      });
      await tx.conversation.update({
        where: { id: input.conversationId },
        data: { updatedAt: input.now },
      });
      return created;
    });
    return toMessage(row);
  }

  async createPollMessage(input: {
    conversationId: string;
    senderId: string;
    question: string;
    options: string[];
    recipientParticipantIds: string[];
    now: Date;
  }): Promise<MessageRecord> {
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: {
          conversationId: input.conversationId,
          senderId: input.senderId,
          type: "POLL",
          content: null,
          createdAt: input.now,
          updatedAt: input.now,
          receipts: {
            create: input.recipientParticipantIds.map((participantId) => ({
              participantId,
              status: "SENT",
            })),
          },
          poll: {
            create: {
              question: input.question,
              createdAt: input.now,
              options: {
                create: input.options.map((text, position) => ({
                  text,
                  position,
                })),
              },
            },
          },
        },
        include: messageInclude,
      });
      await tx.conversation.update({
        where: { id: input.conversationId },
        data: { updatedAt: input.now },
      });
      return created;
    });
    return toMessage(row);
  }

  async findPollOwningMessage(pollId: string): Promise<MessageRecord | null> {
    const row = await this.prisma.message.findFirst({
      where: { poll: { id: pollId } },
      include: messageInclude,
    });
    return row ? toMessage(row) : null;
  }

  /** Single-choice: casting a vote replaces any earlier vote by the same user on this poll. */
  async castPollVote(input: {
    pollId: string;
    pollOptionId: string;
    userId: string;
    now: Date;
  }): Promise<MessageRecord | null> {
    await this.prisma.$transaction([
      this.prisma.pollVote.deleteMany({
        where: { pollId: input.pollId, userId: input.userId },
      }),
      this.prisma.pollVote.create({
        data: {
          pollId: input.pollId,
          pollOptionId: input.pollOptionId,
          userId: input.userId,
          createdAt: input.now,
        },
      }),
    ]);
    return this.findPollOwningMessage(input.pollId);
  }

  async retractPollVote(input: {
    pollId: string;
    userId: string;
  }): Promise<MessageRecord | null> {
    await this.prisma.pollVote.deleteMany({
      where: { pollId: input.pollId, userId: input.userId },
    });
    return this.findPollOwningMessage(input.pollId);
  }

  async createListMessage(input: {
    conversationId: string;
    senderId: string;
    title: string;
    currency: string;
    targetAmount: number | null;
    recipientParticipantIds: string[];
    now: Date;
    selfEntry?: {
      userId: string;
      displayName: string;
      amount: number | null;
      status: ListEntryStatus;
    };
  }): Promise<MessageRecord> {
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: {
          conversationId: input.conversationId,
          senderId: input.senderId,
          type: "LIST",
          content: null,
          createdAt: input.now,
          updatedAt: input.now,
          receipts: {
            create: input.recipientParticipantIds.map((participantId) => ({
              participantId,
              status: "SENT",
            })),
          },
          list: {
            create: {
              conversationId: input.conversationId,
              createdById: input.senderId,
              title: input.title,
              currency: input.currency,
              targetAmount: input.targetAmount,
              createdAt: input.now,
              updatedAt: input.now,
              ...(input.selfEntry
                ? {
                    entries: {
                      create: [
                        {
                          userId: input.selfEntry.userId,
                          displayName: input.selfEntry.displayName,
                          amount: input.selfEntry.amount,
                          status: input.selfEntry.status,
                          createdAt: input.now,
                          updatedAt: input.now,
                        },
                      ],
                    },
                  }
                : {}),
            },
          },
        },
        include: messageInclude,
      });
      await tx.conversation.update({
        where: { id: input.conversationId },
        data: { updatedAt: input.now },
      });
      return created;
    });
    return toMessage(row);
  }

  async findListOwningMessage(listId: string): Promise<MessageRecord | null> {
    const row = await this.prisma.message.findFirst({
      where: { list: { id: listId } },
      include: messageInclude,
    });
    return row ? toMessage(row) : null;
  }

  /** Adds the caller to the list, or updates their own entry when they are already on it. */
  async upsertOwnListEntry(input: {
    listId: string;
    userId: string;
    displayName: string;
    amount: number | null;
    status: ListEntryStatus;
    note: string | null;
    now: Date;
  }): Promise<MessageRecord | null> {
    await this.prisma.chatListEntry.upsert({
      where: {
        listId_userId: { listId: input.listId, userId: input.userId },
      },
      create: {
        listId: input.listId,
        userId: input.userId,
        displayName: input.displayName,
        amount: input.amount,
        status: input.status,
        note: input.note,
        createdAt: input.now,
        updatedAt: input.now,
      },
      update: {
        displayName: input.displayName,
        amount: input.amount,
        status: input.status,
        note: input.note,
        updatedAt: input.now,
      },
    });
    await this.prisma.chatList.update({
      where: { id: input.listId },
      data: { updatedAt: input.now },
    });
    return this.findListOwningMessage(input.listId);
  }

  async updateListEntry(input: {
    entryId: string;
    amount?: number | null;
    status?: ListEntryStatus;
    note?: string | null;
    now: Date;
  }): Promise<MessageRecord | null> {
    const entry = await this.prisma.chatListEntry.update({
      where: { id: input.entryId },
      data: {
        ...(input.amount !== undefined ? { amount: input.amount } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        updatedAt: input.now,
      },
    });
    await this.prisma.chatList.update({
      where: { id: entry.listId },
      data: { updatedAt: input.now },
    });
    return this.findListOwningMessage(entry.listId);
  }

  async deleteListEntry(
    entryId: string,
    now: Date,
  ): Promise<MessageRecord | null> {
    const entry = await this.prisma.chatListEntry.delete({
      where: { id: entryId },
    });
    await this.prisma.chatList.update({
      where: { id: entry.listId },
      data: { updatedAt: now },
    });
    return this.findListOwningMessage(entry.listId);
  }

  async listMessages(input: {
    conversationId: string;
    limit: number;
    beforeId?: string;
    after?: Date;
  }): Promise<MessageRecord[]> {
    let before: { createdAt: Date; id: string } | undefined;
    if (input.beforeId) {
      const cursor = await this.prisma.message.findUnique({
        where: { id: input.beforeId },
        select: { createdAt: true, id: true, conversationId: true },
      });
      if (cursor && cursor.conversationId === input.conversationId) {
        before = { createdAt: cursor.createdAt, id: cursor.id };
      }
    }
    const rows = await this.prisma.message.findMany({
      where: {
        conversationId: input.conversationId,
        ...(input.after ? { createdAt: { gt: input.after } } : {}),
        ...(before
          ? {
              OR: [
                { createdAt: { lt: before.createdAt } },
                { createdAt: before.createdAt, id: { lt: before.id } },
              ],
            }
          : {}),
      },
      include: messageInclude,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit,
    });
    return rows.map(toMessage).reverse();
  }

  async setMessageReaction(
    messageId: string,
    userId: string,
    emoji: string | null,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Serialize reactions with message deletion and other reaction changes.
      const rows = await tx.$queryRaw<Array<{ deletedAt: Date | null }>>`
        SELECT deleted_at AS "deletedAt" FROM messages WHERE id = ${messageId}::uuid FOR UPDATE
      `;
      if (!rows[0] || rows[0].deletedAt) return null;
      if (emoji === null) {
        await tx.messageReaction.deleteMany({ where: { messageId, userId } });
      } else {
        await tx.messageReaction.upsert({
          where: { messageId_userId: { messageId, userId } },
          create: { messageId, userId, emoji },
          update: { emoji },
        });
      }
      return tx.messageReaction.findMany({
        where: { messageId },
        select: { userId: true, emoji: true },
        orderBy: { userId: "asc" },
      });
    });
  }

  async updateMessage(input: {
    id: string;
    content?: string | null;
    editedAt?: Date | null;
    deletedAt?: Date | null;
  }): Promise<MessageRecord> {
    const row = await this.prisma.message.update({
      where: { id: input.id },
      data: {
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(input.editedAt !== undefined ? { editedAt: input.editedAt } : {}),
        ...(input.deletedAt !== undefined
          ? { deletedAt: input.deletedAt }
          : {}),
      },
      include: messageInclude,
    });
    return toMessage(row);
  }

  async addAttachment(input: {
    messageId: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    storageKey: string;
    durationMs?: number | null;
    width?: number | null;
    height?: number | null;
  }): Promise<AttachmentRecord> {
    const row = await this.prisma.messageAttachment.create({
      data: {
        messageId: input.messageId,
        fileName: input.fileName,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        storageKey: input.storageKey,
        durationMs: input.durationMs ?? null,
        width: input.width ?? null,
        height: input.height ?? null,
      },
    });
    return toAttachment(row);
  }

  async updateAttachmentMetadata(input: {
    id: string;
    durationMs?: number | null;
    width?: number | null;
    height?: number | null;
  }): Promise<AttachmentRecord | null> {
    const existing = await this.prisma.messageAttachment.findUnique({
      where: { id: input.id },
    });
    if (!existing) return null;
    const row = await this.prisma.messageAttachment.update({
      where: { id: input.id },
      data: {
        ...(input.durationMs !== undefined
          ? { durationMs: input.durationMs }
          : {}),
        ...(input.width !== undefined ? { width: input.width } : {}),
        ...(input.height !== undefined ? { height: input.height } : {}),
      },
    });
    return toAttachment(row);
  }

  async findAttachmentById(
    id: string,
  ): Promise<
    (AttachmentRecord & { conversationId: string; senderId: string }) | null
  > {
    const row = await this.prisma.messageAttachment.findUnique({
      where: { id },
      include: {
        message: { select: { conversationId: true, senderId: true } },
      },
    });
    if (!row) return null;
    return {
      ...toAttachment(row),
      conversationId: row.message.conversationId,
      senderId: row.message.senderId,
    };
  }

  async markReceipts(input: {
    participantId: string;
    conversationId: string;
    status: ReceiptStatus;
    at: Date;
    messageId?: string;
  }): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const where: Prisma.MessageReceiptWhereInput = {
        participantId: input.participantId,
        ...(input.messageId
          ? { messageId: input.messageId }
          : { message: { conversationId: input.conversationId } }),
        ...(input.status === "DELIVERED"
          ? { status: "SENT" }
          : { status: { in: ["SENT", "DELIVERED"] } }),
      };
      if (input.status === "READ") {
        // Fill deliveredAt only on receipts that don't have one yet so original delivery time is preserved.
        await tx.messageReceipt.updateMany({
          where: { ...where, deliveredAt: null },
          data: { deliveredAt: input.at },
        });
      }
      const updated = await tx.messageReceipt.updateMany({
        where,
        data:
          input.status === "READ"
            ? { status: "READ", readAt: input.at }
            : { status: "DELIVERED", deliveredAt: input.at },
      });
      if (input.status === "READ") {
        await tx.conversationParticipant.update({
          where: { id: input.participantId },
          data: { lastReadAt: input.at },
        });
      }
      return updated.count;
    });
  }

  async hardDeleteMessage(id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.messageReceipt.deleteMany({ where: { messageId: id } });
      await tx.message.delete({ where: { id } }).catch(() => {});
    });
  }

  async findPendingInvitation(
    inviterId: string,
    phoneNumber: string,
    now: Date,
  ): Promise<InvitationRecord | null> {
    const row = await this.prisma.chatInvitation.findFirst({
      where: {
        inviterId,
        phoneNumber,
        status: "PENDING",
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: "desc" },
    });
    return row ? toInvitation(row) : null;
  }

  async findInvitationByTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<InvitationRecord | null> {
    const row = await this.prisma.chatInvitation.findFirst({
      where: {
        tokenHash,
        status: "PENDING",
        expiresAt: { gt: now },
      },
    });
    return row ? toInvitation(row) : null;
  }

  async acceptInvitation(id: string, now: Date): Promise<boolean> {
    const result = await this.prisma.chatInvitation.updateMany({
      where: { id, status: "PENDING", expiresAt: { gt: now } },
      data: { status: "ACCEPTED" },
    });
    return result.count === 1;
  }

  async createInvitation(input: {
    inviterId: string;
    phoneNumber: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<InvitationRecord> {
    const row = await this.prisma.chatInvitation.create({ data: input });
    return toInvitation(row);
  }

  async listInvitations(inviterId: string): Promise<InvitationRecord[]> {
    const rows = await this.prisma.chatInvitation.findMany({
      where: { inviterId },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    return rows.map(toInvitation);
  }

  async expireInvitations(now: Date): Promise<void> {
    await this.prisma.chatInvitation.updateMany({
      where: { status: "PENDING", expiresAt: { lte: now } },
      data: { status: "EXPIRED" },
    });
  }

  async createCall(input: {
    conversationId: string;
    callerId: string;
    type: CallType;
    status: CallStatus;
  }): Promise<CallRecord> {
    const row = await this.prisma.call.create({ data: input });
    return toCall(row);
  }

  async findCallById(id: string): Promise<CallRecord | null> {
    const row = await this.prisma.call.findUnique({ where: { id } });
    return row ? toCall(row) : null;
  }

  async updateCall(input: {
    id: string;
    expectedStatus: CallStatus;
    status: CallStatus;
    answeredAt?: Date | null;
    endedAt?: Date | null;
  }): Promise<CallRecord | null> {
    const result = await this.prisma.call.updateMany({
      where: { id: input.id, status: input.expectedStatus },
      data: {
        status: input.status,
        ...(input.answeredAt !== undefined
          ? { answeredAt: input.answeredAt }
          : {}),
        ...(input.endedAt !== undefined ? { endedAt: input.endedAt } : {}),
      },
    });
    if (result.count !== 1) return null;
    const row = await this.prisma.call.findUnique({ where: { id: input.id } });
    return row ? toCall(row) : null;
  }

  async listCallsForUser(input: {
    userId: string;
    service: MessagingService;
    page: number;
    limit: number;
  }): Promise<{ items: CallRecord[]; total: number }> {
    const where: Prisma.CallWhereInput = {
      conversation: {
        service: input.service,
        participants: { some: { userId: input.userId } },
      },
    };
    const skip = (input.page - 1) * input.limit;
    const [rows, total] = await Promise.all([
      this.prisma.call.findMany({
        where,
        orderBy: { startedAt: "desc" },
        skip,
        take: input.limit,
      }),
      this.prisma.call.count({ where }),
    ]);
    return { items: rows.map(toCall), total };
  }

  async loadMessagingFacts(input: {
    service: MessagingService;
    actorId: string;
    peerId: string | null;
    contextId: string | null;
    conversationId: string | null;
    now: Date;
  }): Promise<{
    blocked: boolean;
    actor: PolicyActor;
    peer: PolicyActor;
    connection: ConnectionFacts | null;
    event: EventFacts | null;
  }> {
    const userIds = [input.actorId, ...(input.peerId ? [input.peerId] : [])];
    const [users, actorSub, peerSub, block, connection, event] =
      await Promise.all([
        this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: {
            id: true,
            findLoveProfileType: true,
            status: true,
            deletedAt: true,
            ageVerifications:
              input.service === "FINDLOVE"
                ? {
                    take: 1,
                    orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
                    select: { status: true, dateOfBirth: true },
                  }
                : false,
            loveProfile: { select: { country: true } },
          },
        }),
        this.activeSubscription(input.actorId, input.service, input.now),
        input.peerId
          ? this.activeSubscription(input.peerId, input.service, input.now)
          : Promise.resolve(null),
        input.peerId
          ? this.areBlocked(input.actorId, input.peerId)
          : Promise.resolve(false),
        this.findConnectionFacts(input, input.now),
        input.service === "EVENTIS" && input.contextId
          ? this.findEventFacts(input.contextId, input.actorId, input.peerId)
          : Promise.resolve(null),
      ]);
    const byId = new Map(users.map((user) => [user.id, user]));
    const canInteract = (userId: string, subscription: typeof actorSub) => {
      if (input.service !== "FINDLOVE") return subscription !== null;
      const user = byId.get(userId);
      const verification = user?.ageVerifications[0];
      return (
        user?.status === "ACTIVE" &&
        !user.deletedAt &&
        verification?.status === "VERIFIED" &&
        !!verification.dateOfBirth &&
        adult(
          verification.dateOfBirth.toISOString().slice(0, 10),
          input.now.getTime(),
        ) &&
        (user.findLoveProfileType === "PUBLIC" || subscription !== null)
      );
    };
    const actorUser = byId.get(input.actorId);
    const peerUser = input.peerId ? byId.get(input.peerId) : undefined;
    return {
      blocked: block,
      actor: {
        profileType: actorSub?.accountType ?? "PUBLIC",
        country: actorUser?.loveProfile?.country ?? "",
        ...(actorSub?.permissionsSnapshot
          ? {
              connectionPermissions: (
                actorSub.permissionsSnapshot as unknown as {
                  public: { public: boolean; private: boolean };
                  private: { public: boolean; private: boolean };
                }
              )[actorSub.accountType === "PRIVATE" ? "private" : "public"],
            }
          : {}),
        hasEligibleSubscription: canInteract(input.actorId, actorSub),
        hasPublishingPayment: false,
      },
      peer: {
        profileType: peerSub?.accountType ?? "PUBLIC",
        country: peerUser?.loveProfile?.country ?? "",
        hasEligibleSubscription:
          !!input.peerId && canInteract(input.peerId, peerSub),
        hasPublishingPayment: false,
      },
      connection,
      event,
    };
  }

  async areBlocked(userA: string, userB: string): Promise<boolean> {
    const row = await this.prisma.userBlock.findFirst({
      where: {
        OR: [
          { blockerId: userA, blockedId: userB },
          { blockerId: userB, blockedId: userA },
        ],
      },
      select: { id: true },
    });
    return row !== null;
  }

  async createBlock(blockerId: string, blockedId: string): Promise<void> {
    await this.prisma.userBlock.upsert({
      where: {
        blockerId_blockedId: { blockerId, blockedId },
      },
      update: {},
      create: { blockerId, blockedId },
    });
  }

  async deleteBlock(blockerId: string, blockedId: string): Promise<void> {
    await this.prisma.userBlock.deleteMany({
      where: { blockerId, blockedId },
    });
  }

  async listBlockedIds(blockerId: string): Promise<string[]> {
    const rows = await this.prisma.userBlock.findMany({
      where: { blockerId },
      select: { blockedId: true },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    return rows.map((row) => row.blockedId);
  }

  async createReport(input: {
    reporterId: string;
    reportedUserId: string | null;
    conversationId: string | null;
    messageId: string | null;
    category: ReportCategory | null;
    reason: string;
    details: string | null;
  }): Promise<{ id: string }> {
    const row = await this.prisma.userReport.create({ data: input });
    return { id: row.id };
  }

  async updateConnectionStatus(input: {
    conversationId: string;
    actorId: string;
    status: "ACCEPTED" | "REJECTED" | "CANCELLED";
  }): Promise<ConnectionRequestRecord | null> {
    const current = await this.prisma.connectionRequest.findUnique({
      where: { conversationId: input.conversationId },
    });
    if (!current || current.status !== "PENDING") return null;
    const recipientAction =
      input.status === "ACCEPTED" || input.status === "REJECTED";
    if (recipientAction && current.recipientId !== input.actorId) return null;
    if (input.status === "CANCELLED" && current.requesterId !== input.actorId) {
      return null;
    }
    const updated = await this.prisma.connectionRequest.updateMany({
      where: { id: current.id, status: "PENDING" },
      data: { status: input.status },
    });
    if (updated.count !== 1) return null;
    const row = await this.prisma.connectionRequest.findUnique({
      where: { id: current.id },
    });
    return row ? toConnection(row) : null;
  }

  private async activeSubscription(
    userId: string,
    service: MessagingService,
    now: Date,
  ) {
    const row = await this.prisma.serviceSubscription.findFirst({
      where: {
        userId,
        service,
        revokedAt: null,
        startsAt: { lte: now },
        expiresAt: { gt: now },
        user: { status: "ACTIVE" },
      },
      orderBy: { expiresAt: "desc" },
    });
    if (service === "FINDLOVE") {
      const verification = await this.prisma.ageVerification.findFirst({
        where: { userId },
        orderBy: { submittedAt: "desc" },
      });
      if (verification?.status !== "VERIFIED" || !verification.dateOfBirth)
        return null;
      const birth = verification.dateOfBirth;
      let age = now.getUTCFullYear() - birth.getUTCFullYear();
      if (
        now.getUTCMonth() < birth.getUTCMonth() ||
        (now.getUTCMonth() === birth.getUTCMonth() &&
          now.getUTCDate() < birth.getUTCDate())
      )
        age--;
      if (age < 18) return null;
    }
    return row;
  }

  private async findConnectionFacts(
    input: {
      service: MessagingService;
      conversationId: string | null;
      actorId: string;
      peerId: string | null;
    },
    _now: Date,
  ): Promise<ConnectionFacts | null> {
    const loveConnection =
      input.service === "FINDLOVE" && (input.conversationId || input.peerId)
        ? await this.prisma.loveConnection.findFirst({
            where: input.conversationId
              ? { conversationId: input.conversationId }
              : {
                  OR: [
                    {
                      fromProfile: { userId: input.actorId },
                      toProfile: { userId: input.peerId! },
                    },
                    {
                      fromProfile: { userId: input.peerId! },
                      toProfile: { userId: input.actorId },
                    },
                  ],
                },
            include: {
              fromProfile: { select: { userId: true } },
              toProfile: { select: { userId: true } },
            },
            orderBy: { createdAt: "desc" },
          })
        : null;
    const loveStatuses = {
      PENDING: "PENDING",
      ACCEPTED: "ACCEPTED",
      DECLINED: "REJECTED",
      CANCELLED: "CANCELLED",
      REMOVED: "CANCELLED",
    } as const;
    const row = loveConnection
      ? {
          status: loveStatuses[loveConnection.status],
          requesterId: loveConnection.fromProfile.userId,
          recipientId: loveConnection.toProfile.userId,
        }
      : input.conversationId
        ? await this.prisma.connectionRequest.findUnique({
            where: { conversationId: input.conversationId },
          })
        : input.peerId
          ? await this.prisma.connectionRequest.findFirst({
              where: {
                OR: [
                  { requesterId: input.actorId, recipientId: input.peerId },
                  { requesterId: input.peerId, recipientId: input.actorId },
                ],
              },
              orderBy: { createdAt: "desc" },
            })
          : null;
    if (!row) return null;
    const messagesSentByActor = input.conversationId
      ? await this.prisma.message.count({
          where: {
            conversationId: input.conversationId,
            senderId: input.actorId,
            deletedAt: null,
          },
        })
      : 0;
    return {
      status: row.status,
      requesterId: row.requesterId,
      recipientId: row.recipientId,
      messagesSentByActor,
    };
  }

  private async findEventFacts(
    eventId: string,
    actorId: string,
    peerId: string | null,
  ): Promise<EventFacts | null> {
    const event = await this.prisma.event.findUnique({
      where: { eventId },
      select: { eventId: true, posterId: true, status: true },
    });
    if (!event) return null;
    const registrations = await this.prisma.eventRegistration.findMany({
      where: {
        eventId,
        userId: { in: [actorId, ...(peerId ? [peerId] : [])] },
      },
      select: { userId: true },
    });
    const registered = new Set(registrations.map((row) => row.userId));
    return {
      eventId: event.eventId,
      posterId: event.posterId,
      status: event.status,
      actorIsRegistered: registered.has(actorId),
      peerIsRegistered: peerId ? registered.has(peerId) : false,
    };
  }
}

function toParticipant(row: PrismaParticipant): ParticipantRecord {
  return {
    id: row.id,
    conversationId: row.conversationId,
    userId: row.userId,
    role: row.role,
    status: row.status,
    approvedBy: row.approvedBy,
    joinedAt: row.joinedAt,
    lastReadAt: row.lastReadAt,
    isArchived: row.isArchived,
    isMuted: row.isMuted,
    hiddenAt: row.hiddenAt,
    clearedBeforeMessageId: row.clearedBeforeMessageId,
  };
}

function toConversation(
  row: PrismaConversation & {
    participants: PrismaParticipant[];
    connectionRequest?: PrismaConnection | null;
  },
): ConversationRecord {
  return {
    id: row.id,
    type: row.type,
    service: row.service,
    contextId: row.contextId,
    title: row.title,
    directPairKey: row.directPairKey,
    connectionStatus: row.connectionRequest?.status ?? null,
    description: row.description,
    category: row.category,
    isPublic: row.isPublic,
    requiresApproval: row.requiresApproval,
    avatarKey: row.avatarKey,
    createdBy: row.createdBy,
    inviteCode: row.inviteCode,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    participants: row.participants.map(toParticipant),
  };
}

function toConnection(row: PrismaConnection): ConnectionRequestRecord {
  return {
    id: row.id,
    requesterId: row.requesterId,
    recipientId: row.recipientId,
    conversationId: row.conversationId,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toAttachment(row: PrismaAttachment): AttachmentRecord {
  return {
    id: row.id,
    messageId: row.messageId,
    fileName: row.fileName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    storageKey: row.storageKey,
    durationMs: row.durationMs,
    width: row.width,
    height: row.height,
    createdAt: row.createdAt,
  };
}

function toReceipt(
  row: PrismaReceipt & { participant?: { userId: string } | null },
): ReceiptRecord {
  return {
    id: row.id,
    messageId: row.messageId,
    participantId: row.participantId,
    ...(row.participant?.userId ? { userId: row.participant.userId } : {}),
    status: row.status,
    deliveredAt: row.deliveredAt,
    readAt: row.readAt,
  };
}

function toPollVote(row: PrismaPollVote): PollVoteRecord {
  return {
    id: row.id,
    pollOptionId: row.pollOptionId,
    userId: row.userId,
    createdAt: row.createdAt,
  };
}

function toPollOption(
  row: PrismaPollOption & { votes: PrismaPollVote[] },
): PollOptionRecord {
  return {
    id: row.id,
    pollId: row.pollId,
    text: row.text,
    position: row.position,
    votes: row.votes.map(toPollVote),
  };
}

function toPoll(
  row: PrismaPoll & {
    options: (PrismaPollOption & { votes: PrismaPollVote[] })[];
  },
): PollRecord {
  return {
    id: row.id,
    messageId: row.messageId,
    question: row.question,
    createdAt: row.createdAt,
    options: row.options.map(toPollOption),
  };
}

function toListEntry(row: PrismaListEntry): ListEntryRecord {
  return {
    id: row.id,
    listId: row.listId,
    userId: row.userId,
    displayName: row.displayName,
    amount: row.amount,
    status: row.status,
    note: row.note,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toList(row: PrismaList & { entries: PrismaListEntry[] }): ListRecord {
  return {
    id: row.id,
    messageId: row.messageId,
    conversationId: row.conversationId,
    createdById: row.createdById,
    title: row.title,
    currency: row.currency,
    targetAmount: row.targetAmount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    entries: row.entries.map(toListEntry),
  };
}

function toMessage(row: MessageRow): MessageRecord {
  return {
    id: row.id,
    conversationId: row.conversationId,
    senderId: row.senderId,
    type: row.type,
    content: row.content,
    storyReply: row.storyReply as unknown as StoryReplySnapshot | null,
    replyToId: row.replyToId,
    clientMessageId: row.clientMessageId,
    forwardedFromId: row.forwardedFromId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    editedAt: row.editedAt,
    deletedAt: row.deletedAt,
    reactions: row.deletedAt ? [] : row.reactions,
    attachments: row.attachments.map(toAttachment),
    receipts: row.receipts.map(toReceipt),
    poll: row.poll ? toPoll(row.poll) : null,
    list: row.list ? toList(row.list) : null,
  };
}

function toInvitation(row: PrismaInvitation): InvitationRecord {
  return {
    id: row.id,
    inviterId: row.inviterId,
    phoneNumber: row.phoneNumber,
    tokenHash: row.tokenHash,
    status: row.status,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}

function toCall(row: PrismaCall): CallRecord {
  return {
    id: row.id,
    conversationId: row.conversationId,
    callerId: row.callerId,
    type: row.type,
    status: row.status,
    startedAt: row.startedAt,
    answeredAt: row.answeredAt,
    endedAt: row.endedAt,
  };
}
