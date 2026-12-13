import { Injectable, Logger } from "@nestjs/common";

import {
  escapeHtml,
  renderBadge,
  renderEmailLayout,
} from "../../../infrastructure/email/email-layout.js";
import type { SendEmailInput } from "../../../infrastructure/email/email-provider.js";
import { EmailService } from "../../../infrastructure/email/email.service.js";
import type {
  EventMaterialChange,
  TicketOrder,
  TicketPass,
} from "../domain/ticketing.js";
import type { TicketingEventSnapshot } from "../infrastructure/ticketing.repository.js";

@Injectable()
export class TicketEmailService {
  private readonly logger = new Logger(TicketEmailService.name);

  constructor(private readonly email: EmailService) {}

  /**
   * Sends ticketing emails immediately via the configured provider (Brevo in
   * production) without depending on a separate BullMQ worker process, matching
   * manual-payments & auth emails. Never throws so email glitches never roll
   * back a booking or payment confirmation.
   */
  private async deliver(input: SendEmailInput, context: Record<string, unknown>): Promise<void> {
    try {
      await this.email.sendWithRetry(input, { attempts: 2, delayMs: 500 });
    } catch (err) {
      this.logger.error(
        { err, to: input.to, subject: input.subject, ...context },
        "Failed to send ticketing email",
      );
    }
  }

  async sendOrderConfirmation(input: {
    order: TicketOrder;
    passes: readonly TicketPass[];
    event: TicketingEventSnapshot;
  }): Promise<void> {
    const to = input.order.deliveryEmail?.trim();
    if (!to) return;

    const dateStr = input.event.startDate.toISOString().slice(0, 10);
    const totalLabel =
      input.order.totalPriceMinor === 0n
        ? "Free RSVP"
        : `${input.order.totalPriceMinor.toString(10)} ${input.order.currency}`;

    const guestRowsHtml = input.passes
      .map(
        (pass) => `<tr>
          <td style="padding:10px 12px;border-bottom:1px solid #eef0f4;font-size:14px;color:#111827;font-weight:bold;">${escapeHtml(pass.attendeeName)}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #eef0f4;font-size:13px;color:#4b5563;font-family:monospace;">${escapeHtml(pass.ticketCode)}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #eef0f4;font-size:13px;color:#4b5563;">${escapeHtml(pass.tableLabel ?? pass.tierName)}</td>
        </tr>`,
      )
      .join("");

    const subject = `Your Eventis pass${input.passes.length > 1 ? "es" : ""} for ${input.event.title}`;
    const cardInnerHtml = `
      <tr><td style="padding:32px 28px 16px;">
        ${renderBadge("TICKET CONFIRMED")}
        <h1 style="margin:16px 0 8px;font-size:22px;line-height:28px;color:#111827;">You're in for ${escapeHtml(input.event.title)}</h1>
        <p style="margin:0;font-size:14px;line-height:22px;color:#4b5563;">
          Order <strong>${escapeHtml(input.order.orderCode)}</strong> is confirmed. Show each guest's QR pass in the Eventis app at the entrance.
        </p>
      </td></tr>
      <tr><td style="padding:8px 28px 20px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f9fafb;border-radius:12px;padding:14px 16px;">
          <tr><td style="padding:4px 0;font-size:13px;color:#6b7280;">Date &amp; Time</td><td align="right" style="padding:4px 0;font-size:13px;color:#111827;font-weight:bold;">${escapeHtml(dateStr)} · ${escapeHtml(input.event.time)}</td></tr>
          <tr><td style="padding:4px 0;font-size:13px;color:#6b7280;">Venue</td><td align="right" style="padding:4px 0;font-size:13px;color:#111827;font-weight:bold;">${escapeHtml(input.event.location)}</td></tr>
          ${input.order.tableLabel ? `<tr><td style="padding:4px 0;font-size:13px;color:#6b7280;">Assigned Table</td><td align="right" style="padding:4px 0;font-size:13px;color:#111827;font-weight:bold;">${escapeHtml(input.order.tableLabel)}</td></tr>` : ""}
          <tr><td style="padding:4px 0;font-size:13px;color:#6b7280;">Total Paid</td><td align="right" style="padding:4px 0;font-size:13px;color:#111827;font-weight:bold;">${escapeHtml(totalLabel)}</td></tr>
        </table>
      </td></tr>
      <tr><td style="padding:0 28px 28px;">
        <p style="margin:0 0 10px;font-size:13px;font-weight:bold;color:#111827;">Guest Passes (${input.passes.length})</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #eef0f4;border-radius:10px;border-collapse:collapse;">
          <thead>
            <tr style="background:#f9fafb;">
              <th align="left" style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#6b7280;">Guest</th>
              <th align="left" style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#6b7280;">Pass Code</th>
              <th align="left" style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#6b7280;">Tier / Table</th>
            </tr>
          </thead>
          <tbody>${guestRowsHtml}</tbody>
        </table>
      </td></tr>
    `;

    const textLines = [
      `Eventis Ticket Confirmation — ${input.event.title}`,
      `Order: ${input.order.orderCode}`,
      `Date: ${dateStr} ${input.event.time}`,
      `Location: ${input.event.location}`,
      ...(input.order.tableLabel ? [`Table: ${input.order.tableLabel}`] : []),
      `Total: ${totalLabel}`,
      "",
      "Passes:",
      ...input.passes.map(
        (p) => `- ${p.attendeeName}: ${p.ticketCode} (${p.tableLabel ?? p.tierName})`,
      ),
    ];

    await this.deliver(
      {
        to,
        subject,
        html: renderEmailLayout({
          subject,
          preheader: `Your Eventis pass for ${input.event.title} (${input.order.orderCode})`,
          cardInnerHtml,
        }),
        text: textLines.join("\n"),
      },
      { orderId: input.order.id, kind: "ticket-confirmed" },
    );
  }

