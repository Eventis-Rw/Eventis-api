/**
 * Wire shapes for Paypack's REST API (https://docs.paypack.rw), read directly from the
 * official docs on 2026-12-07. Field names here must match Paypack's docs exactly — this
 * file is the one place that translation happens; nothing else in the codebase should
 * guess at Paypack's JSON shape. See docs/guides/paypack-integration.md §5 for the audit
 * that produced these types, including what Paypack's docs leave unconfirmed.
 */

export type PaypackTransactionKind = "CASHIN" | "CASHOUT";

/** Paypack's docs show "pending"/"successful"/"failed" in examples and also say "success"
 * in prose for the Events page — treat both "success" and "successful" as the same thing. */
export type PaypackTransactionStatus =
  | "pending"
  | "successful"
  | "success"
  | "failed";

export interface PaypackAuthorizeResponse {
  readonly access: string;
  readonly refresh: string;
  readonly expires: string;
}

export interface PaypackCashinRequest {
  readonly amount: number;
  readonly number: string;
}

export interface PaypackTransactionCreatedResponse {
  readonly amount: number;
  readonly created_at: string;
  readonly kind: PaypackTransactionKind;
  readonly ref: string;
  readonly status: PaypackTransactionStatus;
}

export interface PaypackFindTransactionResponse {
  readonly amount: number;
  readonly client: string;
  readonly fee: number;
  readonly kind: PaypackTransactionKind;
  readonly merchant: string;
  readonly ref: string;
  readonly status: PaypackTransactionStatus;
  readonly timestamp: string;
}

export interface PaypackWebhookData {
  readonly ref: string;
  readonly kind: PaypackTransactionKind;
  readonly fee: number;
  readonly merchant: string;
  readonly client: string;
  readonly amount: number;
  readonly provider?: string;
  readonly status: PaypackTransactionStatus;
  readonly created_at: string;
  readonly processed_at: string;
}

export interface PaypackWebhookPayload {
  readonly event_id: string;
  readonly kind: string; // documented value: "transaction:processed"
  readonly created_at: string;
  readonly data: PaypackWebhookData;
}

/** Normalizes Paypack's observed status spellings into one of two outcomes we act on. */
export function paypackStatusIsSuccess(status: PaypackTransactionStatus): boolean {
  return status === "successful" || status === "success";
}

export function paypackStatusIsFailed(status: PaypackTransactionStatus): boolean {
  return status === "failed";
}

export function paypackStatusIsPending(status: PaypackTransactionStatus): boolean {
  return !paypackStatusIsSuccess(status) && !paypackStatusIsFailed(status);
}
