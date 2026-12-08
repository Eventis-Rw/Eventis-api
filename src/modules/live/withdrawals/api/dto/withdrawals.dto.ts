import { z } from "zod";

const positiveMoneyMinor = z
  .string()
  .regex(/^[1-9]\d{0,18}$/, "must be a positive integer string of minor units")
  .transform((v) => BigInt(v));

export const requestWithdrawalDto = z
  .object({
    /**
     * The FRW amount the user wants to withdraw, in minor units — not a coin
     * count. The backend converts this to coins itself (see
     * WithdrawalsService.requestWithdrawal), so a client never has to get the
     * coins-to-FRW conversion right to get a correct result.
     */
    amount_minor: positiveMoneyMinor,
    phone_number: z.string().trim().min(9).max(20),
  })
  .strict();
export type RequestWithdrawalDto = z.infer<typeof requestWithdrawalDto>;

export const idParamDto = z.object({ id: z.uuid() });

export const listWithdrawalsMineDto = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListWithdrawalsMineDto = z.infer<typeof listWithdrawalsMineDto>;

export const listWithdrawalsAdminDto = z.object({
  status: z.enum(["PENDING", "PROCESSING", "PAID", "REJECTED", "FAILED"]).optional(),
  q: z.string().trim().min(1).max(160).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ListWithdrawalsAdminDto = z.infer<typeof listWithdrawalsAdminDto>;

export const reviewWithdrawalDto = z.object({
  action: z.enum(["approve", "reject"]),
  adminNote: z.string().trim().min(1).max(1000).optional(),
});
export type ReviewWithdrawalDto = z.infer<typeof reviewWithdrawalDto>;

export const updateWithdrawalSettingsDto = z
  .object({ minWithdrawalMinor: positiveMoneyMinor.or(z.literal("0").transform(() => 0n)) })
  .strict();
export type UpdateWithdrawalSettingsDto = z.infer<typeof updateWithdrawalSettingsDto>;

export const updatePayoutRateDto = z
  .object({ payoutRateMinor: z.coerce.number().int().min(1).max(1_000_000) })
  .strict();
export type UpdatePayoutRateDto = z.infer<typeof updatePayoutRateDto>;

export const updatePlatformFeeDto = z
  .object({ platformFeePercent: z.coerce.number().int().min(0).max(100) })
  .strict();
export type UpdatePlatformFeeDto = z.infer<typeof updatePlatformFeeDto>;
