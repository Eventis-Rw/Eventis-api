import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { FastifyReply } from "fastify";

import { CurrentUser } from "../../../common/decorators/current-user.decorator.js";
import { AppError } from "../../../common/errors/app-error.js";
import {
  AuthGuard,
  OptionalAuth,
  Public,
  type AuthenticatedUser,
} from "../../../common/guards/auth.guard.js";
import { RolesGuard } from "../../../common/guards/roles.guard.js";
import { zodPipe } from "../../../common/pipes/zod-validation.pipe.js";
import { GateCheckInService } from "../application/gate-checkin.service.js";
import { TableHoldService } from "../application/table-hold.service.js";
import { TicketCheckInService } from "../application/ticket-checkin.service.js";
import { TicketCheckoutService } from "../application/ticket-checkout.service.js";
import { TicketPdfService } from "../application/ticket-pdf.service.js";
import { TicketingConfigService } from "../application/ticketing-config.service.js";
import { VenueLayoutService } from "../application/venue-layout.service.js";
import {
  toGuestSummaryWire,
  toSavedVenueTemplateWire,
  toTicketHoldWire,
  toTicketOrderWire,
  toTicketPassWire,
  toTicketPassWithEventWire,
  toTicketPaymentIntentWire,
  toTicketingConfigWire,
  toVenueDashboardWire,
  toVenueItemWire,
  toVenueLayoutWire,
} from "../mappers/ticketing.mapper.js";

import {
  checkInScanDto,
  checkoutBookingDto,
  createTableHoldDto,
  manualCheckInDto,
  upsertTicketingConfigDto,
  type CheckInScanDto,
  type CheckoutBookingDto,
  type CreateTableHoldDto,
  type ManualCheckInDto,
  type UpsertTicketingConfigDto,
} from "./dto/ticketing.dto.js";
import {
  createVenueTemplateDto,
  duplicateVenueTemplateDto,
  importVenueTemplateDto,
  listVenueTemplatesQueryDto,
  refundOrderDto,
  toggleVenueBlockDto,
  updateVenueTemplateDto,
  upsertVenueLayoutDto,
  venueDashboardQueryDto,
  type CreateVenueTemplateDto,
  type DuplicateVenueTemplateDto,
  type ImportVenueTemplateDto,
  type ListVenueTemplatesQueryDto,
  type RefundOrderDto,
  type ToggleVenueBlockDto,
  type UpdateVenueTemplateDto,
  type UpsertVenueLayoutDto,
  type VenueDashboardQueryDto,
} from "./dto/venue-layout.dto.js";

function requireUser(user: AuthenticatedUser | undefined): AuthenticatedUser {
  if (!user) throw AppError.unauthenticated();
  return user;
}

@Controller({ version: "1" })
@UseGuards(AuthGuard, RolesGuard)
export class TicketingController {
  constructor(
    private readonly configService: TicketingConfigService,
    private readonly venueLayoutService: VenueLayoutService,
    private readonly tableHoldService: TableHoldService,
    private readonly checkoutService: TicketCheckoutService,
    private readonly checkInService: TicketCheckInService,
    private readonly gateCheckInService: GateCheckInService,
    private readonly ticketPdfService: TicketPdfService,
  ) {}

  /** Public Ed25519 signing key for offline door-scanner QR verification (ADR 0008). */
  @Public()
  @Get("ticketing/public-key")
  getPublicKey() {
    const info = this.checkInService.getPublicSigningKey();
    return {
      algorithm: info.algorithm,
      key_version: info.keyVersion,
      public_key_spki_base64: info.publicKeySpkiBase64,
    };
  }

  /** Returns attended/checked-in/hosted event counts for a user's profile card. */
  @Get("ticketing/users/:userId/stats")
  async getUserAttendanceStats(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("userId") userId: string,
  ) {
    requireUser(user);
    const stats = await this.checkInService.getUserAttendanceStats(userId);
    return {
      user_id: stats.userId,
      attended_events_count: stats.attendedEventsCount,
      checked_in_events_count: stats.checkedInEventsCount,
      hosted_events_count: stats.hostedEventsCount,
    };
  }

  // ---------- Event Ticketing Config & Tiers ----------

  @OptionalAuth()
  @Get("events/:eventId/ticketing")
  async getEventTicketing(@Param("eventId") eventId: string) {
    const { config, activeHoldsByTierId } =
      await this.configService.getForEvent(eventId);
    return {
      ticketing: toTicketingConfigWire(config, activeHoldsByTierId),
    };
  }

