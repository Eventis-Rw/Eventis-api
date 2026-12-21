/**
 * DOMAIN LAYER — Event Ticketing, Holds, Orders, Passes & Check-In.
 *
 * Pure domain rules. All money is represented as bigint minor units (RWF has 0
 * decimal places). Never use floating-point arithmetic for amounts.
 */

import { randomBytes } from "node:crypto";

import type { VenueBookMode } from "./venue-layout.js";

export type TicketingMode = "IN_APP" | "EXTERNAL";
export type EventSeatingMode = "STANDARD" | "RESERVED" | "MIXED";
export type TicketTierCategory =
  | "EARLY_BIRD"
  | "REGULAR"
  | "VIP"
  | "VVIP"
  | "STUDENT"
  | "CORPORATE"
  | "GROUP"
  | "CUSTOM";
export type TicketOrderStatus =
  | "PENDING_PAYMENT"
  | "CONFIRMED"
  | "EXPIRED"
  | "CANCELLED"
  | "FAILED"
  | "REFUNDED";
export type TicketPassStatus = "ISSUED" | "CHECKED_IN" | "CANCELLED";
export type TicketPaymentMethod = "MTN_MOMO" | "AIRTEL_MONEY" | "FREE";

export const HOLD_DURATION_MINUTES = 10;
export const DEFAULT_PER_ORDER_MAX = 10;
export const MAX_ORDER_QUANTITY = 50;

