import { z } from "zod";

import {
  DEFAULT_PER_ORDER_MAX,
  MAX_ORDER_QUANTITY,
  type EventSeatingMode,
  type TicketPaymentMethod,
  type TicketTierCategory,
  type TicketingMode,
} from "../../domain/ticketing.js";

const moneyMinorSchema = z
  .union([
    z.bigint().min(0n),
    z.number().int().min(0),
    z.string().trim().regex(/^\d+$/, "price_minor must be a non-negative integer string"),
  ])
  .transform((value) => BigInt(value));

const ticketingModeSchema = z
  .enum(["in_app", "external", "IN_APP", "EXTERNAL"])
  .default("in_app")
  .transform((value): TicketingMode =>
    value.toUpperCase() === "EXTERNAL" ? "EXTERNAL" : "IN_APP",
  );

const seatingModeSchema = z
  .enum(["standard", "reserved", "mixed", "STANDARD", "RESERVED", "MIXED"])
  .default("standard")
  .transform((value): EventSeatingMode => {
    const upper = value.toUpperCase();
    if (upper === "RESERVED") return "RESERVED";
    if (upper === "MIXED") return "MIXED";
    return "STANDARD";
  });

const tierCategorySchema = z
  .enum([
    "early_bird",
    "regular",
    "vip",
    "vvip",
    "student",
    "corporate",
    "group",
    "custom",
    "EARLY_BIRD",
    "REGULAR",
    "VIP",
    "VVIP",
    "STUDENT",
    "CORPORATE",
    "GROUP",
    "CUSTOM",
  ])
  .default("regular")
  .transform((value): TicketTierCategory => value.toUpperCase() as TicketTierCategory);

const tierInputSchema = z
  .object({
    id: z.string().trim().max(80).optional(),
    name: z.string().trim().min(1).max(80),
    category: tierCategorySchema.optional(),
    category_preset: tierCategorySchema.optional(),
    categoryPreset: tierCategorySchema.optional(),
    description: z.string().trim().max(300).nullable().optional(),
    price_minor: moneyMinorSchema.optional(),
    priceMinor: moneyMinorSchema.optional(),
    price: moneyMinorSchema.optional(),
    currency: z.string().trim().length(3).toUpperCase().default("RWF"),
    capacity: z.number().int().min(1).max(1_000_000).nullable().optional(),
    per_order_max: z.number().int().min(1).max(MAX_ORDER_QUANTITY).optional(),
    perOrderMax: z.number().int().min(1).max(MAX_ORDER_QUANTITY).optional(),
    is_active: z.boolean().optional(),
    isActive: z.boolean().optional(),
    available: z.boolean().optional(),
    sales_start_at: z.coerce.date().nullable().optional(),
    salesStartAt: z.coerce.date().nullable().optional(),
    sales_end_at: z.coerce.date().nullable().optional(),
    salesEndAt: z.coerce.date().nullable().optional(),
  })
  .transform((t, ctx) => {
    const priceMinor = t.price_minor ?? t.priceMinor ?? t.price;
    if (priceMinor === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "price_minor is required",
        path: ["price_minor"],
      });
      return z.NEVER;
    }
    return {
      id: t.id,
      name: t.name,
      category: t.category ?? t.category_preset ?? t.categoryPreset ?? "REGULAR",
      description: t.description ?? null,
      priceMinor,
      currency: t.currency,
      capacity: t.capacity ?? null,
      perOrderMax: t.per_order_max ?? t.perOrderMax ?? DEFAULT_PER_ORDER_MAX,
      isActive: t.is_active ?? t.isActive ?? t.available ?? true,
      salesStartAt: t.sales_start_at ?? t.salesStartAt ?? null,
      salesEndAt: t.sales_end_at ?? t.salesEndAt ?? null,
    };
  });