  @Put("events/:eventId/ticketing")
  async saveEventTicketing(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Body(zodPipe(upsertTicketingConfigDto)) body: UpsertTicketingConfigDto,
  ) {
    const me = requireUser(user);
    const { config, activeHoldsByTierId } = await this.configService.saveForEvent(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      body,
    );
    return {
      ticketing: toTicketingConfigWire(config, activeHoldsByTierId),
    };
  }

  // ---------- 2D / 3D Venue Layouts & Reusable Templates ----------

  @OptionalAuth()
  @Get("events/:eventId/venue-layout")
  async getVenueLayout(@Param("eventId") eventId: string) {
    const result = await this.venueLayoutService.getForEvent(eventId);
    if (!result) {
      return { venue_layout: null };
    }
    return {
      venue_layout: toVenueLayoutWire(
        result.layout,
        result.activeHoldsByItemId,
        result.summary,
        {
          pendingPaymentByItemId: result.pendingPaymentByItemId,
          heldSeatIds: result.heldSeatIds,
          pendingPaymentSeatIds: result.pendingPaymentSeatIds,
        },
      ),
    };
  }

  @Put("events/:eventId/venue-layout")
  async saveVenueLayout(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Body(zodPipe(upsertVenueLayoutDto)) body: UpsertVenueLayoutDto,
  ) {
    const me = requireUser(user);
    const result = await this.venueLayoutService.saveForEvent(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      body,
    );
    return {
      venue_layout: toVenueLayoutWire(
        result.layout,
        result.activeHoldsByItemId,
        result.summary,
        {
          pendingPaymentByItemId: result.pendingPaymentByItemId,
          heldSeatIds: result.heldSeatIds,
          pendingPaymentSeatIds: result.pendingPaymentSeatIds,
        },
      ),
    };
  }

  @Delete("events/:eventId/venue-layout")
  @HttpCode(204)
  async deleteVenueLayout(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
  ): Promise<void> {
    const me = requireUser(user);
    await this.venueLayoutService.deleteForEvent(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
    );
  }

  @Post("events/:eventId/venue-layout/import-template")
  async importVenueTemplateToEvent(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Body(zodPipe(importVenueTemplateDto)) body: ImportVenueTemplateDto,
  ) {
    const me = requireUser(user);
    const result = await this.venueLayoutService.importTemplateToEvent(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      body,
    );
    return {
      venue_layout: toVenueLayoutWire(
        result.layout,
        result.activeHoldsByItemId,
        result.summary,
        {
          pendingPaymentByItemId: result.pendingPaymentByItemId,
          heldSeatIds: result.heldSeatIds,
          pendingPaymentSeatIds: result.pendingPaymentSeatIds,
        },
      ),
    };
  }

  @Patch("events/:eventId/venue-layout/items/:itemId/block")
  async toggleVenueItemBlock(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Param("itemId") itemId: string,
    @Body(zodPipe(toggleVenueBlockDto)) body: ToggleVenueBlockDto,
  ) {
    const me = requireUser(user);
    const item = await this.venueLayoutService.toggleBlock(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      itemId,
      body,
    );
    return { item: toVenueItemWire(item) };
  }

  @Get("events/:eventId/venue-dashboard")
  async getVenueDashboard(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Query(zodPipe(venueDashboardQueryDto)) query: VenueDashboardQueryDto,
  ) {
    const me = requireUser(user);
    const stats = await this.venueLayoutService.getDashboard(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      query,
    );
    return { dashboard: toVenueDashboardWire(stats) };
  }

  @Get("venues/templates")
  async listVenueTemplates(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query(zodPipe(listVenueTemplatesQueryDto)) query: ListVenueTemplatesQueryDto,
  ) {
    const me = requireUser(user);
    const templates = await this.venueLayoutService.listTemplates(
      { userId: me.userId, role: me.role, roles: me.roles },
      query,
    );
    return {
      templates: templates.map(toSavedVenueTemplateWire),
    };
  }

  @Post("venues/templates")
  async createVenueTemplate(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body(zodPipe(createVenueTemplateDto)) body: CreateVenueTemplateDto,
  ) {
    const me = requireUser(user);
    const template = await this.venueLayoutService.saveTemplate(
      { userId: me.userId, role: me.role, roles: me.roles },
      body,
    );
    return {
      template: toSavedVenueTemplateWire(template),
    };
  }

  @Patch("venues/templates/:templateId")
  async updateVenueTemplate(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("templateId") templateId: string,
    @Body(zodPipe(updateVenueTemplateDto)) body: UpdateVenueTemplateDto,
  ) {
    const me = requireUser(user);
    const template = await this.venueLayoutService.updateTemplate(
      { userId: me.userId, role: me.role, roles: me.roles },
      templateId,
      body,
    );
    return {
      template: toSavedVenueTemplateWire(template),
    };
  }

