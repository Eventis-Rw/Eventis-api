import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable, Logger } from "@nestjs/common";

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
import {
  TicketingRepository,
  type PassBuilder,
  type TicketingEventSnapshot,
} from "../infrastructure/ticketing.repository.js";

import { isAdminActor, type TicketingActor } from "./event-access.helper.js";
import { TicketEmailService } from "./ticket-email.service.js";
import { TicketNotificationService } from "./ticket-notification.service.js";

export interface CheckoutTicketInput {
  readonly userId: string;
  readonly eventId: string;
  readonly tierId?: string | undefined;
  readonly tableId?: string | undefined;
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

    // Resolve target inventory: either a 2D/3D venue table/zone OR a ticket tier.
    const venueItem = input.tableId
      ? await this.repo.findVenueItemForEvent(event.eventId, input.tableId)
      : null;
    if (input.tableId && (!venueItem || !venueItem.bookable)) {
      throw AppError.notFound("Venue table");
    }

    const tier =
      input.tierId && !venueItem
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

    if (tier?.salesEndAt && tier.salesEndAt.getTime() <= now.getTime()) {
      throw AppError.conflict(
        ERROR_CODES.SOLD_OUT,
        `Ticket sales for "${tier.name}" have ended`,
      );
    }

    const maxQty = venueItem
      ? Math.max(1, venueItem.seats)
      : (tier?.perOrderMax ?? DEFAULT_PER_ORDER_MAX);

    if (input.quantity < 1 || input.quantity > maxQty) {
      throw AppError.conflict(
        ERROR_CODES.QUANTITY_EXCEEDS_LIMIT,
        `You can book between 1 and ${maxQty} ticket(s) per order`,
      );
    }

    const tierPriceMinor = tier
      ? tier.priceMinor
      : event.isPaid
        ? (event.priceMinor ?? 0n)
        : 0n;

    const pricing = calculateOrderPricing({
      quantity: input.quantity,
      tierPriceMinor,
      venueItem: venueItem
        ? {
            priceMinor: venueItem.priceMinor,
            bookMode: venueItem.bookMode,
            seats: venueItem.seats,
          }
        : null,
    });

    // Free events are individual 1-pass RSVPs (unless a free table was configured).
    if (pricing.isFree && !venueItem && input.quantity > 1) {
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
      ? venueItem.label
      : (tier?.name ?? (pricing.isFree ? "General RSVP" : "General Admission"));
    const currency = venueItem?.currency ?? tier?.currency ?? event.currency;

    const created = await this.repo.createOrderAtomic({
      eventId: event.eventId,
      userId: input.userId,
      tierId: tier?.id ?? null,
      tierName,
      venueItemId: venueItem?.id ?? null,
      tableLabel: venueItem?.label ?? null,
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

    if (event) {
      await this.emails.sendPassCancelled({ pass: cancelled, event });
    }
    return cancelled;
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
