/**
 * DOMAIN LAYER — Offline-Capable Ed25519 Signed QR Tickets (ADR 0008).
 *
 * Signs a compact JSON payload with the platform's Ed25519 private key so
 * gate scanners can verify authenticity even when venue connectivity drops,
 * while remaining compact (~200 chars) for fast QR matrix scanning.
 */

import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

export interface SignedTicketQrPayload {
  /** TicketPass UUID. */
  readonly t: string;
  /** Event UUID. */
  readonly e: string;
  /** Human-readable ticket code (EVT-XXXX-XXXX). */
  readonly c: string;
  /** Expiry unix timestamp in seconds (event end + grace window). */
  readonly x: number;
  /** Signing key version for rotation support. */
  readonly v: number;
}

export type VerifyQrResult =
  | { readonly valid: true; readonly payload: SignedTicketQrPayload }
  | {
      readonly valid: false;
      readonly reason: "malformed" | "invalid_signature" | "expired";
    };

export type ParsedCheckInToken =
  | {
      readonly kind: "signed";
      readonly ticketId: string;
      readonly eventId: string;
      readonly ticketCode: string;
      readonly keyVersion: number;
    }
  | {
      readonly kind: "legacy";
      readonly eventId?: string;
      readonly ticketCode: string;
    }
  | {
      readonly kind: "invalid";
      readonly reason: "malformed" | "invalid_signature" | "expired";
    };

const SIGNED_PREFIX = "ev1.";

function loadEd25519PrivateKey(rawKey: string) {
  const trimmed = rawKey.trim();
  if (trimmed.startsWith("-----BEGIN ")) {
    return createPrivateKey(trimmed);
  }
  const decoded = Buffer.from(trimmed, "base64");
  const asUtf8 = decoded.toString("utf8").trim();
  if (asUtf8.startsWith("-----BEGIN ")) {
    return createPrivateKey(asUtf8);
  }
  return createPrivateKey({
    key: decoded,
    format: "der",
    type: "pkcs8",
  });
}

function loadEd25519PublicKey(rawKey: string) {
  const trimmed = rawKey.trim();
  if (trimmed.startsWith("-----BEGIN ")) {
    return createPublicKey(trimmed);
  }
  const decoded = Buffer.from(trimmed, "base64");
  const asUtf8 = decoded.toString("utf8").trim();
  if (asUtf8.startsWith("-----BEGIN ")) {
    return createPublicKey(asUtf8);
  }
  return createPublicKey({
    key: decoded,
    format: "der",
    type: "spki",
  });
}

export function signTicketQr(
  payload: SignedTicketQrPayload,
  privateKeyBase64: string,
): string {
  const key = loadEd25519PrivateKey(privateKeyBase64);
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const signature = sign(null, Buffer.from(encodedPayload, "utf8"), key).toString(
    "base64url",
  );
  return `${SIGNED_PREFIX}${encodedPayload}.${signature}`;
}

export function verifySignedTicketQr(
  token: string,
  publicKeyBase64: string,
  now: Date,
): VerifyQrResult {
  const trimmed = token.trim();
  if (!trimmed.startsWith(SIGNED_PREFIX)) {
    return { valid: false, reason: "malformed" };
  }

  const body = trimmed.slice(SIGNED_PREFIX.length);
  const dotIdx = body.indexOf(".");
  if (dotIdx <= 0 || dotIdx !== body.lastIndexOf(".")) {
    return { valid: false, reason: "malformed" };
  }

  const encodedPayload = body.slice(0, dotIdx);
  const encodedSignature = body.slice(dotIdx + 1);
  if (!encodedPayload || !encodedSignature) {
    return { valid: false, reason: "malformed" };
  }

  let signatureValid: boolean;
  try {
    const key = loadEd25519PublicKey(publicKeyBase64);
    signatureValid = verify(
      null,
      Buffer.from(encodedPayload, "utf8"),
      key,
      Buffer.from(encodedSignature, "base64url"),
    );
  } catch {
    return { valid: false, reason: "invalid_signature" };
  }

  if (!signatureValid) {
    return { valid: false, reason: "invalid_signature" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    );
  } catch {
    return { valid: false, reason: "malformed" };
  }

  if (!isSignedPayload(parsed)) {
    return { valid: false, reason: "malformed" };
  }

  const nowUnix = Math.floor(now.getTime() / 1000);
  if (parsed.x > 0 && nowUnix > parsed.x) {
    return { valid: false, reason: "expired" };
  }

  return { valid: true, payload: parsed };
}

/**
 * Accepts:
 *  1. Signed ADR 0008 token (`ev1.<base64url-json>.<base64url-ed25519>`)
 *  2. Legacy Eventis v1 QR string (`eventis:ticket:v1:<eventId>:<ticketCode>`)
 *  3. Manual gate-entry ticket code (`EVT-XXXX-XXXX`)
 */
export function parseCheckInInput(
  raw: string,
  publicKeyBase64: string,
  now: Date,
): ParsedCheckInToken {
  const cleaned = raw.trim();
  if (!cleaned) {
    return { kind: "invalid", reason: "malformed" };
  }

  if (cleaned.startsWith(SIGNED_PREFIX)) {
    const verified = verifySignedTicketQr(cleaned, publicKeyBase64, now);
    if (!verified.valid) {
      return { kind: "invalid", reason: verified.reason };
    }
    return {
      kind: "signed",
      ticketId: verified.payload.t,
      eventId: verified.payload.e,
      ticketCode: verified.payload.c.toUpperCase(),
      keyVersion: verified.payload.v,
    };
  }

  if (cleaned.startsWith("eventis:ticket:v1:")) {
    const rest = cleaned.slice("eventis:ticket:v1:".length);
    const lastColon = rest.lastIndexOf(":");
    if (lastColon <= 0) {
      return { kind: "invalid", reason: "malformed" };
    }
    const eventId = rest.slice(0, lastColon).trim();
    const ticketCode = rest.slice(lastColon + 1).trim().toUpperCase();
    if (!eventId || !ticketCode) {
      return { kind: "invalid", reason: "malformed" };
    }
    return { kind: "legacy", eventId, ticketCode };
  }

  const upper = cleaned.toUpperCase();
  if (/^EVT-[A-Z0-9-]{4,}$/.test(upper)) {
    return { kind: "legacy", ticketCode: upper };
  }

  return { kind: "invalid", reason: "malformed" };
}

/**
 * Default QR signature expiry: 72 hours after the event's end/start date,
 * giving door teams ample grace for multi-day or late-night events.
 */
export function ticketQrExpiryUnix(eventEndOrStart: Date): number {
  const graceMs = 72 * 60 * 60 * 1000;
  return Math.floor((eventEndOrStart.getTime() + graceMs) / 1000);
}

function isSignedPayload(value: unknown): value is SignedTicketQrPayload {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj["t"] === "string" &&
    obj["t"].length > 0 &&
    typeof obj["e"] === "string" &&
    obj["e"].length > 0 &&
    typeof obj["c"] === "string" &&
    obj["c"].length > 0 &&
    typeof obj["x"] === "number" &&
    Number.isFinite(obj["x"]) &&
    typeof obj["v"] === "number" &&
    Number.isInteger(obj["v"]) &&
    obj["v"] >= 1
  );
}
