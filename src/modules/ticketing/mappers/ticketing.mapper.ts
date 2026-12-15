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
  type SavedVenueTemplate,
  type VenueLayout,
  type VenueLayoutItem,
  type VenueLayoutSummary,
} from "../domain/venue-layout.js";

export function toTicketTierWire(
  tier: EventTicketTier,
  activeHeld = 0,
) {
  return {
    id: tier.id,
    event_id: tier.eventId,
    name: tier.name,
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
    sales_end_at: tier.salesEndAt?.toISOString() ?? null,
  };
}

export function toTicketingConfigWire(
  config: EventTicketingConfig,
  activeHoldsByTierId: ReadonlyMap<string, number> = new Map(),
) {
  return {
    id: config.id,
    event_id: config.eventId,
    mode: config.mode.toLowerCase(),
    rsvp_enabled: config.rsvpEnabled,
    currency: config.currency,
    tiers: config.tiers.map((tier) =>
      toTicketTierWire(tier, activeHoldsByTierId.get(tier.id) ?? 0),
    ),
    updated_at: config.updatedAt.toISOString(),
  };
}

export function toVenueItemWire(
  item: VenueLayoutItem,
  activeHeld = 0,
) {
  return {
    id: item.id,
    client_key: item.clientKey,
    kind: item.kind,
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
    sold_seats: item.soldSeats,
    held_seats: activeHeld,
    available_seats: availableSeatsForItem(item, activeHeld),
    is_sold_out: isVenueItemSoldOut(item, activeHeld),
    price_minor: item.priceMinor.toString(10),
    currency: item.currency,
    tier_id: item.tierId,
    perk: item.perk,
    meta: item.meta,
  };
}

export function toVenueLayoutWire(
  layout: VenueLayout,
  activeHoldsByItemId: ReadonlyMap<string, number>,
  summary: VenueLayoutSummary,
) {
  return {
    id: layout.id,
    event_id: layout.eventId,
    name: layout.name,
    template_id: layout.templateId,
    aspect_ratio: layout.aspectRatio,
    version: layout.version,
    layout_meta: layout.layoutMeta,
    items: layout.items.map((item) =>
      toVenueItemWire(item, activeHoldsByItemId.get(item.id) ?? 0),
    ),
    summary: {
      total_bookable: summary.totalBookable,
      available_tables: summary.availableTables,
      total_seats: summary.totalSeats,
      available_seats: summary.availableSeats,
      lowest_price_minor:
        summary.lowestPriceMinor !== null
          ? summary.lowestPriceMinor.toString(10)
          : null,
    },
    updated_at: layout.updatedAt.toISOString(),
  };
}

export function toSavedVenueTemplateWire(template: SavedVenueTemplate) {
  return {
    id: template.id,
    owner_id: template.ownerId,
    organisation_id: template.organisationId,
    name: template.name,
    template_id: template.templateId,
    aspect_ratio: template.aspectRatio,
    layout_meta: template.layoutMeta,
    items: template.items.map((item) => ({
      client_key: item.clientKey ?? null,
      kind: item.kind,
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
      price_minor: item.priceMinor.toString(10),
      currency: item.currency,
      perk: item.perk ?? null,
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
    table_label: order.tableLabel,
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
    created_at: order.createdAt.toISOString(),
    updated_at: order.updatedAt.toISOString(),
  };
}

export function toTicketPassWire(pass: TicketPass) {
  return {
    id: pass.id,
    order_id: pass.orderId,
    event_id: pass.eventId,
    user_id: pass.userId,
    tier_id: pass.tierId,
    tier_name: pass.tierName,
    table_id: pass.venueItemId,
    table_label: pass.tableLabel,
    ticket_code: pass.ticketCode,
    qr_payload: pass.qrPayload,
    key_version: pass.keyVersion,
    attendee_name: pass.attendeeName,
    attendee_email: pass.attendeeEmail,
    unit_price_minor: pass.unitPriceMinor.toString(10),
    currency: pass.currency,
    status: pass.status.toLowerCase(),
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
