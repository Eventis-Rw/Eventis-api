import { Injectable } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import type {
  EventSeatingMode,
  EventTicketingConfig,
  TicketingMode,
} from "../domain/ticketing.js";
import {
  TicketingRepository,
  type UpsertTierInput,
} from "../infrastructure/ticketing.repository.js";

import { assertEventManager, type TicketingActor } from "./event-access.helper.js";

export interface TicketingConfigWithHolds {
  readonly config: EventTicketingConfig;
  readonly activeHoldsByTierId: ReadonlyMap<string, number>;
}

@Injectable()
export class TicketingConfigService {
  constructor(
    private readonly repo: TicketingRepository,
    private readonly clock: Clock,
  ) {}

  async getForEvent(eventId: string): Promise<TicketingConfigWithHolds> {
    const event = await this.repo.findEventForTicketing(eventId);
    if (!event) {
      throw AppError.notFound("Event");
    }

    const saved = await this.repo.getTicketingConfig(eventId);
    const activeHoldsByTierId = await this.repo.getActiveHoldsByTier(
      eventId,
      this.clock.now(),
    );

    if (saved) {
      return { config: saved, activeHoldsByTierId };
    }

    // Smart fallback derived from the Event row so existing events work out of the box.
    const now = this.clock.now();
    const hasExternalLink = Boolean(
      event.isPaid &&
        event.bookingUrl &&
        /^https?:\/\//i.test(event.bookingUrl.trim()),
    );

    const fallback: EventTicketingConfig = {
      id: event.eventId,
      eventId: event.eventId,
      mode: hasExternalLink ? "EXTERNAL" : "IN_APP",
      seatingMode: "STANDARD",
      rsvpEnabled: !event.isPaid,
      currency: event.currency,
      tiers: [
        {
          id: event.isPaid ? "general" : "free-rsvp",
          eventId: event.eventId,
          name: event.isPaid ? "General Admission" : "General RSVP",
          category: "REGULAR",
          description: event.isPaid
            ? "Standard entry to the event"
            : "Free spot reservation with digital QR pass",
          priceMinor: event.isPaid ? (event.priceMinor ?? 0n) : 0n,
          currency: event.currency,
          capacity: event.capacity,
          soldCount: 0,
          perOrderMax: event.isPaid ? 10 : 1,
          position: 0,
          isActive: true,
          salesStartAt: null,
          salesEndAt: null,
          createdAt: now,
          updatedAt: now,
        },
      ],
      createdAt: now,
      updatedAt: now,
    };

    return { config: fallback, activeHoldsByTierId };
  }

  async saveForEvent(
    actor: TicketingActor,
    eventId: string,
    input: {
      mode: TicketingMode;
      seatingMode?: EventSeatingMode;
      rsvpEnabled: boolean;
      currency: string;
      tiers: readonly UpsertTierInput[];
    },
  ): Promise<TicketingConfigWithHolds> {
    await assertEventManager(this.repo, eventId, actor);

    const config = await this.repo.upsertTicketingConfig(eventId, input);
    const activeHoldsByTierId = await this.repo.getActiveHoldsByTier(
      eventId,
      this.clock.now(),
    );
    return { config, activeHoldsByTierId };
  }
}