  @Post("venues/templates/:templateId/duplicate")
  async duplicateVenueTemplate(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("templateId") templateId: string,
    @Body(zodPipe(duplicateVenueTemplateDto)) body: DuplicateVenueTemplateDto,
  ) {
    const me = requireUser(user);
    const template = await this.venueLayoutService.duplicateTemplate(
      { userId: me.userId, role: me.role, roles: me.roles },
      templateId,
      body.name,
    );
    return {
      template: toSavedVenueTemplateWire(template),
    };
  }

  @Delete("venues/templates/:templateId")
  @HttpCode(204)
  async deleteVenueTemplate(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("templateId") templateId: string,
  ): Promise<void> {
    const me = requireUser(user);
    await this.venueLayoutService.deleteTemplate(
      { userId: me.userId, role: me.role, roles: me.roles },
      templateId,
    );
  }

  // ---------- Atomic Table / Seat Holds ----------

  @Post("events/:eventId/table-holds")
  async createTableHold(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Body(zodPipe(createTableHoldDto)) body: CreateTableHoldDto,
  ) {
    const me = requireUser(user);
    const hold = await this.tableHoldService.createHold({
      userId: me.userId,
      eventId,
      tableId: body.tableId,
      tierId: body.tierId,
      seatIds: body.seatIds,
      quantity: body.quantity,
    });
    return { hold: toTicketHoldWire(hold) };
  }

  @Delete("table-holds/:holdId")
  @HttpCode(204)
  async releaseTableHold(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("holdId") holdId: string,
  ): Promise<void> {
    const me = requireUser(user);
    await this.tableHoldService.releaseHold(me.userId, holdId);
  }

  // ---------- Checkout, Bookings & Passes ----------

  @Post("bookings")
  async checkout(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Body(zodPipe(checkoutBookingDto)) body: CheckoutBookingDto,
  ) {
    const me = requireUser(user);
    const result = await this.checkoutService.checkout({
      userId: me.userId,
      eventId: body.eventId,
      tierId: body.tierId,
      tableId: body.tableId,
      sectionName: body.sectionName,
      seatIds: body.seatIds,
      seatLabels: body.seatLabels,
      holdId: body.holdId,
      quantity: body.quantity,
      attendeeName: body.attendeeName,
      guestNames: body.guestNames,
      deliveryEmail: body.deliveryEmail,
      attendeePhone: body.attendeePhone,
      paymentMethod: body.paymentMethod,
      idempotencyKey: idempotencyKey ?? body.idempotencyKey,
    });
    return {
      order: toTicketOrderWire(result.order),
      passes: result.passes.map(toTicketPassWire),
      payment_intent: result.paymentIntent
        ? toTicketPaymentIntentWire(result.paymentIntent)
        : null,
      message: result.message,
    };
  }

  @Post("events/:eventId/bookings/:orderId/refund")
  async refundOrder(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Param("orderId") orderId: string,
    @Body(zodPipe(refundOrderDto)) body: RefundOrderDto,
  ) {
    const me = requireUser(user);
    const order = await this.checkoutService.refundOrder(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      orderId,
      body.reason,
    );
    return { order: toTicketOrderWire(order) };
  }

  @Get("bookings/me")
  async listMyBookings(@CurrentUser() user: AuthenticatedUser | undefined) {
    const me = requireUser(user);
    const passes = await this.checkoutService.listMyPasses(me.userId);
    const uniqueEvents = new Map<string, string | null>();
    for (const pass of passes) {
      if (!uniqueEvents.has(pass.eventId)) {
        uniqueEvents.set(pass.eventId, pass.eventCoverImage);
      }
    }
    const eventIds = [...uniqueEvents.keys()];
    const [paletteEntries, gatesByEventId] = await Promise.all([
      Promise.all(
        [...uniqueEvents.entries()].map(async ([eventId, coverImage]) => [
          eventId,
          await this.ticketPdfService.resolvePaletteForEvent({ eventId, coverImage }),
        ] as const),
      ),
      this.gateCheckInService.resolveGateLabelsForEventIds(eventIds),
    ]);
    const palettesByEventId = new Map(paletteEntries);
    return {
      passes: passes.map((pass) =>
        toTicketPassWithEventWire(
          pass,
          palettesByEventId.get(pass.eventId),
          this.gateCheckInService.resolveAssignedGateLabel(
            gatesByEventId.get(pass.eventId),
            pass.tierId,
          ),
        ),
      ),
    };
  }

