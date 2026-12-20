/**
 * MAPPERS LAYER — Pure domain-to-wire serializers.
 *
 * All money fields are serialized as base-10 strings (never numbers) to
 * guarantee zero floating-point precision loss across JSON boundaries.
 * Zero database or framework imports.
 */

import type { PaymentIntent } from "../../payments/index.js";
import type { EventTicketPalette } from "../domain/ticket-palette.js";
import {
  availableTierCapacity,
  type EventGuestSummary,
  type EventTicketTier,
  type EventTicketingConfig,
  type TicketHold,
  type TicketOrder,
  type TicketPass,
  type TicketPassWithEvent,
} from "../domain/ticketing.js";
import {
  availableSeatsForItem,
  isVenueItemSoldOut,
  resolveItemAvailabilityStatus,
  resolveSeatAvailabilityStatus,
  type SavedVenueTemplate,
  type VenueLayout,
  type VenueLayoutItem,
  type VenueLayoutSummary,
  type VenueSeat,
} from "../domain/venue-layout.js";

export interface VenueAvailabilityWireContext {
  readonly pendingPaymentByItemId?: ReadonlyMap<string, number> | undefined;
  readonly heldSeatIds?: ReadonlySet<string> | undefined;
  readonly pendingPaymentSeatIds?: ReadonlySet<string> | undefined;
}

export function toTicketTierWire(
  tier: EventTicketTier,
  activeHeld = 0,
) {
  const category = tier.category.toLowerCase();
  return {
    id: tier.id,
    event_id: tier.eventId,
    name: tier.name,
    category,
    category_preset: category,
    description: tier.description,
    price_minor: tier.priceMinor.toString(10),
    currency: tier.currency,
    capacity: tier.capacity,
    sold_count: tier.soldCount,
    held_count: activeHeld,
    available_count: availableTierCapacity(tier, activeHeld),
    per_order_max: tier.perOrderMax,
    position: tier.position,
    is_active: tier.isActive,
    available: tier.isActive,
    sales_start_at: tier.salesStartAt?.toISOString() ?? null,
    sales_end_at: tier.salesEndAt?.toISOString() ?? null,
  };
}

export function toTicketingConfigWire(
  config: EventTicketingConfig,
  activeHoldsByTierId: ReadonlyMap<string, number> = new Map(),
) {
  const seatingMode = config.seatingMode.toLowerCase();
  return {
    id: config.id,
    event_id: config.eventId,
    mode: config.mode.toLowerCase(),
    seating_mode: seatingMode,
    seating_type: seatingMode,
    rsvp_enabled: config.rsvpEnabled,
    currency: config.currency,
    tiers: config.tiers.map((tier) =>
      toTicketTierWire(tier, activeHoldsByTierId.get(tier.id) ?? 0),
    ),
    updated_at: config.updatedAt.toISOString(),
  };
}

export function toVenueSeatWire(
  seat: VenueSeat,
  opts?: {
    itemBlocked?: boolean | undefined;
    heldSeatIds?: ReadonlySet<string> | undefined;
    pendingPaymentSeatIds?: ReadonlySet<string> | undefined;
  },
) {
  const isHeld = opts?.heldSeatIds?.has(seat.id) ?? false;
  const isPaymentPending = opts?.pendingPaymentSeatIds?.has(seat.id) ?? false;
  return {
    id: seat.id,
    venue_item_id: seat.venueItemId,
    seat_code: seat.seatCode,
    seat_number: seat.seatNumber,
    label: seat.label,
    row_label: seat.rowLabel,
    section_name: seat.sectionName,
    x: seat.x,
    y: seat.y,
    tier_id: seat.tierId,
    price_minor: seat.priceMinor !== null ? seat.priceMinor.toString(10) : null,
    status: seat.status.toLowerCase(),
    availability_status: resolveSeatAvailabilityStatus({
      seatStatus: seat.status,
      ...(opts?.itemBlocked !== undefined ? { itemBlocked: opts.itemBlocked } : {}),
      isHeld,
      isPaymentPending,
    }),
  };
}

