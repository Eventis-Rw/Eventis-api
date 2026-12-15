/**
 * DOMAIN LAYER — Email-Based Ticket Scanner Staff (TICKET_SCANNER),
 * Authoritative Payment Verification, Password Hashing & Rate Limiting.
 *
 * Pure domain logic — zero database or framework imports.
 */

import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

import {
  evaluateGateTierAccess,
  type EventGate,
  type GateScanMode,
  type SuggestedGateRef,
} from "./gate-checkin.js";
import type { TicketOrderStatus, TicketPassStatus, TicketPaymentMethod } from "./ticketing.js";

export type ScannerStaffStatus = "INVITED" | "ACTIVE" | "INACTIVE";
export type ScannerStaffRole = "TICKET_SCANNER";

export interface EventScannerStaff {
  readonly id: string;
  readonly organiserId: string;
  readonly userId: string | null;
  readonly email: string;
  readonly name: string;
  readonly role: ScannerStaffRole;
  readonly status: ScannerStaffStatus;
  readonly hasPassword: boolean;
  readonly inviteExpiresAt: Date | null;
  readonly lastLoginAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface EventScannerAssignment {
  readonly id: string;
  readonly staffId: string;
  readonly eventId: string;
  readonly eventTitle: string;
  readonly eventStartDate: Date;
  readonly eventTime: string;
  readonly eventLocation: string;
  readonly eventCoverImage: string | null;
  readonly gateId: string | null;
  readonly isActive: boolean;
  readonly createdAt: Date;
}

export interface EventScannerStaffWithStats extends EventScannerStaff {
  readonly assignments: readonly EventScannerAssignment[];
  readonly totalScansCount: number;
}

export interface OrganiserCheckInAttendeeRow {
  readonly passId: string;
  readonly orderId: string;
  readonly orderCode: string;
  readonly attendeeId: string;
  readonly attendeeName: string;
  readonly attendeeEmail: string | null;
  readonly ticketCode: string;
  readonly tierName: string;
  readonly tableLabel: string | null;
  readonly unitPriceMinor: bigint;
  readonly currency: string;
  readonly paymentMethod: TicketPaymentMethod;
  readonly paymentStatus: "paid" | "free" | "pending" | "failed" | "refunded" | "cancelled";
  readonly ticketStatus: "valid" | "checked_in" | "cancelled" | "refunded" | "pending_payment";
  readonly checkedIn: boolean;
  readonly checkedInAt: Date | null;
  readonly checkedInByName: string | null;
  readonly checkedInByEmail: string | null;
  readonly gateName: string | null;
  readonly purchasedAt: Date;
}

export interface OrganiserStaffPerformanceRow {
  readonly staffId: string | null;
  readonly staffName: string;
  readonly staffEmail: string | null;
  readonly successfulCheckIns: number;
  readonly rejectedAttempts: number;
  readonly lastScanAt: Date | null;
}

export interface OrganiserCheckInActivityRow {
  readonly id: string;
  readonly eventId: string;
  readonly passId: string | null;
  readonly ticketCode: string | null;
  readonly attendeeId: string | null;
  readonly attendeeName: string | null;
  readonly staffId: string | null;
  readonly staffUserId: string | null;
  readonly staffName: string;
  readonly staffEmail: string | null;
  readonly gateName: string | null;
  readonly action: string;
  readonly syncedFromOffline: boolean;
  readonly scannedAt: Date;
}

export interface OrganiserCheckInDashboard {
  readonly eventId: string;
  readonly eventTitle: string;
  readonly stats: {
    readonly totalValidSold: number;
    readonly totalCheckedIn: number;
    readonly totalNotCheckedIn: number;
    readonly totalCancelled: number;
    readonly totalRefunded: number;
    readonly checkInPercentage: number;
  };
  readonly attendees: readonly OrganiserCheckInAttendeeRow[];
  readonly staffPerformance: readonly OrganiserStaffPerformanceRow[];
  readonly activity: readonly OrganiserCheckInActivityRow[];
}

// ---------------------------------------------------------------------------
// Secure OWASP scrypt Password Hashing (never stores or emails plain text)
// ---------------------------------------------------------------------------

const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 2, maxmem: 32 * 1024 * 1024 };

function deriveScrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, SCRYPT_OPTIONS, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

export function validateScannerPassword(password: string): string | null {
  if (!password || password.length < 8) {
    return "Password must be at least 8 characters long.";
  }
  if (Buffer.byteLength(password, "utf8") > 200) {
    return "Password is too long.";
  }
  return null;
}

