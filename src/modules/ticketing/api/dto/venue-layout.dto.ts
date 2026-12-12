import { z } from "zod";

import {
  VENUE_ITEM_KINDS,
  VENUE_TEMPLATE_IDS,
  type VenueBookMode,
  type VenueElevation,
} from "../../domain/venue-layout.js";

const moneyMinorSchema = z
  .union([
    z.bigint().min(0n),
    z.number().int().min(0),
    z.string().trim().regex(/^\d+$/, "price_minor must be a non-negative integer string"),
  ])
  .transform((value) => BigInt(value));

const elevationSchema = z
  .union([z.literal(0), z.literal(1), z.literal(2)])
  .default(0) as z.ZodType<VenueElevation>;

const bookModeSchema = z
  .enum(["table", "seat", "TABLE", "SEAT"])
  .default("table")
  .transform((value): VenueBookMode =>
    value.toUpperCase() === "SEAT" ? "SEAT" : "TABLE",
  );

const rawVenueItemSchema = z
  .object({
    id: z.string().trim().max(80).optional(),
    client_key: z.string().trim().max(80).nullable().optional(),
    clientKey: z.string().trim().max(80).nullable().optional(),
    kind: z.enum(VENUE_ITEM_KINDS),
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
    seats: z.number().int().min(0).max(10000).default(0),
    price_minor: moneyMinorSchema.optional(),
    priceMinor: moneyMinorSchema.optional(),
    price: moneyMinorSchema.optional(),
    currency: z.string().trim().length(3).toUpperCase().default("RWF"),
    tier_id: z.string().uuid().nullable().optional(),
    tierId: z.string().uuid().nullable().optional(),
    perk: z.string().trim().max(200).nullable().optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
  })
  .transform((item) => ({
    id: item.id,
    clientKey: item.client_key ?? item.clientKey ?? null,
    kind: item.kind,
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
    priceMinor: item.price_minor ?? item.priceMinor ?? item.price ?? 0n,
    currency: item.currency,
    tierId: item.tier_id ?? item.tierId ?? null,
    perk: item.perk ?? null,
    meta: item.meta ?? {},
  }));

export const upsertVenueLayoutDto = z
  .object({
    name: z.string().trim().min(1).max(120),
    template_id: z.enum(VENUE_TEMPLATE_IDS).optional(),
    templateId: z.enum(VENUE_TEMPLATE_IDS).optional(),
    aspect_ratio: z.number().min(0.4).max(3.0).optional(),
    aspectRatio: z.number().min(0.4).max(3.0).optional(),
    layout_meta: z.record(z.string(), z.unknown()).optional(),
    layoutMeta: z.record(z.string(), z.unknown()).optional(),
    items: z.array(rawVenueItemSchema).max(250),
  })
  .transform((body) => ({
    name: body.name,
    templateId: body.template_id ?? body.templateId ?? "blank",
    aspectRatio: body.aspect_ratio ?? body.aspectRatio ?? 1.05,
    layoutMeta: body.layout_meta ?? body.layoutMeta ?? {},
    items: body.items,
  }));

export type UpsertVenueLayoutDto = z.infer<typeof upsertVenueLayoutDto>;

export const createVenueTemplateDto = z
  .object({
    organisation_id: z.string().uuid().nullable().optional(),
    organisationId: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(1).max(120),
    template_id: z.enum(VENUE_TEMPLATE_IDS).optional(),
    templateId: z.enum(VENUE_TEMPLATE_IDS).optional(),
    aspect_ratio: z.number().min(0.4).max(3.0).optional(),
    aspectRatio: z.number().min(0.4).max(3.0).optional(),
    layout_meta: z.record(z.string(), z.unknown()).optional(),
    layoutMeta: z.record(z.string(), z.unknown()).optional(),
    items: z.array(rawVenueItemSchema).max(250),
  })
  .transform((body) => ({
    organisationId: body.organisation_id ?? body.organisationId ?? null,
    name: body.name,
    templateId: body.template_id ?? body.templateId ?? "blank",
    aspectRatio: body.aspect_ratio ?? body.aspectRatio ?? 1.05,
    layoutMeta: body.layout_meta ?? body.layoutMeta ?? {},
    items: body.items,
  }));

export type CreateVenueTemplateDto = z.infer<typeof createVenueTemplateDto>;

export const listVenueTemplatesQueryDto = z
  .object({
    organisation_id: z.string().uuid().optional(),
    organisationId: z.string().uuid().optional(),
  })
  .transform((q) => ({
    organisationId: q.organisation_id ?? q.organisationId,
  }));

export type ListVenueTemplatesQueryDto = z.infer<typeof listVenueTemplatesQueryDto>;
