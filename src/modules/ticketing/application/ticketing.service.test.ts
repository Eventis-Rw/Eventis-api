import { generateKeyPairSync, randomUUID } from "node:crypto";

import { ERROR_CODES } from "@eventis/contracts";
import { describe, expect, it } from "bun:test";

import { FixedClock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import type { Env } from "../../../config/env.js";
import { EventChangeRegistry, type Event } from "../../events/index.js";
import {
  PaymentCompletionRegistry,
  type CollectionResult,
  type InitiateCollectionInput,
  type PaymentCollectionsService,
  type PaymentIntentWithPlan,
} from "../../payments/index.js";
import {
  availableTierCapacity,
  evaluateCheckIn,
  generateOrderCode,
  generateTicketCode,
  holdExpiresAt,
  type EventGuestSummary,
  type EventTicketTier,
  type EventTicketingConfig,
  type TicketHold,
  type TicketOrder,
  type TicketOrderWithPasses,
  type TicketPass,
  type TicketPassWithEvent,
  type TicketPaymentMethod,
} from "../domain/ticketing.js";
import {
  availableSeatsForItem,
  seatsConsumedForBooking,
  type SavedVenueTemplate,
  type VenueLayout,
  type VenueLayoutItem,
} from "../domain/venue-layout.js";
import type {
  CheckInAttemptResult,
  EventTicketHolderContact,
  PassBuilder,
  TicketingEventSnapshot,
  TicketingRepository,
  TicketingUserSnapshot,
  UpsertVenueItemInput,
} from "../infrastructure/ticketing.repository.js";

import { TableHoldService } from "./table-hold.service.js";
import { TicketCheckInService } from "./ticket-checkin.service.js";
import { TicketCheckoutService } from "./ticket-checkout.service.js";
import { TicketCompletionRegistrar } from "./ticket-completion.registrar.js";
import type { TicketEmailService } from "./ticket-email.service.js";
import { TicketEventChangeRegistrar } from "./ticket-event-change.registrar.js";
import { TicketNotificationService } from "./ticket-notification.service.js";
import { VenueLayoutService } from "./venue-layout.service.js";

const HOST_ID = "11111111-1111-4111-8111-111111111111";
const BUYER_1 = "22222222-2222-4222-8222-222222222222";
const BUYER_2 = "33333333-3333-4333-8333-333333333333";
const STRANGER = "44444444-4444-4444-8444-444444444444";
const PAID_EVENT_ID = "55555555-5555-4555-8555-555555555555";
const FREE_EVENT_ID = "66666666-6666-4666-8666-666666666666";

function createTestEnv(): Env {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    TICKET_SIGNING_PRIVATE_KEY: privateKey
      .export({ type: "pkcs8", format: "der" })
      .toString("base64"),
    TICKET_SIGNING_PUBLIC_KEY: publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
    TICKET_SIGNING_KEY_VERSION: 1,
  } as Env;
}

class InMemoryTicketingRepo {
  events = new Map<string, TicketingEventSnapshot>();
  users = new Map<string, TicketingUserSnapshot>();
  configs = new Map<string, EventTicketingConfig>();
  layouts = new Map<string, VenueLayout>();
  templates: SavedVenueTemplate[] = [];
  holds = new Map<string, TicketHold>();
  orders = new Map<string, TicketOrder>();
  passes = new Map<string, TicketPass>();
  notificationKeys = new Set<string>();
  recordedNotifications: Array<{
    userId: string;
    type: string;
    title: string;
    body: string;
    dedupeKey: string;
  }> = [];

  constructor() {
    this.events.set(PAID_EVENT_ID, {
      eventId: PAID_EVENT_ID,
      title: "Kigali Afro-Tech Gala",
      status: "published",
      posterId: HOST_ID,
      organisationId: null,
      startDate: new Date("2026-12-20T00:00:00.000Z"),
      time: "19:00",
      endDate: new Date("2026-12-21T00:00:00.000Z"),
      endTime: "02:00",
      location: "Kigali Convention Centre",
      coverImage: null,
      isPaid: true,
      priceMinor: 25000n,
      currency: "RWF",
      capacity: 200,
      bookingUrl: null,
    });
    this.events.set(FREE_EVENT_ID, {
      eventId: FREE_EVENT_ID,
      title: "Kigali Founders Coffee Meetup",
      status: "published",
      posterId: HOST_ID,
      organisationId: null,
      startDate: new Date("2026-12-22T00:00:00.000Z"),
      time: "09:00",
      endDate: null,
      endTime: "12:00",
      location: "Norrsken House Kigali",
      coverImage: null,
      isPaid: false,
      priceMinor: 0n,
      currency: "RWF",
      capacity: 50,
      bookingUrl: null,
    });
    this.users.set(BUYER_1, {
      id: BUYER_1,
      firstName: "Pacific",
      lastName: "Uwitonze",
      displayName: "Pacific Uwitonze",
      email: "pacific@eventis.rw",
      phone: "+250788111111",
    });
    this.users.set(BUYER_2, {
      id: BUYER_2,
      firstName: "Aline",
      lastName: "Mutesi",
      displayName: "Aline Mutesi",
      email: "aline@eventis.rw",
      phone: "+250788222222",
    });
  }

