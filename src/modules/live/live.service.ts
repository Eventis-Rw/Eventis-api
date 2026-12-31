import { Inject, Injectable } from "@nestjs/common";

import { Clock } from "../../common/clock.js";
import { AppError } from "../../common/errors/app-error.js";
import { ENV, type Env } from "../../config/env.js";
import { PrismaService } from "../../infrastructure/database/prisma.service.js";

import { LiveHostAccessService } from "./host-access/index.js";
import {
  LiveDirectoryService,
  type LiveEventReference,
  type LiveListing,
} from "./live-directory/live-directory.service.js";

/**
 * Live sessions have no product-level time limit — a host can stay live
 * indefinitely. This is only the keep-alive window: the host's app heartbeats
 * every 5s and each heartbeat pushes this deadline forward, so the room keeps
 * listing as "live" for as long as the host is actually connected. If the
 * host's app stops heartbeating (crash, force-quit, lost connection), the
 * room silently falls out of the directory after this window elapses.
 */
const LIVE_KEEPALIVE_MS = 120_000;

/**
 * LiveKit's Twirp JSON responses use snake_case field names (confirmed against
 * the live API — e.g. `num_participants`, not `numParticipants`), unlike the
 * typical protobuf JSON camelCase convention. Reading the camelCase name here
 * silently returns undefined, which is why the live directory previously
 * never showed anyone as live no matter how many real participants a room had.
 */
/**
 * Ad-hoc group/multi-party call rooms the mobile client creates for chat
 * calls (voice or video), as opposed to a public Live broadcast listing.
 * These have no entry in the LiveRooms directory — the room name itself,
 * shared only inside the originating conversation, is the join secret.
 */
export const GROUP_CALL_ROOM_RE = /^ev1-[va]-[a-z0-9]{12,40}$/;

const LIVE_ROOM_ID_RE = /^eventis-live-[0-9a-f-]{36}$/;

type LiveKitTrackInfo = {
  type?: number | string;
  muted?: boolean;
};

type LiveKitParticipantInfo = {
  sid?: string;
  identity?: string;
  name?: string;
  joined_at?: number | string;
  permission?: {
    can_publish?: boolean;
    can_subscribe?: boolean;
    can_publish_data?: boolean;
  };
  tracks?: LiveKitTrackInfo[];
};

export type AdminLiveParticipantAction =
  | "remove_from_stage"
  | "mute_chat"
  | "unmute_chat"
  | "kick"
  | "block";

function extractUserIdFromIdentity(identity: string): string | null {
  const match = /^(?:host|viewer|caller)-([0-9a-f-]{36})$/i.exec(identity);
  return match?.[1] ?? null;
}

type Room = Parameters<LiveDirectoryService["listing"]>[0];

