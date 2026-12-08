export type LiveWithdrawalStatus = "PENDING" | "PROCESSING" | "PAID" | "REJECTED" | "FAILED";

export interface LiveCoinWalletRecord {
  readonly userId: string;
  readonly balance: bigint;
  readonly pendingCoins: bigint;
  /** Withdrawable, FRW-denominated gift-revenue earnings — never touched by coin
   * purchases, only credited by gift-revenue shares. See LiveCoinWallet.earningsMinor. */
  readonly earningsMinor: bigint;
  readonly pendingEarningsMinor: bigint;
  readonly updatedAt: Date;
}

export interface LiveWithdrawalSettingsRecord {
  readonly minWithdrawalMinor: bigint;
  readonly payoutRateMinor: number;
  readonly platformFeePercent: number;
  readonly updatedAt: Date;
}

export interface LiveWithdrawalRequestRecord {
  readonly id: string;
  readonly userId: string;
  readonly coins: bigint;
  readonly amountMinor: bigint;
  readonly feeMinor: bigint;
  readonly netAmountMinor: bigint;
  readonly currency: string;
  readonly phoneNumber: string;
  readonly status: LiveWithdrawalStatus;
  readonly paypackRef: string | null;
  readonly idempotencyKey: string;
  readonly reviewedById: string | null;
  readonly reviewedAt: Date | null;
  readonly adminNote: string | null;
  readonly failureReason: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface WithdrawalUserSummary {
  readonly displayName: string | null;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly email: string | null;
  readonly phone: string | null;
}

export interface AdminWithdrawalRequestRecord extends LiveWithdrawalRequestRecord {
  readonly user: WithdrawalUserSummary;
}
