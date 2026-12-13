import { generateKeyPairSync } from "node:crypto";

import { describe, expect, it } from "bun:test";

import {
  parseCheckInInput,
  signTicketQr,
  ticketQrExpiryUnix,
  verifySignedTicketQr,
} from "./qr-signer.js";
import {
  availableTierCapacity,
  calculateOrderPricing,
  detectEventMaterialChanges,
  evaluateCheckIn,
  generateOrderCode,
  generateTicketCode,
  holdExpiresAt,
  isHoldActive,
  resolveGuestNames,
} from "./ticketing.js";

function generateTestEd25519Pair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    privateKeyBase64: privateKey
      .export({ type: "pkcs8", format: "der" })
      .toString("base64"),
    publicKeyBase64: publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
  };
}

describe("ticketing domain", () => {
  it("computes bigint pricing for tiers, whole tables, and per-seat zones", () => {
    const free = calculateOrderPricing({ quantity: 1, tierPriceMinor: 0n });
    expect(free).toEqual({
      unitPriceMinor: 0n,
      totalPriceMinor: 0n,
      passCount: 1,
      inventoryUnits: 1,
      isFree: true,
    });

    const multiTier = calculateOrderPricing({
      quantity: 3,
      tierPriceMinor: 15000n,
    });
    expect(multiTier).toEqual({
      unitPriceMinor: 15000n,
      totalPriceMinor: 45000n,
      passCount: 3,
      inventoryUnits: 3,
      isFree: false,
    });

    // Whole VIP table sells at one flat price, consumes all 6 seats, issues named passes up to 6.
    const wholeTable = calculateOrderPricing({
      quantity: 4,
      venueItem: { priceMinor: 250000n, bookMode: "TABLE", seats: 6 },
    });
    expect(wholeTable).toEqual({
      unitPriceMinor: 250000n,
      totalPriceMinor: 250000n,
      passCount: 4,
      inventoryUnits: 6,
      isFree: false,
    });

    const perSeat = calculateOrderPricing({
      quantity: 3,
      venueItem: { priceMinor: 20000n, bookMode: "SEAT", seats: 30 },
    });
    expect(perSeat).toEqual({
      unitPriceMinor: 20000n,
      totalPriceMinor: 60000n,
      passCount: 3,
      inventoryUnits: 3,
      isFree: false,
    });
  });

  it("resolves individual guest names for multi-ticket orders", () => {
    expect(resolveGuestNames("Pacific", ["Pacific", "Aline", "Eric"], 3)).toEqual([
      "Pacific",
      "Aline",
      "Eric",
    ]);
    expect(resolveGuestNames("Pacific", ["Pacific"], 3)).toEqual([
      "Pacific",
      "Pacific (Guest 2)",
      "Pacific (Guest 3)",
    ]);
  });

  it("tracks 10-minute hold expiration and tier availability", () => {
    const start = new Date("2026-12-13T18:00:00.000Z");
    const expires = holdExpiresAt(start);
    expect(expires.toISOString()).toBe("2026-12-13T18:10:00.000Z");

    expect(isHoldActive({ releasedAt: null, expiresAt: expires }, new Date("2026-12-13T18:05:00.000Z"))).toBe(true);
    expect(isHoldActive({ releasedAt: null, expiresAt: expires }, new Date("2026-12-13T18:10:00.000Z"))).toBe(false);
    expect(isHoldActive({ releasedAt: start, expiresAt: expires }, start)).toBe(false);

    expect(availableTierCapacity({ capacity: null, soldCount: 25 }, 5)).toBeNull();
    expect(availableTierCapacity({ capacity: 100, soldCount: 80 }, 12)).toBe(8);
  });

  it("generates well-formed order and ticket codes", () => {
    expect(generateOrderCode()).toMatch(/^ORD-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(generateTicketCode()).toMatch(/^EVT-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  });

  it("enforces check-in state machine rules", () => {
    expect(evaluateCheckIn({ eventId: "e1", status: "ISSUED" }, "e1")).toBe("admit");
    expect(evaluateCheckIn({ eventId: "e1", status: "CHECKED_IN" }, "e1")).toBe("already_checked_in");
    expect(evaluateCheckIn({ eventId: "e1", status: "CANCELLED" }, "e1")).toBe("cancelled");
    expect(evaluateCheckIn({ eventId: "e2", status: "ISSUED" }, "e1")).toBe("wrong_event");
  });

  it("detects material schedule, venue, and status changes for holder notices", () => {
    const base = {
      startDate: new Date("2026-12-20T00:00:00.000Z"),
      time: "19:00",
      endDate: new Date("2026-12-21T00:00:00.000Z"),
      endTime: "02:00",
      location: "Kigali Convention Centre",
      status: "published",
    };

    expect(detectEventMaterialChanges(base, { ...base })).toEqual([]);

    const changes = detectEventMaterialChanges(base, {
      ...base,
      time: "20:00",
      endTime: "03:00",
      location: "BK Arena Kigali",
      status: "paused",
    });

    expect(changes).toEqual([
      { field: "time", label: "Start Time", oldValue: "19:00", newValue: "20:00" },
      { field: "end_time", label: "End Time", oldValue: "02:00", newValue: "03:00" },
      {
        field: "location",
        label: "Venue / Location",
        oldValue: "Kigali Convention Centre",
        newValue: "BK Arena Kigali",
      },
      {
        field: "status",
        label: "Event Status",
        oldValue: "published",
        newValue: "paused",
      },
    ]);
  });
});

describe("Ed25519 QR signer (ADR 0008)", () => {
  it("signs and verifies a compact QR token, and rejects tampered or expired tokens", () => {
    const { privateKeyBase64, publicKeyBase64 } = generateTestEd25519Pair();
    const now = new Date("2026-12-13T18:00:00.000Z");
    const exp = ticketQrExpiryUnix(new Date("2026-12-15T20:00:00.000Z"));

    const token = signTicketQr(
      {
        t: "11111111-1111-4111-8111-111111111111",
        e: "22222222-2222-4222-8222-222222222222",
        c: "EVT-ABCD-2345",
        x: exp,
        v: 1,
      },
      privateKeyBase64,
    );

    expect(token.startsWith("ev1.")).toBe(true);
    expect(token.length).toBeLessThan(300);

    const verified = verifySignedTicketQr(token, publicKeyBase64, now);
    expect(verified.valid).toBe(true);
    if (verified.valid) {
      expect(verified.payload.c).toBe("EVT-ABCD-2345");
      expect(verified.payload.v).toBe(1);
    }

    // Tampering with payload invalidates Ed25519 signature.
    const parts = token.split(".");
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        t: "11111111-1111-4111-8111-111111111111",
        e: "33333333-3333-4333-8333-333333333333",
        c: "EVT-ABCD-2345",
        x: exp,
        v: 1,
      }),
      "utf8",
    ).toString("base64url");
    const tampered = `ev1.${tamperedPayload}.${parts[2]}`;
    const tamperedCheck = verifySignedTicketQr(tampered, publicKeyBase64, now);
    expect(tamperedCheck).toEqual({ valid: false, reason: "invalid_signature" });

    // Expired signature is rejected.
    const afterExpiry = new Date((exp + 60) * 1000);
    expect(verifySignedTicketQr(token, publicKeyBase64, afterExpiry)).toEqual({
      valid: false,
      reason: "expired",
    });

    // Supports signed, legacy v1, and manual EVT-XXXX codes.
    const parsedSigned = parseCheckInInput(token, publicKeyBase64, now);
    expect(parsedSigned.kind).toBe("signed");
    expect(
      parseCheckInInput(
        "eventis:ticket:v1:22222222-2222-4222-8222-222222222222:EVT-ABCD-2345",
        publicKeyBase64,
        now,
      ),
    ).toEqual({
      kind: "legacy",
      eventId: "22222222-2222-4222-8222-222222222222",
      ticketCode: "EVT-ABCD-2345",
    });
    expect(parseCheckInInput("evt-abcd-2345", publicKeyBase64, now)).toEqual({
      kind: "legacy",
      ticketCode: "EVT-ABCD-2345",
    });
  });

  it("supports base64-encoded PEM and raw PEM Ed25519 keys (VPS deployment format)", () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const privPemB64 = Buffer.from(privPem, "utf8").toString("base64");
    const pubPemB64 = Buffer.from(pubPem, "utf8").toString("base64");

    const now = new Date("2026-12-13T18:00:00.000Z");
    const exp = ticketQrExpiryUnix(new Date("2026-12-15T20:00:00.000Z"));
    const token = signTicketQr(
      {
        t: "11111111-1111-4111-8111-111111111111",
        e: "22222222-2222-4222-8222-222222222222",
        c: "EVT-VPS1-2345",
        x: exp,
        v: 1,
      },
      privPemB64,
    );

    const verifiedFromB64Pem = verifySignedTicketQr(token, pubPemB64, now);
    expect(verifiedFromB64Pem.valid).toBe(true);
    const verifiedFromRawPem = verifySignedTicketQr(token, pubPem, now);
    expect(verifiedFromRawPem.valid).toBe(true);
  });
});
