import { toWire } from "@eventis/contracts";

import type { AdminWithdrawalRequestRecord, LiveWithdrawalRequestRecord } from "../domain/records.js";

export function toEarningsResponse(row: {
  amountMinor: bigint;
  pendingAmountMinor: bigint;
  payoutRateMinor: number;
  minWithdrawalMinor: bigint;
}) {
  return {
    amount_minor: toWire(row.amountMinor),
    pending_amount_minor: toWire(row.pendingAmountMinor),
    payout_rate_minor: row.payoutRateMinor,
    min_withdrawal_minor: toWire(row.minWithdrawalMinor),
    currency: "RWF" as const,
  };
}

export function toWithdrawalResponse(row: LiveWithdrawalRequestRecord) {
  return {
    id: row.id,
    status: row.status.toLowerCase() as Lowercase<LiveWithdrawalRequestRecord["status"]>,
    coins: toWire(row.coins),
    amount_minor: toWire(row.amountMinor),
    fee_minor: toWire(row.feeMinor),
    net_amount_minor: toWire(row.netAmountMinor),
    currency: row.currency,
    phone_number: row.phoneNumber,
    failure_reason: row.failureReason,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
export type WithdrawalResponse = ReturnType<typeof toWithdrawalResponse>;

export function toAdminWithdrawalResponse(row: AdminWithdrawalRequestRecord) {
  return {
    id: row.id,
    status: row.status.toLowerCase() as Lowercase<AdminWithdrawalRequestRecord["status"]>,
    coins: toWire(row.coins),
    amountMinor: toWire(row.amountMinor),
    feeMinor: toWire(row.feeMinor),
    netAmountMinor: toWire(row.netAmountMinor),
    currency: row.currency,
    phoneNumber: row.phoneNumber,
    failureReason: row.failureReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    user: {
      displayName: row.user.displayName || [row.user.firstName, row.user.lastName].filter(Boolean).join(" ") || null,
      email: row.user.email,
      phone: row.user.phone,
    },
    paypackRef: row.paypackRef,
    adminNote: row.adminNote,
    reviewedById: row.reviewedById,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
  };
}
