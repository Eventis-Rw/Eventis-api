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
