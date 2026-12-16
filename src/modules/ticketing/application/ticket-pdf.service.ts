/**
 * APPLICATION LAYER — Event-Branded PDF Ticket Generation & Signed Email Download Links.
 *
 * Generates multi-pass or single-pass boarding-pass PDFs adopting the event banner's
 * brand colors for BOTH paid and free tickets, and verifies either JWT ownership or
 * HMAC-signed email download tokens for one-tap PDF downloads.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";
import { resolveAssignedGateLabelForTier } from "../domain/gate-checkin.js";
import type { EventTicketPalette } from "../domain/ticket-palette.js";
import {
  buildEventTicketPdf,
  type TicketPdfPassInput,
} from "../domain/ticket-pdf.js";
import type { TicketOrder, TicketPass } from "../domain/ticketing.js";
import {
  BannerThemeService,
  type EventBannerTheme,
} from "../infrastructure/banner-theme.service.js";
import { GateCheckInRepository } from "../infrastructure/gate-checkin.repository.js";
import {
  TicketingRepository,
  type TicketingEventSnapshot,
} from "../infrastructure/ticketing.repository.js";

import { isAdminActor, type TicketingActor } from "./event-access.helper.js";

export type PdfDownloadKind = "pass" | "order";

export interface GeneratedTicketPdf {
  readonly filename: string;
  readonly pdf: Buffer;
  readonly palette: EventTicketPalette;
}

const DEFAULT_PUBLIC_API_URL = "https://eventis-api.cousin-1.hubfly.app";

@Injectable()
export class TicketPdfService {
  constructor(
    private readonly repo: TicketingRepository,
    private readonly gateRepo: GateCheckInRepository,
    private readonly bannerTheme: BannerThemeService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private publicApiBaseUrl(): string {
    return (this.env.PUBLIC_API_URL ?? DEFAULT_PUBLIC_API_URL).replace(/\/+$/, "");
  }

  /** Creates a deterministic HMAC-SHA256 download token scoped to a specific pass or order. */
  createDownloadToken(kind: PdfDownloadKind, resourceId: string): string {
    return createHmac("sha256", this.env.JWT_ACCESS_SECRET)
      .update(`eventis:ticket-pdf:v1:${kind}:${resourceId}`)
      .digest("base64url");
  }

  verifyDownloadToken(
    kind: PdfDownloadKind,
    resourceId: string,
    token: string | undefined,
  ): boolean {
    if (!token || token.length < 16 || token.length > 128) return false;
    const expected = this.createDownloadToken(kind, resourceId);
    const a = Buffer.from(token);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  buildOrderDownloadUrl(orderId: string): string {
    const token = this.createDownloadToken("order", orderId);
    return `${this.publicApiBaseUrl()}/api/v1/bookings/orders/${encodeURIComponent(orderId)}/pdf?token=${encodeURIComponent(token)}`;
  }

  buildPassDownloadUrl(passId: string): string {
    const token = this.createDownloadToken("pass", passId);
    return `${this.publicApiBaseUrl()}/api/v1/bookings/${encodeURIComponent(passId)}/pdf?token=${encodeURIComponent(token)}`;
  }

  async resolveThemeForEvent(event: {
    eventId: string;
    coverImage: string | null;
  }): Promise<EventBannerTheme> {
    return this.bannerTheme.resolveForEvent(event);
  }

  async resolvePaletteForEvent(event: {
    eventId: string;
    coverImage: string | null;
  }): Promise<EventTicketPalette> {
    return this.bannerTheme.resolvePaletteForEvent(event);
  }

  async generateForOrder(input: {
    order: TicketOrder;
    passes: readonly TicketPass[];
    event: TicketingEventSnapshot;
    theme?: EventBannerTheme;
  }): Promise<GeneratedTicketPdf> {
    const [theme, eventGates] = await Promise.all([
      input.theme
        ? Promise.resolve(input.theme)
        : this.bannerTheme.resolveForEvent({
            eventId: input.event.eventId,
            coverImage: input.event.coverImage,
          }),
      this.gateRepo.listGates(input.event.eventId).catch(() => []),
    ]);

    const isFreeOrder =
      input.order.totalPriceMinor === 0n || input.order.paymentMethod === "FREE";

    const pdfPasses: TicketPdfPassInput[] = input.passes.map((pass) => ({
      eventTitle: input.event.title,
      eventDate: input.event.startDate,
      eventTime: input.event.time,
      eventEndTime: input.event.endTime,
      eventLocation: input.event.location,
      attendeeName: pass.attendeeName,
      ticketCode: pass.ticketCode,
      qrPayload: pass.qrPayload,
      tierName: pass.tierName,
      tableLabel: pass.tableLabel,
      entranceLabel: resolveAssignedGateLabelForTier(eventGates, pass.tierId),
      unitPriceMinor: pass.unitPriceMinor,
      currency: pass.currency,
      orderCode: input.order.orderCode,
      isFree: isFreeOrder || pass.unitPriceMinor === 0n,
    }));

    const pdf = buildEventTicketPdf({
      passes: pdfPasses,
      palette: theme.palette,
      bannerImage: theme.embeddedImage,
      blurredBannerImage: theme.blurredImage,
    });

    const safeCode = input.order.orderCode.replace(/[^A-Za-z0-9-_]/g, "");
    return {
      filename: `eventis-ticket-${safeCode || "pass"}.pdf`,
      pdf,
      palette: theme.palette,
    };
  }

  async downloadOrderPdf(input: {
    orderId: string;
    actor?: TicketingActor | undefined;
    token?: string | undefined;
  }): Promise<GeneratedTicketPdf> {
    const tokenValid = this.verifyDownloadToken("order", input.orderId, input.token);
    if (!tokenValid && !input.actor) {
      throw AppError.unauthenticated();
    }

    const existing = await this.repo.findOrderWithPasses(input.orderId);
    if (!existing || existing.passes.length === 0) {
      throw AppError.notFound("Ticket order");
    }

    if (!tokenValid && input.actor) {
      await this.assertCanAccess(input.actor, existing.order.userId, existing.order.eventId);
    }

    const event = await this.repo.findEventForTicketing(existing.order.eventId);
    if (!event) {
      throw AppError.notFound("Event");
    }

    return this.generateForOrder({
      order: existing.order,
      passes: existing.passes,
      event,
    });
  }

  async downloadPassPdf(input: {
    passId: string;
    actor?: TicketingActor | undefined;
    token?: string | undefined;
  }): Promise<GeneratedTicketPdf> {
    const tokenValid = this.verifyDownloadToken("pass", input.passId, input.token);
    if (!tokenValid && !input.actor) {
      throw AppError.unauthenticated();
    }

    const pass = await this.repo.findPassWithEventById(input.passId);
    if (!pass) {
      throw AppError.notFound("Ticket pass");
    }

    if (!tokenValid && input.actor) {
      await this.assertCanAccess(input.actor, pass.userId, pass.eventId);
    }

    const [theme, eventGates] = await Promise.all([
      this.bannerTheme.resolveForEvent({
        eventId: pass.eventId,
        coverImage: pass.eventCoverImage,
      }),
      this.gateRepo.listGates(pass.eventId).catch(() => []),
    ]);

    const isFree =
      pass.unitPriceMinor === 0n || pass.paymentMethod === "FREE";

    const pdf = buildEventTicketPdf({
      passes: [
        {
          eventTitle: pass.eventTitle,
          eventDate: pass.eventStartDate,
          eventTime: pass.eventTime,
          eventEndTime: pass.eventEndTime,
          eventLocation: pass.eventLocation,
          attendeeName: pass.attendeeName,
          ticketCode: pass.ticketCode,
          qrPayload: pass.qrPayload,
          tierName: pass.tierName,
          tableLabel: pass.tableLabel,
          entranceLabel: resolveAssignedGateLabelForTier(eventGates, pass.tierId),
          unitPriceMinor: pass.unitPriceMinor,
          currency: pass.currency,
          orderCode: pass.orderCode,
          isFree,
        },
      ],
      palette: theme.palette,
      bannerImage: theme.embeddedImage,
      blurredBannerImage: theme.blurredImage,
    });

    const safeCode = pass.ticketCode.replace(/[^A-Za-z0-9-_]/g, "");
    return {
      filename: `eventis-ticket-${safeCode || "pass"}.pdf`,
      pdf,
      palette: theme.palette,
    };
  }

  private async assertCanAccess(
    actor: TicketingActor,
    ownerUserId: string,
    eventId: string,
  ): Promise<void> {
    if (actor.userId === ownerUserId || isAdminActor(actor)) return;
    const event = await this.repo.findEventForTicketing(eventId);
    const isHost =
      event &&
      (event.posterId === actor.userId ||
        (event.organisationId !== null &&
          (await this.repo.isOrganisationMember(
            actor.userId,
            event.organisationId,
          ))));
    if (!isHost) {
      throw AppError.forbidden("You do not have access to this ticket");
    }
  }
}
