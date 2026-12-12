import { ERROR_CODES } from "@eventis/contracts";
import { Injectable } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import type { TicketHold } from "../domain/ticketing.js";
import { TicketingRepository } from "../infrastructure/ticketing.repository.js";

@Injectable()
export class TableHoldService {
  constructor(
    private readonly repo: TicketingRepository,
    private readonly clock: Clock,
  ) {}

  async createHold(input: {
    userId: string;
    eventId: string;
    tableId?: string | undefined;
    tierId?: string | undefined;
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

    return this.repo.createHoldAtomic({
      eventId: input.eventId,
      userId: input.userId,
      venueItemId: resolvedVenueItemId,
      tierId: input.tierId ?? null,
      quantity: input.quantity,
      now: this.clock.now(),
    });
  }

  async releaseHold(userId: string, holdId: string): Promise<void> {
    await this.repo.releaseHold(holdId, userId, this.clock.now());
  }
}