@Injectable()
export class LiveService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly db: PrismaService,
    private readonly clock: Clock,
    private readonly hostAccess: LiveHostAccessService,
    private readonly directory: LiveDirectoryService,
  ) {}
  configured() {
    return this.directory.configured();
  }
  signed(
    video: Record<string, unknown>,
    identity?: string,
    name?: string,
    metadata?: string,
  ) {
    return this.directory.signed(video, identity, name, metadata);
  }
  call<T>(method: string, body: Record<string, unknown> = {}, room?: string): Promise<T> {
    return this.directory.call<T>(method, body, room);
  }
  listing(room: Room): LiveListing | null {
    return this.directory.listing(room);
  }
  async getConfig() {
    const row = await this.db.eventisGlobalSettings.findUnique({
      where: { id: "global" },
      select: {
        coinsEnabled: true,
        giftsEnabled: true,
        liveEnabled: true,
        storiesEnabled: true,
        maintenanceMode: true,
      },
    });
    return {
      coinsEnabled: row?.coinsEnabled ?? false,
      giftsEnabled: row?.giftsEnabled ?? false,
      liveEnabled: row?.liveEnabled ?? true,
      storiesEnabled: row?.storiesEnabled ?? true,
      maintenanceMode: row?.maintenanceMode ?? false,
    };
  }
  async listAdminRooms() {
    const config = await this.getConfig();
    if (!this.configured()) {
      return {
        configured: false,
        capacity: 5,
        liveRooms: [],
        activeGroupCallRooms: [],
        config,
      };
    }
    const result = await this.call<{ rooms?: Room[] }>("ListRooms");
    const rawRooms = result.rooms ?? [];
    const liveRooms = rawRooms
      .map((r) => {
        const listing = this.listing(r);
        if (!listing) return null;
        return {
          id: listing.id,
          title: listing.title,
          mode: listing.mode,
          host: listing.host,
          startedAt: new Date(listing.startedAt).toISOString(),
          endsAt: new Date(listing.endsAt).toISOString(),
          participants: r.num_participants ?? 0,
          viewers: Math.max(0, (r.num_participants ?? 0) - 1),
          chatEnabled: listing.chatEnabled,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
    const activeGroupCallRooms = rawRooms
      .filter((r) => typeof r.name === "string" && GROUP_CALL_ROOM_RE.test(r.name))
      .map((r) => ({
        roomName: r.name,
        mode: r.name.startsWith("ev1-v-") ? "video" : "voice",
        participants: r.num_participants ?? 0,
      }));
    return {
      configured: true,
      capacity: 5,
      liveRooms,
      activeGroupCallRooms,
      config,
    };
  }
  async forceEndRoom(id: string, actorId: string, reason: string) {
    if (!LIVE_ROOM_ID_RE.test(id) && !GROUP_CALL_ROOM_RE.test(id)) {
      throw AppError.validation({ id: ["Invalid live room identifier"] });
    }
    if (this.configured()) {
      await this.call("DeleteRoom", { room: id }, id).catch(() => undefined);
    }
    await this.db.auditLog.create({
      data: {
        actorId,
        actorRole: "admin",
        action: "live.room.force_end",
        subjectType: "LiveRoom",
        changes: { roomId: id, reason },
      },
    });
    return { ok: true, id };
  }

  async getAdminRoomDetails(id: string) {
    const isBroadcast = LIVE_ROOM_ID_RE.test(id);
    const isGroupCall = GROUP_CALL_ROOM_RE.test(id);
    if (!isBroadcast && !isGroupCall) {
      throw AppError.validation({ id: ["Invalid live room identifier"] });
    }
    if (!this.configured()) {
      throw AppError.forbidden("Live broadcasting is not configured yet.");
    }

    const [listing, participantsRes] = await Promise.all([
      isBroadcast ? this.room(id) : Promise.resolve(null),
      this.call<{ participants?: LiveKitParticipantInfo[] }>(
        "ListParticipants",
        { room: id },
        id,
      ).catch(() => ({ participants: [] })),
    ]);

    const rawParticipants = participantsRes.participants ?? [];
    const userIds = [
      ...new Set(
        rawParticipants
          .map((p) => (p.identity ? extractUserIdFromIdentity(p.identity) : null))
          .filter((uid): uid is string => Boolean(uid)),
      ),
    ];

    const users = userIds.length
      ? await this.db.user.findMany({
          where: { id: { in: userIds } },
          select: {
            id: true,
            displayName: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            avatarUrl: true,
          },
        })
      : [];
    const userById = new Map(users.map((u) => [u.id, u]));

    const participants = rawParticipants
      .filter((p): p is LiveKitParticipantInfo & { identity: string } =>
        Boolean(p.identity),
      )
      .map((p) => {
        const userId = extractUserIdFromIdentity(p.identity);
        const user = userId ? userById.get(userId) : undefined;
        const fullName = user
          ? user.displayName ||
            [user.firstName, user.lastName].filter(Boolean).join(" ") ||
            user.email ||
            user.phone ||
            p.name ||
            "Participant"
          : p.name || p.identity;

        const isHost =
          p.identity.startsWith("host-") ||
          Boolean(listing && userId && listing.host.id === userId);
        const canPublish = Boolean(p.permission?.can_publish);
        const canPublishData = p.permission?.can_publish_data !== false;

        const role: "host" | "cohost" | "viewer" | "caller" = isGroupCall
          ? "caller"
          : isHost
            ? "host"
            : canPublish
              ? "cohost"
              : "viewer";

        const joinedSec = Number(p.joined_at ?? 0);
        const joinedAt =
          Number.isFinite(joinedSec) && joinedSec > 0
            ? new Date(joinedSec * 1000).toISOString()
            : null;

        const tracks = p.tracks ?? [];
        const isPublishingAudio = tracks.some(
          (t) => (t.type === 0 || t.type === "AUDIO") && !t.muted,
        );
        const isPublishingVideo = tracks.some(
          (t) => (t.type === 1 || t.type === "VIDEO") && !t.muted,
        );

        return {
          identity: p.identity,
          userId,
          name: fullName,
          avatarUrl: user?.avatarUrl ?? null,
          email: user?.email ?? null,
          phone: user?.phone ?? null,
          role,
          canPublish,
          canPublishData,
          joinedAt,
          isPublishingAudio,
          isPublishingVideo,
        };
      })
      .sort((a, b) => {
        const rank = { host: 0, cohost: 1, caller: 2, viewer: 3 };
        const diff = rank[a.role] - rank[b.role];
        if (diff !== 0) return diff;
        return (a.joinedAt ?? "").localeCompare(b.joinedAt ?? "");
      });

    return {
      room: listing
        ? {
            id: listing.id,
            kind: "broadcast" as const,
            title: listing.title,
            mode: listing.mode,
            host: listing.host,
            startedAt: new Date(listing.startedAt).toISOString(),
            chatEnabled: listing.chatEnabled,
            blockedUserIds: listing.blocked ?? [],
          }
        : {
            id,
            kind: "call" as const,
            title: id,
            mode: id.startsWith("ev1-v-") ? ("video" as const) : ("voice" as const),
            host: null,
            startedAt: null,
            chatEnabled: true,
            blockedUserIds: [],
          },
      participants,
    };
  }

  async updateAdminRoom(
    id: string,
    actorId: string,
    input: { chatEnabled?: boolean | undefined; title?: string | undefined },
  ) {
    if (!LIVE_ROOM_ID_RE.test(id)) {
      throw AppError.validation({ id: ["Only live broadcasts can be updated"] });
    }
    const room = await this.room(id);
    const updated: LiveListing = {
      ...room,
      ...(input.chatEnabled !== undefined ? { chatEnabled: input.chatEnabled } : {}),
      ...(input.title !== undefined && input.title.trim() ? { title: input.title.trim() } : {}),
    };
    await this.call(
      "UpdateRoomMetadata",
      { room: id, metadata: JSON.stringify(updated) },
      id,
    );
    await this.db.auditLog.create({
      data: {
        actorId,
        actorRole: "admin",
        action: "live.room.updated",
        subjectType: "LiveRoom",
        changes: {
          roomId: id,
          ...(input.chatEnabled !== undefined ? { chatEnabled: input.chatEnabled } : {}),
          ...(input.title !== undefined ? { title: updated.title } : {}),
        },
      },
    });
    return {
      ok: true,
      id,
      title: updated.title,
      chatEnabled: updated.chatEnabled,
    };
  }

  async moderateAdminParticipant(
    id: string,
    identity: string,
    actorId: string,
    action: AdminLiveParticipantAction,
    reason?: string,
  ) {
    const isBroadcast = LIVE_ROOM_ID_RE.test(id);
    const isGroupCall = GROUP_CALL_ROOM_RE.test(id);
    if (!isBroadcast && !isGroupCall) {
      throw AppError.validation({ id: ["Invalid live room identifier"] });
    }
    if (!identity.trim() || identity.length > 120) {
      throw AppError.validation({ identity: ["Invalid participant identity"] });
    }
    if (!this.configured()) {
      throw AppError.forbidden("Live broadcasting is not configured yet.");
    }

    if (action === "kick") {
      await this.call("RemoveParticipant", { room: id, identity }, id);
    } else if (action === "block") {
      if (isBroadcast) {
        const room = await this.room(id);
        const userId = extractUserIdFromIdentity(identity);
        if (userId && userId !== room.host.id) {
          room.blocked = [...new Set([...(room.blocked ?? []), userId])];
          await this.call(
            "UpdateRoomMetadata",
            { room: id, metadata: JSON.stringify(room) },
            id,
          );
        }
      }
      await this.call("RemoveParticipant", { room: id, identity }, id);
    } else if (action === "remove_from_stage") {
      await this.call(
        "UpdateParticipant",
        {
          room: id,
          identity,
          permission: {
            canPublish: false,
            canSubscribe: true,
            canPublishData: true,
          },
        },
        id,
      );
    } else if (action === "mute_chat" || action === "unmute_chat") {
      await this.call(
        "UpdateParticipant",
        {
          room: id,
          identity,
          permission: {
            canPublish: false,
            canSubscribe: true,
            canPublishData: action === "unmute_chat",
          },
        },
        id,
      );
    }

    await this.db.auditLog.create({
      data: {
        actorId,
        actorRole: "admin",
        action: `live.participant.${action}`,
        subjectType: "LiveRoom",
        changes: {
          roomId: id,
          identity,
          reason: reason?.trim() || "Moderated by administrator",
        },
      },
    });
    return { ok: true, id, identity, action };
  }
  async list() {
    if (!this.configured())
      return {
        rooms: [],
        occupied: 0,
        capacity: 5,
        queueLength: 0,
        developmentAccess: false,
        durationMinutes: 30,
        guests: 0,
        broadcastingAvailable: false,
      };
    const result = await this.call<{ rooms?: Room[] }>("ListRooms");
    const all = (result.rooms ?? [])
      .map((r) => ({
        listing: this.listing(r),
        participants: r.num_participants ?? 0,
      }))
      .filter((r) => r.listing);
    return {
      rooms: all
        .filter((r) => r.participants > 0)
        .map((r) => {
          const { blocked: _blocked, ...v } = r.listing!;
          return v;
        }),
      occupied: all.length,
      capacity: 5,
      queueLength: 0,
      developmentAccess: false,
      durationMinutes: 30,
      guests: 0,
      broadcastingAvailable: true,
    };
  }
  room(id: string): Promise<LiveListing> {
    return this.directory.room(id);
  }
  async actor(id: string) {
    const user = await this.db.user.findUnique({ where: { id } });
    if (!user || user.deletedAt || user.status !== "ACTIVE")
      throw AppError.forbidden();
    return user;
  }
  async start(
    userId: string,
    input: {
      title: string;
      mode: "video" | "voice";
      chatEnabled: boolean;
      event?: LiveEventReference | undefined;
    },
  ) {
    const config = await this.getConfig();
    if (!config.liveEnabled) {
      throw AppError.forbidden("Live streaming is currently disabled by an administrator.");
    }
    const user = await this.actor(userId);
    await this.hostAccess.assertEligible(userId);
    const id = `eventis-live-${userId}`;
    const directory = await this.list();
    const existing = await this.call<{ rooms?: Room[] }>("ListRooms", {
      names: [id],
    });
    const now = this.clock.now().getTime();
    let listing = existing.rooms?.[0] && this.listing(existing.rooms[0]);
    if (listing) {
      // Refresh metadata so re-entering Go Live respects newly chosen title,
      // Video/Audio mode, chat toggle, and linked event instead of stale state.
      const { event: _oldEvent, ...rest } = listing;
      listing = {
        ...rest,
        title: input.title,
        mode: input.mode,
        chatEnabled: input.chatEnabled,
        endsAt: now + LIVE_KEEPALIVE_MS,
        availableUntil: now + LIVE_KEEPALIVE_MS,
        ...(input.event ? { event: input.event } : {}),
      };
      await this.call(
        "UpdateRoomMetadata",
        { room: id, metadata: JSON.stringify(listing) },
        id,
      );
    } else {
      if (directory.occupied >= 5) throw AppError.rateLimited(30);
      listing = {
        id,
        host: {
          id: userId,
          name:
            user.displayName ||
            user.firstName ||
            "Eventis host",
          ...(user.avatarUrl ? { avatar: user.avatarUrl } : {}),
        },
        title: input.title,
        mode: input.mode,
        ...(input.event ? { event: input.event } : {}),
        startedAt: now,
        endsAt: now + LIVE_KEEPALIVE_MS,
        availableUntil: now + LIVE_KEEPALIVE_MS,
        viewers: 0,
        chatEnabled: input.chatEnabled,
      };
      await this.call("CreateRoom", {
        name: id,
        emptyTimeout: 60,
        departureTimeout: 20,
        maxParticipants: 0,
        metadata: JSON.stringify(listing),
      });
      if (input.event) {
        void this.notifyLiveSessionStarted(userId, listing, input.event, now);
      }
    }
    return {
      kind: "room",
      listing,
      roomName: id,
      hostIdentity: `host-${userId}`,
      controlToken: "session",
    };
  }
  /**
   * Best-effort notification fan-out for a brand-new live broadcast linked to
   * an event. There's no generic "follow a host" relationship in this app, so
   * the closest reliable audience is the people who already saved that event
   * — only called from the CreateRoom branch of start(), never on a metadata
   * refresh of an already-live room, so re-entering Go Live doesn't re-notify.
   */
  private async notifyLiveSessionStarted(
    hostUserId: string,
    listing: LiveListing,
    event: LiveEventReference,
    startedAt: number,
  ): Promise<void> {
    try {
      const savers = await this.db.savedEvent.findMany({
        where: { eventId: event.id, userId: { not: hostUserId } },
        select: { userId: true },
      });
      if (!savers.length) return;
      await this.db.notification.createMany({
        data: savers.map((saver) => ({
          userId: saver.userId,
          category: "EVENTS" as const,
          type: "LIVE_SESSION_STARTED",
          title: `${listing.host.name} is live`,
          body: `${listing.host.name} started a live session for ${event.title}.`,
          data: {
            type: "live_session_started",
            roomName: listing.id,
            eventId: event.id,
            hostId: hostUserId,
          },
          dedupeKey: `live-started:${listing.id}:${startedAt}`,
        })),
        skipDuplicates: true,
      });
    } catch {
      // Best-effort; a notification failure must never block going live.
    }
  }

  async watch(id: string, userId: string) {
    await this.actor(userId);
    const listing = await this.room(id);
    if (listing.blocked?.includes(userId)) throw AppError.forbidden();
    const { blocked: _blocked, ...v } = listing;
    return {
      listing: v,
      roomName: id,
      hostIdentity: `host-${listing.host.id}`,
    };
  }
  async token(id: string, userId: string) {
    const user = await this.actor(userId);
    const avatarMeta =
      user.avatarUrl?.startsWith("http") && user.avatarUrl.length <= 300
        ? JSON.stringify({ avatar: user.avatarUrl })
        : undefined;
    if (GROUP_CALL_ROOM_RE.test(id)) {
      // Every participant in a group/multi-party chat call is a symmetric
      // peer (unlike a Live broadcast's host/viewer split), so everyone can
      // publish. Knowing the room name is the authorization boundary: it is
      // only ever shared inside the conversation that started the call.
      return {
        serverUrl: this.env.LIVEKIT_URL,
        participantToken: await this.signed(
          {
            roomJoin: true,
            room: id,
            canSubscribe: true,
            canPublish: true,
            canPublishData: true,
            canUpdateOwnMetadata: true,
          },
          `caller-${userId}`,
          user.displayName || user.firstName || "Guest",
          avatarMeta,
        ),
      };
    }
    const listing = await this.room(id);
    if (listing.blocked?.includes(userId)) throw AppError.forbidden();
    const host = listing.host.id === userId;
    return {
      serverUrl: this.env.LIVEKIT_URL,
      participantToken: await this.signed(
        {
          roomJoin: true,
          room: id,
          canSubscribe: true,
          canPublish: host,
          canPublishData: true,
          canUpdateOwnMetadata: true,
        },
        `${host ? "host" : "viewer"}-${userId}`,
        user.displayName || user.firstName || "Guest",
        avatarMeta,
      ),
    };
  }
  async end(id: string, userId: string) {
    const room = await this.room(id);
    if (room.host.id !== userId) throw AppError.forbidden();
    await this.call("DeleteRoom", { room: id }, id);
    return { ok: true };
  }
  async heartbeat(id: string, userId: string) {
    const room = await this.room(id);
    if (room.host.id !== userId) throw AppError.forbidden();
    const now = this.clock.now().getTime();
    const extended: LiveListing = {
      ...room,
      endsAt: now + LIVE_KEEPALIVE_MS,
      availableUntil: now + LIVE_KEEPALIVE_MS,
    };
    await this.call(
      "UpdateRoomMetadata",
      { room: id, metadata: JSON.stringify(extended) },
      id,
    );
    return { ok: true };
  }
  async updateTopic(id: string, userId: string, title: string) {
    const room = await this.room(id);
    if (room.host.id !== userId) throw AppError.forbidden();
    const updated: LiveListing = { ...room, title };
    await this.call(
      "UpdateRoomMetadata",
      { room: id, metadata: JSON.stringify(updated) },
      id,
    );
    return { ok: true, title };
  }
  async stage(id: string, userId: string, identity: string, action: string) {
    const room = await this.room(id);
    if (room.host.id !== userId) throw AppError.forbidden();
    if (!/^viewer-[0-9a-f-]{36}$/.test(identity))
      throw AppError.validation({ identity: ["Select a viewer"] });
    const allow = action === "accept" || action === "invite";
    if (action === "block") {
      room.blocked = [...new Set([...(room.blocked ?? []), identity.slice(7)])];
      await this.call(
        "UpdateRoomMetadata",
        { room: id, metadata: JSON.stringify(room) },
        id,
      );
      await this.call("RemoveParticipant", { room: id, identity }, id);
    } else
      await this.call(
        "UpdateParticipant",
        {
          room: id,
          identity,
          permission: {
            canPublish: allow,
            canSubscribe: true,
            canPublishData: true,
            canUpdateOwnMetadata: true,
          },
        },
        id,
      );
    return { ok: true };
  }
}
