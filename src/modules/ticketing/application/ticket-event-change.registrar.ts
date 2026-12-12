import { Injectable, OnModuleInit } from "@nestjs/common";

import {
  EventChangeRegistry,
  type EventUpdatedContext,
} from "../../events/index.js";
import { detectEventMaterialChanges } from "../domain/ticketing.js";
import { TicketingRepository } from "../infrastructure/ticketing.repository.js";

import { TicketEmailService } from "./ticket-email.service.js";
import { TicketNotificationService } from "./ticket-notification.service.js";

/**
 * Listens for committed event updates (date, time, end time, venue, or status
 * changes such as paused/cancelled) and automatically emails + pushes all
 * active ticket holders with a clear Old vs. New summary.
 */
@Injectable()
export class TicketEventChangeRegistrar implements OnModuleInit {
  constructor(
    private readonly eventChanges: EventChangeRegistry,
    private readonly repo: TicketingRepository,
    private readonly emails: TicketEmailService,
    private readonly notifications: TicketNotificationService,
  ) {}

  onModuleInit(): void {
    this.eventChanges.register("ticketing-event-updates", {
      onEventUpdated: async (context) => {
        await this.handleEventUpdated(context);
      },
    });
  }

  async handleEventUpdated(context: EventUpdatedContext): Promise<void> {
    const changes = detectEventMaterialChanges(
      context.previous,
      context.updated,
    );
    if (changes.length === 0) return;

    const holders = await this.repo.listActiveEventTicketHolders(
      context.updated.eventId,
    );
    if (holders.length === 0) return;

    const revisionKey = String(context.updated.updatedAt.getTime());
    const pushedUsers = new Set<string>();

    for (const holder of holders) {
      if (holder.email) {
        await this.emails.sendEventUpdatedNotice({
          to: holder.email,
          attendeeName: holder.attendeeName,
          eventId: context.updated.eventId,
          eventTitle: context.updated.title,
          orderCode: holder.orderCode,
          changes,
          updatedStartDate: context.updated.startDate,
          updatedTime: context.updated.time,
          updatedEndTime: context.updated.endTime,
          updatedLocation: context.updated.location,
          updatedStatus: context.updated.status,
          revisionKey,
        });
      }

      if (!pushedUsers.has(holder.userId)) {
        pushedUsers.add(holder.userId);
        await this.notifications.notifyEventUpdated({
          userId: holder.userId,
          eventId: context.updated.eventId,
          eventTitle: context.updated.title,
          updatedStatus: context.updated.status,
          changes,
          revisionKey,
        });
      }
    }
  }
}
