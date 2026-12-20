import { z } from "zod";

import {
  MAX_VENUE_LAYOUT_ITEMS,
  VENUE_ITEM_KINDS,
  VENUE_ITEM_SHAPES,
  VENUE_TEMPLATE_CATEGORIES,
  VENUE_TEMPLATE_IDS,
  type VenueBookMode,
  type VenueElevation,
  type VenueItemKind,
  type VenueItemShape,
  type VenueTemplateCategory,
  type VenueTemplateId,
} from "../../domain/venue-layout.js";

const moneyMinorSchema = z
  .union([
    z.bigint().min(0n),
    z.number().int().min(0),
    z.string().trim().regex(/^\d+$/, "price_minor must be a non-negative integer string"),
  ])
  .transform((value) => BigInt(value));

const elevationSchema = z
  .union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)])
  .default(0) as z.ZodType<VenueElevation>;

const templateIdSchema = z
  .enum([...VENUE_TEMPLATE_IDS, "festival_grounds", "arena_stadium"])
  .transform((value): VenueTemplateId => {
    if (value === "festival_grounds") return "festival";
    if (value === "arena_stadium") return "arena";
    return value;
  });

const itemKindSchema = z
  .enum([...VENUE_ITEM_KINDS, "seating_row", "custom_bookable", "custom_fixture"])
  .transform((value): VenueItemKind => {
    if (value === "seating_row") return "seat_row";
    if (value === "custom_bookable" || value === "custom_fixture") return "custom_object";
    return value;
  });

const bookModeSchema = z
  .enum(["table", "seat", "variable", "TABLE", "SEAT", "VARIABLE"])
  .default("table")
  .transform((value): VenueBookMode => {
    const upper = value.toUpperCase();
    if (upper === "SEAT") return "SEAT";
    if (upper === "VARIABLE") return "VARIABLE";
    return "TABLE";
  });

const shapeSchema = z
  .enum([...VENUE_ITEM_SHAPES, "circle", "pill", "arc"])
  .default("round")
  .transform((value): VenueItemShape => {
    if (value === "circle") return "round";
    if (value === "pill" || value === "arc") return "custom";
    return value;
  });

const templateCategorySchema = z
  .enum(VENUE_TEMPLATE_CATEGORIES)
  .default("general") as z.ZodType<VenueTemplateCategory>;

const rawVenueSeatOverrideSchema = z
  .object({
    seat_number: z.number().int().min(1).max(2000).optional(),
    seatNumber: z.number().int().min(1).max(2000).optional(),
    seat_code: z.string().trim().min(1).max(48).optional(),
    seatCode: z.string().trim().min(1).max(48).optional(),
    label: z.string().trim().min(1).max(60).optional(),
    row_label: z.string().trim().max(40).nullable().optional(),
    rowLabel: z.string().trim().max(40).nullable().optional(),
    x: z.number().min(0).max(100).optional(),
    y: z.number().min(0).max(100).optional(),
    tier_id: z.string().uuid().nullable().optional(),
    tierId: z.string().uuid().nullable().optional(),
    price_minor: moneyMinorSchema.nullable().optional(),
    priceMinor: moneyMinorSchema.nullable().optional(),
    is_blocked: z.boolean().optional(),
    isBlocked: z.boolean().optional(),
  })
  .transform((s) => ({
    seatNumber: s.seat_number ?? s.seatNumber,
    seatCode: s.seat_code ?? s.seatCode,
    label: s.label,
    rowLabel: s.row_label ?? s.rowLabel ?? null,
    x: s.x,
    y: s.y,
    tierId: s.tier_id ?? s.tierId ?? null,
    priceMinor: s.price_minor ?? s.priceMinor ?? null,
    isBlocked: s.is_blocked ?? s.isBlocked ?? false,
  }));

