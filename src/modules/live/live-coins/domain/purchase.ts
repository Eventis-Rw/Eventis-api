import type { PaypackTransactionStatus } from "../../../../infrastructure/payment-gateways/paypack/paypack.types.js";

export type LiveCoinPurchaseStatus =
  | "CREATED"
  | "PENDING"
  | "UNKNOWN"
  | "SUCCEEDED"
  | "FAILED"
  | "EXPIRED"
  | "CANCELLED";

export type PublicPurchaseStatus =
  | "pending"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "expired"
  | "unknown";

export const PURCHASE_EXPIRY_MINUTES = 10;

const TERMINAL: ReadonlySet<LiveCoinPurchaseStatus> = new Set([
  "SUCCEEDED",
  "FAILED",
  "EXPIRED",
  "CANCELLED",
]);

export function isTerminalPurchaseStatus(status: LiveCoinPurchaseStatus): boolean {
  return TERMINAL.has(status);
}

export function toPublicPurchaseStatus(status: LiveCoinPurchaseStatus): PublicPurchaseStatus {
  if (status === "SUCCEEDED") return "succeeded";
  if (status === "FAILED") return "failed";
  if (status === "CANCELLED") return "cancelled";
  if (status === "EXPIRED") return "expired";
  if (status === "UNKNOWN") return "unknown";
  return "pending";
}

/** Maps a confirmed Paypack transaction status into our purchase status. Never called for
 * the initial cash-in response, which Paypack's docs always show as "pending" — only for
 * a later `find`/webhook result that Paypack is reporting as settled one way or another. */
export function paypackStatusToPurchaseStatus(
  status: PaypackTransactionStatus,
): "SUCCEEDED" | "FAILED" | "PENDING" {
  if (status === "successful" || status === "success") return "SUCCEEDED";
  if (status === "failed") return "FAILED";
  return "PENDING";
}
