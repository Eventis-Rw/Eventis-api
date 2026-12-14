/** The outcome of checking a purchase's Paypack reference against Paypack's own API,
 * shared between `LiveCoinsReconciliationService` (the application-layer code that
 * produces it) and `live-coins.mapper.ts` (which renders it for the admin dashboard) —
 * kept here, in domain, so neither has to import the other across layers. */
export type PurchaseVerdictKind =
  | "SUCCESS"
  | "PENDING"
  | "FAILED"
  | "MISMATCH"
  | "NOT_FOUND"
  | "UNAVAILABLE";

export interface PurchaseVerdict {
  readonly kind: PurchaseVerdictKind;
  readonly paypackStatus?: string;
  readonly paypackAmount?: number;
  readonly paypackKind?: "CASHIN" | "CASHOUT";
  readonly detail?: string;
}
