import { z } from "zod";

import { EVENT_STATUSES } from "../../domain/event.js";

const dateSchema = z.preprocess((val) => {
  if (typeof val === "string" || val instanceof Date) {
    const d = new Date(val);
    if (!isNaN(d.getTime())) return d;
  }
  return val;
}, z.date({ message: "date must be a valid date" }));

const nullableDateSchema = z.preprocess(
  (val) => (val === "" || val === undefined ? null : val),
  dateSchema.nullable(),
);

const optionalNumber = (min: number, max: number) =>
  z.preprocess(
    (val) => (val === "" || val === undefined ? undefined : val),
    z.coerce.number().min(min).max(max).nullable().optional(),
  );

const optionalInteger = (min: number, max: number) =>
  z.preprocess(
    (val) => {
      if (val === "null") return null;
      if (val === "" || val === undefined) return undefined;
      return val;
    },
    z.coerce.number().int().min(min).max(max).nullable().optional(),
  );

const booleanSchema = z.preprocess(
  (val) =>
    val === "true" || val === "1"
      ? true
      : val === "false" || val === "0"
        ? false
        : val,
  z.boolean(),
);

const bigintSchema = z
  .union([
    z.bigint(),
    z.number().int().nonnegative(),
    z.string().regex(/^\d+$/, "price_minor must be a positive integer"),
  ])
  .transform((value) => BigInt(value));

const optionalBigint = z.preprocess(
  (val) => (val === "null" ? null : val === "" || val === undefined ? undefined : val),
  bigintSchema.nullable().optional(),
);

const tagsSchema = z.preprocess(
  (val) =>
    typeof val === "string"
      ? val
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
      : val,
  z.array(z.string().trim().min(1).max(40)).max(20),
);

/** External ticketing link (e.g. a ticket platform). Only web links, since attendees open it directly. */
const ticketUrlSchema = z.preprocess(
  (val) => (val === "" || val === "null" ? null : val),
  z
    .string()
    .trim()
    .max(500)
    .url("booking_url must be a valid link")
    .refine((value) => /^https?:\/\//i.test(value), "booking_url must start with http:// or https://")
    .nullable()
    .optional(),
);

const nullableUuid = z.string().uuid().nullable().optional();
const nullableText = (max: number) =>
  z.string().trim().max(max).nullable().optional();

export const createEventDto = z
  .object({
    title: z
      .string()
      .trim()
      .min(4, "title must be at least 4 characters")
      .max(160, "title cannot exceed 160 characters"),
    description: nullableText(10_000),
    category: nullableText(60),
    category_id: nullableUuid,
    location: z
      .string()
      .trim()
      .min(2, "location must be at least 2 characters")
      .max(255, "location cannot exceed 255 characters"),
    city: nullableText(120),
    latitude: optionalNumber(-90, 90),
    longitude: optionalNumber(-180, 180),
    radius_meters: z.coerce.number().int().min(50).max(100_000).nullable().optional(),
    start_date: dateSchema,
    time: z
      .string()
      .trim()
      .regex(
        /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/,
        "time must be in HH:mm format (e.g. 18:00)",
      ),
    end_date: nullableDateSchema.optional(),
    end_time: z
      .string()
      .trim()
      .regex(
        /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/,
        "end_time must be in HH:mm format (e.g. 20:00)",
      )
      .nullable()
      .optional(),
    timezone: z.string().trim().min(1).max(40).optional().default("Africa/Kigali"),
    status: z.enum(EVENT_STATUSES).optional().default("draft"),
    capacity: optionalInteger(1, 1_000_000),
    is_paid: booleanSchema.optional().default(false),
    price_minor: optionalBigint,
    currency: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{3}$/, "currency must be a 3-letter code")
      .transform((value) => value.toUpperCase())
      .optional()
      .default("RWF"),
    booking_url: ticketUrlSchema,
    instructions: nullableText(10_000),
    tags: tagsSchema.optional().default([]),
    organisation_id: nullableUuid,
  })
  // Paid entry supports either Eventis in-app ticketing (price_minor > 0)
  // or an external ticket platform link (booking_url).
  .refine(
    (value) =>
      !value.is_paid ||
      Boolean(value.booking_url) ||
      (value.price_minor != null && value.price_minor > 0n),
    {
      message:
        "Paid events require either a positive price_minor (in-app ticketing) or a booking_url (external ticketing)",
      path: ["price_minor"],
    },
  )
  .refine((value) => !value.is_paid || value.price_minor == null || value.price_minor > 0n, {
    message: "price_minor must be greater than 0 when provided",
    path: ["price_minor"],
  })
  .refine(
    (value) =>
      !value.end_date || value.end_date.getTime() >= value.start_date.getTime(),
    {
      message: "end_date cannot be before start_date",
      path: ["end_date"],
    },
  );

export type CreateEventDto = z.infer<typeof createEventDto>;
