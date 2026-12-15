import { Injectable, Logger } from "@nestjs/common";

import {
  escapeHtml,
  renderBadge,
  renderEmailLayout,
} from "../../../infrastructure/email/email-layout.js";
import type { EmailAttachment, SendEmailInput } from "../../../infrastructure/email/email-provider.js";
import { EmailService } from "../../../infrastructure/email/email.service.js";
import { fallbackEventPalette } from "../domain/ticket-palette.js";
import type {
  EventMaterialChange,
  TicketOrder,
  TicketPass,
} from "../domain/ticketing.js";
import type { TicketingEventSnapshot } from "../infrastructure/ticketing.repository.js";

import { TicketPdfService } from "./ticket-pdf.service.js";

@Injectable()
export class TicketEmailService {
  private readonly logger = new Logger(TicketEmailService.name);

  constructor(
    private readonly email: EmailService,
    private readonly ticketPdf: TicketPdfService,
  ) {}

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
        : `${Number(input.order.totalPriceMinor).toLocaleString("en-US")} ${input.order.currency}`;

    // Build the event-branded PDF ticket (adopting the event banner's exact colors)
    // and attach it directly to the email + include one-tap download links.
    let palette = fallbackEventPalette(input.event.coverImage ?? input.event.eventId);
    const attachments: EmailAttachment[] = [];
    try {
      const generated = await this.ticketPdf.generateForOrder({
        order: input.order,
        passes: input.passes,
        event: input.event,
      });
      palette = generated.palette;
      attachments.push({
        name: generated.filename,
        contentBase64: generated.pdf.toString("base64"),
      });
    } catch (err) {
      this.logger.warn(
        { err, orderId: input.order.id },
        "Could not generate PDF ticket attachment; sending HTML confirmation with download link",
      );
    }

    const isFree = input.order.totalPriceMinor === 0n;
    const isMulti = input.passes.length > 1;
    const primaryGuestName = (input.passes[0]?.attendeeName ?? "").trim();
    const firstName = primaryGuestName.split(/\s+/)[0] || "there";

    const orderPdfUrl = this.ticketPdf.buildOrderDownloadUrl(input.order.id);
    const tierBadgeLabel = isFree
      ? "FREE RSVP"
      : `${(input.passes[0]?.tierName ?? "TICKET").toUpperCase()} · ${totalLabel}`;

    const guestRowsHtml = input.passes
      .map((pass) => {
        const passPdfUrl = this.ticketPdf.buildPassDownloadUrl(pass.id);
        return `<tr>
          <td style="padding:10px 12px;border-bottom:1px solid #eef0f4;font-size:13px;color:#111827;font-weight:bold;">${escapeHtml(pass.attendeeName)}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #eef0f4;font-size:12px;color:#4b5563;font-family:monospace;">${escapeHtml(pass.ticketCode)}</td>
          <td style="padding:10px 12px;border-bottom:1px solid #eef0f4;font-size:12px;color:#4b5563;">${escapeHtml(pass.tableLabel ?? pass.tierName)}</td>
          <td align="right" style="padding:10px 12px;border-bottom:1px solid #eef0f4;font-size:12px;">
            <a href="${escapeHtml(passPdfUrl)}" style="color:${palette.accentSecondary};font-weight:bold;text-decoration:none;">PDF</a>
          </td>
        </tr>`;
      })
      .join("");

    const bannerPreviewHtml = input.event.coverImage
      ? `<img src="${escapeHtml(input.event.coverImage)}" alt="${escapeHtml(input.event.title)}" width="464" style="display:block;width:100%;max-height:176px;object-fit:cover;border-radius:14px;border:1px solid ${palette.accentPrimary};margin-bottom:16px;" />`
      : "";

    const ticketNoun = isFree ? "pass" : isMulti ? `${input.passes.length} tickets` : "ticket";
    const subject = isFree
      ? `Spot reserved! Collect your Eventis pass for ${input.event.title}`
      : `You're in! Collect your Eventis ${ticketNoun} for ${input.event.title}`;