export interface EventTicketingConfig {
  readonly id: string;
  readonly eventId: string;
  readonly mode: TicketingMode;
  readonly seatingMode: EventSeatingMode;
  readonly rsvpEnabled: boolean;
  readonly currency: string;
  readonly tiers: readonly EventTicketTier[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface EventTicketTier {
  readonly id: string;
  readonly eventId: string;
  readonly name: string;
  readonly category: TicketTierCategory;
  readonly description: string | null;
  readonly priceMinor: bigint;
  readonly currency: string;
  readonly capacity: number | null;
  readonly soldCount: number;
  readonly perOrderMax: number;
  readonly position: number;
  readonly isActive: boolean;
  readonly salesStartAt: Date | null;
  readonly salesEndAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface TicketHold {
  readonly id: string;
  readonly eventId: string;
  readonly userId: string;
  readonly tierId: string | null;
  readonly venueItemId: string | null;
  readonly seatIds: readonly string[];
  readonly quantity: number;
  readonly expiresAt: Date;
  readonly orderId: string | null;
  readonly releasedAt: Date | null;
  readonly createdAt: Date;
}

export interface TicketOrder {
  readonly id: string;
  readonly orderCode: string;
  readonly eventId: string;
  readonly userId: string;
  readonly tierId: string | null;
  readonly tierName: string;
  readonly venueItemId: string | null;
  readonly sectionName: string | null;
  readonly tableLabel: string | null;
  readonly seatIds: readonly string[];
  readonly seatLabels: readonly string[];
  readonly quantity: number;
  readonly unitPriceMinor: bigint;
  readonly totalPriceMinor: bigint;
  readonly currency: string;
  readonly paymentMethod: TicketPaymentMethod;
  readonly paymentIntentId: string | null;
  readonly deliveryEmail: string | null;
  readonly attendeePhone: string | null;
  readonly guestNames: readonly string[];
  readonly status: TicketOrderStatus;
  readonly expiresAt: Date | null;
  readonly paidAt: Date | null;
  readonly refundedAt: Date | null;
  readonly refundReason: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface TicketPass {
  readonly id: string;
  readonly orderId: string;
  readonly eventId: string;
  readonly userId: string;
  readonly tierId: string | null;
  readonly tierName: string;
  readonly venueItemId: string | null;
  readonly sectionName: string | null;
  readonly tableLabel: string | null;
  readonly tableNumber: string | null;
  readonly seatId: string | null;
  readonly seatLabel: string | null;
  readonly ticketCode: string;
  readonly qrPayload: string;
  readonly keyVersion: number;
  readonly attendeeName: string;
  readonly attendeeEmail: string | null;
  readonly unitPriceMinor: bigint;
  readonly currency: string;
  readonly status: TicketPassStatus;
  readonly checkedInAt: Date | null;
  readonly checkedInBy: string | null;
  readonly clientScanId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface TicketPassWithEvent extends TicketPass {
  readonly eventTitle: string;
  readonly eventStartDate: Date;
  readonly eventTime: string;
  readonly eventEndDate: Date | null;
  readonly eventEndTime: string | null;
  readonly eventLocation: string;
  readonly eventCoverImage: string | null;
  readonly orderCode: string;
  readonly paymentMethod: TicketPaymentMethod;
}

export interface TicketOrderWithPasses {
  readonly order: TicketOrder;
  readonly passes: readonly TicketPass[];
}

export interface EventGuestSummary {
  readonly totalIssued: number;
  readonly checkedIn: number;
  readonly cancelled: number;
  readonly revenueMinor: bigint;
  readonly currency: string;
}

export interface OrderPricingResult {
  readonly unitPriceMinor: bigint;
  readonly totalPriceMinor: bigint;
  /** Number of passes to issue for this order. */
  readonly passCount: number;
  /** Number of inventory slots consumed on the tier or venue item. */
  readonly inventoryUnits: number;
  readonly isFree: boolean;
}

export function holdExpiresAt(now: Date): Date {
  return new Date(now.getTime() + HOLD_DURATION_MINUTES * 60 * 1000);
}

export function isHoldActive(
  hold: Pick<TicketHold, "releasedAt" | "expiresAt">,
  now: Date,
): boolean {
  return hold.releasedAt === null && hold.expiresAt.getTime() > now.getTime();
}

export function availableTierCapacity(
  tier: Pick<EventTicketTier, "capacity" | "soldCount">,
  activeHeldQuantity = 0,
): number | null {
  if (tier.capacity === null) return null;
  const held = Math.max(0, activeHeldQuantity);
  return Math.max(0, tier.capacity - tier.soldCount - held);
}

/**
 * Authoritative bigint order pricing calculation.
 * Never trusts client-computed totals.
 */
export function calculateOrderPricing(input: {
  quantity: number;
  tierPriceMinor?: bigint | null;
  venueItem?: {
    priceMinor: bigint;
    bookMode: VenueBookMode;
    seats: number;
    minSeats?: number;
  } | null;
  seatUnitPricesMinor?: readonly bigint[];
}): OrderPricingResult {
  const qty = Math.max(1, input.quantity);

  if (input.seatUnitPricesMinor && input.seatUnitPricesMinor.length > 0) {
    let total = 0n;
    for (const p of input.seatUnitPricesMinor) {
      total += p;
    }
    const count = input.seatUnitPricesMinor.length;
    const avgUnit = count > 0 ? total / BigInt(count) : 0n;
    const isTableLock =
      input.venueItem?.bookMode === "TABLE" ||
      input.venueItem?.bookMode === "VARIABLE";
    return {
      unitPriceMinor: avgUnit,
      totalPriceMinor: total,
      passCount: count,
      inventoryUnits: isTableLock ? Math.max(count, input.venueItem!.seats) : count,
      isFree: total === 0n,
    };
  }

  if (input.venueItem) {
    const { priceMinor, bookMode, seats, minSeats = 1 } = input.venueItem;
    if (bookMode === "TABLE") {
      // Whole table sells as one unit at priceMinor; buyer may name up to `seats` guests.
      const passCount = Math.min(Math.max(1, qty), Math.max(1, seats));
      return {
        unitPriceMinor: priceMinor,
        totalPriceMinor: priceMinor,
        passCount,
        inventoryUnits: Math.max(1, seats),
        isFree: priceMinor === 0n,
      };
    }
    if (bookMode === "VARIABLE") {
      // Variable-occupancy booking: buyer selects `minSeats..seats` guests, pays per guest,
      // and reserves the entire table/booth so no stranger is seated at the same table.
      const clampedQty = Math.min(
        Math.max(Math.max(1, minSeats), qty),
        Math.max(1, seats),
      );
      const totalPriceMinor = priceMinor * BigInt(clampedQty);
      return {
        unitPriceMinor: priceMinor,
        totalPriceMinor,
        passCount: clampedQty,
        inventoryUnits: Math.max(1, seats),
        isFree: totalPriceMinor === 0n,
      };
    }
    const totalPriceMinor = priceMinor * BigInt(qty);
    return {
      unitPriceMinor: priceMinor,
      totalPriceMinor,
      passCount: qty,
      inventoryUnits: qty,
      isFree: totalPriceMinor === 0n,
    };
  }

  const unitPriceMinor = input.tierPriceMinor ?? 0n;
  const totalPriceMinor = unitPriceMinor * BigInt(qty);
  return {
    unitPriceMinor,
    totalPriceMinor,
    passCount: qty,
    inventoryUnits: qty,
    isFree: totalPriceMinor === 0n,
  };
}

/**
 * Resolves individual guest names for every pass in an order.
 * Supports booking for multiple named guests under one shared delivery email.
 */
export function resolveGuestNames(
  primaryName: string,
  guestNames: readonly string[] | undefined,
  passCount: number,
): string[] {
  const fallback = primaryName.trim() || "Eventis Guest";
  const provided = (guestNames ?? [])
    .map((n) => n.trim())
    .filter((n) => n.length > 0);

  const resolved: string[] = [];
  for (let i = 0; i < passCount; i += 1) {
    if (provided[i]) {
      resolved.push(provided[i]!);
    } else if (i === 0) {
      resolved.push(fallback);
    } else {
      resolved.push(`${fallback} (Guest ${i + 1})`);
    }
  }
  return resolved;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomCodeSegment(length: number): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return out;
}

export function generateTicketCode(): string {
  return `EVT-${randomCodeSegment(4)}-${randomCodeSegment(4)}`;
}

export function generateOrderCode(): string {
  return `ORD-${randomCodeSegment(4)}-${randomCodeSegment(4)}`;
}

export type CheckInDecision =
  | "admit"
  | "already_checked_in"
  | "wrong_event"
  | "cancelled";

export function evaluateCheckIn(
  pass: Pick<TicketPass, "eventId" | "status">,
  targetEventId: string,
): CheckInDecision {
  if (pass.eventId !== targetEventId) return "wrong_event";
  if (pass.status === "CANCELLED") return "cancelled";
  if (pass.status === "CHECKED_IN") return "already_checked_in";
  return "admit";
}

export function computeGuestSummary(
  passes: readonly Pick<TicketPass, "status" | "unitPriceMinor">[],
  orders: readonly Pick<TicketOrder, "status" | "totalPriceMinor">[],
  currency: string,
): EventGuestSummary {
  let totalIssued = 0;
  let checkedIn = 0;
  let cancelled = 0;

  for (const pass of passes) {
    if (pass.status === "CANCELLED") {
      cancelled += 1;
    } else {
      totalIssued += 1;
      if (pass.status === "CHECKED_IN") {
        checkedIn += 1;
      }
    }
  }

  let revenueMinor = 0n;
  for (const order of orders) {
    if (order.status === "CONFIRMED") {
      revenueMinor += order.totalPriceMinor;
    }
  }

  return {
    totalIssued,
    checkedIn,
    cancelled,
    revenueMinor,
    currency,
  };
}

export interface EventMaterialChange {
  readonly field: "start_date" | "time" | "end_date" | "end_time" | "location" | "status";
  readonly label: string;
  readonly oldValue: string;
  readonly newValue: string;
}

export interface EventScheduleSnapshot {
  readonly startDate: Date;
  readonly time: string;
  readonly endDate: Date | null;
  readonly endTime: string | null;
  readonly location: string;
  readonly status: string;
}

function formatDateOnly(value: Date | null): string {
  return value ? value.toISOString().slice(0, 10) : "Not set";
}

function formatOptionalText(value: string | null | undefined): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : "Not set";
}

/**
 * Compares previous and updated event snapshots and returns only material
 * schedule, venue, or status changes that ticket holders need to know about.
 */
export function detectEventMaterialChanges(
  previous: EventScheduleSnapshot,
  updated: EventScheduleSnapshot,
): EventMaterialChange[] {
  const changes: EventMaterialChange[] = [];

  const prevStart = formatDateOnly(previous.startDate);
  const nextStart = formatDateOnly(updated.startDate);
  if (prevStart !== nextStart) {
    changes.push({
      field: "start_date",
      label: "Event Date",
      oldValue: prevStart,
      newValue: nextStart,
    });
  }

  if (previous.time.trim() !== updated.time.trim()) {
    changes.push({
      field: "time",
      label: "Start Time",
      oldValue: previous.time.trim(),
      newValue: updated.time.trim(),
    });
  }

  const prevEndDate = formatDateOnly(previous.endDate);
  const nextEndDate = formatDateOnly(updated.endDate);
  if (prevEndDate !== nextEndDate) {
    changes.push({
      field: "end_date",
      label: "End Date",
      oldValue: prevEndDate,
      newValue: nextEndDate,
    });
  }

  const prevEndTime = formatOptionalText(previous.endTime);
  const nextEndTime = formatOptionalText(updated.endTime);
  if (prevEndTime !== nextEndTime) {
    changes.push({
      field: "end_time",
      label: "End Time",
      oldValue: prevEndTime,
      newValue: nextEndTime,
    });
  }

  if (previous.location.trim() !== updated.location.trim()) {
    changes.push({
      field: "location",
      label: "Venue / Location",
      oldValue: previous.location.trim(),
      newValue: updated.location.trim(),
    });
  }

  if (previous.status !== updated.status) {
    changes.push({
      field: "status",
      label: "Event Status",
      oldValue: previous.status,
      newValue: updated.status,
    });
  }

  return changes;
}
