/**
 * DOMAIN LAYER — Multi-Gate Door Check-In & Scoped Gate Staff Management.
 *
 * Pure domain rules for large-venue multi-entrance operations (1 to 100+ gates):
 *  - Bulk gate generation (e.g. VIP Gates 1-5, General Gates 6-40, Backstage 41-50)
 *  - Tier-to-gate routing & smart entrance labels for Digital Passes & PDFs
 *  - Scoped staff invite codes & hashed opaque scanner session tokens
 *  - Atomic entry / re-entry / wrong-gate / duplicate check-in decisions
 *
 * Zero database or NestJS imports.
 */

import { createHash, randomBytes } from "node:crypto";

import type { TicketPass } from "./ticketing.js";

export type EventGateStatus = "OPEN" | "PAUSED" | "CLOSED";
export type GateScanMode = "CHECK_IN" | "CHECK_OUT";
export type GateCheckInAction =
  | "CHECK_IN"
  | "CHECK_OUT"
  | "REJECTED_DUPLICATE"
  | "REJECTED_WRONG_GATE"
  | "REJECTED_PAUSED_GATE"
  | "REJECTED_CANCELLED"
  | "REJECTED_REFUNDED"
  | "REJECTED_PENDING_PAYMENT"
  | "REJECTED_FAILED_PAYMENT"
  | "REJECTED_INVALID";

export const MAX_EVENT_GATES = 150;
export const MAX_BULK_GATES_BATCH = 100;
export const DEFAULT_INVITE_MAX_DEVICES = 50;