  async sendPassCancelled(input: {
    pass: TicketPass;
    event: TicketingEventSnapshot;
  }): Promise<void> {
    const to = input.pass.attendeeEmail?.trim();
    if (!to) return;

    const subject = `Ticket cancelled — ${input.event.title}`;
    const cardInnerHtml = `
      <tr><td style="padding:32px 28px 24px;">
        ${renderBadge("TICKET CANCELLED")}
        <h1 style="margin:16px 0 8px;font-size:22px;line-height:28px;color:#111827;">Pass ${escapeHtml(input.pass.ticketCode)} cancelled</h1>
        <p style="margin:0;font-size:14px;line-height:22px;color:#4b5563;">
          Your pass for <strong>${escapeHtml(input.event.title)}</strong> (${escapeHtml(input.pass.attendeeName)}) has been cancelled and is no longer valid at the entrance.
        </p>
      </td></tr>
    `;

    await this.deliver(
      {
        to,
        subject,
        html: renderEmailLayout({
          subject,
          preheader: `Ticket ${input.pass.ticketCode} for ${input.event.title} was cancelled`,
          cardInnerHtml,
        }),
        text: `Your Eventis pass ${input.pass.ticketCode} for ${input.event.title} (${input.pass.attendeeName}) has been cancelled.`,
      },
      { passId: input.pass.id, kind: "ticket-cancelled" },
    );
  }

