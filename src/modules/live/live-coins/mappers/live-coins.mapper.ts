import { toWire } from "@eventis/contracts";

import type {
  AdminWalletRecord,
  LiveCoinPackageRecord,
  LiveCoinWalletRecord,
  LiveGiftRecord,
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