export interface EventGate {
  readonly id: string;
  readonly eventId: string;
  readonly name: string;
  readonly code: string;
  readonly zoneLabel: string | null;
  readonly allowedTierIds: readonly string[];
  readonly allowReentry: boolean;
  readonly status: EventGateStatus;
  readonly position: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface EventGateInvite {
  readonly id: string;
  readonly eventId: string;
  readonly gateId: string | null;
  readonly allowedGateIds: readonly string[];
  readonly label: string;
  readonly inviteCode: string;
  readonly maxDevices: number;
  readonly claimedCount: number;
  readonly createdBy: string;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface EventGateScannerSession {
  readonly id: string;
  readonly eventId: string;
  readonly inviteId: string;
  readonly gateId: string | null;
  readonly staffName: string;
  readonly deviceLabel: string | null;
  readonly userId: string | null;
  readonly scansCount: number;
  readonly lastSeenAt: Date | null;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export interface TicketCheckInLogEntry {
  readonly id: string;
  readonly eventId: string;
  readonly passId: string | null;
  readonly gateId: string | null;
  readonly scannerSessionId: string | null;
  readonly actorUserId: string | null;
  readonly staffName: string | null;
  readonly action: GateCheckInAction;
  readonly ticketCode: string | null;
  readonly clientScanId: string | null;
  readonly syncedFromOffline: boolean;
  readonly scannedAt: Date;
  readonly createdAt: Date;
}

export interface SuggestedGateRef {
  readonly id: string;
  readonly name: string;
  readonly code: string;
  readonly zoneLabel: string | null;
}

export interface GateTelemetryItem {
  readonly gate: EventGate;
  readonly checkedInCount: number;
  readonly checkedOutCount: number;
  readonly currentlyInsideCount: number;
  readonly duplicateAttempts: number;
  readonly wrongGateAttempts: number;
  readonly activeStaffCount: number;
  readonly lastScanAt: Date | null;
}

export interface EventGateTelemetry {
  readonly eventId: string;
  readonly totalIssued: number;
  readonly totalCheckedIn: number;
  readonly totalCurrentlyInside: number;
  readonly totalDuplicateAttempts: number;
  readonly totalWrongGateAttempts: number;
  readonly activeStaffCount: number;
  readonly gates: readonly GateTelemetryItem[];
  readonly recentAlerts: readonly TicketCheckInLogEntry[];
}

export interface BulkGateDraft {
  readonly name: string;
  readonly code: string;
  readonly zoneLabel: string | null;
  readonly allowedTierIds: readonly string[];
  readonly allowReentry: boolean;
  readonly status: EventGateStatus;
  readonly position: number;
}

const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomInviteSegment(length: number): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += INVITE_ALPHABET[bytes[i]! % INVITE_ALPHABET.length];
  }
  return out;
}

/** Generates a crisp, easy-to-type 8-char invite code (e.g. `GT7K-2M9P`). */
export function generateGateInviteCode(): string {
  return `${randomInviteSegment(4)}-${randomInviteSegment(4)}`;
}

export function buildGateInviteQrPayload(inviteCode: string): string {
  return `eventis:gate-invite:v1:${inviteCode.trim().toUpperCase()}`;
}

/**
 * Accepts:
 *  - `eventis:gate-invite:v1:GT7K-2M9P`
 *  - Deep links like `mobile://scanner/GT7K-2M9P` or `https://.../scanner/GT7K-2M9P`
 *  - Raw user-typed codes like `gt7k2m9p` or `GT7K-2M9P`
 */
export function normalizeGateInviteCode(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let candidate = trimmed;
  if (candidate.toLowerCase().startsWith("eventis:gate-invite:v1:")) {
    candidate = candidate.slice("eventis:gate-invite:v1:".length);
  } else if (candidate.includes("/scanner/")) {
    candidate = candidate.split("/scanner/")[1]?.split(/[?#]/)[0] ?? "";
  }

  const stripped = candidate.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (stripped.length !== 8) {
    return null;
  }
  return `${stripped.slice(0, 4)}-${stripped.slice(4)}`;
}

/** Generates a cryptographically strong scanner session bearer token + SHA-256 hash. */
export function generateScannerSessionToken(): {
  readonly rawToken: string;
  readonly tokenHash: string;
} {
  const rawToken = `evgs_${randomBytes(32).toString("base64url")}`;
  return { rawToken, tokenHash: hashScannerSessionToken(rawToken) };
}

export function hashScannerSessionToken(rawToken: string): string {
  return createHash("sha256").update(rawToken.trim(), "utf8").digest("hex");
}

/** Builds clean bulk gate definitions (e.g. `Gate 1`..`Gate 50`) without code collisions. */
export function buildBulkGateDefinitions(input: {
  prefix: string;
  startNumber: number;
  count: number;
  zoneLabel?: string | null;
  allowedTierIds?: readonly string[];
  allowReentry?: boolean;
  existingCodes?: readonly string[];
  startPosition?: number;
}): BulkGateDraft[] {
  const prefix = input.prefix.trim() || "Gate";
  const count = Math.min(Math.max(1, Math.floor(input.count)), MAX_BULK_GATES_BATCH);
  const startNumber = Math.max(1, Math.floor(input.startNumber));
  const zoneLabel = input.zoneLabel?.trim() || null;
  const allowedTierIds = [...new Set((input.allowedTierIds ?? []).filter(Boolean))];
  const allowReentry = Boolean(input.allowReentry);
  const startPosition = Math.max(0, input.startPosition ?? 0);

  const codePrefix =
    prefix
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 4) || "G";

  const usedCodes = new Set((input.existingCodes ?? []).map((c) => c.toUpperCase()));
  const drafts: BulkGateDraft[] = [];

  for (let i = 0; i < count; i += 1) {
    const num = startNumber + i;
    const padded = num < 10 ? `0${num}` : String(num);
    let code = `${codePrefix}-${padded}`;
    let suffix = 1;
    while (usedCodes.has(code.toUpperCase())) {
      code = `${codePrefix}-${padded}-${suffix}`;
      suffix += 1;
    }
    usedCodes.add(code.toUpperCase());

    drafts.push({
      name: `${prefix} ${num}`,
      code: code.slice(0, 24),
      zoneLabel,
      allowedTierIds,
      allowReentry,
      status: "OPEN",
      position: startPosition + i,
    });
  }

  return drafts;
}

/**
 * Evaluates whether a ticket's tier is permitted at a specific gate.
 * Returns suggested open gates when routed to the wrong door so ushers can
 * redirect attendees smoothly without consuming their pass.
 */
export function evaluateGateTierAccess(
  gate: Pick<EventGate, "id" | "allowedTierIds">,
  passTierId: string | null,
  allGates: readonly EventGate[],
): { readonly allowed: true } | { readonly allowed: false; readonly suggestedGates: SuggestedGateRef[] } {
  if (gate.allowedTierIds.length === 0) {
    return { allowed: true };
  }
  if (passTierId && gate.allowedTierIds.includes(passTierId)) {
    return { allowed: true };
  }

  const matchingSpecific = allGates.filter(
    (g) =>
      g.id !== gate.id &&
      g.status === "OPEN" &&
      passTierId !== null &&
      g.allowedTierIds.includes(passTierId),
  );
  const fallbackOpen =
    matchingSpecific.length > 0
      ? matchingSpecific
      : allGates.filter(
          (g) =>
            g.id !== gate.id &&
            g.status === "OPEN" &&
            g.allowedTierIds.length === 0,
        );

  return {
    allowed: false,
    suggestedGates: fallbackOpen.slice(0, 6).map((g) => ({
      id: g.id,
      name: g.name,
      code: g.code,
      zoneLabel: g.zoneLabel,
    })),
  };
}

function extractTrailingNumber(name: string): { prefix: string; num: number } | null {
  const match = /^(.*?)(\d+)$/.exec(name.trim());
  if (!match) return null;
  const num = Number.parseInt(match[2]!, 10);
  if (!Number.isFinite(num)) return null;
  return { prefix: match[1]!.trim(), num };
}

/**
 * Formats a concise human-readable entrance label for Digital Passes & PDFs
 * (e.g. `VIP Entrance (Gates 1-5)`, `Gates 6-40`, `Main Gate`, or `Any Entrance (50 Gates)`).
 */
export function resolveAssignedGateLabelForTier(
  gates: readonly EventGate[],
  tierId: string | null,
): string | null {
  const openGates = gates.filter((g) => g.status !== "CLOSED");
  if (openGates.length === 0) return null;

  const explicitMatches = tierId
    ? openGates.filter((g) => g.allowedTierIds.includes(tierId))
    : [];
  const generalMatches = openGates.filter((g) => g.allowedTierIds.length === 0);
  const candidates =
    explicitMatches.length > 0 ? explicitMatches : generalMatches;

  if (candidates.length === 0) return null;
  if (candidates.length === 1) {
    const only = candidates[0]!;
    return only.zoneLabel && !only.name.toLowerCase().includes(only.zoneLabel.toLowerCase())
      ? `${only.zoneLabel} · ${only.name}`
      : only.name;
  }

  // If every single gate in a large venue accepts this tier and there's no zone specialization
  if (explicitMatches.length === 0 && candidates.length === openGates.length && openGates.length >= 6) {
    return `Any Entrance (${openGates.length} Gates)`;
  }

  // Group by common zone label if all candidates share one
  const distinctZones = [...new Set(candidates.map((g) => g.zoneLabel?.trim()).filter(Boolean))];
  const zoneHeader = distinctZones.length === 1 ? distinctZones[0]! : null;

  // Check if gate names form a clean contiguous numeric range (e.g. Gate 1..5 -> Gates 1-5)
  const parsedNumbers = candidates.map((g) => extractTrailingNumber(g.name));
  if (parsedNumbers.every((p) => p !== null)) {
    const prefixes = new Set(parsedNumbers.map((p) => p!.prefix.toLowerCase()));
    if (prefixes.size === 1) {
      const nums = parsedNumbers.map((p) => p!.num).sort((a, b) => a - b);
      const min = nums[0]!;
      const max = nums[nums.length - 1]!;
      const basePrefix = parsedNumbers[0]!.prefix || "Gate";
      const pluralPrefix = basePrefix.toLowerCase().endsWith("s")
        ? basePrefix
        : `${basePrefix}s`;
      const rangeText = `${pluralPrefix} ${min}-${max}`;
      if (zoneHeader && !rangeText.toLowerCase().includes(zoneHeader.toLowerCase())) {
        return `${zoneHeader} (${rangeText})`;
      }
      return rangeText;
    }
  }

  if (zoneHeader) {
    return `${zoneHeader} (${candidates.length} Gates)`;
  }

  if (candidates.length <= 3) {
    return candidates.map((g) => g.name).join(", ");
  }

  return `${candidates[0]!.name} – ${candidates[candidates.length - 1]!.name} (${candidates.length})`;
}

export type GateScanDecision =
  | { readonly outcome: "allow_check_in"; readonly isReentry: boolean }
  | { readonly outcome: "allow_check_out" }
  | { readonly outcome: "wrong_event" }
  | { readonly outcome: "cancelled" }
  | { readonly outcome: "gate_paused" }
  | { readonly outcome: "wrong_gate"; readonly suggestedGates: readonly SuggestedGateRef[] }
  | { readonly outcome: "already_checked_in" }
  | { readonly outcome: "not_checked_in" };

/** Pure state machine deciding how a scan at a given gate should be handled. */
export function evaluateGateScanDecision(input: {
  pass: Pick<TicketPass, "eventId" | "tierId" | "status"> & { isInside?: boolean };
  eventId: string;
  gate: EventGate | null;
  allGates: readonly EventGate[];
  mode: GateScanMode;
}): GateScanDecision {
  const { pass, eventId, gate, allGates, mode } = input;

  if (pass.eventId !== eventId) {
    return { outcome: "wrong_event" };
  }
  if (pass.status === "CANCELLED") {
    return { outcome: "cancelled" };
  }

  if (gate) {
    if (gate.status !== "OPEN") {
      return { outcome: "gate_paused" };
    }
    const tierAccess = evaluateGateTierAccess(gate, pass.tierId, allGates);
    if (!tierAccess.allowed) {
      return {
        outcome: "wrong_gate",
        suggestedGates: tierAccess.suggestedGates,
      };
    }
  }

  const currentlyInside = pass.isInside ?? pass.status === "CHECKED_IN";

  if (mode === "CHECK_OUT") {
    if (pass.status !== "CHECKED_IN" || !currentlyInside) {
      return { outcome: "not_checked_in" };
    }
    return { outcome: "allow_check_out" };
  }

  // CHECK_IN mode
  if (pass.status === "ISSUED") {
    return { outcome: "allow_check_in", isReentry: false };
  }

  if (pass.status === "CHECKED_IN") {
    if (gate?.allowReentry && !currentlyInside) {
      return { outcome: "allow_check_in", isReentry: true };
    }
    return { outcome: "already_checked_in" };
  }

  return { outcome: "already_checked_in" };
}