  @Get("bookings/orders/:orderId/status")
  async orderStatus(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("orderId") orderId: string,
  ) {
    const me = requireUser(user);
    const result = await this.checkoutService.reconcileOrderPayment(
      me.userId,
      orderId,
    );
    return {
      order: toTicketOrderWire(result.order),
      passes: result.passes.map(toTicketPassWire),
      payment_intent: result.paymentIntent
        ? toTicketPaymentIntentWire(result.paymentIntent)
        : null,
      message: result.message,
    };
  }

  @OptionalAuth()
  @Get("bookings/orders/:orderId/pdf")
  async downloadOrderPdf(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("orderId") orderId: string,
    @Query("token") token: string | undefined,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const generated = await this.ticketPdfService.downloadOrderPdf({
      orderId,
      actor: user
        ? { userId: user.userId, role: user.role, roles: user.roles }
        : undefined,
      token,
    });
    reply
      .header("Content-Type", "application/pdf")
      .header(
        "Content-Disposition",
        `attachment; filename="${generated.filename}"`,
      )
      .header("Cache-Control", "private, max-age=300")
      .send(generated.pdf);
  }

  @OptionalAuth()
  @Get("bookings/:id/pdf")
  async downloadPassPdf(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("id") id: string,
    @Query("token") token: string | undefined,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const generated = await this.ticketPdfService.downloadPassPdf({
      passId: id,
      actor: user
        ? { userId: user.userId, role: user.role, roles: user.roles }
        : undefined,
      token,
    });
    reply
      .header("Content-Type", "application/pdf")
      .header(
        "Content-Disposition",
        `attachment; filename="${generated.filename}"`,
      )
      .header("Cache-Control", "private, max-age=300")
      .send(generated.pdf);
  }

  @Get("bookings/:id")
  async getBooking(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("id") id: string,
  ) {
    const me = requireUser(user);
    const pass = await this.checkoutService.getPassForUser(
      { userId: me.userId, role: me.role, roles: me.roles },
      id,
    );
    const [palette, gatesByEventId] = await Promise.all([
      this.ticketPdfService.resolvePaletteForEvent({
        eventId: pass.eventId,
        coverImage: pass.eventCoverImage,
      }),
      this.gateCheckInService.resolveGateLabelsForEventIds([pass.eventId]),
    ]);
    return {
      pass: toTicketPassWithEventWire(
        pass,
        palette,
        this.gateCheckInService.resolveAssignedGateLabel(
          gatesByEventId.get(pass.eventId),
          pass.tierId,
        ),
      ),
    };
  }

  @Delete("bookings/:id")
  async cancelBooking(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("id") id: string,
  ) {
    const me = requireUser(user);
    const pass = await this.checkoutService.cancelPass(
      { userId: me.userId, role: me.role, roles: me.roles },
      id,
    );
    return {
      pass: toTicketPassWire(pass),
    };
  }

  // ---------- Organizer Guest List & Door Check-In ----------

  @Get("events/:eventId/guests")
  async listEventGuests(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
  ) {
    const me = requireUser(user);
    const result = await this.checkInService.listEventGuests(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
    );
    return {
      guests: result.passes.map(toTicketPassWire),
      summary: toGuestSummaryWire(result.summary),
    };
  }

  @Post("events/:eventId/check-in")
  async scanCheckIn(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("eventId") eventId: string,
    @Body(zodPipe(checkInScanDto)) body: CheckInScanDto,
  ) {
    const me = requireUser(user);
    const result = await this.checkInService.scanAndCheckIn(
      { userId: me.userId, role: me.role, roles: me.roles },
      eventId,
      body,
    );
    return {
      outcome: result.kind,
      pass: result.pass ? toTicketPassWire(result.pass) : null,
      scanned_event_id: result.scannedEventId ?? null,
      ticket_code: result.ticketCode ?? null,
    };
  }

  @Post("bookings/:id/check-in")
  async manualCheckIn(
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param("id") id: string,
    @Body(zodPipe(manualCheckInDto)) body: ManualCheckInDto,
  ) {
    const me = requireUser(user);
    const result = await this.checkInService.checkInByPassId(
      { userId: me.userId, role: me.role, roles: me.roles },
      id,
      {
        checkedIn: body.checkedIn,
        clientScanId: body.clientScanId,
      },
    );
    return {
      outcome: result.kind,
      pass: result.pass ? toTicketPassWire(result.pass) : null,
    };
  }
}
