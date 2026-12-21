import { ERROR_CODES } from "@eventis/contracts";
import { Injectable, OnModuleDestroy, OnModuleInit, Optional } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import type { TicketHold } from "../domain/ticketing.js";
import { TicketingRepository } from "../infrastructure/ticketing.repository.js";
import { VenueRealtimeGateway } from "../infrastructure/venue-realtime.gateway.js";

const REAPER_INTERVAL_MS = 30_000;

@Injectable()
export class TableHoldService implements OnModuleInit, OnModuleDestroy {
  private reaperTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly repo: TicketingRepository,
    private readonly clock: Clock,
    @Optional() private readonly realtime?: VenueRealtimeGateway,
  ) {}

  onModuleInit(): void {
    // Periodic safety reaper releases expired temporary holds & unpaid pending orders.
    this.reaperTimer = setInterval(() => {
      void this.expireStaleHolds().catch(() => {
        // Non-fatal; next tick retries cleanly.
      });
    }, REAPER_INTERVAL_MS);
    this.reaperTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.reaperTimer) {
      clearInterval(this.reaperTimer);
      this.reaperTimer = null;
    }
  }

  async createHold(input: {
    userId: string;
    eventId: string;
    tableId?: string | undefined;
    tierId?: string | undefined;
    seatIds?: readonly string[] | undefined;
    quantity: number;
  }): Promise<TicketHold> {
    const event = await this.repo.findEventForTicketing(input.eventId);
    if (!event) {
      throw AppError.notFound("Event");
    }
    if (event.status === "cancelled") {
      throw AppError.conflict(
        ERROR_CODES.EVENT_CANCELLED,
        "This event has been cancelled",
      );
    }
    if (event.status !== "published") {
      throw AppError.conflict(
        ERROR_CODES.EVENT_NOT_PUBLISHED,
        "Tickets are not on sale for this event yet",
      );
    }

    let resolvedVenueItemId: string | null = null;
    if (input.tableId) {
      const item = await this.repo.findVenueItemForEvent(
        input.eventId,
        input.tableId,
      );
      if (!item || !item.bookable) {
        throw AppError.notFound("Venue table");
      }
      resolvedVenueItemId = item.id;
    }

    const hold = await this.repo.createHoldAtomic({
      eventId: input.eventId,
      userId: input.userId,
      venueItemId: resolvedVenueItemId,
      tierId: input.tierId ?? null,
      seatIds: input.seatIds ?? [],
      quantity: input.quantity,
      now: this.clock.now(),
    });

    this.realtime?.emitAvailabilityUpdated({
      eventId: hold.eventId,
      reason: "hold_created",
      venueItemId: hold.venueItemId,
      seatIds: hold.seatIds,
      tierId: hold.tierId,
      status: "temporarily_reserved",
    });

    return hold;
  }

  async releaseHold(userId: string, holdId: string): Promise<void> {
    const released = await this.repo.releaseHold(holdId, userId, this.clock.now());
    if (released) {
      this.realtime?.emitAvailabilityUpdated({
        eventId: released.eventId,
        reason: "hold_released",
        venueItemId: released.venueItemId,
        seatIds: released.seatIds,
        tierId: released.tierId,
        status: "available",
      });
    }
  }

  async expireStaleHolds(): Promise<{
    readonly expiredHoldCount: number;
    readonly expiredOrderCount: number;
  }> {
    const result = await this.repo.expireStaleHoldsAndOrders(this.clock.now());
    for (const eventId of result.affectedEventIds) {
      this.realtime?.emitAvailabilityUpdated({
        eventId,
        reason: "hold_expired",
        status: "available",
      });
    }
    return {
      expiredHoldCount: result.expiredHoldCount,
      expiredOrderCount: result.expiredOrderCount,
    };
  }
}