    const introLine = isFree
      ? `Your spot for <strong>${escapeHtml(input.event.title)}</strong> is officially reserved!`
      : `Thank you for booking with Eventis — your ${isMulti ? `${input.passes.length} tickets` : "ticket"} for <strong>${escapeHtml(input.event.title)}</strong> ${isMulti ? "are" : "is"} confirmed and ready to collect.`;

    const collectLine = isFree
      ? `Your official event-branded PDF pass is attached right to this email, or you can collect it anytime with one tap below.`
      : `Your official event-branded PDF ${isMulti ? "tickets are" : "ticket is"} attached right to this email, or you can collect ${isMulti ? "them" : "it"} anytime with one tap below.`;

    const ctaLabel = isFree
      ? "Collect Your PDF Pass"
      : isMulti
        ? `Collect Your ${input.passes.length} PDF Tickets`
        : "Collect Your PDF Ticket";

    const cardInnerHtml = `
      <tr><td style="background:${palette.bgDeep};padding:24px 26px 22px;">
        ${bannerPreviewHtml}
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td>
              <span style="display:inline-block;padding:5px 11px;border-radius:999px;background:${palette.accentPrimary};color:${palette.textOnPrimary};font-size:11px;font-weight:bold;letter-spacing:0.5px;">
                ${escapeHtml(dateStr)} · ${escapeHtml(input.event.time)}
              </span>
              <span style="display:inline-block;margin-left:6px;padding:5px 11px;border-radius:999px;background:${palette.accentSecondary};color:${palette.textOnSecondary};font-size:11px;font-weight:bold;letter-spacing:0.5px;">
                ${escapeHtml(tierBadgeLabel)}
              </span>
            </td>
          </tr>
        </table>
        <h1 style="margin:14px 0 4px;font-size:21px;line-height:27px;color:#FFFFFF;">${escapeHtml(input.event.title)}</h1>
        <p style="margin:0;font-size:13px;line-height:20px;color:#E5E7EB;">
          ${escapeHtml(input.event.location)}
        </p>
      </td></tr>
      <tr><td style="padding:24px 26px 14px;">
        <p style="margin:0 0 10px;font-size:15px;line-height:22px;color:#111827;font-weight:bold;">
          Hello ${escapeHtml(firstName)},
        </p>
        <p style="margin:0 0 10px;font-size:14px;line-height:22px;color:#374151;">
          ${introLine}
        </p>
        <p style="margin:0 0 18px;font-size:14px;line-height:22px;color:#374151;">
          ${collectLine}
        </p>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td style="border-radius:999px;background:${palette.accentPrimary};">
              <a href="${escapeHtml(orderPdfUrl)}" style="display:inline-block;padding:12px 24px;border-radius:999px;background:${palette.accentPrimary};color:${palette.textOnPrimary};font-size:14px;font-weight:bold;text-decoration:none;">
                ${escapeHtml(ctaLabel)}
              </a>
            </td>
          </tr>
        </table>
        <p style="margin:14px 0 0;font-size:12px;line-height:18px;color:#6b7280;">
          At the entrance, simply show the QR code on your phone or printed PDF — your pass scans even without internet.
        </p>
      </td></tr>
      <tr><td style="padding:8px 26px 14px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f9fafb;border-radius:12px;padding:12px 14px;">
          <tr><td style="padding:4px 0;font-size:13px;color:#6b7280;">Order Reference</td><td align="right" style="padding:4px 0;font-size:13px;color:#111827;font-weight:bold;font-family:monospace;">${escapeHtml(input.order.orderCode)}</td></tr>
          <tr><td style="padding:4px 0;font-size:13px;color:#6b7280;">Date &amp; Time</td><td align="right" style="padding:4px 0;font-size:13px;color:#111827;font-weight:bold;">${escapeHtml(dateStr)} · ${escapeHtml(input.event.time)}</td></tr>
          <tr><td style="padding:4px 0;font-size:13px;color:#6b7280;">Venue</td><td align="right" style="padding:4px 0;font-size:13px;color:#111827;font-weight:bold;">${escapeHtml(input.event.location)}</td></tr>
          ${input.order.tableLabel ? `<tr><td style="padding:4px 0;font-size:13px;color:#6b7280;">Assigned Table</td><td align="right" style="padding:4px 0;font-size:13px;color:#111827;font-weight:bold;">${escapeHtml(input.order.tableLabel)}</td></tr>` : ""}
          <tr><td style="padding:4px 0;font-size:13px;color:#6b7280;">Total</td><td align="right" style="padding:4px 0;font-size:13px;color:#111827;font-weight:bold;">${escapeHtml(totalLabel)}</td></tr>
        </table>
      </td></tr>
      <tr><td style="padding:0 26px 18px;">
        <p style="margin:0 0 8px;font-size:13px;font-weight:bold;color:#111827;">Guest Passes (${input.passes.length})</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #eef0f4;border-radius:10px;border-collapse:collapse;">
          <thead>
            <tr style="background:#f9fafb;">
              <th align="left" style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#6b7280;">Guest</th>
              <th align="left" style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#6b7280;">Pass Code</th>
              <th align="left" style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#6b7280;">Tier / Table</th>
              <th align="right" style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#6b7280;">Ticket</th>
            </tr>
          </thead>
          <tbody>${guestRowsHtml}</tbody>
        </table>
      </td></tr>
      <tr><td style="padding:4px 26px 26px;">
        <p style="margin:0;font-size:13px;line-height:20px;color:#4b5563;">
          See you there,<br/>
          <strong style="color:#111827;">The Eventis Team</strong>
        </p>
      </td></tr>
    `;