export async function hashScannerPassword(password: string): Promise<string> {
  const err = validateScannerPassword(password);
  if (err) throw new Error(err);
  const salt = randomBytes(16);
  const key = await deriveScrypt(password, salt);
  return `scrypt$16384$8$2$${salt.toString("hex")}$${key.toString("hex")}`;
}

export async function verifyScannerPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  if (!password || Buffer.byteLength(password, "utf8") > 200) return false;
  const parts = storedHash.split("$");
  if (
    parts.length !== 6 ||
    parts[0] !== "scrypt" ||
    parts[1] !== "16384" ||
    parts[2] !== "8" ||
    parts[3] !== "2" ||
    !/^[a-f0-9]{32}$/.test(parts[4] ?? "") ||
    !/^[a-f0-9]{128}$/.test(parts[5] ?? "")
  ) {
    return false;
  }
  const actual = await deriveScrypt(password, Buffer.from(parts[4]!, "hex"));
  return timingSafeEqual(actual, Buffer.from(parts[5]!, "hex"));
}

let dummyScannerHash: Promise<string> | undefined;
export function getDummyScannerPasswordHash(): Promise<string> {
  dummyScannerHash ??= hashScannerPassword(randomBytes(24).toString("base64url"));
  return dummyScannerHash;
}

export function hashOpaqueToken(raw: string): string {
  return createHash("sha256").update(raw.trim(), "utf8").digest("hex");
}

export function generateStaffInviteToken(): {
  readonly rawToken: string;
  readonly tokenHash: string;
} {
  const rawToken = `evsi_${randomBytes(32).toString("base64url")}`;
  return { rawToken, tokenHash: hashOpaqueToken(rawToken) };
}

export function generateStaffAuthSessionToken(): {
  readonly rawToken: string;
  readonly tokenHash: string;
} {
  const rawToken = `evsa_${randomBytes(32).toString("base64url")}`;
  return { rawToken, tokenHash: hashOpaqueToken(rawToken) };
}

// ---------------------------------------------------------------------------
// Authoritative Payment + Ticket Verification Rules (never trusts frontend!)
// ---------------------------------------------------------------------------

export type AuthoritativeVerificationDecision =
  | { readonly outcome: "allow_check_in"; readonly isReentry: boolean; readonly paymentVerified: true }
  | { readonly outcome: "allow_check_out"; readonly paymentVerified: true }
  | { readonly outcome: "wrong_event" }
  | { readonly outcome: "refunded"; readonly reason: string }
  | { readonly outcome: "cancelled"; readonly reason: string }
  | { readonly outcome: "pending_payment"; readonly reason: string }
  | { readonly outcome: "failed_payment"; readonly reason: string }
  | { readonly outcome: "gate_paused"; readonly reason: string }
  | { readonly outcome: "wrong_gate"; readonly reason: string; readonly suggestedGates: readonly SuggestedGateRef[] }
  | { readonly outcome: "already_checked_in"; readonly reason: string }
  | { readonly outcome: "not_checked_in"; readonly reason: string };

/**
 * Authoritatively verifies payment completion & ticket validity directly from
 * backend `TicketPass`, `TicketOrder`, and `PaymentIntent` records.
 */