export const upsertTicketingConfigDto = z
  .object({
    mode: ticketingModeSchema,
    seating_mode: seatingModeSchema.optional(),
    seatingMode: seatingModeSchema.optional(),
    seating_type: seatingModeSchema.optional(),
    seatingType: seatingModeSchema.optional(),
    rsvp_enabled: z.boolean().optional(),
    rsvpEnabled: z.boolean().optional(),
    currency: z.string().trim().length(3).toUpperCase().default("RWF"),
    tiers: z.array(tierInputSchema).min(1).max(40),
  })
  .transform((body) => ({
    mode: body.mode,
    seatingMode:
      body.seating_mode ??
      body.seatingMode ??
      body.seating_type ??
      body.seatingType ??
      "STANDARD",
    rsvpEnabled: body.rsvp_enabled ?? body.rsvpEnabled ?? true,
    currency: body.currency,
    tiers: body.tiers.map((tier, index) => ({
      ...tier,
      position: index,
    })),
  }));

export type UpsertTicketingConfigDto = z.infer<typeof upsertTicketingConfigDto>;

export const createTableHoldDto = z
  .object({
    table_id: z.string().trim().min(1).max(80).optional(),
    tableId: z.string().trim().min(1).max(80).optional(),
    tier_id: z.string().uuid().optional(),
    tierId: z.string().uuid().optional(),
    seat_ids: z.array(z.string().trim().min(1).max(80)).max(MAX_ORDER_QUANTITY).optional(),
    seatIds: z.array(z.string().trim().min(1).max(80)).max(MAX_ORDER_QUANTITY).optional(),
    quantity: z.number().int().min(1).max(MAX_ORDER_QUANTITY).default(1),
  })
  .transform((body) => {
    const rawSeatIds = body.seat_ids ?? body.seatIds ?? [];
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const seatIds = rawSeatIds.filter((s) => uuidRe.test(s));
    return {
      tableId: body.table_id ?? body.tableId,
      tierId: body.tier_id ?? body.tierId,
      seatIds,
      quantity:
        seatIds.length > 0
          ? seatIds.length
          : rawSeatIds.length > 0
            ? rawSeatIds.length
            : body.quantity,
    };
  })
  .refine((body) => Boolean(body.tableId || body.tierId || body.seatIds.length > 0), {
    message: "Either table_id, tier_id, or seat_ids must be provided",
    path: ["table_id"],
  });

export type CreateTableHoldDto = z.infer<typeof createTableHoldDto>;

const paymentMethodSchema = z
  .enum(["mtn_momo", "airtel_money", "free", "MTN_MOMO", "AIRTEL_MONEY", "FREE"])
  .transform((value): TicketPaymentMethod => {
    const upper = value.toUpperCase();
    if (upper === "AIRTEL_MONEY") return "AIRTEL_MONEY";
    if (upper === "FREE") return "FREE";
    return "MTN_MOMO";
  });

const emptyToUndefined = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    schema.optional(),
  );

