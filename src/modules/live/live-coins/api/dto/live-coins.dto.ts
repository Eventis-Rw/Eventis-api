import { z } from "zod";

const positiveMoneyMinor = z
  .string()
  .regex(/^[1-9]\d{0,18}$/, "must be a positive integer string of minor units")
  .transform((v) => BigInt(v));

export const idParamDto = z.object({ id: z.uuid() });

export const createPackageDto = z.object({
  name: z.string().trim().min(1).max(60),
  coins: z.coerce.number().int().min(1),
  priceMinor: positiveMoneyMinor,
  currency: z.literal("RWF").default("RWF"),
  badge: z.string().trim().max(24).optional().nullable(),
});
export type CreatePackageDto = z.infer<typeof createPackageDto>;

export const updatePackageDto = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  coins: z.coerce.number().int().min(1).optional(),
  priceMinor: positiveMoneyMinor.optional(),
  currency: z.literal("RWF").optional(),
  badge: z.string().trim().max(24).optional().nullable(),
  isActive: z.boolean().optional(),
  sortOrder: z.coerce.number().int().min(0).optional(),
});
export type UpdatePackageDto = z.infer<typeof updatePackageDto>;

const reorderDto = z.object({
  order: z
    .array(z.object({ id: z.uuid(), sortOrder: z.coerce.number().int().min(0) }))
    .min(1),
});
export { reorderDto };
export type ReorderDto = z.infer<typeof reorderDto>;

export const createGiftFieldsDto = z.object({
  name: z.string().trim().min(1).max(60),
  coinCost: z.coerce.number().int().min(1),
  animationKey: z.string().trim().max(60).optional().nullable(),
  emoji: z.string().trim().max(16).optional().nullable(),
});
export type CreateGiftFieldsDto = z.infer<typeof createGiftFieldsDto>;

export const updateGiftFieldsDto = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  coinCost: z.coerce.number().int().min(1).optional(),
  animationKey: z.string().trim().max(60).optional().nullable(),
  emoji: z.string().trim().max(16).optional().nullable(),
  isActive: z.coerce.boolean().optional(),
  removeIcon: z.coerce.boolean().optional(),
  sortOrder: z.coerce.number().int().min(0).optional(),
});
export type UpdateGiftFieldsDto = z.infer<typeof updateGiftFieldsDto>;

export const listWalletsDto = z.object({
  q: z.string().trim().min(1).max(160).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListWalletsDto = z.infer<typeof listWalletsDto>;
