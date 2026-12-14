/** Plain, Prisma-free row shapes for use above the infrastructure layer. */

export interface LiveCoinPackageRecord {
  readonly id: string;
  readonly name: string;
  readonly coins: number;
  readonly priceMinor: bigint;
  readonly currency: string;
  readonly badge: string | null;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export interface LiveGiftRecord {
  readonly id: string;
  readonly name: string;
  readonly emoji: string | null;
  readonly iconUrl: string | null;
  readonly coinCost: number;
  readonly animationKey: string | null;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export interface LiveCoinWalletRecord {
  readonly userId: string;
  readonly balance: bigint;
  readonly pendingCoins: bigint;
  readonly updatedAt: Date;
}

export interface WalletUserSummary {
  readonly displayName: string | null;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly email: string | null;
  readonly phone: string | null;
}

export interface AdminWalletRecord extends LiveCoinWalletRecord {
  readonly user: WalletUserSummary;
}

export interface LiveCoinPurchaseIntentRecord {
  readonly id: string;
  readonly userId: string;
  readonly packageId: string;
  readonly coins: number;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly phoneNumber: string;
  readonly status:
    | "CREATED"
    | "PENDING"
    | "UNKNOWN"
    | "SUCCEEDED"
    | "FAILED"
    | "EXPIRED"
    | "CANCELLED";
  readonly paypackRef: string | null;
  readonly idempotencyKey: string;
  readonly failureReason: string | null;
  readonly expiresAt: Date;
  readonly paidAt: Date | null;
  /** Set only when this purchase was completed via the admin reconciliation flow
   * (manual "Reconcile Payment" action or the automatic stale-purchase sweep),
   * never by the normal webhook/poll path. `reconciledByAdminId` is null both for
   * the automatic sweep and for every purchase that completed normally. */
  readonly reconciledAt: Date | null;
  readonly reconciledByAdminId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface AdminPurchaseIntentRecord extends LiveCoinPurchaseIntentRecord {
  readonly user: WalletUserSummary;
  readonly package: { readonly name: string } | null;
}

export interface PurchaseReconciliationStats {
  readonly pending: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly requiresInvestigation: number;
  readonly reconciled: number;
}

export interface GiftSendResult {
  readonly senderBalance: bigint;
  readonly recipientBalance: bigint;
}

export type LiveGiftRevenueRole = "HOST" | "COHOST";

export interface LiveGiftRevenueShareRecord {
  readonly id: string;
  readonly distributionId: string;
  readonly userId: string;
  readonly role: LiveGiftRevenueRole;
  readonly amountMinor: bigint;
  readonly createdAt: Date;
}

export interface LiveGiftRevenueShareInput {
  readonly userId: string;
  readonly role: LiveGiftRevenueRole;
  readonly amountMinor: bigint;
}

/** One gift's FRW-equivalent value split across the host, co-hosts (if sharing is
 * on and any are present) and the platform — now credited for real into
 * LiveCoinWallet.earningsMinor, not just reported. */
export interface GiftRevenueDistributionInput {
  readonly liveRoomId: string;
  readonly giftId: string;
  readonly senderId: string;
  readonly hostId: string;
  readonly clientTransactionId: string;
  readonly coinCost: number;
  readonly payoutRateMinor: number;
  readonly totalAmountMinor: bigint;
  readonly platformFeePercent: number;
  readonly shareWithCoHosts: boolean;
  readonly coHostIds: readonly string[];
  readonly participantCount: number;
  readonly platformShareMinor: bigint;
  readonly shares: readonly LiveGiftRevenueShareInput[];
}

export interface MyRevenueSummaryRecord {
  readonly totalAmountMinor: bigint;
  readonly soloAmountMinor: bigint;
  readonly coHostedAmountMinor: bigint;
  readonly giftCount: number;
  readonly soloGiftCount: number;
  readonly coHostedGiftCount: number;
  readonly bySession: {
    readonly liveRoomId: string;
    readonly amountMinor: bigint;
    readonly giftCount: number;
    readonly myRole: LiveGiftRevenueRole;
    readonly wasCoHosted: boolean;
  }[];
  readonly history: {
    readonly distributionId: string;
    readonly liveRoomId: string;
    readonly role: LiveGiftRevenueRole;
    readonly amountMinor: bigint;
    readonly createdAt: Date;
  }[];
}

export interface RoomRevenueParticipant {
  readonly userId: string;
  readonly role: LiveGiftRevenueRole;
  readonly amountMinor: bigint;
}

export interface RoomRevenueRecord {
  readonly liveRoomId: string;
  readonly totalAmountMinor: bigint;
  readonly platformShareMinor: bigint;
  readonly giftCount: number;
  readonly participants: readonly RoomRevenueParticipant[];
}

export interface LiveRoomRevenuePolicyRecord {
  readonly liveRoomId: string;
  readonly hostId: string;
  readonly shareWithCoHosts: boolean;
}