  async findEventForTicketing(eventId: string) {
    return this.events.get(eventId) ?? null;
  }
  async isOrganisationMember() {
    return false;
  }
  async findUserContact(userId: string) {
    return this.users.get(userId) ?? null;
  }
  async getTicketingConfig(eventId: string) {
    return this.configs.get(eventId) ?? null;
  }
  async getVenueLayout(eventId: string) {
    return this.layouts.get(eventId) ?? null;
  }
  async getActiveHoldsByVenueItem(eventId: string, now: Date) {
    const map = new Map<string, number>();
    for (const h of this.holds.values()) {
      if (h.eventId === eventId && h.venueItemId && !h.releasedAt && h.expiresAt > now) {
        map.set(h.venueItemId, (map.get(h.venueItemId) ?? 0) + h.quantity);
      }
    }
    return map;
  }
  async getActiveVenueAvailabilityMeta(eventId: string, now: Date) {
    const heldByItemId = await this.getActiveHoldsByVenueItem(eventId, now);
    const pendingPaymentByItemId = new Map<string, number>();
    const heldSeatIds = new Set<string>();
    const pendingPaymentSeatIds = new Set<string>();
    for (const o of this.orders.values()) {
      if (o.eventId === eventId && o.status === "PENDING_PAYMENT") {
        if (o.venueItemId) {
          pendingPaymentByItemId.set(
            o.venueItemId,
            (pendingPaymentByItemId.get(o.venueItemId) ?? 0) + o.quantity,
          );
        }
        for (const sid of o.seatIds) pendingPaymentSeatIds.add(sid);
      }
    }
    for (const h of this.holds.values()) {
      if (h.eventId === eventId && !h.releasedAt && h.expiresAt > now) {
        for (const sid of h.seatIds) heldSeatIds.add(sid);
      }
    }
    return { heldByItemId, pendingPaymentByItemId, heldSeatIds, pendingPaymentSeatIds };
  }
  async findVenueSeatsByIds() {
    return [];
  }
  async getActiveHoldsByTier(eventId: string, now: Date) {
    const map = new Map<string, number>();
    for (const h of this.holds.values()) {
      if (h.eventId === eventId && h.tierId && !h.releasedAt && h.expiresAt > now) {
        map.set(h.tierId, (map.get(h.tierId) ?? 0) + h.quantity);
      }
    }
    return map;
  }
  async upsertVenueLayout(
    eventId: string,
    input: {
      name: string;
      templateId: VenueLayout["templateId"];
      aspectRatio: number;
      layoutMeta?: Record<string, unknown>;
      items: readonly UpsertVenueItemInput[];
    },
  ): Promise<VenueLayout> {
    const prev = this.layouts.get(eventId);
    const layoutId = prev?.id ?? randomUUID();
    const now = new Date("2026-12-13T18:00:00.000Z");
    const items: VenueLayoutItem[] = input.items.map((it) => {
      const existing = prev?.items.find((p) => p.id === it.id || (it.clientKey && p.clientKey === it.clientKey));
      return {
        id: existing?.id ?? randomUUID(),
        layoutId,
        clientKey: it.clientKey ?? existing?.clientKey ?? null,
        objectCode: it.objectCode ?? existing?.objectCode ?? null,
        sectionName: it.sectionName ?? existing?.sectionName ?? null,
        kind: it.kind,
        shape: it.shape ?? existing?.shape ?? "round",
        label: it.label,
        x: it.x,
        y: it.y,
        width: it.width,
        height: it.height,
        rotation: it.rotation,
        elevation: it.elevation,
        bookable: it.bookable,
        bookMode: it.bookMode,
        seats: it.bookable ? it.seats : 0,
        minSeats: it.minSeats ?? 1,
        soldSeats: existing?.soldSeats ?? 0,
        priceMinor: it.bookable ? it.priceMinor : 0n,
        currency: it.currency,
        tierId: it.tierId ?? null,
        perk: it.perk ?? null,
        description: it.description ?? null,
        isBlocked: it.isBlocked ?? existing?.isBlocked ?? false,
        isLocked: it.isLocked ?? false,
        layerIndex: it.layerIndex ?? 0,
        groupId: it.groupId ?? null,
        meta: it.meta ?? {},
      };
    });
    const layout: VenueLayout = {
      id: layoutId,
      eventId,
      name: input.name,
      templateId: input.templateId,
      aspectRatio: input.aspectRatio,
      version: (prev?.version ?? 0) + 1,
      layoutMeta: input.layoutMeta ?? {},
      items,
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    };
    this.layouts.set(eventId, layout);
    return layout;
  }
  async findVenueItemForEvent(eventId: string, idOrKey: string) {
    const layout = this.layouts.get(eventId);
    if (!layout) return null;
    return layout.items.find((i) => i.id === idOrKey || i.clientKey === idOrKey) ?? null;
  }
  async findTierForEvent(eventId: string, tierId: string): Promise<EventTicketTier | null> {
    const cfg = this.configs.get(eventId);
    return cfg?.tiers.find((t) => t.id === tierId && t.isActive) ?? null;
  }
  async createHoldAtomic(input: {
    eventId: string;
    userId: string;
    tierId?: string | null;
    venueItemId?: string | null;
    quantity: number;
    now: Date;
  }): Promise<TicketHold> {
    if (input.venueItemId) {
      const item = await this.findVenueItemForEvent(input.eventId, input.venueItemId);
      if (!item || !item.bookable) throw AppError.notFound("Venue table");
      const holds = await this.getActiveHoldsByVenueItem(input.eventId, input.now);
      const needed = seatsConsumedForBooking(item, input.quantity);
      if (availableSeatsForItem(item, holds.get(item.id) ?? 0) < needed) {
        throw AppError.conflict(ERROR_CODES.SOLD_OUT, `"${item.label}" is sold out`);
      }
      const hold: TicketHold = {
        id: randomUUID(),
        eventId: input.eventId,
        userId: input.userId,
        tierId: item.tierId,
        venueItemId: item.id,
        seatIds: [],
        quantity: needed,
        expiresAt: holdExpiresAt(input.now),
        orderId: null,
        releasedAt: null,
        createdAt: input.now,
      };
      this.holds.set(hold.id, hold);
      return hold;
    }
    throw AppError.validation({ table_id: ["required"] });
  }
  async releaseHold(holdId: string, userId: string, now: Date) {
    const h = this.holds.get(holdId);
    if (!h || h.userId !== userId) throw AppError.notFound("Hold");
    this.holds.set(holdId, { ...h, releasedAt: now });
  }
  async createOrderAtomic(input: {
    eventId: string;
    userId: string;
    tierId: string | null;
    tierName: string;
    venueItemId: string | null;
    tableLabel: string | null;
    holdId?: string | null;
    inventoryUnits: number;
    passCount: number;
    unitPriceMinor: bigint;
    totalPriceMinor: bigint;
    currency: string;
    paymentMethod: TicketPaymentMethod;
    deliveryEmail: string | null;
    attendeePhone: string | null;
    guestNames: readonly string[];
    isFree: boolean;
    now: Date;
    buildPass: PassBuilder;
  }): Promise<TicketOrderWithPasses> {
    const existingHold = input.holdId ? this.holds.get(input.holdId) : undefined;
    if (
      input.holdId &&
      (!existingHold ||
        existingHold.userId !== input.userId ||
        existingHold.releasedAt !== null ||
        existingHold.expiresAt <= input.now)
    ) {
      throw AppError.conflict(ERROR_CODES.ORDER_EXPIRED, "Hold expired");
    }

    if (input.venueItemId) {
      const item = await this.findVenueItemForEvent(input.eventId, input.venueItemId);
      if (!item) throw AppError.notFound("Venue table");
      let heldByOthers = 0;
      for (const h of this.holds.values()) {
        if (
          h.venueItemId === item.id &&
          !h.releasedAt &&
          h.expiresAt > input.now &&
          h.id !== existingHold?.id
        ) {
          heldByOthers += h.quantity;
        }
      }
      if (availableSeatsForItem(item, heldByOthers) < input.inventoryUnits) {
        throw AppError.conflict(ERROR_CODES.SOLD_OUT, "Table sold out");
      }
    } else if (input.tierId) {
      const tier = await this.findTierForEvent(input.eventId, input.tierId);
      if (tier) {
        const holds = await this.getActiveHoldsByTier(input.eventId, input.now);
        const avail = availableTierCapacity(tier, holds.get(tier.id) ?? 0);
        if (avail !== null && avail < input.inventoryUnits) {
          throw AppError.conflict(ERROR_CODES.SOLD_OUT, "Tier sold out");
        }
      }
    }

    const order: TicketOrder = {
      id: randomUUID(),
      orderCode: generateOrderCode(),
      eventId: input.eventId,
      userId: input.userId,
      tierId: input.tierId,
      tierName: input.tierName,
      venueItemId: input.venueItemId,
      sectionName: null,
      tableLabel: input.tableLabel,
      seatIds: [],
      seatLabels: [],
      quantity: input.passCount,
      unitPriceMinor: input.unitPriceMinor,
      totalPriceMinor: input.totalPriceMinor,
      currency: input.currency,
      paymentMethod: input.paymentMethod,
      paymentIntentId: null,
      deliveryEmail: input.deliveryEmail,
      attendeePhone: input.attendeePhone,
      guestNames: [...input.guestNames],
      status: input.isFree ? "CONFIRMED" : "PENDING_PAYMENT",
      expiresAt: input.isFree ? null : (existingHold?.expiresAt ?? holdExpiresAt(input.now)),
      paidAt: input.isFree ? input.now : null,
      refundedAt: null,
      refundReason: null,
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.orders.set(order.id, order);

    if (!input.isFree) {
      if (existingHold) {
        this.holds.set(existingHold.id, { ...existingHold, orderId: order.id, quantity: input.inventoryUnits });
      } else if (input.venueItemId || input.tierId) {
        const hold: TicketHold = {
          id: randomUUID(),
          eventId: input.eventId,
          userId: input.userId,
          tierId: input.tierId,
          venueItemId: input.venueItemId,
          seatIds: [],
          quantity: input.inventoryUnits,
          expiresAt: order.expiresAt!,
          orderId: order.id,
          releasedAt: null,
          createdAt: input.now,
        };
        this.holds.set(hold.id, hold);
      }
      return { order, passes: [] };
    }

    const passes = this.issuePasses(order, input.guestNames, input.buildPass, input.now);
    return { order, passes };
  }
  async attachPaymentIntent(orderId: string, paymentIntentId: string) {
    const order = this.orders.get(orderId)!;
    const updated = { ...order, paymentIntentId };
    this.orders.set(orderId, updated);
    return updated;
  }
  async markOrderTerminalAndReleaseHolds(
    orderId: string,
    status: "FAILED" | "EXPIRED" | "CANCELLED",
    now: Date,
  ) {
    const order = this.orders.get(orderId)!;
    const updated = { ...order, status };
    this.orders.set(orderId, updated);
    for (const [id, h] of this.holds.entries()) {
      if (h.orderId === orderId && !h.releasedAt) {
        this.holds.set(id, { ...h, releasedAt: now });
      }
    }
    return updated;
  }
  async confirmPaidOrderAndIssuePasses(input: {
    orderId: string;
    paymentIntentId: string;
    paidAt: Date;
    now: Date;
    buildPass: PassBuilder;
  }) {
    const order = this.orders.get(input.orderId);
    if (!order) throw AppError.notFound("Ticket order");
    if (order.status === "CONFIRMED") {
      const existingPasses = [...this.passes.values()].filter((p) => p.orderId === order.id);
      return { order, passes: existingPasses, newlyConfirmed: false };
    }

    if (order.venueItemId) {
      const layout = this.layouts.get(order.eventId);
      if (layout) {
        this.layouts.set(order.eventId, {
          ...layout,
          items: layout.items.map((it) =>
            it.id === order.venueItemId
              ? { ...it, soldSeats: it.soldSeats + seatsConsumedForBooking(it, order.quantity) }
              : it,
          ),
        });
      }
    }

    for (const [id, h] of this.holds.entries()) {
      if (h.orderId === order.id && !h.releasedAt) {
        this.holds.set(id, { ...h, releasedAt: input.now });
      }
    }

    const confirmed: TicketOrder = {
      ...order,
      status: "CONFIRMED",
      paymentIntentId: order.paymentIntentId ?? input.paymentIntentId,
      paidAt: input.paidAt,
    };
    this.orders.set(order.id, confirmed);

    const passes = this.issuePasses(confirmed, confirmed.guestNames, input.buildPass, input.now);
    return { order: confirmed, passes, newlyConfirmed: true };
  }
  async findOrderWithPasses(orderId: string): Promise<TicketOrderWithPasses | null> {
    const order = this.orders.get(orderId);
    if (!order) return null;
    const passes = [...this.passes.values()].filter((p) => p.orderId === orderId);
    return { order, passes };
  }
  async findPassWithEventById(passId: string): Promise<TicketPassWithEvent | null> {
    const pass = this.passes.get(passId);
    if (!pass) return null;
    const event = this.events.get(pass.eventId)!;
    const order = this.orders.get(pass.orderId)!;
    return {
      ...pass,
      eventTitle: event.title,
      eventStartDate: event.startDate,
      eventTime: event.time,
      eventEndDate: event.endDate,
      eventEndTime: event.endTime,
      eventLocation: event.location,
      eventCoverImage: event.coverImage,
      orderCode: order.orderCode,
      paymentMethod: order.paymentMethod,
    };
  }
  async listEventGuests(eventId: string): Promise<{
    passes: TicketPass[];
    summary: EventGuestSummary;
  }> {
    const passes = [...this.passes.values()].filter((p) => p.eventId === eventId);
    let revenueMinor = 0n;
    for (const o of this.orders.values()) {
      if (o.eventId === eventId && o.status === "CONFIRMED") {
        revenueMinor += o.totalPriceMinor;
      }
    }
    return {
      passes,
      summary: {
        totalIssued: passes.filter((p) => p.status !== "CANCELLED").length,
        checkedIn: passes.filter((p) => p.status === "CHECKED_IN").length,
        cancelled: passes.filter((p) => p.status === "CANCELLED").length,
        revenueMinor,
        currency: "RWF",
      },
    };
  }
  async checkInPassAtomic(input: {
    eventId: string;
    passId?: string;
    ticketCode?: string;
    checkedInBy: string;
    clientScanId?: string;
    now: Date;
  }): Promise<CheckInAttemptResult> {
    if (input.clientScanId) {
      const dedup = [...this.passes.values()].find((p) => p.clientScanId === input.clientScanId);
      if (dedup) return { outcome: "already_checked_in", pass: dedup };
    }
    const pass = input.passId
      ? this.passes.get(input.passId)
      : [...this.passes.values()].find((p) => p.ticketCode === input.ticketCode?.toUpperCase());
    if (!pass) return { outcome: "not_found" };
    const decision = evaluateCheckIn(pass, input.eventId);
    if (decision !== "admit") {
      return { outcome: decision, pass };
    }
    const updated: TicketPass = {
      ...pass,
      status: "CHECKED_IN",
      checkedInAt: input.now,
      checkedInBy: input.checkedInBy,
      clientScanId: input.clientScanId ?? null,
    };
    this.passes.set(pass.id, updated);
    return { outcome: "checked_in", pass: updated };
  }
  async revertCheckInPassAtomic(passId: string): Promise<CheckInAttemptResult> {
    const pass = this.passes.get(passId);
    if (!pass) return { outcome: "not_found" };
    if (pass.status === "CANCELLED") return { outcome: "cancelled", pass };
    const updated: TicketPass = {
      ...pass,
      status: "ISSUED",
      checkedInAt: null,
      checkedInBy: null,
      clientScanId: null,
    };
    this.passes.set(pass.id, updated);
    return { outcome: "reverted", pass: updated };
  }
  async listActiveEventTicketHolders(eventId: string): Promise<EventTicketHolderContact[]> {
    const holders: EventTicketHolderContact[] = [];
    for (const order of this.orders.values()) {
      if (order.eventId !== eventId) continue;
      if (order.status !== "CONFIRMED" && order.status !== "PENDING_PAYMENT") continue;
      const user = this.users.get(order.userId);
      holders.push({
        userId: order.userId,
        email: order.deliveryEmail ?? user?.email ?? null,
        attendeeName: order.guestNames[0] ?? user?.displayName ?? "Eventis Guest",
        orderCode: order.orderCode,
      });
    }
    return holders;
  }
  async recordEventNotification(input: {
    userId: string;
    type: string;
    title: string;
    body: string;
    dedupeKey: string;
  }): Promise<void> {
    const key = `${input.userId}:${input.dedupeKey}`;
    if (this.notificationKeys.has(key)) return;
    this.notificationKeys.add(key);
    this.recordedNotifications.push({
      userId: input.userId,
      type: input.type,
      title: input.title,
      body: input.body,
      dedupeKey: input.dedupeKey,
    });
  }
  async getUserAttendanceStats(userId: string) {
    const attended = new Set<string>();
    const checkedIn = new Set<string>();
    for (const pass of this.passes.values()) {
      if (pass.userId !== userId || pass.status === "CANCELLED") continue;
      attended.add(pass.eventId);
      if (pass.status === "CHECKED_IN") checkedIn.add(pass.eventId);
    }
    let hosted = 0;
    for (const ev of this.events.values()) {
      if (ev.posterId === userId && ev.status === "published") hosted += 1;
    }
    return {
      userId,
      attendedEventsCount: attended.size,
      checkedInEventsCount: checkedIn.size,
      hostedEventsCount: hosted,
    };
  }
  async cancelPassAtomic(input: {
    passId: string;
    actorUserId: string;
    isEventOrganiser: boolean;
  }): Promise<TicketPass> {
    const pass = this.passes.get(input.passId);
    if (!pass) throw AppError.notFound("Ticket pass");
    if (!input.isEventOrganiser && pass.userId !== input.actorUserId) {
      throw AppError.forbidden();
    }
    if (pass.status === "CHECKED_IN") {
      throw AppError.conflict(ERROR_CODES.TICKET_ALREADY_CHECKED_IN, "Already checked in");
    }
    const updated: TicketPass = { ...pass, status: "CANCELLED" };
    this.passes.set(pass.id, updated);

    const activeLeft = [...this.passes.values()].filter(
      (p) => p.orderId === pass.orderId && p.status !== "CANCELLED",
    ).length;

    if (pass.venueItemId) {
      const layout = this.layouts.get(pass.eventId);
      if (layout) {
        this.layouts.set(pass.eventId, {
          ...layout,
          items: layout.items.map((it) => {
            if (it.id !== pass.venueItemId) return it;
            if (it.bookMode === "TABLE" && activeLeft === 0) {
              return { ...it, soldSeats: Math.max(0, it.soldSeats - it.seats) };
            }
            if (it.bookMode === "SEAT") {
              return { ...it, soldSeats: Math.max(0, it.soldSeats - 1) };
            }
            return it;
          }),
        });
      }
    }
    return updated;
  }

  private issuePasses(
    order: TicketOrder,
    names: readonly string[],
    buildPass: PassBuilder,
    now: Date,
  ): TicketPass[] {
    const issued: TicketPass[] = [];
    for (const attendeeName of names) {
      const built = buildPass({
        ticketId: randomUUID(),
        eventId: order.eventId,
        ticketCode: generateTicketCode(),
        attendeeName,
      });
      const pass: TicketPass = {
        id: built.id,
        orderId: order.id,
        eventId: order.eventId,
        userId: order.userId,
        tierId: order.tierId,
        tierName: order.tierName,
        venueItemId: order.venueItemId,
        sectionName: order.sectionName,
        tableLabel: order.tableLabel,
        tableNumber: order.tableLabel,
        seatId: null,
        seatLabel: null,
        ticketCode: built.ticketCode,
        qrPayload: built.qrPayload,
        keyVersion: built.keyVersion,
        attendeeName: built.attendeeName,
        attendeeEmail: order.deliveryEmail,
        unitPriceMinor: order.unitPriceMinor,
        currency: order.currency,
        status: "ISSUED",
        checkedInAt: null,
        checkedInBy: null,
        clientScanId: null,
        createdAt: now,
        updatedAt: now,
      };
      this.passes.set(pass.id, pass);
      issued.push(pass);
    }
    return issued;
  }
}

describe("2D/3D ticketing application services", () => {
  function setup() {
    const clock = new FixedClock(new Date("2026-12-13T18:00:00.000Z"));
    const repo = new InMemoryTicketingRepo();
    const env = createTestEnv();
    const registry = new PaymentCompletionRegistry();

    const initiatedCollections: InitiateCollectionInput[] = [];
    const paymentIntents = new Map<string, PaymentIntentWithPlan>();

    const collections = {
      initiate: async (input: InitiateCollectionInput): Promise<CollectionResult> => {
        initiatedCollections.push(input);
        const now = clock.now();
        const intent: PaymentIntentWithPlan = {
          id: randomUUID(),
          reference: `EV-PAY-${initiatedCollections.length}`,
          userId: input.userId,
          purpose: input.purpose,
          referenceId: input.referenceId,
          installmentPlanId: null,
          accountType: null,
          amountMinor: input.amountMinor,
          currency: input.currency,
          paymentMethod: input.paymentMethod,
          phoneNumber: input.phoneNumber,
          status: "AWAITING_USER",
          provider: "aggregator",
          providerTransactionId: null,
          failureReason: null,
          idempotencyKey: null,
          expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
          providerRequestedAt: now,
          paidAt: null,
          createdAt: now,
          updatedAt: now,
          plan: null,
        };
        paymentIntents.set(intent.id, intent);
        return {
          payment: intent,
          message: "Please approve the MTN Mobile Money payment on your phone.",
        };
      },
      checkStatus: async (_userId: string, identifier: string) => {
        const intent = paymentIntents.get(identifier);
        if (!intent) throw AppError.notFound("Payment");
        return intent;
      },
    } as unknown as PaymentCollectionsService;

    const sentEmails: Array<{ kind: string; to: string | null; count?: number; changes?: number }> = [];
    const emails = {
      sendOrderConfirmation: async ({ order, passes }: { order: TicketOrder; passes: readonly TicketPass[] }) => {
        sentEmails.push({ kind: "confirmed", to: order.deliveryEmail, count: passes.length });
      },
      sendPassCancelled: async ({ pass }: { pass: TicketPass }) => {
        sentEmails.push({ kind: "cancelled", to: pass.attendeeEmail });
      },
      sendEventUpdatedNotice: async (input: { to: string; changes: readonly unknown[] }) => {
        sentEmails.push({ kind: "event_updated", to: input.to, changes: input.changes.length });
      },
    } as unknown as TicketEmailService;

    const notifications = new TicketNotificationService(
      repo as unknown as TicketingRepository,
    );
    const eventChanges = new EventChangeRegistry();

    const venueService = new VenueLayoutService(repo as unknown as TicketingRepository, clock);
    const holdService = new TableHoldService(repo as unknown as TicketingRepository, clock);
    const checkoutService = new TicketCheckoutService(
      repo as unknown as TicketingRepository,
      collections,
      emails,
      notifications,
      clock,
      env,
    );
    const checkInService = new TicketCheckInService(
      repo as unknown as TicketingRepository,
      clock,
      env,
    );
    const registrar = new TicketCompletionRegistrar(registry, checkoutService);
    registrar.onModuleInit();

    const eventChangeRegistrar = new TicketEventChangeRegistrar(
      eventChanges,
      repo as unknown as TicketingRepository,
      emails,
      notifications,
    );
    eventChangeRegistrar.onModuleInit();

    return {
      clock,
      repo,
      registry,
      eventChanges,
      paymentIntents,
      initiatedCollections,
      sentEmails,
      venueService,
      holdService,
      checkoutService,
      checkInService,
    };
  }

  it("enforces organizer permissions on 2D/3D venue layout creation and retrieval", async () => {
    const { venueService } = setup();

    await expect(
      venueService.saveForEvent({ userId: STRANGER }, PAID_EVENT_ID, {
        name: "Unauthorized Room",
        templateId: "club_vip",
        aspectRatio: 1.05,
        items: [],
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.FORBIDDEN });

    const saved = await venueService.saveForEvent({ userId: HOST_ID }, PAID_EVENT_ID, {
      name: "Kigali Sky Lounge",
      templateId: "club_vip",
      aspectRatio: 1.1,
      layoutMeta: { mode: "3d-isometric" },
      items: [
        {
          clientKey: "stage-1",
          kind: "stage",
          label: "Main Stage",
          x: 50,
          y: 12,
          width: 48,
          height: 14,
          rotation: 0,
          elevation: 2,
          bookable: false,
          bookMode: "TABLE",
          seats: 0,
          priceMinor: 0n,
          currency: "RWF",
        },
        {
          clientKey: "vvip-1",
          kind: "vip_booth",
          label: "VVIP Booth 1",
          x: 24,
          y: 44,
          width: 18,
          height: 14,
          rotation: 0,
          elevation: 1,
          bookable: true,
          bookMode: "TABLE",
          seats: 6,
          priceMinor: 300000n,
          currency: "RWF",
          perk: "Bottle service",
        },
      ],
    });

    expect(saved.layout.version).toBe(1);
    expect(saved.summary.totalBookable).toBe(1);
    expect(saved.summary.availableTables).toBe(1);
    expect(saved.summary.lowestPriceMinor).toBe(300000n);
  });

  it("prevents concurrent double-booking via 10-min holds and frees seats on expiry", async () => {
    const { clock, venueService, holdService } = setup();
    const saved = await venueService.saveForEvent({ userId: HOST_ID }, PAID_EVENT_ID, {
      name: "VIP Room",
      templateId: "club_vip",
      aspectRatio: 1.05,
      items: [
        {
          clientKey: "vvip-1",
          kind: "vip_booth",
          label: "VVIP Booth 1",
          x: 24,
          y: 44,
          width: 18,
          height: 14,
          rotation: 0,
          elevation: 1,
          bookable: true,
          bookMode: "TABLE",
          seats: 6,
          priceMinor: 300000n,
          currency: "RWF",
        },
      ],
    });
    const boothId = saved.layout.items[0]!.id;

    // Buyer 1 locks VVIP Booth 1.
    const hold = await holdService.createHold({
      userId: BUYER_1,
      eventId: PAID_EVENT_ID,
      tableId: boothId,
      quantity: 4,
    });
    expect(hold.quantity).toBe(6);

    // Concurrent Buyer 2 cannot hold or steal the same booth.
    await expect(
      holdService.createHold({
        userId: BUYER_2,
        eventId: PAID_EVENT_ID,
        tableId: boothId,
        quantity: 2,
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.SOLD_OUT });

    // 11 minutes later, hold expires automatically and Buyer 2 can reserve it.
    clock.set(new Date("2026-12-13T18:11:00.000Z"));
    const buyer2Hold = await holdService.createHold({
      userId: BUYER_2,
      eventId: PAID_EVENT_ID,
      tableId: boothId,
      quantity: 2,
    });
    expect(buyer2Hold.userId).toBe(BUYER_2);
  });

  it("issues instant Ed25519 QR pass on Free RSVP and enforces 1-ticket limit", async () => {
    const { checkoutService, sentEmails } = setup();

    await expect(
      checkoutService.checkout({
        userId: BUYER_1,
        eventId: FREE_EVENT_ID,
        quantity: 2,
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.QUANTITY_EXCEEDS_LIMIT });

    const result = await checkoutService.checkout({
      userId: BUYER_1,
      eventId: FREE_EVENT_ID,
      quantity: 1,
      attendeeName: "Pacific Uwitonze",
      deliveryEmail: "pacific@eventis.rw",
    });

    expect(result.order.status).toBe("CONFIRMED");
    expect(result.order.totalPriceMinor).toBe(0n);
    expect(result.passes).toHaveLength(1);
    expect(result.passes[0]?.qrPayload.startsWith("ev1.")).toBe(true);
    expect(sentEmails).toHaveLength(1);
  });

  it("never issues paid tickets until verified payment webhook confirms, and stays idempotent on duplicate webhooks", async () => {
    const {
      clock,
      registry,
      paymentIntents,
      initiatedCollections,
      sentEmails,
      venueService,
      holdService,
      checkoutService,
      checkInService,
    } = setup();

    const saved = await venueService.saveForEvent({ userId: HOST_ID }, PAID_EVENT_ID, {
      name: "Gala Hall",
      templateId: "gala_banquet",
      aspectRatio: 1.05,
      items: [
        {
          clientKey: "table-1",
          kind: "round_table",
          label: "Table 1",
          x: 30,
          y: 50,
          width: 16,
          height: 16,
          rotation: 0,
          elevation: 0,
          bookable: true,
          bookMode: "TABLE",
          seats: 4,
          priceMinor: 200000n,
          currency: "RWF",
        },
      ],
    });
    const tableId = saved.layout.items[0]!.id;

    const hold = await holdService.createHold({
      userId: BUYER_1,
      eventId: PAID_EVENT_ID,
      tableId,
      quantity: 3,
    });

    const checkout = await checkoutService.checkout({
      userId: BUYER_1,
      eventId: PAID_EVENT_ID,
      tableId,
      holdId: hold.id,
      quantity: 3,
      guestNames: ["Pacific", "Aline", "Eric"],
      deliveryEmail: "group@eventis.rw",
      attendeePhone: "+250788111111",
      paymentMethod: "MTN_MOMO",
    });

    // Paid checkout starts PENDING_PAYMENT with 0 passes issued prematurely!
    expect(checkout.order.status).toBe("PENDING_PAYMENT");
    expect(checkout.order.totalPriceMinor).toBe(200000n);
    expect(checkout.passes).toHaveLength(0);
    expect(initiatedCollections).toHaveLength(1);
    expect(initiatedCollections[0]?.purpose).toBe("EVENT_TICKET");
    expect(initiatedCollections[0]?.amountMinor).toBe(200000n);
    expect(sentEmails).toHaveLength(0);

    // Simulate verified provider webhook settlement via PaymentCompletionRegistry.
    const intent = paymentIntents.get(checkout.paymentIntent!.id)!;
    const paidIntent: PaymentIntentWithPlan = {
      ...intent,
      status: "SUCCEEDED",
      paidAt: clock.now(),
    };
    await registry.dispatchSucceeded(paidIntent, clock.now());

    // Duplicate webhook delivery must NOT duplicate passes or emails!
    await registry.dispatchSucceeded(paidIntent, clock.now());

    const guestList = await checkInService.listEventGuests({ userId: HOST_ID }, PAID_EVENT_ID);
    expect(guestList.passes).toHaveLength(3);
    expect(guestList.passes.map((p) => p.attendeeName).sort()).toEqual([
      "Aline",
      "Eric",
      "Pacific",
    ]);
    expect(guestList.summary.revenueMinor).toBe(200000n);
    expect(sentEmails).toEqual([{ kind: "confirmed", to: "group@eventis.rw", count: 3 }]);

    // Verify table is now marked sold out on the 2D/3D venue layout.
    const afterLayout = await venueService.getForEvent(PAID_EVENT_ID);
    expect(afterLayout?.summary.availableTables).toBe(0);
    expect(afterLayout?.layout.items[0]?.soldSeats).toBe(4);

    // Door check-in: admits once, rejects duplicate scan, rejects tampered QR, rejects unauthorized user.
    const firstPass = guestList.passes[0]!;
    await expect(
      checkInService.scanAndCheckIn({ userId: STRANGER }, PAID_EVENT_ID, {
        rawQrOrCode: firstPass.qrPayload,
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.FORBIDDEN });

    const admit = await checkInService.scanAndCheckIn({ userId: HOST_ID }, PAID_EVENT_ID, {
      rawQrOrCode: firstPass.qrPayload,
      clientScanId: "scan-device-1-001",
    });
    expect(admit.kind).toBe("checked_in");

    const secondScan = await checkInService.scanAndCheckIn({ userId: HOST_ID }, PAID_EVENT_ID, {
      rawQrOrCode: firstPass.qrPayload,
    });
    expect(secondScan.kind).toBe("already_checked_in");

    const wrongEvent = await checkInService.scanAndCheckIn({ userId: HOST_ID }, FREE_EVENT_ID, {
      rawQrOrCode: firstPass.qrPayload,
    });
    expect(wrongEvent.kind).toBe("wrong_event");

    await expect(
      checkInService.scanAndCheckIn({ userId: HOST_ID }, PAID_EVENT_ID, {
        rawQrOrCode: `${firstPass.qrPayload}TAMPERED`,
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.TICKET_INVALID_SIGNATURE });

    // Checked-in pass cannot be cancelled, while an un-scanned pass can be cancelled.
    await expect(
      checkoutService.cancelPass({ userId: BUYER_1 }, firstPass.id),
    ).rejects.toMatchObject({ code: ERROR_CODES.TICKET_ALREADY_CHECKED_IN });

    const secondPass = guestList.passes[1]!;
    const cancelled = await checkoutService.cancelPass({ userId: BUYER_1 }, secondPass.id);
    expect(cancelled.status).toBe("CANCELLED");

    const scanCancelled = await checkInService.scanAndCheckIn({ userId: HOST_ID }, PAID_EVENT_ID, {
      rawQrOrCode: secondPass.qrPayload,
    });
    expect(scanCancelled.kind).toBe("cancelled");
  });

  it("releases held table inventory immediately when payment fails on reconciliation", async () => {
    const {
      paymentIntents,
      venueService,
      checkoutService,
      holdService,
    } = setup();

    const saved = await venueService.saveForEvent({ userId: HOST_ID }, PAID_EVENT_ID, {
      name: "Lounge",
      templateId: "club_vip",
      aspectRatio: 1.05,
      items: [
        {
          clientKey: "vip-a",
          kind: "vip_booth",
          label: "VIP A",
          x: 50,
          y: 50,
          width: 18,
          height: 14,
          rotation: 0,
          elevation: 1,
          bookable: true,
          bookMode: "TABLE",
          seats: 6,
          priceMinor: 150000n,
          currency: "RWF",
        },
      ],
    });
    const tableId = saved.layout.items[0]!.id;

    const checkout = await checkoutService.checkout({
      userId: BUYER_1,
      eventId: PAID_EVENT_ID,
      tableId,
      quantity: 2,
      attendeePhone: "+250788111111",
      paymentMethod: "MTN_MOMO",
    });

    // While pending, Buyer 2 cannot grab the same table.
    await expect(
      holdService.createHold({
        userId: BUYER_2,
        eventId: PAID_EVENT_ID,
        tableId,
        quantity: 2,
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.SOLD_OUT });

    // Provider reports FAILED on status reconciliation → hold released immediately.
    const intent = paymentIntents.get(checkout.paymentIntent!.id)!;
    paymentIntents.set(intent.id, {
      ...intent,
      status: "FAILED",
      failureReason: "Insufficient funds",
    });

    const reconciled = await checkoutService.reconcileOrderPayment(
      BUYER_1,
      checkout.order.id,
    );
    expect(reconciled.order.status).toBe("FAILED");
    expect(reconciled.passes).toHaveLength(0);

    // Now Buyer 2 can immediately hold VIP A!
    const buyer2Hold = await holdService.createHold({
      userId: BUYER_2,
      eventId: PAID_EVENT_ID,
      tableId,
      quantity: 2,
    });
    expect(buyer2Hold.venueItemId).toBe(tableId);
  });

  it("enforces HTTP 409 Conflict with checked_in_at on duplicate manual check-in and supports undo toggle", async () => {
    const { repo, checkoutService, checkInService } = setup();

    const rsvp = await checkoutService.checkout({
      userId: BUYER_1,
      eventId: FREE_EVENT_ID,
      quantity: 1,
      attendeeName: "Pacific Uwitonze",
      deliveryEmail: "pacific@eventis.rw",
    });

    // Confirmation records exactly one Notification row; the (untested here)
    // notification_push Postgres trigger is the single path that turns it
    // into a real push — the service must never also push directly.
    expect(repo.recordedNotifications).toHaveLength(1);
    expect(repo.recordedNotifications[0]?.userId).toBe(BUYER_1);
    expect(repo.recordedNotifications[0]?.type).toBe("ticket_confirmed");

    const passId = rsvp.passes[0]!.id;

    // First manual check-in succeeds.
    const first = await checkInService.checkInByPassId({ userId: HOST_ID }, passId, {
      checkedIn: true,
    });
    expect(first.kind).toBe("checked_in");
    expect(first.pass?.checkedInAt).not.toBeNull();

    // Duplicate manual check-in throws HTTP 409 Conflict carrying checked_in_at.
    try {
      await checkInService.checkInByPassId({ userId: HOST_ID }, passId, {
        checkedIn: true,
      });
      throw new Error("Expected 409 Conflict");
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      const appErr = err as AppError;
      expect(appErr.status).toBe(409);
      expect(appErr.code).toBe(ERROR_CODES.TICKET_ALREADY_CHECKED_IN);
      expect(appErr.options.fields?.checked_in_at?.[0]).toBe(
        first.pass!.checkedInAt!.toISOString(),
      );
    }

    // Undo toggle ({ checkedIn: false }) reverts pass back to ISSUED cleanly.
    const reverted = await checkInService.checkInByPassId({ userId: HOST_ID }, passId, {
      checkedIn: false,
    });
    expect(reverted.kind).toBe("reverted");
    expect(reverted.pass?.status).toBe("ISSUED");
    expect(reverted.pass?.checkedInAt).toBeNull();
  });

  it("emails and pushes all active ticket holders when an event schedule, venue, or status changes", async () => {
    const { repo, eventChanges, checkoutService, sentEmails } = setup();

    await checkoutService.checkout({
      userId: BUYER_1,
      eventId: FREE_EVENT_ID,
      quantity: 1,
      attendeeName: "Pacific Uwitonze",
      deliveryEmail: "pacific@eventis.rw",
    });

    sentEmails.length = 0;
    repo.recordedNotifications.length = 0;

    const baseEvent: Event = {
      eventId: FREE_EVENT_ID,
      title: "Kigali Founders Coffee Meetup",
      description: null,
      coverImage: null,
      category: "Networking",
      categoryId: null,
      location: "Norrsken House Kigali",
      city: "Kigali",
      latitude: null,
      longitude: null,
      startDate: new Date("2026-12-22T00:00:00.000Z"),
      time: "09:00",
      endDate: null,
      endTime: "12:00",
      timezone: "Africa/Kigali",
      status: "published",
      capacity: 50,
      isPaid: false,
      priceMinor: 0n,
      currency: "RWF",
      bookingUrl: null,
      instructions: null,
      tags: [],
      organisationId: null,
      viewsCount: 0,
      savesCount: 0,
      ratingAvg: 0,
      reviewCount: 0,
      posterId: HOST_ID,
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
      updatedAt: new Date("2026-12-13T18:00:00.000Z"),
    };

    // Description-only change should NOT spam ticket holders.
    await eventChanges.dispatchUpdated({
      previous: baseEvent,
      updated: { ...baseEvent, description: "Updated copy" },
    });
    expect(sentEmails).toHaveLength(0);
    expect(repo.recordedNotifications).toHaveLength(0);

    // Venue + start time + status change MUST email and push active ticket holders.
    await eventChanges.dispatchUpdated({
      previous: baseEvent,
      updated: {
        ...baseEvent,
        time: "10:30",
        location: "Kigali Heights Rooftop",
        status: "paused",
        updatedAt: new Date("2026-12-13T19:00:00.000Z"),
      },
    });

    expect(sentEmails).toEqual([
      { kind: "event_updated", to: "pacific@eventis.rw", changes: 3 },
    ]);
    expect(repo.recordedNotifications).toHaveLength(1);
    expect(repo.recordedNotifications[0]?.title).toContain("Event paused");
  });

  it("computes user attended, checked-in, and hosted event counts for profile cards", async () => {
    const { checkoutService, checkInService } = setup();

    const rsvp = await checkoutService.checkout({
      userId: BUYER_1,
      eventId: FREE_EVENT_ID,
      quantity: 1,
      attendeeName: "Pacific Uwitonze",
      deliveryEmail: "pacific@eventis.rw",
    });

    const beforeCheckIn = await checkInService.getUserAttendanceStats(BUYER_1);
    expect(beforeCheckIn).toEqual({
      userId: BUYER_1,
      attendedEventsCount: 1,
      checkedInEventsCount: 0,
      hostedEventsCount: 0,
    });

    await checkInService.checkInByPassId({ userId: HOST_ID }, rsvp.passes[0]!.id);
    const afterCheckIn = await checkInService.getUserAttendanceStats(BUYER_1);
    expect(afterCheckIn.attendedEventsCount).toBe(1);
    expect(afterCheckIn.checkedInEventsCount).toBe(1);

    const hostStats = await checkInService.getUserAttendanceStats(HOST_ID);
    expect(hostStats.hostedEventsCount).toBe(2);
  });
});