const rawVenueItemSchema = z
  .object({
    id: z.string().trim().max(80).optional(),
    client_key: z.string().trim().max(80).nullable().optional(),
    clientKey: z.string().trim().max(80).nullable().optional(),
    object_code: z.string().trim().max(40).nullable().optional(),
    objectCode: z.string().trim().max(40).nullable().optional(),
    code: z.string().trim().max(40).nullable().optional(),
    section_name: z.string().trim().max(80).nullable().optional(),
    sectionName: z.string().trim().max(80).nullable().optional(),
    kind: itemKindSchema,
    shape: shapeSchema.optional(),
    label: z.string().trim().min(1).max(80),
    x: z.number().min(0).max(100),
    y: z.number().min(0).max(100),
    width: z.number().gt(0).max(100),
    height: z.number().gt(0).max(100),
    rotation: z.number().min(-360).max(360).default(0),
    elevation: elevationSchema,
    bookable: z.boolean().default(false),
    book_mode: bookModeSchema.optional(),
    bookMode: bookModeSchema.optional(),
    seats: z.number().int().min(0).max(25000).default(0),
    min_seats: z.number().int().min(1).max(25000).optional(),
    minSeats: z.number().int().min(1).max(25000).optional(),
    min_occupancy: z.number().int().min(1).max(25000).optional(),
    minOccupancy: z.number().int().min(1).max(25000).optional(),
    price_minor: moneyMinorSchema.optional(),
    priceMinor: moneyMinorSchema.optional(),
    price: moneyMinorSchema.optional(),
    currency: z.string().trim().length(3).toUpperCase().default("RWF"),
    tier_id: z.string().uuid().nullable().optional(),
    tierId: z.string().uuid().nullable().optional(),
    ticket_category_id: z.string().uuid().nullable().optional(),
    ticketCategoryId: z.string().uuid().nullable().optional(),
    perk: z.string().trim().max(200).nullable().optional(),
    description: z.string().trim().max(500).nullable().optional(),
    is_blocked: z.boolean().optional(),
    isBlocked: z.boolean().optional(),
    is_locked: z.boolean().optional(),
    isLocked: z.boolean().optional(),
    locked: z.boolean().optional(),
    layer_index: z.number().int().min(-100).max(1000).optional(),
    layerIndex: z.number().int().min(-100).max(1000).optional(),
    z_index: z.number().int().min(-100).max(1000).optional(),
    zIndex: z.number().int().min(-100).max(1000).optional(),
    group_id: z.string().trim().max(80).nullable().optional(),
    groupId: z.string().trim().max(80).nullable().optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
    seat_overrides: z.array(rawVenueSeatOverrideSchema).max(200).optional(),
    seatOverrides: z.array(rawVenueSeatOverrideSchema).max(200).optional(),
  })
  .transform((item) => ({
    id: item.id,
    clientKey: item.client_key ?? item.clientKey ?? null,
    objectCode: item.object_code ?? item.objectCode ?? item.code ?? null,
    sectionName: item.section_name ?? item.sectionName ?? null,
    kind: item.kind,
    shape:
      item.shape ??
      (item.kind === "round_table"
        ? "round"
        : item.kind === "square_table"
          ? "square"
          : "rectangle"),
    label: item.label,
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
    rotation: item.rotation,
    elevation: item.elevation,
    bookable: item.bookable,
    bookMode: item.book_mode ?? item.bookMode ?? "TABLE",
    seats: item.seats,
    minSeats:
      item.min_seats ??
      item.minSeats ??
      item.min_occupancy ??
      item.minOccupancy ??
      1,
    priceMinor: item.price_minor ?? item.priceMinor ?? item.price ?? 0n,
    currency: item.currency,
    tierId:
      item.tier_id ??
      item.tierId ??
      item.ticket_category_id ??
      item.ticketCategoryId ??
      null,
    perk: item.perk ?? null,
    description: item.description ?? null,
    isBlocked: item.is_blocked ?? item.isBlocked ?? false,
    isLocked: item.is_locked ?? item.isLocked ?? item.locked ?? false,
    layerIndex:
      item.layer_index ?? item.layerIndex ?? item.z_index ?? item.zIndex ?? 0,
    groupId: item.group_id ?? item.groupId ?? null,
    meta: item.meta ?? {},
    seatOverrides: item.seat_overrides ?? item.seatOverrides,
  }));

