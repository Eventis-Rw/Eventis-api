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

export const listPurchasesDto = z.object({
  status: z.enum(["CREATED", "PENDING", "UNKNOWN", "SUCCEEDED", "FAILED", "EXPIRED", "CANCELLED"]).optional(),
  q: z.string().trim().min(1).max(160).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListPurchasesDto = z.infer<typeof listPurchasesDto>;

export const listReconciliationDto = z.object({
  status: z.enum(["CREATED", "PENDING", "UNKNOWN", "SUCCEEDED", "FAILED", "EXPIRED", "CANCELLED"]).optional(),
  q: z.string().trim().min(1).max(160).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  requiresInvestigation: z.coerce.boolean().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListReconciliationDto = z.infer<typeof listReconciliationDto>;

export const checkoutDto = z
  .object({
    package_id: z.uuid(),
    phone_number: z.string().trim().min(9).max(20),
  })
  .strict();
export type CheckoutDto = z.infer<typeof checkoutDto>;

export const sendGiftDto = z
  .object({
    gift_id: z.uuid(),
    recipient_user_id: z.uuid(),
    live_room_id: z.string().trim().min(1).max(80),
    transaction_id: z.string().trim().min(8).max(80),
  })
  .strict();
export type SendGiftDto = z.infer<typeof sendGiftDto>;

export const setRevenuePolicyDto = z
  .object({
    live_room_id: z.string().trim().min(1).max(80),
    share_with_co_hosts: z.boolean(),
  })
  .strict();
export type SetRevenuePolicyDto = z.infer<typeof setRevenuePolicyDto>;

const paypackTransactionStatus = z.enum(["pending", "successful", "success", "failed"]);

export const paypackWebhookDto = z.object({
  event_id: z.string().trim().min(1).max(160),
  kind: z.string().trim().min(1).max(80),
  created_at: z.string().trim().min(1),
  data: z.object({
    ref: z.string().trim().min(1).max(64),
    kind: z.enum(["CASHIN", "CASHOUT"]),
    fee: z.number(),
    merchant: z.string().trim().min(1).max(64),
    client: z.string().trim().min(1).max(32),
    amount: z.number(),
    provider: z.string().trim().max(32).optional(),
    status: paypackTransactionStatus,
    created_at: z.string().trim().min(1),
    processed_at: z.string().trim().min(1),
  }),
});
export type PaypackWebhookDto = z.infer<typeof paypackWebhookDto>;
