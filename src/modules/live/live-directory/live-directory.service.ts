import { Inject, Injectable } from "@nestjs/common";
import { SignJWT } from "jose";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";

export type LiveKitRoom = { name: string; metadata?: string; num_participants?: number };
export type LiveEventReference = {
  id: string;
  title: string;
  image?: string | undefined;
  date: string;
  time: string;
  location: string;
  description: string;
  isPaid: boolean;
  price: number;
  currency: string;
};
export type LiveListing = {
  id: string;
  host: { id: string; name: string; avatar?: string };
  title: string;
  mode: "video" | "voice";
  event?: LiveEventReference;
  startedAt: number;
  endsAt: number;
  availableUntil: number;
  viewers: number;
  chatEnabled: boolean;
  blocked?: string[];
};

/**
 * Thin read-only client over LiveKit's Twirp room API, holding only the
 * capability to sign requests and resolve a live listing from a room name.
 * Pulled out of LiveService so other live/* modules (e.g. live-coins, to
 * verify a gift recipient is actually live) can depend on this without a
 * circular module import back into LiveModule.
 */
@Injectable()
export class LiveDirectoryService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly clock: Clock,
  ) {}

  configured() {
    return !!(this.env.LIVEKIT_URL && this.env.LIVEKIT_API_KEY && this.env.LIVEKIT_API_SECRET);
  }

  async signed(
    video: Record<string, unknown>,
    identity?: string,
    name?: string,
    metadata?: string,
  ) {
    if (!this.configured()) throw AppError.forbidden("Live broadcasting is not configured yet.");
    let token = new SignJWT({
      video,
      ...(name ? { name } : {}),
      ...(metadata ? { metadata } : {}),
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(this.env.LIVEKIT_API_KEY!)
      .setIssuedAt()
      .setExpirationTime("5m");
    if (identity) token = token.setSubject(identity);
    return token.sign(new TextEncoder().encode(this.env.LIVEKIT_API_SECRET));
  }

  async call<T>(method: string, body: Record<string, unknown> = {}, room?: string): Promise<T> {
    const token = await this.signed({
      roomList: true,
      roomCreate: true,
      roomAdmin: true,
      ...(room ? { room } : {}),
    });
    const base = this.env.LIVEKIT_URL!.replace(/^wss:/, "https:").replace(/\/$/, "");
    const response = await fetch(`${base}/twirp/livekit.RoomService/${method}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`Live media service unavailable (${response.status})`);
    return response.json() as Promise<T>;
  }

  listing(room: LiveKitRoom): LiveListing | null {
    if (!room.name.startsWith("eventis-live-")) return null;
    try {
      const value = JSON.parse(room.metadata || "{}") as LiveListing;
      if (value.id !== room.name || !value.host.id || value.endsAt <= this.clock.now().getTime()) return null;
      return { ...value, viewers: Math.max(0, (room.num_participants ?? 0) - 1) };
    } catch {
      return null;
    }
  }

  /** Resolves the current listing for a room name, or throws 404 if it's gone/expired. */
  async room(id: string): Promise<LiveListing> {
    const result = await this.call<{ rooms?: LiveKitRoom[] }>("ListRooms", { names: [id] });
    const listing = result.rooms?.[0] && this.listing(result.rooms[0]);
    if (!listing) throw AppError.notFound("Live broadcast");
    return listing;
  }

  /**
   * The live, right-now set of approved co-host user ids on a room's stage —
   * there is no DB table for this; a guest is only ever "on stage" by virtue
   * of LiveKit itself currently granting their `viewer-${userId}` identity
   * publish permission. Mirrors the exact filter `LiveService.stage()` uses
   * for its 4-guest cap, so "who counts as a co-host right now" is defined in
   * exactly one place in spirit. Not configured fails open to an empty list,
   * matching the rest of this service's "not configured" behaviour.
   */
  async coHostUserIds(roomId: string): Promise<string[]> {
    if (!this.configured()) return [];
    const people = await this.call<{
      participants?: { identity: string; permission?: { can_publish?: boolean } }[];
    }>("ListParticipants", { room: roomId }, roomId);
    return (people.participants ?? [])
      .filter((p) => p.identity.startsWith("viewer-") && p.permission?.can_publish)
      .map((p) => p.identity.slice(7));
  }
}