function mergeSceneExtrasIntoMeta(body: {
  layout_meta?: Record<string, unknown> | undefined;
  layoutMeta?: Record<string, unknown> | undefined;
  dimensions?: Record<string, unknown> | undefined;
  layers?: unknown[] | undefined;
  sections?: unknown[] | undefined;
  promo_pricing_rules?: unknown[] | undefined;
  promoPricingRules?: unknown[] | undefined;
}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    ...(body.layout_meta ?? body.layoutMeta ?? {}),
  };
  if (body.dimensions !== undefined) base["dimensions"] = body.dimensions;
  if (body.layers !== undefined) base["layers"] = body.layers;
  if (body.sections !== undefined) base["sections"] = body.sections;
  const promos = body.promo_pricing_rules ?? body.promoPricingRules;
  if (promos !== undefined) base["promo_pricing_rules"] = promos;
  return base;
}

export const upsertVenueLayoutDto = z
  .object({
    name: z.string().trim().min(1).max(120),
    template_id: templateIdSchema.optional(),
    templateId: templateIdSchema.optional(),
    aspect_ratio: z.number().min(0.4).max(3.0).optional(),
    aspectRatio: z.number().min(0.4).max(3.0).optional(),
    layout_meta: z.record(z.string(), z.unknown()).optional(),
    layoutMeta: z.record(z.string(), z.unknown()).optional(),
    dimensions: z.record(z.string(), z.unknown()).optional(),
    layers: z.array(z.unknown()).max(50).optional(),
    sections: z.array(z.unknown()).max(100).optional(),
    promo_pricing_rules: z.array(z.unknown()).max(100).optional(),
    promoPricingRules: z.array(z.unknown()).max(100).optional(),
    items: z.array(rawVenueItemSchema).max(MAX_VENUE_LAYOUT_ITEMS),
  })
  .transform((body) => ({
    name: body.name,
    templateId: body.template_id ?? body.templateId ?? "blank",
    aspectRatio: body.aspect_ratio ?? body.aspectRatio ?? 1.05,
    layoutMeta: mergeSceneExtrasIntoMeta(body),
    items: body.items,
  }));

export type UpsertVenueLayoutDto = z.infer<typeof upsertVenueLayoutDto>;

export const createVenueTemplateDto = z
  .object({
    organisation_id: z.string().uuid().nullable().optional(),
    organisationId: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(1).max(120),
    category: templateCategorySchema.optional(),
    description: z.string().trim().max(400).nullable().optional(),
    template_id: templateIdSchema.optional(),
    templateId: templateIdSchema.optional(),
    aspect_ratio: z.number().min(0.4).max(3.0).optional(),
    aspectRatio: z.number().min(0.4).max(3.0).optional(),
    layout_meta: z.record(z.string(), z.unknown()).optional(),
    layoutMeta: z.record(z.string(), z.unknown()).optional(),
    dimensions: z.record(z.string(), z.unknown()).optional(),
    layers: z.array(z.unknown()).max(50).optional(),
    sections: z.array(z.unknown()).max(100).optional(),
    promo_pricing_rules: z.array(z.unknown()).max(100).optional(),
    promoPricingRules: z.array(z.unknown()).max(100).optional(),
    items: z.array(rawVenueItemSchema).max(MAX_VENUE_LAYOUT_ITEMS),
  })
  .transform((body) => ({
    organisationId: body.organisation_id ?? body.organisationId ?? null,
    name: body.name,
    category: body.category ?? "general",
    description: body.description ?? null,
    templateId: body.template_id ?? body.templateId ?? "blank",
    aspectRatio: body.aspect_ratio ?? body.aspectRatio ?? 1.05,
    layoutMeta: mergeSceneExtrasIntoMeta(body),
    items: body.items,
  }));

export type CreateVenueTemplateDto = z.infer<typeof createVenueTemplateDto>;

