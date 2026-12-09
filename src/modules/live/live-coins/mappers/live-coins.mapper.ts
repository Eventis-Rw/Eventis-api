import { toWire } from "@eventis/contracts";

import type { PurchaseVerdict } from "../domain/purchase-verdict.js";
import { toPublicPurchaseStatus } from "../domain/purchase.js";
import type {
  AdminPurchaseIntentRecord,
  AdminWalletRecord,
  LiveCoinPackageRecord,
  LiveCoinPurchaseIntentRecord,
  LiveCoinWalletRecord,
  LiveGiftRecord,
  MyRevenueSummaryRecord,
  PurchaseReconciliationStats,
  RoomRevenueRecord,
} from "../domain/records.js";

export function toPackageResponse(row: LiveCoinPackageRecord) {
  return {
    id: row.id,
    name: row.name,
    coins: row.coins,
    priceMinor: toWire(row.priceMinor),
    currency: row.currency,
    badge: row.badge,
  };
}

export function toAdminPackageResponse(row: LiveCoinPackageRecord) {
  return { ...toPackageResponse(row), isActive: row.isActive, sortOrder: row.sortOrder };
}

export function toGiftResponse(row: LiveGiftRecord) {
  return {
    id: row.id,
    name: row.name,
    emoji: row.emoji,
    iconUrl: row.iconUrl,
    coinCost: row.coinCost,
    animationKey: row.animationKey,
  };
}

export function toAdminGiftResponse(row: LiveGiftRecord) {
  return { ...toGiftResponse(row), isActive: row.isActive, sortOrder: row.sortOrder };
}

export function toWalletResponse(row: LiveCoinWalletRecord) {
  return { balance: toWire(row.balance), currency: "RWF" as const };
}

export function toPurchaseResponse(row: LiveCoinPurchaseIntentRecord, message: string) {
  return {
    payment_id: row.id,
    status: toPublicPurchaseStatus(row.status),
    coins: row.coins,
    amount_minor: toWire(row.amountMinor),
    currency: row.currency,
    expires_at: row.expiresAt.toISOString(),
    message,
  };
}
export type PurchaseResponse = ReturnType<typeof toPurchaseResponse>;

export function toAdminPurchaseResponse(row: AdminPurchaseIntentRecord) {
  return {
    id: row.id,
    status: toPublicPurchaseStatus(row.status),
    coins: row.coins,
    amountMinor: toWire(row.amountMinor),
    currency: row.currency,
    phoneNumber: row.phoneNumber,
    paypackRef: row.paypackRef,
    failureReason: row.failureReason,
    packageName: row.package?.name ?? null,
    user: {
      id: row.userId,
      displayName:
        row.user.displayName ||
        [row.user.firstName, row.user.lastName].filter(Boolean).join(" ") ||
        "Eventis user",
      email: row.user.email,
      phone: row.user.phone,
    },
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toReconciliationItemResponse(row: AdminPurchaseIntentRecord) {
  return {
    ...toAdminPurchaseResponse(row),
    walletCredited: row.status === "SUCCEEDED" && row.paidAt !== null,
    reconciledAt: row.reconciledAt?.toISOString() ?? null,
    reconciledByAdminId: row.reconciledByAdminId,
  };
}

export function toReconciliationListResponse(
  page: { items: AdminPurchaseIntentRecord[]; total: number; stats: PurchaseReconciliationStats },
  query: { page: number; pageSize: number },
) {
  return {
    items: page.items.map(toReconciliationItemResponse),
    total: page.total,
    page: query.page,
    pageSize: query.pageSize,
    stats: page.stats,
  };
}

export function toPurchaseStatusResponse(row: LiveCoinPurchaseIntentRecord) {
  return {
    id: row.id,
    status: toPublicPurchaseStatus(row.status),
    coins: row.coins,
    amountMinor: toWire(row.amountMinor),
    currency: row.currency,
    paypackRef: row.paypackRef,
    failureReason: row.failureReason,
    walletCredited: row.status === "SUCCEEDED" && row.paidAt !== null,
    reconciledAt: row.reconciledAt?.toISOString() ?? null,
    reconciledByAdminId: row.reconciledByAdminId,
  };
}

export function toPurchaseVerdictResponse(verdict: PurchaseVerdict) {
  return {
    verdict: verdict.kind,
    paypackStatus: verdict.paypackStatus ?? null,
    paypackAmount: verdict.paypackAmount ?? null,
    paypackKind: verdict.paypackKind ?? null,
    detail: verdict.detail ?? null,
  };
}

function sharePercent(amountMinor: bigint, totalMinor: bigint): number {
  if (totalMinor <= 0n) return 0;
  return Math.round((Number(amountMinor) / Number(totalMinor)) * 10000) / 100; // money-guard: display-only percentage, not a credited amount
}

export function toMyRevenueResponse(
  row: MyRevenueSummaryRecord,
  earnings: { amountMinor: bigint; pendingAmountMinor: bigint; completedPayoutsAmountMinor: bigint },
  platformFeePercent: number,
) {
  return {
    total_amount_minor: toWire(row.totalAmountMinor),
    solo_amount_minor: toWire(row.soloAmountMinor),
    co_hosted_amount_minor: toWire(row.coHostedAmountMinor),
    currency: "RWF" as const,
    gift_count: row.giftCount,
    solo_gift_count: row.soloGiftCount,
    co_hosted_gift_count: row.coHostedGiftCount,
    available_amount_minor: toWire(earnings.amountMinor),
    pending_amount_minor: toWire(earnings.pendingAmountMinor),
    completed_payouts_amount_minor: toWire(earnings.completedPayoutsAmountMinor),
    platform_fee_percent: platformFeePercent,
    by_session: row.bySession.map((s) => ({
      live_room_id: s.liveRoomId,
      amount_minor: toWire(s.amountMinor),
      gift_count: s.giftCount,
      my_role: s.myRole,
      was_co_hosted: s.wasCoHosted,
    })),
    history: row.history.map((h) => ({
      distribution_id: h.distributionId,
      live_room_id: h.liveRoomId,
      role: h.role,
      amount_minor: toWire(h.amountMinor),
      created_at: h.createdAt.toISOString(),
    })),
  };
}

export function toRevenuePolicyResponse(row: {
  liveRoomId: string;
  shareWithCoHosts: boolean;
  platformFeePercent: number;
  hostSharePercent: number;
}) {
  return {
    live_room_id: row.liveRoomId,
    share_with_co_hosts: row.shareWithCoHosts,
    platform_fee_percent: row.platformFeePercent,
    host_share_percent: row.hostSharePercent,
  };
}

export function toRoomRevenueResponse(row: RoomRevenueRecord) {
  const totalWithPlatform = row.totalAmountMinor;
  return {
    live_room_id: row.liveRoomId,
    total_amount_minor: toWire(row.totalAmountMinor),
    currency: "RWF" as const,
    gift_count: row.giftCount,
    platform: {
      amount_minor: toWire(row.platformShareMinor),
      share_percent: sharePercent(row.platformShareMinor, totalWithPlatform),
    },
    participants: row.participants.map((p) => ({
      user_id: p.userId,
      role: p.role,
      amount_minor: toWire(p.amountMinor),
      share_percent: sharePercent(p.amountMinor, totalWithPlatform),
    })),
  };
}

export function toAdminWalletResponse(row: AdminWalletRecord) {
  return {
    userId: row.userId,
    displayName:
      row.user.displayName ||
      [row.user.firstName, row.user.lastName].filter(Boolean).join(" ") ||
      "Eventis user",
    balance: toWire(row.balance),
    updatedAt: row.updatedAt.toISOString(),
  };
}