export function toVenueItemWire(
  item: VenueLayoutItem,
  activeHeld = 0,
  ctx?: VenueAvailabilityWireContext,
) {
  const pendingPaymentSeats = ctx?.pendingPaymentByItemId?.get(item.id) ?? 0;
  const availabilityStatus = resolveItemAvailabilityStatus({
    item,
    heldSeats: activeHeld,
    pendingPaymentSeats,
  });

  return {
    id: item.id,
    client_key: item.clientKey,
    object_code: item.objectCode,
    code: item.objectCode,
    section_name: item.sectionName,
    kind: item.kind,
    shape: item.shape,
    label: item.label,
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    rotation: item.rotation,
    elevation: item.elevation,
    bookable: item.bookable,
    book_mode: item.bookMode.toLowerCase(),
    seats: item.seats,
    min_seats: item.minSeats,
    min_occupancy: item.minSeats,
    sold_seats: item.soldSeats,
    held_seats: activeHeld,
    pending_payment_seats: pendingPaymentSeats,
    available_seats: availableSeatsForItem(item, activeHeld),
    is_sold_out: isVenueItemSoldOut(item, activeHeld),
    is_blocked: item.isBlocked,
    is_locked: item.isLocked,
    locked: item.isLocked,
    layer_index: item.layerIndex,
    z_index: item.layerIndex,
    group_id: item.groupId,
    availability_status: availabilityStatus,
    price_minor: item.priceMinor.toString(10),
    currency: item.currency,
    tier_id: item.tierId,
    ticket_category_id: item.tierId,
    perk: item.perk,
    description: item.description,
    meta: item.meta,
    ...(item.seatNodes
      ? {
          seat_nodes: item.seatNodes.map((seat) =>
            toVenueSeatWire(seat, {
              itemBlocked: item.isBlocked,
              heldSeatIds: ctx?.heldSeatIds,
              pendingPaymentSeatIds: ctx?.pendingPaymentSeatIds,
            }),
          ),
        }
      : {}),
  };
}

export function toVenueLayoutWire(
  layout: VenueLayout,
  activeHoldsByItemId: ReadonlyMap<string, number>,
  summary: VenueLayoutSummary,
  ctx?: VenueAvailabilityWireContext,
) {
  const meta = layout.layoutMeta;
  return {
    id: layout.id,
    event_id: layout.eventId,
    name: layout.name,
    template_id: layout.templateId,
    aspect_ratio: layout.aspectRatio,
    version: layout.version,
    layout_meta: meta,
    ...(meta["dimensions"] !== undefined ? { dimensions: meta["dimensions"] } : {}),
    ...(meta["layers"] !== undefined ? { layers: meta["layers"] } : {}),
    ...(meta["sections"] !== undefined ? { sections: meta["sections"] } : {}),
    ...(meta["promo_pricing_rules"] !== undefined
      ? { promo_pricing_rules: meta["promo_pricing_rules"] }
      : {}),
    items: layout.items.map((item) =>
      toVenueItemWire(item, activeHoldsByItemId.get(item.id) ?? 0, ctx),
    ),
    summary: {
      total_bookable: summary.totalBookable,
      available_tables: summary.availableTables,
      total_seats: summary.totalSeats,
      available_seats: summary.availableSeats,
      sold_seats: summary.soldSeats,
      held_seats: summary.heldSeats,
      blocked_seats: summary.blockedSeats,
      lowest_price_minor:
        summary.lowestPriceMinor !== null
          ? summary.lowestPriceMinor.toString(10)
          : null,
    },
    updated_at: layout.updatedAt.toISOString(),
  };
}

export function toSavedVenueTemplateWire(template: SavedVenueTemplate) {
  const meta = template.layoutMeta;
  return {
    id: template.id,
    owner_id: template.ownerId,
    organisation_id: template.organisationId,
    name: template.name,
    category: template.category,
    description: template.description,
    template_id: template.templateId,
    aspect_ratio: template.aspectRatio,
    total_capacity: template.totalCapacity,
    layout_meta: meta,
    ...(meta["dimensions"] !== undefined ? { dimensions: meta["dimensions"] } : {}),
    ...(meta["layers"] !== undefined ? { layers: meta["layers"] } : {}),
    ...(meta["sections"] !== undefined ? { sections: meta["sections"] } : {}),
    ...(meta["promo_pricing_rules"] !== undefined
      ? { promo_pricing_rules: meta["promo_pricing_rules"] }
      : {}),
    items: template.items.map((item) => ({
      client_key: item.clientKey ?? null,
      object_code: item.objectCode ?? null,
      code: item.objectCode ?? null,
      section_name: item.sectionName ?? null,
      kind: item.kind,
      shape: item.shape ?? "round",
      label: item.label,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      rotation: item.rotation,
      elevation: item.elevation,
      bookable: item.bookable,
      book_mode: item.bookMode.toLowerCase(),
      seats: item.seats,
      min_seats: item.minSeats ?? 1,
      min_occupancy: item.minSeats ?? 1,
      price_minor: item.priceMinor.toString(10),
      currency: item.currency,
      perk: item.perk ?? null,
      description: item.description ?? null,
      is_locked: item.isLocked ?? false,
      layer_index: item.layerIndex ?? 0,
      group_id: item.groupId ?? null,
      meta: item.meta ?? {},
    })),
    created_at: template.createdAt.toISOString(),
    updated_at: template.updatedAt.toISOString(),
  };
}