export const updateVenueTemplateDto = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    category: templateCategorySchema.optional(),
    description: z.string().trim().max(400).nullable().optional(),
    template_id: templateIdSchema.optional(),
    templateId: templateIdSchema.optional(),
    aspect_ratio: z.number().min(0.4).max(3.0).optional(),
    aspectRatio: z.number().min(0.4).max(3.0).optional(),
    layout_meta: z.record(z.string(), z.unknown()).optional(),
    layoutMeta: z.record(z.string(), z.unknown()).optional(),
    dimensions: z.record(z.string(), z.unknown()).optional(),
    layers: z.array(z.unknown()).max(50).optional(),
    sections: z.array(z.unknown()).max(100).optional(),
    promo_pricing_rules: z.array(z.unknown()).max(100).optional(),
    promoPricingRules: z.array(z.unknown()).max(100).optional(),
    items: z.array(rawVenueItemSchema).max(MAX_VENUE_LAYOUT_ITEMS).optional(),
  })
  .transform((body) => {
    const hasMetaExtras =
      body.layout_meta !== undefined ||
      body.layoutMeta !== undefined ||
      body.dimensions !== undefined ||
      body.layers !== undefined ||
      body.sections !== undefined ||
      body.promo_pricing_rules !== undefined ||
      body.promoPricingRules !== undefined;
    return {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.category !== undefined ? { category: body.category } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.template_id ?? body.templateId
        ? { templateId: body.template_id ?? body.templateId }
        : {}),
      ...(body.aspect_ratio !== undefined || body.aspectRatio !== undefined
        ? { aspectRatio: body.aspect_ratio ?? body.aspectRatio }
        : {}),
      ...(hasMetaExtras ? { layoutMeta: mergeSceneExtrasIntoMeta(body) } : {}),
      ...(body.items !== undefined ? { items: body.items } : {}),
    };
  });

export type UpdateVenueTemplateDto = z.infer<typeof updateVenueTemplateDto>;

export const duplicateVenueTemplateDto = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
  })
  .transform((body) => ({ name: body.name }));

export type DuplicateVenueTemplateDto = z.infer<typeof duplicateVenueTemplateDto>;

export const importVenueTemplateDto = z
  .object({
    template_id: z.string().uuid().optional(),
    templateId: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(120).optional(),
  })
  .transform((body) => ({
    savedTemplateId: body.template_id ?? body.templateId ?? "",
    name: body.name,
  }))
  .refine((body) => body.savedTemplateId.length > 0, {
    message: "template_id is required",
    path: ["template_id"],
  });

export type ImportVenueTemplateDto = z.infer<typeof importVenueTemplateDto>;

export const listVenueTemplatesQueryDto = z
  .object({
    organisation_id: z.string().uuid().optional(),
    organisationId: z.string().uuid().optional(),
    category: templateCategorySchema.optional(),
    search: z.string().trim().max(80).optional(),
  })
  .transform((q) => ({
    organisationId: q.organisation_id ?? q.organisationId,
    category: q.category,
    search: q.search,
  }));

export type ListVenueTemplatesQueryDto = z.infer<typeof listVenueTemplatesQueryDto>;

export const toggleVenueBlockDto = z
  .object({
    is_blocked: z.boolean().optional(),
    isBlocked: z.boolean().optional(),
    seat_ids: z.array(z.string().uuid()).max(200).optional(),
    seatIds: z.array(z.string().uuid()).max(200).optional(),
    reason: z.string().trim().max(200).optional(),
  })
  .transform((b) => ({
    isBlocked: b.is_blocked ?? b.isBlocked ?? true,
    seatIds: b.seat_ids ?? b.seatIds ?? [],
    reason: b.reason,
  }));

export type ToggleVenueBlockDto = z.infer<typeof toggleVenueBlockDto>;

export const refundOrderDto = z
  .object({
    reason: z.string().trim().min(2).max(300).optional(),
  })
  .transform((b) => ({
    reason: b.reason ?? "Refunded by organizer",
  }));

export type RefundOrderDto = z.infer<typeof refundOrderDto>;

export const venueDashboardQueryDto = z
  .object({
    category: z.string().trim().max(40).optional(),
    section: z.string().trim().max(80).optional(),
    booking_status: z.string().trim().max(40).optional(),
    bookingStatus: z.string().trim().max(40).optional(),
    payment_status: z.string().trim().max(40).optional(),
    paymentStatus: z.string().trim().max(40).optional(),
  })
  .transform((q) => ({
    category: q.category,
    section: q.section,
    bookingStatus: q.booking_status ?? q.bookingStatus,
    paymentStatus: q.payment_status ?? q.paymentStatus,
  }));

export type VenueDashboardQueryDto = z.infer<typeof venueDashboardQueryDto>;