  async sendEventUpdatedNotice(input: {
    to: string;
    attendeeName: string;
    eventId: string;
    eventTitle: string;
    orderCode: string;
    changes: readonly EventMaterialChange[];
    updatedStartDate: Date;
    updatedTime: string;
    updatedEndTime: string | null;
    updatedLocation: string;
    updatedStatus: string;
    revisionKey: string;
  }): Promise<void> {
    const to = input.to.trim();
    if (!to || input.changes.length === 0) return;

    const statusLower = input.updatedStatus.toLowerCase();
    const badgeLabel =
      statusLower === "cancelled"
        ? "EVENT CANCELLED"
        : statusLower === "paused"
          ? "EVENT PAUSED"
          : "EVENT UPDATED";
    const headline =
      statusLower === "cancelled"
        ? `${input.eventTitle} has been cancelled`
        : statusLower === "paused"
          ? `${input.eventTitle} has been paused`
          : `Schedule or venue updated for ${input.eventTitle}`;
    const subject = `${badgeLabel === "EVENT UPDATED" ? "Update" : badgeLabel}: ${input.eventTitle}`;

    const changeRowsHtml = input.changes
      .map(
        (change) => `<tr>
          <td style="padding:10px 12px;border-bottom:1px solid #eef0f4;font-size:13px;font-weight:bold;color:#111827;">${escapeHtml(change.label)}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #eef0f4;font-size:13px;color:#9ca3af;text-decoration:line-through;">${escapeHtml(change.oldValue)}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #eef0f4;font-size:13px;font-weight:bold;color:#111827;">${escapeHtml(change.newValue)}</td>
        </tr>`,
      )
      .join("");

    const dateStr = input.updatedStartDate.toISOString().slice(0, 10);
    const timeSummary = input.updatedEndTime
      ? `${input.updatedTime} – ${input.updatedEndTime}`
      : input.updatedTime;

    const cardInnerHtml = `
      <tr><td style="padding:32px 28px 16px;">
        ${renderBadge(badgeLabel)}
        <h1 style="margin:16px 0 8px;font-size:22px;line-height:28px;color:#111827;">${escapeHtml(headline)}</h1>
        <p style="margin:0;font-size:14px;line-height:22px;color:#4b5563;">
          Hi ${escapeHtml(input.attendeeName)}, the organiser updated an event for your booking <strong>${escapeHtml(input.orderCode)}</strong>. Here is what changed:
        </p>
      </td></tr>
      <tr><td style="padding:8px 28px 20px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #eef0f4;border-radius:10px;border-collapse:collapse;">
          <thead>
            <tr style="background:#f9fafb;">
              <th align="left" style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#6b7280;">Detail</th>
              <th align="left" style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#6b7280;">Previous</th>
              <th align="left" style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#6b7280;">Updated</th>
            </tr>
          </thead>
          <tbody>${changeRowsHtml}</tbody>
        </table>
      </td></tr>
      <tr><td style="padding:0 28px 28px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f9fafb;border-radius:12px;padding:14px 16px;">
          <tr><td style="padding:4px 0;font-size:13px;color:#6b7280;">Current Date &amp; Time</td><td align="right" style="padding:4px 0;font-size:13px;color:#111827;font-weight:bold;">${escapeHtml(dateStr)} · ${escapeHtml(timeSummary)}</td></tr>
          <tr><td style="padding:4px 0;font-size:13px;color:#6b7280;">Current Venue</td><td align="right" style="padding:4px 0;font-size:13px;color:#111827;font-weight:bold;">${escapeHtml(input.updatedLocation)}</td></tr>
        </table>
      </td></tr>
    `;

    const textLines = [
      `${headline}`,
      `Order: ${input.orderCode}`,
      "",
      "What changed:",
      ...input.changes.map(
        (c) => `- ${c.label}: ${c.oldValue} -> ${c.newValue}`,
      ),
      "",
      `Current Date & Time: ${dateStr} ${timeSummary}`,
      `Current Venue: ${input.updatedLocation}`,
    ];

    await this.deliver(
      {
        to,
        subject,
        html: renderEmailLayout({
          subject,
          preheader: `${headline} — review the updated details for ${input.orderCode}`,
          cardInnerHtml,
        }),
        text: textLines.join("\n"),
      },
      { eventId: input.eventId, kind: "event-updated" },
    );
  }
}