export function toTicketHoldWire(hold: TicketHold) {
  return {
    id: hold.id,
    event_id: hold.eventId,
    tier_id: hold.tierId,
    table_id: hold.venueItemId,
    seat_ids: [...hold.seatIds],
    quantity: hold.quantity,
    expires_at: hold.expiresAt.toISOString(),
    order_id: hold.orderId,
    released_at: hold.releasedAt?.toISOString() ?? null,
    created_at: hold.createdAt.toISOString(),
  };
}

export function toTicketOrderWire(order: TicketOrder) {
  return {
    id: order.id,
    order_code: order.orderCode,
    event_id: order.eventId,
    user_id: order.userId,
    tier_id: order.tierId,
    tier_name: order.tierName,
    table_id: order.venueItemId,
    section_name: order.sectionName,
    table_label: order.tableLabel,
    seat_ids: [...order.seatIds],
    seat_labels: [...order.seatLabels],
    quantity: order.quantity,
    unit_price_minor: order.unitPriceMinor.toString(10),
    total_price_minor: order.totalPriceMinor.toString(10),
    currency: order.currency,
    payment_method: order.paymentMethod.toLowerCase(),
    payment_intent_id: order.paymentIntentId,
    delivery_email: order.deliveryEmail,
    attendee_phone: order.attendeePhone,
    guest_names: order.guestNames,
    status: order.status.toLowerCase(),
    expires_at: order.expiresAt?.toISOString() ?? null,
    paid_at: order.paidAt?.toISOString() ?? null,
    refunded_at: order.refundedAt?.toISOString() ?? null,
    refund_reason: order.refundReason,
    created_at: order.createdAt.toISOString(),
    updated_at: order.updatedAt.toISOString(),
  };
}

export function toTicketPassWire(pass: TicketPass) {
  const paymentStatus =
    pass.status === "CANCELLED"
      ? "cancelled"
      : pass.unitPriceMinor === 0n
        ? "free"
        : "paid";
  return {
    id: pass.id,
    order_id: pass.orderId,
    event_id: pass.eventId,
    user_id: pass.userId,
    tier_id: pass.tierId,
    tier_name: pass.tierName,
    table_id: pass.venueItemId,
    section_name: pass.sectionName,
    table_label: pass.tableLabel,
    table_number: pass.tableNumber ?? pass.tableLabel,
    seat_id: pass.seatId,
    seat_label: pass.seatLabel,
    ticket_code: pass.ticketCode,
    qr_payload: pass.qrPayload,
    key_version: pass.keyVersion,
    attendee_name: pass.attendeeName,
    attendee_email: pass.attendeeEmail,
    unit_price_minor: pass.unitPriceMinor.toString(10),
    currency: pass.currency,
    status: pass.status.toLowerCase(),
    payment_status: paymentStatus,
    checked_in_at: pass.checkedInAt?.toISOString() ?? null,
    checked_in_by: pass.checkedInBy,
    created_at: pass.createdAt.toISOString(),
  };
}

export function toTicketPaletteWire(palette: EventTicketPalette) {
  return {
    bg_deep: palette.bgDeep,
    bg_panel: palette.bgPanel,
    accent_primary: palette.accentPrimary,
    accent_secondary: palette.accentSecondary,
    text_on_primary: palette.textOnPrimary,
    text_on_secondary: palette.textOnSecondary,
  };
}

export function toTicketPassWithEventWire(
  pass: TicketPassWithEvent,
  palette?: EventTicketPalette,
  assignedGateLabel?: string | null,
) {
  return {
    ...toTicketPassWire(pass),
    order_code: pass.orderCode,
    payment_method: pass.paymentMethod.toLowerCase(),
    assigned_gate_label: assignedGateLabel ?? null,
    event: {
      event_id: pass.eventId,
      title: pass.eventTitle,
      start_date: pass.eventStartDate.toISOString().slice(0, 10),
      time: pass.eventTime,
      end_date: pass.eventEndDate?.toISOString().slice(0, 10) ?? null,
      end_time: pass.eventEndTime,
      location: pass.eventLocation,
      cover_image: pass.eventCoverImage,
      ...(palette ? { ticket_palette: toTicketPaletteWire(palette) } : {}),
    },
  };
}

