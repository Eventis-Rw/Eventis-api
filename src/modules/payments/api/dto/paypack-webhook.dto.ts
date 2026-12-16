import { z } from "zod";

/**
 * Wire shape for the subscriptions Paypack application's webhook — a module-local copy
 * of the Live-coins webhook DTO (src/modules/live/live-coins/api/dto/live-coins.dto.ts)
 * rather than a shared import, to keep the two Paypack integrations fully decoupled.
 */
const paypackTransactionStatus = z.enum([
  "pending",
  "successful",
  "success",
  "failed",
]);

export const paypackSubscriptionsWebhookDto = z.object({
  event_id: z.string().trim().min(1).max(160),
  kind: z.string().trim().min(1).max(80),
  created_at: z.string().trim().min(1),
  data: z.object({
    ref: z.string().trim().min(1).max(64),
    kind: z.enum(["CASHIN", "CASHOUT"]),
    fee: z.number(),
    merchant: z.string().trim().min(1).max(64),
    client: z.string().trim().min(1).max(32),
    amount: z.number().int().nonnegative(),
    provider: z.string().trim().max(32).optional(),
    status: paypackTransactionStatus,
    created_at: z.string().trim().min(1),
    processed_at: z.string().trim().min(1),
  }),
});
export type PaypackSubscriptionsWebhookDto = z.infer<
  typeof paypackSubscriptionsWebhookDto
>;