export function evaluateAuthoritativeTicketVerification(input: {
  selectedEventId: string;
  pass: {
    eventId: string;
    tierId: string | null;
    status: TicketPassStatus;
    isInside: boolean;
  };
  order: {
    status: TicketOrderStatus | "REFUNDED";
    totalPriceMinor: bigint;
    paymentMethod: string;
  };
  paymentIntent?: {
    status: string;
  } | null;
  gate: EventGate | null;
  allGates: readonly EventGate[];
  mode: GateScanMode;
}): AuthoritativeVerificationDecision {
  const { selectedEventId, pass, order, paymentIntent, gate, allGates, mode } = input;

  // 1. Event match
  if (pass.eventId !== selectedEventId) {
    return { outcome: "wrong_event" };
  }

  // 2. Refunded & Cancelled checks (order-level and pass-level)
  if (order.status === "REFUNDED") {
    return {
      outcome: "refunded",
      reason: "This ticket has been refunded and is no longer valid for entry.",
    };
  }

  // 3. Authoritative Payment verification (for paid orders, NEVER trust client)
  const isPaidOrder =
    order.totalPriceMinor > 0n && order.paymentMethod.toUpperCase() !== "FREE";

  if (order.status === "PENDING_PAYMENT") {
    return {
      outcome: "pending_payment",
      reason: "Payment for this ticket is still pending. Entry cannot be granted until payment succeeds.",
    };
  }
  if (order.status === "FAILED" || order.status === "EXPIRED") {
    return {
      outcome: "failed_payment",
      reason: "Payment for this ticket failed or expired. Entry denied.",
    };
  }
  if (order.status === "CANCELLED" || pass.status === "CANCELLED") {
    return {
      outcome: "cancelled",
      reason: "This ticket has been cancelled and cannot be used for entry.",
    };
  }

  if (isPaidOrder) {
    if (order.status !== "CONFIRMED") {
      return {
        outcome: "pending_payment",
        reason: "Payment has not been confirmed yet.",
      };
    }
    if (paymentIntent) {
      const piStatus = paymentIntent.status.toUpperCase();
      if (piStatus === "REFUNDED") {
        return {
          outcome: "refunded",
          reason: "The payment for this ticket was refunded.",
        };
      }
      if (piStatus === "PENDING" || piStatus === "CREATED" || piStatus === "PROCESSING") {
        return {
          outcome: "pending_payment",
          reason: "Payment is still processing with the payment provider.",
        };
      }
      if (piStatus !== "SUCCEEDED" && piStatus !== "CONFIRMED" && piStatus !== "COMPLETED") {
        return {
          outcome: "failed_payment",
          reason: "Payment did not complete successfully.",
        };
      }
    }
  }

  // 4. Gate status & Tier-to-gate routing (never consumes pass on wrong gate!)
  if (gate) {
    if (gate.status !== "OPEN") {
      return {
        outcome: "gate_paused",
        reason: `${gate.name} is currently paused by the organizer.`,
      };
    }
    const tierAccess = evaluateGateTierAccess(gate, pass.tierId, allGates);
    if (!tierAccess.allowed) {
      return {
        outcome: "wrong_gate",
        reason: "This ticket tier is assigned to a different entrance.",
        suggestedGates: tierAccess.suggestedGates,
      };
    }
  }

  // 5. Re-entry CHECK_OUT mode
  if (mode === "CHECK_OUT") {
    if (pass.status !== "CHECKED_IN" || !pass.isInside) {
      return {
        outcome: "not_checked_in",
        reason: "Ticket has not been checked in yet.",
      };
    }
    return { outcome: "allow_check_out", paymentVerified: true };
  }

  // 6. Duplicate check-in / Re-entry CHECK_IN mode
  if (pass.status === "CHECKED_IN") {
    if (gate?.allowReentry && !pass.isInside) {
      return { outcome: "allow_check_in", isReentry: true, paymentVerified: true };
    }
    return {
      outcome: "already_checked_in",
      reason: "This ticket has already been checked in.",
    };
  }

  return { outcome: "allow_check_in", isReentry: false, paymentVerified: true };
}

export function deriveOrderPaymentStatus(input: {
  orderStatus: string;
  totalPriceMinor: bigint;
  paymentMethod: string;
  paymentIntentStatus?: string | null;
}): "paid" | "free" | "pending" | "failed" | "refunded" | "cancelled" {
  const os = input.orderStatus.toUpperCase();
  const pi = input.paymentIntentStatus?.toUpperCase();
  if (os === "REFUNDED" || pi === "REFUNDED") return "refunded";
  if (os === "CANCELLED") return "cancelled";
  if (os === "FAILED" || os === "EXPIRED") return "failed";
  if (os === "PENDING_PAYMENT") return "pending";
  if (input.totalPriceMinor === 0n || input.paymentMethod.toUpperCase() === "FREE") {
    return "free";
  }
  if (pi && pi !== "SUCCEEDED" && pi !== "CONFIRMED" && pi !== "COMPLETED") {
    if (pi === "PENDING" || pi === "CREATED" || pi === "PROCESSING") return "pending";
    return "failed";
  }
  return "paid";
}

// ---------------------------------------------------------------------------
// Sliding-Window Rate Limiter for Scanner Auth & Ticket Verification
// ---------------------------------------------------------------------------

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
  ) {}

  consume(key: string, nowMs: number): { allowed: boolean; retryAfterSeconds: number } {
    const cutoff = nowMs - this.windowMs;
    const existing = (this.buckets.get(key) ?? []).filter((ts) => ts > cutoff);

    if (existing.length >= this.maxRequests) {
      const oldest = existing[0] ?? nowMs;
      const retryMs = Math.max(1000, oldest + this.windowMs - nowMs);
      this.buckets.set(key, existing);
      return { allowed: false, retryAfterSeconds: Math.ceil(retryMs / 1000) };
    }

    existing.push(nowMs);
    this.buckets.set(key, existing);
    if (this.buckets.size > 5_000) {
      // Bound memory on long-running servers
      for (const [k, v] of this.buckets) {
        if (v.length === 0 || (v[v.length - 1] ?? 0) <= cutoff) {
          this.buckets.delete(k);
        }
      }
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }
}