export function toGuestSummaryWire(summary: EventGuestSummary) {
  return {
    total_issued: summary.totalIssued,
    checked_in: summary.checkedIn,
    cancelled: summary.cancelled,
    revenue_minor: summary.revenueMinor.toString(10),
    currency: summary.currency,
  };
}

export function toTicketPaymentIntentWire(payment: PaymentIntent) {
  return {
    id: payment.id,
    reference: payment.reference,
    status: payment.status.toLowerCase(),
    amount_minor: payment.amountMinor.toString(10),
    currency: payment.currency,
    payment_method: payment.paymentMethod.toLowerCase(),
    phone_number: payment.phoneNumber,
    provider: payment.provider,
    expires_at: payment.expiresAt.toISOString(),
    paid_at: payment.paidAt?.toISOString() ?? null,
    failure_reason: payment.failureReason,
  };
}

export function toVenueDashboardWire(stats: {
  readonly currency: string;
  readonly totalCapacity: number;
  readonly availableSeats: number;
  readonly soldSeats: number;
  readonly heldSeats: number;
  readonly pendingPaymentSeats: number;
  readonly blockedSeats: number;
  readonly totalTables: number;
  readonly soldTables: number;
  readonly pendingPaymentsCount: number;
  readonly cancelledBookingsCount: number;
  readonly refundedBookingsCount: number;
  readonly checkedInCount: number;
  readonly totalRevenueMinor: bigint;
  readonly revenueByCategory: readonly {
    readonly category: string;
    readonly tierName: string;
    readonly ticketsSold: number;
    readonly revenueMinor: bigint;
  }[];
  readonly salesBySection: readonly {
    readonly sectionName: string;
    readonly totalSeats: number;
    readonly soldSeats: number;
    readonly availableSeats: number;
    readonly revenueMinor: bigint;
  }[];
  readonly bookings: readonly {
    readonly orderId: string;
    readonly orderCode: string;
    readonly customerName: string;
    readonly customerEmail: string | null;
    readonly customerPhone: string | null;
    readonly tierName: string;
    readonly ticketCategory: string;
    readonly venueItemId: string | null;
    readonly sectionName: string | null;
    readonly tableLabel: string | null;
    readonly seatLabels: readonly string[];
    readonly quantity: number;
    readonly totalPriceMinor: bigint;
    readonly currency: string;
    readonly paymentMethod: string;
    readonly status: string;
    readonly checkedInCount: number;
    readonly paidAt: Date | null;
    readonly refundedAt: Date | null;
    readonly createdAt: Date;
  }[];
}) {
  return {
    currency: stats.currency,
    total_capacity: stats.totalCapacity,
    available_seats: stats.availableSeats,
    sold_seats: stats.soldSeats,
    held_seats: stats.heldSeats,
    pending_payment_seats: stats.pendingPaymentSeats,
    blocked_seats: stats.blockedSeats,
    total_tables: stats.totalTables,
    sold_tables: stats.soldTables,
    pending_payments_count: stats.pendingPaymentsCount,
    cancelled_bookings_count: stats.cancelledBookingsCount,
    refunded_bookings_count: stats.refundedBookingsCount,
    checked_in_count: stats.checkedInCount,
    total_revenue_minor: stats.totalRevenueMinor.toString(10),
    revenue_by_category: stats.revenueByCategory.map((c) => ({
      category: c.category,
      tier_name: c.tierName,
      tickets_sold: c.ticketsSold,
      revenue_minor: c.revenueMinor.toString(10),
    })),
    sales_by_section: stats.salesBySection.map((s) => ({
      section_name: s.sectionName,
      total_seats: s.totalSeats,
      sold_seats: s.soldSeats,
      available_seats: s.availableSeats,
      revenue_minor: s.revenueMinor.toString(10),
    })),
    bookings: stats.bookings.map((b) => ({
      order_id: b.orderId,
      order_code: b.orderCode,
      customer_name: b.customerName,
      customer_email: b.customerEmail,
      customer_phone: b.customerPhone,
      tier_name: b.tierName,
      ticket_category: b.ticketCategory,
      table_id: b.venueItemId,
      section_name: b.sectionName,
      table_label: b.tableLabel,
      seat_labels: [...b.seatLabels],
      quantity: b.quantity,
      total_price_minor: b.totalPriceMinor.toString(10),
      currency: b.currency,
      payment_method: b.paymentMethod.toLowerCase(),
      status: b.status.toLowerCase(),
      checked_in_count: b.checkedInCount,
      paid_at: b.paidAt?.toISOString() ?? null,
      refunded_at: b.refundedAt?.toISOString() ?? null,
      created_at: b.createdAt.toISOString(),
    })),
  };
}
