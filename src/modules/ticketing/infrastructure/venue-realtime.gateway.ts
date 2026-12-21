import { Injectable, Logger } from "@nestjs/common";
import type { Namespace, Server } from "socket.io";
import { z } from "zod";

const subscribeSchema = z.object({
  eventId: z.string().uuid().optional(),
  event_id: z.string().uuid().optional(),
});

export type VenueRealtimeReason =
  | "hold_created"
  | "hold_released"
  | "hold_expired"
  | "order_created"
  | "order_confirmed"
  | "order_failed"
  | "order_cancelled"
  | "order_refunded"
  | "block_updated"
  | "layout_updated"
  | "checkin_updated";

export interface VenueAvailabilityBroadcast {
  readonly eventId: string;
  readonly reason: VenueRealtimeReason;
  readonly venueItemId?: string | null | undefined;
  readonly seatIds?: readonly string[] | undefined;
  readonly tierId?: string | null | undefined;
  readonly version?: number | undefined;
  readonly status?: string | undefined;
}

/**
 * Real-time Socket.IO gateway for live seat/table availability updates.
 * Supports BOTH:
 * - `/venue` namespace (`venue:subscribe` / `venue:unsubscribe` -> `venue:availability:updated`)
 * - Root `/` namespace (`venue:join` / `venue:leave` -> `venue:availability:patch` & domain events)
 *
 * Public-safe by design: broadcasts only inventory state transitions and NEVER
 * includes customer PII (names, emails, phones, or payment details).
 */
@Injectable()
export class VenueRealtimeGateway {
  private readonly logger = new Logger(VenueRealtimeGateway.name);
  private namespace: Namespace | null = null;
  private rootServer: Server | null = null;

  attach(io: Server): void {
    if (this.namespace) return;

    this.rootServer = io;

    // Root namespace support for mobile clients emitting `venue:join` / `venue:leave`.
    io.on("connection", (socket) => {
      socket.on(
        "venue:join",
        (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
          const parsed = subscribeSchema.safeParse(raw);
          const eventId = parsed.success
            ? (parsed.data.eventId ?? parsed.data.event_id)
            : undefined;
          if (!eventId) {
            ack?.({ ok: false, error: "Valid eventId UUID is required" });
            return;
          }
          void socket.join(`venue:${eventId}`);
          ack?.({ ok: true });
        },
      );

      socket.on("venue:leave", (raw: unknown) => {
        const parsed = subscribeSchema.safeParse(raw);
        const eventId = parsed.success
          ? (parsed.data.eventId ?? parsed.data.event_id)
          : undefined;
        if (eventId) {
          void socket.leave(`venue:${eventId}`);
        }
      });
    });

    // Dedicated `/venue` namespace for web & v2 clients.
    const nsp = io.of("/venue");
    nsp.on("connection", (socket) => {
      socket.on(
        "venue:subscribe",
        (
          raw: unknown,
          ack?: (res: { ok: boolean; error?: string }) => void,
        ) => {
          const parsed = subscribeSchema.safeParse(raw);
          const eventId = parsed.success
            ? (parsed.data.eventId ?? parsed.data.event_id)
            : undefined;
          if (!eventId) {
            ack?.({ ok: false, error: "Valid eventId UUID is required" });
            return;
          }
          void socket.join(`event:${eventId}`);
          ack?.({ ok: true });
        },
      );

      socket.on("venue:unsubscribe", (raw: unknown) => {
        const parsed = subscribeSchema.safeParse(raw);
        const eventId = parsed.success
          ? (parsed.data.eventId ?? parsed.data.event_id)
          : undefined;
        if (eventId) {
          void socket.leave(`event:${eventId}`);
        }
      });
    });

    this.namespace = nsp;
    this.logger.log("Socket.IO /venue & root venue real-time rooms attached");
  }

  emitAvailabilityUpdated(payload: VenueAvailabilityBroadcast): void {
    const wire = {
      event_id: payload.eventId,
      reason: payload.reason,
      venue_item_id: payload.venueItemId ?? null,
      seat_ids: payload.seatIds ?? [],
      tier_id: payload.tierId ?? null,
      version: payload.version ?? null,
      status: payload.status ?? null,
      timestamp: new Date().toISOString(),
    };

    try {
      if (this.namespace) {
        this.namespace
          .to(`event:${payload.eventId}`)
          .emit("venue:availability:updated", wire);
      }
      if (this.rootServer) {
        const room = this.rootServer.to(`venue:${payload.eventId}`);
        room.emit("venue:availability:patch", wire);
        const specificEvent = mapReasonToMobileEvent(payload.reason);
        if (specificEvent) {
          room.emit(specificEvent, wire);
        }
      }
    } catch {
      // Never fail a booking transaction if a WebSocket broadcast hiccups.
    }
  }
}

function mapReasonToMobileEvent(reason: VenueRealtimeReason): string | null {
  switch (reason) {
    case "hold_created":
      return "venue:reservation:created";
    case "hold_released":
    case "hold_expired":
      return "venue:reservation:released";
    case "order_confirmed":
      return "venue:booking:confirmed";
    case "order_cancelled":
    case "order_failed":
      return "venue:booking:cancelled";
    case "order_refunded":
      return "venue:booking:refunded";
    case "layout_updated":
    case "block_updated":
      return "venue:layout:updated";
    case "checkin_updated":
      return "venue:checkin:updated";
    default:
      return null;
  }
}
