import { z } from "zod";

export const paymentPlatformParamDto = z.object({
  platform: z.enum(["findlove", "organiser"]),
});
export type PaymentPlatformParamDto = z.infer<typeof paymentPlatformParamDto>;

export const setPaymentModeDto = z
  .object({
    mode: z.enum(["manual", "automatic"]),
  })
  .strict();
export type SetPaymentModeDto = z.infer<typeof setPaymentModeDto>;
