export type PaymentPlatformCode = "FINDLOVE" | "ORGANISER";
export type PaymentModeCode = "MANUAL" | "AUTOMATIC";

export interface PaymentModeConfig {
  readonly platform: PaymentPlatformCode;
  readonly mode: PaymentModeCode;
  readonly updatedAt: Date;
  readonly updatedById: string | null;
}