    const textLines = [
      `Hello ${firstName},`,
      "",
      isFree
        ? `Your spot for ${input.event.title} is officially reserved!`
        : `Thank you for booking with Eventis — your ${ticketNoun} for ${input.event.title} ${isMulti ? "are" : "is"} confirmed and ready to collect.`,
      `Your official PDF ${isFree ? "pass" : isMulti ? "tickets are" : "ticket is"} attached to this email, or collect anytime here: ${orderPdfUrl}`,
      "",
      `Order: ${input.order.orderCode}`,
      `Date: ${dateStr} ${input.event.time}`,
      `Venue: ${input.event.location}`,
      ...(input.order.tableLabel ? [`Table: ${input.order.tableLabel}`] : []),
      `Total: ${totalLabel}`,
      "",
      "Passes:",
      ...input.passes.map(
        (p) => `- ${p.attendeeName}: ${p.ticketCode} (${p.tableLabel ?? p.tierName})`,
      ),
      "",
      "Show the QR code on your phone or printed PDF at the entrance.",
      "",
      "See you there,",
      "The Eventis Team",
    ];

    await this.deliver(
      {
        to,
        subject,
        html: renderEmailLayout({
          subject,
          preheader: `Your PDF ticket for ${input.event.title} (${input.order.orderCode}) is attached`,
          cardInnerHtml,
        }),
        text: textLines.join("\n"),
        ...(attachments.length > 0 ? { attachments } : {}),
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

  /**
   * Sends a secure invitation or access-reset email to a TICKET_SCANNER staff member.
   * Never sends plain-text passwords — provides a one-time password setup link + scanner login URL.
   */
  async sendScannerStaffInvite(input: {
    to: string;
    staffName: string;
    organiserName: string;
    eventTitles: readonly string[];
    loginUrl: string;
    acceptInviteUrl?: string | null;
    isReset?: boolean;
    isExistingEventisAccount?: boolean;
  }): Promise<void> {
    const to = input.to.trim();
    if (!to) return;

    const subject = input.isReset
      ? "Eventis Ticket Scanner — Reset Your Scanner Access"
      : "You're Invited as Eventis Ticket Scanning Staff";

    const eventsListHtml =
      input.eventTitles.length > 0
        ? `<ul style="margin:8px 0 0;padding-left:18px;color:#111827;font-size:13px;line-height:22px;">${input.eventTitles
            .map((t) => `<li><strong>${escapeHtml(t)}</strong></li>`)
            .join("")}</ul>`
        : `<p style="margin:6px 0 0;font-size:13px;color:#4b5563;">Events assigned by ${escapeHtml(input.organiserName)} will appear on your scanner dashboard.</p>`;

    const primaryUrl = input.acceptInviteUrl ?? input.loginUrl;
    const primaryLabel = input.acceptInviteUrl
      ? input.isReset
        ? "Set New Scanner Password"
        : "Activate Scanner Account"
      : "Open Eventis Ticket Scanner";

    const accountNote = input.isExistingEventisAccount
      ? "Your existing Eventis account was granted restricted TICKET_SCANNER permissions — your existing Eventis login was not changed. You can set a dedicated scanner password using the button below or sign in directly at the scanner website."
      : "Click the button below to create your secure scanner password. For your security, passwords are never sent by email and this setup link expires in 72 hours.";

    const cardInnerHtml = `
      <tr><td style="padding:32px 28px 16px;">
        ${renderBadge("TICKET SCANNER ACCESS")}
        <h1 style="margin:16px 0 8px;font-size:22px;line-height:28px;color:#111827;">
          Hello ${escapeHtml(input.staffName || "there")},
        </h1>
        <p style="margin:0;font-size:14px;line-height:22px;color:#4b5563;">
          <strong>${escapeHtml(input.organiserName)}</strong> ${input.isReset ? "reset your Ticket Scanner access" : "assigned you as Ticket Scanning Staff"} on Eventis.
        </p>
      </td></tr>
      <tr><td style="padding:4px 28px 16px;">
        <div style="background:#f9fafb;border:1px solid #eef0f4;border-radius:12px;padding:14px 16px;">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.6px;color:#6b7280;font-weight:bold;">Assigned Events</div>
          ${eventsListHtml}
        </div>
      </td></tr>
      <tr><td style="padding:4px 28px 16px;">
        <p style="margin:0;font-size:13px;line-height:21px;color:#4b5563;">
          ${escapeHtml(accountNote)}
        </p>
      </td></tr>
      <tr><td align="center" style="padding:8px 28px 20px;">
        <a href="${escapeHtml(primaryUrl)}" style="display:inline-block;background:#F5B82E;color:#141108;font-weight:bold;font-size:14px;padding:13px 26px;border-radius:999px;text-decoration:none;">
          ${escapeHtml(primaryLabel)}
        </a>
      </td></tr>
      <tr><td style="padding:0 28px 28px;">
        <p style="margin:0;font-size:12px;line-height:19px;color:#6b7280;text-align:center;">
          Scanner Website Login: <a href="${escapeHtml(input.loginUrl)}" style="color:#b45309;font-weight:bold;text-decoration:none;">${escapeHtml(input.loginUrl)}</a>
        </p>
      </td></tr>
    `;

    const textLines = [
      `Hello ${input.staffName || "there"},`,
      "",
      `${input.organiserName} ${input.isReset ? "reset your Ticket Scanner access" : "invited you as Ticket Scanning Staff"} on Eventis.`,
      ...(input.eventTitles.length > 0
        ? ["", "Assigned events:", ...input.eventTitles.map((t) => `- ${t}`)]
        : []),
      "",
      accountNote,
      "",
      ...(input.acceptInviteUrl ? [`Activate / Set Password: ${input.acceptInviteUrl}`] : []),
      `Scanner Login URL: ${input.loginUrl}`,
    ];

    await this.deliver(
      {
        to,
        subject,
        html: renderEmailLayout({
          subject,
          preheader: `Your Eventis Ticket Scanner access from ${input.organiserName}`,
          cardInnerHtml,
        }),
        text: textLines.join("\n"),
      },
      { kind: input.isReset ? "scanner-staff-reset" : "scanner-staff-invite" },
    );
  }
}
