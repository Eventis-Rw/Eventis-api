import { Inject, Injectable } from "@nestjs/common";

import { Clock } from "../../common/clock.js";
import { AppError } from "../../common/errors/app-error.js";
import { ENV, type Env } from "../../config/env.js";
import { PrismaService } from "../../infrastructure/database/prisma.service.js";

import { LiveHostAccessService } from "./host-access/index.js";
import { LiveDirectoryService, type LiveListing } from "./live-directory/live-directory.service.js";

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
  signed(video: Record<string, unknown>, identity?: string, name?: string) {
    return this.directory.signed(video, identity, name);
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
    if (!/^eventis-live-[0-9a-f-]{36}$/.test(id) && !GROUP_CALL_ROOM_RE.test(id)) {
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
    input: { title: string; mode: "video" | "voice"; chatEnabled: boolean },
  ) {
    const config = await this.getConfig();
    if (!config.liveEnabled) {
      throw AppError.forbidden("Live streaming is currently disabled by an administrator.");
    }
    const user = await this.actor(userId);
    await this.hostAccess.assertEligible(userId);
    const verified = await this.db.organisation.findFirst({
      where: {
        ownerId: userId,
        verificationStatus: "VERIFIED",
        deletedAt: null,
      },
    });
    const id = `eventis-live-${userId}`;
    const directory = await this.list();
    const existing = await this.call<{ rooms?: Room[] }>("ListRooms", {
      names: [id],
    });
    let listing = existing.rooms?.[0] && this.listing(existing.rooms[0]);
    if (!listing) {
      if (directory.occupied >= 5) throw AppError.rateLimited(30);
      const now = this.clock.now().getTime();
      listing = {
        id,
        host: {
          id: userId,
          name:
            verified?.name ||
            user.displayName ||
            user.firstName ||
            "Eventis host",
          ...(user.avatarUrl ? { avatar: user.avatarUrl } : {}),
        },
        title: input.title,
        mode: input.mode,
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
    }
    return {
      kind: "room",
      listing,
      roomName: id,
      hostIdentity: `host-${userId}`,
      controlToken: "session",
    };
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
          },
          `caller-${userId}`,
          user.displayName || user.firstName || "Guest",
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
        },
        `${host ? "host" : "viewer"}-${userId}`,
        user.displayName || user.firstName || "Guest",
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
          },
        },
        id,
      );
    return { ok: true };
  }
}