export const checkoutBookingDto = z
  .object({
    event_id: z.string().uuid().optional(),
    eventId: z.string().uuid().optional(),
    tier_id: emptyToUndefined(z.string().trim().min(1).max(80)),
    tierId: emptyToUndefined(z.string().trim().min(1).max(80)),
    table_id: emptyToUndefined(z.string().trim().min(1).max(80)),
    tableId: emptyToUndefined(z.string().trim().min(1).max(80)),
    section_id: emptyToUndefined(z.string().trim().min(1).max(80)),
    sectionId: emptyToUndefined(z.string().trim().min(1).max(80)),
    section_name: emptyToUndefined(z.string().trim().min(1).max(80)),
    sectionName: emptyToUndefined(z.string().trim().min(1).max(80)),
    seat_ids: z.array(z.string().trim().min(1).max(80)).max(MAX_ORDER_QUANTITY).optional(),
    seatIds: z.array(z.string().trim().min(1).max(80)).max(MAX_ORDER_QUANTITY).optional(),
    seat_labels: z.array(z.string().trim().min(1).max(80)).max(MAX_ORDER_QUANTITY).optional(),
    seatLabels: z.array(z.string().trim().min(1).max(80)).max(MAX_ORDER_QUANTITY).optional(),
    hold_id: emptyToUndefined(z.string().uuid()),
    holdId: emptyToUndefined(z.string().uuid()),
    idempotency_key: emptyToUndefined(z.string().trim().min(1).max(120)),
    idempotencyKey: emptyToUndefined(z.string().trim().min(1).max(120)),
    quantity: z.number().int().min(1).max(MAX_ORDER_QUANTITY).default(1),
    attendee_name: emptyToUndefined(z.string().trim().min(1).max(120)),
    attendeeName: emptyToUndefined(z.string().trim().min(1).max(120)),
    guest_names: z.array(z.string().trim().min(1).max(120)).max(MAX_ORDER_QUANTITY).optional(),
    guestNames: z.array(z.string().trim().min(1).max(120)).max(MAX_ORDER_QUANTITY).optional(),
    delivery_email: emptyToUndefined(z.string().trim().email().max(255)),
    deliveryEmail: emptyToUndefined(z.string().trim().email().max(255)),
    attendee_email: emptyToUndefined(z.string().trim().email().max(255)),
    attendeeEmail: emptyToUndefined(z.string().trim().email().max(255)),
    attendee_phone: emptyToUndefined(z.string().trim().min(9).max(30)),
    attendeePhone: emptyToUndefined(z.string().trim().min(9).max(30)),
    phone_number: emptyToUndefined(z.string().trim().min(9).max(30)),
    payment_method: emptyToUndefined(paymentMethodSchema),
    paymentMethod: emptyToUndefined(paymentMethodSchema),
  })
  .transform((body) => {
    const rawSeatIds = body.seat_ids ?? body.seatIds ?? [];
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const seatIds = rawSeatIds.filter((s) => uuidRe.test(s));
    const seatLabels = body.seat_labels ?? body.seatLabels ?? [];
    return {
      eventId: body.event_id ?? body.eventId ?? "",
      tierId: body.tier_id ?? body.tierId,
      tableId: body.table_id ?? body.tableId,
      sectionId: body.section_id ?? body.sectionId,
      sectionName: body.section_name ?? body.sectionName,
      seatIds,
      seatLabels,
      holdId: body.hold_id ?? body.holdId,
      idempotencyKey: body.idempotency_key ?? body.idempotencyKey,
      quantity:
        seatIds.length > 0
          ? seatIds.length
          : rawSeatIds.length > 0
            ? rawSeatIds.length
            : body.quantity,
      attendeeName: body.attendee_name ?? body.attendeeName,
      guestNames: body.guest_names ?? body.guestNames,
      deliveryEmail:
        body.delivery_email ??
        body.deliveryEmail ??
        body.attendee_email ??
        body.attendeeEmail,
      attendeePhone:
        body.attendee_phone ?? body.attendeePhone ?? body.phone_number,
      paymentMethod: body.payment_method ?? body.paymentMethod,
    };
  })
  .refine((body) => body.eventId.length > 0, {
    message: "event_id is required",
    path: ["event_id"],
  });

export type CheckoutBookingDto = z.infer<typeof checkoutBookingDto>;

export const checkInScanDto = z
  .object({
    qr_payload: z.string().trim().min(1).max(2000).optional(),
    qrPayload: z.string().trim().min(1).max(2000).optional(),
    ticket_code: z.string().trim().min(1).max(80).optional(),
    ticketCode: z.string().trim().min(1).max(80).optional(),
    client_scan_id: z.string().trim().min(1).max(80).optional(),
    clientScanId: z.string().trim().min(1).max(80).optional(),
  })
  .transform((body) => ({
    rawQrOrCode:
      body.qr_payload ??
      body.qrPayload ??
      body.ticket_code ??
      body.ticketCode ??
      "",
    clientScanId: body.client_scan_id ?? body.clientScanId,
  }))
  .refine((body) => body.rawQrOrCode.length > 0, {
    message: "qr_payload or ticket_code is required",
    path: ["qr_payload"],
  });

export type CheckInScanDto = z.infer<typeof checkInScanDto>;

export const manualCheckInDto = z
  .object({
    checked_in: z.boolean().optional(),
    checkedIn: z.boolean().optional(),
    client_scan_id: z.string().trim().min(1).max(80).optional(),
    clientScanId: z.string().trim().min(1).max(80).optional(),
  })
  .transform((body) => ({
    checkedIn: body.checked_in ?? body.checkedIn ?? true,
    clientScanId: body.client_scan_id ?? body.clientScanId,
  }));

export type ManualCheckInDto = z.infer<typeof manualCheckInDto>;
