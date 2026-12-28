import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";
import {
  PaymentCollectionsService,
  type PaymentIntentWithPlan,
} from "../../payments/index.js";
import { signTicketQr, ticketQrExpiryUnix } from "../domain/qr-signer.js";
import {
  calculateOrderPricing,
  DEFAULT_PER_ORDER_MAX,
  resolveGuestNames,
  type TicketOrder,
  type TicketPass,
  type TicketPassWithEvent,
  type TicketPaymentMethod,
} from "../domain/ticketing.js";
import { resolveEffectiveUnitPriceMinor } from "../domain/venue-layout.js";
import {
  TicketingRepository,
  type PassBuilder,
  type TicketingEventSnapshot,
} from "../infrastructure/ticketing.repository.js";
import { VenueRealtimeGateway } from "../infrastructure/venue-realtime.gateway.js";

import {
  assertEventManager,
  isAdminActor,
  type TicketingActor,
} from "./event-access.helper.js";
import { TicketEmailService } from "./ticket-email.service.js";
import { TicketNotificationService } from "./ticket-notification.service.js";

export interface CheckoutTicketInput {
  readonly userId: string;
  readonly eventId: string;
  readonly tierId?: string | undefined;
  readonly tableId?: string | undefined;
  readonly sectionName?: string | undefined;
  readonly seatIds?: readonly string[] | undefined;
  readonly seatLabels?: readonly string[] | undefined;
  readonly holdId?: string | undefined;
  readonly quantity: number;
  readonly attendeeName?: string | undefined;
  readonly guestNames?: readonly string[] | undefined;
  readonly deliveryEmail?: string | undefined;
  readonly attendeePhone?: string | undefined;
  readonly paymentMethod?: TicketPaymentMethod | undefined;
  readonly idempotencyKey?: string | undefined;
}

export interface CheckoutTicketResult {
  readonly order: TicketOrder;
  readonly passes: readonly TicketPass[];
  readonly paymentIntent: PaymentIntentWithPlan | null;
  readonly message: string;
}

@Injectable()
export class TicketCheckoutService {
  private readonly logger = new Logger(TicketCheckoutService.name);

  constructor(
    private readonly repo: TicketingRepository,
    private readonly collections: PaymentCollectionsService,
    private readonly emails: TicketEmailService,
    private readonly notifications: TicketNotificationService,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
    @Optional() private readonly realtime?: VenueRealtimeGateway,
  ) {}

