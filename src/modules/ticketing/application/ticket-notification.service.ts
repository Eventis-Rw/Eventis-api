import { Injectable, Logger } from "@nestjs/common";

import type {
  EventMaterialChange,
  TicketOrder,
  TicketPass,
} from "../domain/ticketing.js";
import {
  TicketingRepository,
  type TicketingEventSnapshot,
} from "../infrastructure/ticketing.repository.js";

/**
 * Best-effort in-app notification dispatcher for ticketing lifecycle events
 * (pass confirmation and event schedule/venue/status changes). Only records
 * the Notification row — the `notification_push` Postgres trigger fans that
 * out to every device as a real push, so this must never also push directly.
 */
@Injectable()
export class TicketNotificationService {
  private readonly logger = new Logger(TicketNotificationService.name);

  constructor(private readonly repo: TicketingRepository) {}

  async notifyOrderConfirmed(input: {
    order: TicketOrder;
    passes: readonly TicketPass[];
    event: TicketingEventSnapshot;
  }): Promise<void> {
    const count = input.passes.length;
    const tablePart = input.order.tableLabel ? ` (${input.order.tableLabel})` : "";
    const title = `Ticket confirmed · ${input.event.title}`;
    const body =
      count > 1
        ? `${count} QR passes${tablePart} are ready in your Tickets tab.`
        : `Your QR pass${tablePart} is ready in your Tickets tab.`;

    try {
      await this.repo.recordEventNotification({
        userId: input.order.userId,
        type: "ticket_confirmed",
        title,
        body,
        data: {
          type: "ticket_confirmed",
          eventId: input.event.eventId,
          orderId: input.order.id,
          orderCode: input.order.orderCode,
          passId: input.passes[0]?.id ?? null,
          tableLabel: input.order.tableLabel,
        },
        dedupeKey: `ticket-confirmed:${input.order.id}`,
      });
    } catch (err) {
      this.logger.warn(
        { err, orderId: input.order.id },
        "Failed to send ticket confirmation push notification",
      );
    }
  }

  async notifyEventUpdated(input: {
    userId: string;
    eventId: string;
    eventTitle: string;
    updatedStatus: string;
    changes: readonly EventMaterialChange[];
    revisionKey: string;
  }): Promise<void> {
    if (input.changes.length === 0) return;

    const statusLower = input.updatedStatus.toLowerCase();
    const title =
      statusLower === "cancelled"
        ? `Event cancelled · ${input.eventTitle}`
        : statusLower === "paused"
          ? `Event paused · ${input.eventTitle}`
          : `Event updated · ${input.eventTitle}`;

    const summary = input.changes
      .map((c) => `${c.label}: ${c.newValue}`)
      .join(" · ");
    const body = `Heads up! ${summary}`;

    try {
      await this.repo.recordEventNotification({
        userId: input.userId,
        type: "event_updated",
        title,
        body,
        data: {
          type: "event_updated",
          eventId: input.eventId,
          status: input.updatedStatus,
          changedFields: input.changes.map((c) => c.field),
        },
        dedupeKey: `event-updated:${input.eventId}:${input.revisionKey}:${input.userId}`,
      });
    } catch (err) {
      this.logger.warn(
        { err, eventId: input.eventId, userId: input.userId },
        "Failed to send event updated push notification",
      );
    }
  }
}