  async checkout(input: CheckoutTicketInput): Promise<CheckoutTicketResult> {
    const now = this.clock.now();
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

    const user = await this.repo.findUserContact(input.userId);
    const defaultName =
      input.attendeeName?.trim() ||
      user?.displayName?.trim() ||
      [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() ||
      "Eventis Guest";
    const deliveryEmail =
      input.deliveryEmail?.trim() || user?.email?.trim() || null;
    const attendeePhone =
      input.attendeePhone?.trim() || user?.phone?.trim() || null;

    // Resolve target inventory: optional individual VenueSeats, 2D/3D venue table/zone, OR ticket tier.
    const selectedSeats =
      input.seatIds && input.seatIds.length > 0
        ? await this.repo.findVenueSeatsByIds(event.eventId, input.seatIds)
        : [];
    if (input.seatIds && input.seatIds.length > 0 && selectedSeats.length !== input.seatIds.length) {
      throw AppError.notFound("Selected venue seat(s)");
    }

    const resolvedTableKey =
      input.tableId ?? selectedSeats[0]?.venueItemId ?? undefined;
    const venueItem = resolvedTableKey
      ? await this.repo.findVenueItemForEvent(event.eventId, resolvedTableKey)
      : null;
    if (resolvedTableKey && (!venueItem || !venueItem.bookable)) {
      throw AppError.notFound("Venue table");
    }

    const tier =
      input.tierId
        ? await this.repo.findTierForEvent(event.eventId, input.tierId)
        : venueItem?.tierId
          ? await this.repo.findTierForEvent(event.eventId, venueItem.tierId)
          : null;
    if (input.tierId && !venueItem && !tier) {
      // Allow legacy synthetic fallback IDs ("free-rsvp", "general") when no explicit DB tiers exist.
      const config = await this.repo.getTicketingConfig(event.eventId);
      if (config && config.tiers.length > 0) {
        throw AppError.notFound("Ticket tier");
      }
    }

    if (tier?.salesStartAt && tier.salesStartAt.getTime() > now.getTime()) {
      throw AppError.conflict(
        ERROR_CODES.EVENT_NOT_PUBLISHED,
        `Ticket sales for "${tier.name}" have not started yet`,
      );
    }
    if (tier?.salesEndAt && tier.salesEndAt.getTime() <= now.getTime()) {
      throw AppError.conflict(
        ERROR_CODES.SOLD_OUT,
        `Ticket sales for "${tier.name}" have ended`,
      );
    }

    const effectiveQty =
      selectedSeats.length > 0 ? selectedSeats.length : input.quantity;
    const maxQty = venueItem
      ? Math.max(1, venueItem.seats)
      : (tier?.perOrderMax ?? DEFAULT_PER_ORDER_MAX);

    if (effectiveQty < 1 || effectiveQty > maxQty) {
      throw AppError.conflict(
        ERROR_CODES.QUANTITY_EXCEEDS_LIMIT,
        `You can book between 1 and ${maxQty} ticket(s) per order`,
      );
    }
    if (venueItem?.bookMode === "VARIABLE" && effectiveQty < venueItem.minSeats) {
      throw AppError.validation({
        quantity: [
          `"${venueItem.label}" requires at least ${venueItem.minSeats} guest(s)`,
        ],
      });
    }

    const tierPriceMinor = tier
      ? tier.priceMinor
      : event.isPaid
        ? (event.priceMinor ?? 0n)
        : 0n;

    const effectiveVenueUnitPriceMinor = venueItem
      ? resolveEffectiveUnitPriceMinor({
          itemPriceMinor: venueItem.priceMinor,
          linkedTier: tier,
          now,
        })
      : 0n;

    const seatUnitPricesMinor =
      selectedSeats.length > 0 && venueItem
        ? selectedSeats.map((s) =>
            resolveEffectiveUnitPriceMinor({
              itemPriceMinor: venueItem.priceMinor,
              seatPriceMinor: s.priceMinor,
              linkedTier: tier,
              now,
            }),
          )
        : undefined;

    const pricing = calculateOrderPricing({
      quantity: effectiveQty,
      tierPriceMinor,
      venueItem: venueItem
        ? {
            priceMinor: effectiveVenueUnitPriceMinor,
            bookMode: venueItem.bookMode,
            seats: venueItem.seats,
            minSeats: venueItem.minSeats,
          }
        : null,
      ...(seatUnitPricesMinor ? { seatUnitPricesMinor } : {}),
    });

    // Free events are individual 1-pass RSVPs (unless a free table was configured).
    if (pricing.isFree && !venueItem && effectiveQty > 1) {
      throw AppError.conflict(
        ERROR_CODES.QUANTITY_EXCEEDS_LIMIT,
        "Free RSVP is limited to 1 individual pass per person",
      );
    }

    const paymentMethod: TicketPaymentMethod = pricing.isFree
      ? "FREE"
      : (input.paymentMethod ?? "MTN_MOMO");

    if (!pricing.isFree && paymentMethod === "FREE") {
      throw AppError.validation({
        payment_method: ["Select mtn_momo or airtel_money for paid tickets"],
      });
    }
    if (!pricing.isFree && !attendeePhone) {
      throw AppError.validation({
        attendee_phone: ["A Rwanda Mobile Money phone number is required to pay"],
      });
    }

    const guestNames = resolveGuestNames(
      defaultName,
      input.guestNames,
      pricing.passCount,
    );
    const tierName = venueItem
      ? tier
        ? `${venueItem.label} (${tier.name})`
        : venueItem.label
      : (tier?.name ?? (pricing.isFree ? "General RSVP" : "General Admission"));
    const currency = venueItem?.currency ?? tier?.currency ?? event.currency;
    const resolvedSeatIds = selectedSeats.map((s) => s.id);
    const resolvedSeatLabels =
      selectedSeats.length > 0
        ? selectedSeats.map((s) => s.label)
        : (input.seatLabels ?? []);
    const resolvedSectionName =
      input.sectionName ??
      selectedSeats[0]?.sectionName ??
      venueItem?.sectionName ??
      null;

    const created = await this.repo.createOrderAtomic({
      eventId: event.eventId,
      userId: input.userId,
      tierId: tier?.id ?? null,
      tierName,
      venueItemId: venueItem?.id ?? null,
      sectionName: resolvedSectionName,
      tableLabel: venueItem?.label ?? null,
      tableNumber: venueItem?.objectCode ?? venueItem?.label ?? null,
      seatIds: resolvedSeatIds,
      seatLabels: resolvedSeatLabels,
      holdId: input.holdId ?? null,
      inventoryUnits: pricing.inventoryUnits,
      passCount: pricing.passCount,
      unitPriceMinor: pricing.unitPriceMinor,
      totalPriceMinor: pricing.totalPriceMinor,
      currency,
      paymentMethod,
      deliveryEmail,
      attendeePhone,
      guestNames,
      isFree: pricing.isFree,
      now,
      buildPass: this.makePassBuilder(event),
    });

    this.realtime?.emitAvailabilityUpdated({
      eventId: event.eventId,
      reason: pricing.isFree ? "order_confirmed" : "order_created",
      venueItemId: created.order.venueItemId,
      seatIds: created.order.seatIds,
      tierId: created.order.tierId,
      status: pricing.isFree ? "sold" : "payment_pending",
    });

    if (pricing.isFree) {
      await Promise.all([
        this.emails.sendOrderConfirmation({
          order: created.order,
          passes: created.passes,
          event,
        }),
        this.notifications.notifyOrderConfirmed({
          order: created.order,
          passes: created.passes,
          event,
        }),
      ]);
      return {
        order: created.order,
        passes: created.passes,
        paymentIntent: null,
        message: "RSVP confirmed. Your QR pass is ready.",
      };
    }

    // Paid order: hand collection off to the payments module. Passes are NEVER
    // issued here unless the provider confirms settlement via PaymentCompletionRegistry.
    let collection;
    try {
      collection = await this.collections.initiate(
        {
          userId: input.userId,
          purpose: "EVENT_TICKET",
          referenceId: created.order.id,
          amountMinor: created.order.totalPriceMinor,
          currency: created.order.currency,
          paymentMethod: paymentMethod as "MTN_MOMO" | "AIRTEL_MONEY",
          phoneNumber: attendeePhone!,
        },
        input.idempotencyKey,
      );
    } catch (error) {
      // Do not blindly cancel on UNKNOWN/502 provider timeout; keep order pending for status reconciliation.
      if (
        error instanceof AppError &&
        error.code !== ERROR_CODES.PAYMENT_PROVIDER_UNAVAILABLE
      ) {
        await this.repo.markOrderTerminalAndReleaseHolds(
          created.order.id,
          "FAILED",
          this.clock.now(),
        );
      }
      throw error;
    }

    await this.repo.attachPaymentIntent(created.order.id, collection.payment.id);

    if (
      collection.payment.status === "FAILED" ||
      collection.payment.status === "CANCELLED" ||
      collection.payment.status === "EXPIRED"
    ) {
      const terminal =
        collection.payment.status === "EXPIRED"
          ? "EXPIRED"
          : collection.payment.status === "CANCELLED"
            ? "CANCELLED"
            : "FAILED";
      const failedOrder = await this.repo.markOrderTerminalAndReleaseHolds(
        created.order.id,
        terminal,
        this.clock.now(),
      );
      this.realtime?.emitAvailabilityUpdated({
        eventId: failedOrder.eventId,
        reason: terminal === "CANCELLED" ? "order_cancelled" : "order_failed",
        venueItemId: failedOrder.venueItemId,
        seatIds: failedOrder.seatIds,
        tierId: failedOrder.tierId,
        status: "available",
      });
      return {
        order: failedOrder,
        passes: [],
        paymentIntent: collection.payment,
        message: collection.message,
      };
    }

    // Reload order so if the provider settled synchronously (e.g. dev/test),
    // the freshly issued passes from handlePaymentSucceeded are returned.
    const latest = await this.repo.findOrderWithPasses(created.order.id);
    return {
      order: latest?.order ?? created.order,
      passes: latest?.passes ?? [],
      paymentIntent: collection.payment,
      message: collection.message,
    };
  }

  /**
   * Reconciles a pending paid order with the real payment provider via
   * PaymentCollectionsService.checkStatus(). Never trusts client callbacks.
   */
  async reconcileOrderPayment(
    userId: string,
    orderId: string,
  ): Promise<CheckoutTicketResult> {
    const existing = await this.repo.findOrderWithPasses(orderId);
    if (!existing || existing.order.userId !== userId) {
      throw AppError.notFound("Ticket order");
    }

    if (existing.order.status === "CONFIRMED" || !existing.order.paymentIntentId) {
      return {
        order: existing.order,
        passes: existing.passes,
        paymentIntent: null,
        message:
          existing.order.status === "CONFIRMED"
            ? "Tickets confirmed."
            : "Order status retrieved.",
      };
    }

    const intent = await this.collections.checkStatus(
      userId,
      existing.order.paymentIntentId,
    );

    if (
      intent.status === "FAILED" ||
      intent.status === "EXPIRED" ||
      intent.status === "CANCELLED"
    ) {
      const terminal =
        intent.status === "EXPIRED"
          ? "EXPIRED"
          : intent.status === "CANCELLED"
            ? "CANCELLED"
            : "FAILED";
      const updated = await this.repo.markOrderTerminalAndReleaseHolds(
        existing.order.id,
        terminal,
        this.clock.now(),
      );
      this.realtime?.emitAvailabilityUpdated({
        eventId: updated.eventId,
        reason: terminal === "CANCELLED" ? "order_cancelled" : "order_failed",
        venueItemId: updated.venueItemId,
        seatIds: updated.seatIds,
        tierId: updated.tierId,
        status: "available",
      });
      return {
        order: updated,
        passes: [],
        paymentIntent: intent,
        message: intent.failureReason ?? "Payment was not completed.",
      };
    }

    const refreshed = await this.repo.findOrderWithPasses(existing.order.id);
    return {
      order: refreshed?.order ?? existing.order,
      passes: refreshed?.passes ?? [],
      paymentIntent: intent,
      message:
        refreshed?.order.status === "CONFIRMED"
          ? "Payment confirmed. Your QR passes are ready."
          : "Waiting for mobile money approval on your phone.",
    };
  }

  /**
   * Called ONLY by TicketCompletionRegistrar when PaymentCompletionRegistry
   * dispatches a verified SUCCEEDED payment for purpose EVENT_TICKET.
   */
  async handlePaymentSucceeded(input: {
    paymentIntentId: string;
    referenceId: string | null;
    paidAt: Date | null;
    now: Date;
  }): Promise<void> {
    if (!input.referenceId) {
      this.logger.warn(
        { paymentIntentId: input.paymentIntentId },
        "EVENT_TICKET payment succeeded without referenceId",
      );
      return;
    }

    const existing = await this.repo.findOrderWithPasses(input.referenceId);
    if (!existing) {
      this.logger.warn(
        { orderId: input.referenceId, paymentIntentId: input.paymentIntentId },
        "EVENT_TICKET payment succeeded for unknown order",
      );
      return;
    }

    const event = await this.repo.findEventForTicketing(existing.order.eventId);
    if (!event) {
      this.logger.warn(
        { eventId: existing.order.eventId, orderId: existing.order.id },
        "EVENT_TICKET payment succeeded for deleted event",
      );
      return;
    }

    const result = await this.repo.confirmPaidOrderAndIssuePasses({
      orderId: existing.order.id,
      paymentIntentId: input.paymentIntentId,
      paidAt: input.paidAt ?? input.now,
      now: input.now,
      buildPass: this.makePassBuilder(event),
    });

    if (result.newlyConfirmed) {
      this.realtime?.emitAvailabilityUpdated({
        eventId: result.order.eventId,
        reason: "order_confirmed",
        venueItemId: result.order.venueItemId,
        seatIds: result.order.seatIds,
        tierId: result.order.tierId,
        status: "sold",
      });
      await Promise.all([
        this.emails.sendOrderConfirmation({
          order: result.order,
          passes: result.passes,
          event,
        }),
        this.notifications.notifyOrderConfirmed({
          order: result.order,
          passes: result.passes,
          event,
        }),
      ]);
    }
  }

  async listMyPasses(userId: string): Promise<TicketPassWithEvent[]> {
    return this.repo.listUserPasses(userId);
  }

  async getPassForUser(
    actor: TicketingActor,
    passId: string,
  ): Promise<TicketPassWithEvent> {
    const pass = await this.repo.findPassWithEventById(passId);
    if (!pass) throw AppError.notFound("Ticket pass");
    if (pass.userId !== actor.userId && !isAdminActor(actor)) {
      const event = await this.repo.findEventForTicketing(pass.eventId);
      const isHost =
        event &&
        (event.posterId === actor.userId ||
          (event.organisationId !== null &&
            (await this.repo.isOrganisationMember(
              actor.userId,
              event.organisationId,
            ))));
      if (!isHost) {
        throw AppError.forbidden("You do not have access to this ticket pass");
      }
    }
    return pass;
  }

  async cancelPass(
    actor: TicketingActor,
    passId: string,
  ): Promise<TicketPass> {
    const existing = await this.repo.findPassWithEventById(passId);
    if (!existing) throw AppError.notFound("Ticket pass");

    const event = await this.repo.findEventForTicketing(existing.eventId);
    const isOrganiser =
      isAdminActor(actor) ||
      Boolean(
        event &&
          (event.posterId === actor.userId ||
            (event.organisationId !== null &&
              (await this.repo.isOrganisationMember(
                actor.userId,
                event.organisationId,
              )))),
      );

    const cancelled = await this.repo.cancelPassAtomic({
      passId,
      actorUserId: actor.userId,
      isEventOrganiser: isOrganiser,
    });

    this.realtime?.emitAvailabilityUpdated({
      eventId: cancelled.eventId,
      reason: "order_cancelled",
      venueItemId: cancelled.venueItemId,
      seatIds: cancelled.seatId ? [cancelled.seatId] : [],
      tierId: cancelled.tierId,
      status: "cancelled",
    });

    if (event) {
      await this.emails.sendPassCancelled({ pass: cancelled, event });
    }
    return cancelled;
  }

  async refundOrder(
    actor: TicketingActor,
    eventId: string,
    orderId: string,
    reason: string,
  ): Promise<TicketOrder> {
    await assertEventManager(this.repo, eventId, actor);
    const refunded = await this.repo.refundOrderAtomic({
      eventId,
      orderId,
      actorUserId: actor.userId,
      reason,
      now: this.clock.now(),
    });
    this.realtime?.emitAvailabilityUpdated({
      eventId: refunded.eventId,
      reason: "order_refunded",
      venueItemId: refunded.venueItemId,
      seatIds: refunded.seatIds,
      tierId: refunded.tierId,
      status: "refunded",
    });
    return refunded;
  }

  async resendOrderTicketsByAdmin(
    orderId: string,
    overrideEmail?: string | undefined,
  ): Promise<{
    orderId: string;
    orderCode: string;
    sentTo: string;
    passCount: number;
  }> {
    const existing = await this.repo.findOrderWithPasses(orderId);
    if (!existing) throw AppError.notFound("Ticket order");

    if (existing.order.status !== "CONFIRMED") {
      throw AppError.validation({
        status: ["Only confirmed ticket orders can be resent to an attendee's email"],
      });
    }

    const activePasses = existing.passes.filter((p) => p.status !== "CANCELLED");
    if (activePasses.length === 0) {
      throw AppError.validation({
        passes: ["This order has no active ticket passes to send"],
      });
    }

    const event = await this.repo.findEventForTicketing(existing.order.eventId);
    if (!event) throw AppError.notFound("Event");

    const user = await this.repo.findUserContact(existing.order.userId);
    const targetEmail =
      overrideEmail?.trim() ||
      existing.order.deliveryEmail?.trim() ||
      user?.email?.trim() ||
      "";
    if (!targetEmail) {
      throw AppError.validation({
        email: ["Enter a valid recipient email address for this booking"],
      });
    }

    await this.emails.sendOrderConfirmation({
      order: { ...existing.order, deliveryEmail: targetEmail },
      passes: activePasses,
      event,
    });

    return {
      orderId: existing.order.id,
      orderCode: existing.order.orderCode,
      sentTo: targetEmail,
      passCount: activePasses.length,
    };
  }

  private makePassBuilder(event: TicketingEventSnapshot): PassBuilder {
    const expiresAtUnix = ticketQrExpiryUnix(event.endDate ?? event.startDate);
    const keyVersion = this.env.TICKET_SIGNING_KEY_VERSION;
    const privateKey = this.env.TICKET_SIGNING_PRIVATE_KEY;

    return ({ ticketId, eventId, ticketCode, attendeeName }) => {
      const qrPayload = signTicketQr(
        {
          t: ticketId,
          e: eventId,
          c: ticketCode,
          x: expiresAtUnix,
          v: keyVersion,
        },
        privateKey,
      );
      return {
        id: ticketId,
        ticketCode,
        qrPayload,
        keyVersion,
        attendeeName,
      };
    };
  }
}
