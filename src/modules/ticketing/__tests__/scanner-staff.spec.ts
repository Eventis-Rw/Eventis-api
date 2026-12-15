import { describe, expect, it } from "bun:test";

import {
  deriveOrderPaymentStatus,
  evaluateAuthoritativeTicketVerification,
  generateStaffAuthSessionToken,
  generateStaffInviteToken,
  hashOpaqueToken,
  hashScannerPassword,
  SlidingWindowRateLimiter,
  verifyScannerPassword,
} from "../domain/scanner-staff.js";

describe("Email Scanner Staff (TICKET_SCANNER) & Authoritative Payment Verification", () => {
  const EVENT_A = "11111111-1111-4111-8111-111111111111";
  const EVENT_B = "22222222-2222-4222-8222-222222222222";

  it("hashes and verifies scanner passwords with scrypt and rejects invalid passwords", async () => {
    const hash = await hashScannerPassword("EventisDoor2026!");
    expect(hash.startsWith("scrypt$16384$8$2$")).toBe(true);
    expect(await verifyScannerPassword("EventisDoor2026!", hash)).toBe(true);
    expect(await verifyScannerPassword("WrongPassword123", hash)).toBe(false);
    expect(await verifyScannerPassword("", hash)).toBe(false);
  });

  it("generates distinct hashed invite and auth session tokens", () => {
    const inv = generateStaffInviteToken();
    const sess = generateStaffAuthSessionToken();
    expect(inv.rawToken.startsWith("evsi_")).toBe(true);
    expect(sess.rawToken.startsWith("evsa_")).toBe(true);
    expect(hashOpaqueToken(inv.rawToken)).toBe(inv.tokenHash);
    expect(hashOpaqueToken(sess.rawToken)).toBe(sess.tokenHash);
    expect(inv.tokenHash).not.toBe(sess.tokenHash);
  });

  it("admits successfully paid confirmed tickets and free RSVP tickets", () => {
    const paidValid = evaluateAuthoritativeTicketVerification({
      selectedEventId: EVENT_A,
      pass: { eventId: EVENT_A, tierId: "tier-1", status: "ISSUED", isInside: false },
      order: { status: "CONFIRMED", totalPriceMinor: 25000n, paymentMethod: "MTN_MOMO" },
      paymentIntent: { status: "SUCCEEDED" },
      gate: null,
      allGates: [],
      mode: "CHECK_IN",
    });
    expect(paidValid).toEqual({
      outcome: "allow_check_in",
      isReentry: false,
      paymentVerified: true,
    });

    const freeValid = evaluateAuthoritativeTicketVerification({
      selectedEventId: EVENT_A,
      pass: { eventId: EVENT_A, tierId: null, status: "ISSUED", isInside: false },
      order: { status: "CONFIRMED", totalPriceMinor: 0n, paymentMethod: "FREE" },
      paymentIntent: null,
      gate: null,
      allGates: [],
      mode: "CHECK_IN",
    });
    expect(freeValid.outcome).toBe("allow_check_in");
  });

  it("rejects pending, failed, refunded, cancelled, wrong-event, and already checked-in tickets", () => {
    // 1. Pending order payment
    expect(
      evaluateAuthoritativeTicketVerification({
        selectedEventId: EVENT_A,
        pass: { eventId: EVENT_A, tierId: null, status: "ISSUED", isInside: false },
        order: { status: "PENDING_PAYMENT", totalPriceMinor: 10000n, paymentMethod: "MTN_MOMO" },
        paymentIntent: { status: "PENDING" },
        gate: null,
        allGates: [],
        mode: "CHECK_IN",
      }).outcome,
    ).toBe("pending_payment");

    // 2. Confirmed order but PaymentIntent still PENDING (never trusts incomplete payment!)
    expect(
      evaluateAuthoritativeTicketVerification({
        selectedEventId: EVENT_A,
        pass: { eventId: EVENT_A, tierId: null, status: "ISSUED", isInside: false },
        order: { status: "CONFIRMED", totalPriceMinor: 10000n, paymentMethod: "MTN_MOMO" },
        paymentIntent: { status: "PENDING" },
        gate: null,
        allGates: [],
        mode: "CHECK_IN",
      }).outcome,
    ).toBe("pending_payment");

    // 3. Failed payment
    expect(
      evaluateAuthoritativeTicketVerification({
        selectedEventId: EVENT_A,
        pass: { eventId: EVENT_A, tierId: null, status: "ISSUED", isInside: false },
        order: { status: "FAILED", totalPriceMinor: 10000n, paymentMethod: "MTN_MOMO" },
        paymentIntent: { status: "FAILED" },
        gate: null,
        allGates: [],
        mode: "CHECK_IN",
      }).outcome,
    ).toBe("failed_payment");

    // 4. Refunded order
    expect(
      evaluateAuthoritativeTicketVerification({
        selectedEventId: EVENT_A,
        pass: { eventId: EVENT_A, tierId: null, status: "ISSUED", isInside: false },
        order: { status: "REFUNDED", totalPriceMinor: 10000n, paymentMethod: "MTN_MOMO" },
        paymentIntent: { status: "SUCCEEDED" },
        gate: null,
        allGates: [],
        mode: "CHECK_IN",
      }).outcome,
    ).toBe("refunded");

    // 5. Cancelled pass
    expect(
      evaluateAuthoritativeTicketVerification({
        selectedEventId: EVENT_A,
        pass: { eventId: EVENT_A, tierId: null, status: "CANCELLED", isInside: false },
        order: { status: "CONFIRMED", totalPriceMinor: 10000n, paymentMethod: "MTN_MOMO" },
        paymentIntent: { status: "SUCCEEDED" },
        gate: null,
        allGates: [],
        mode: "CHECK_IN",
      }).outcome,
    ).toBe("cancelled");

    // 6. Wrong event
    expect(
      evaluateAuthoritativeTicketVerification({
        selectedEventId: EVENT_A,
        pass: { eventId: EVENT_B, tierId: null, status: "ISSUED", isInside: false },
        order: { status: "CONFIRMED", totalPriceMinor: 10000n, paymentMethod: "MTN_MOMO" },
        paymentIntent: { status: "SUCCEEDED" },
        gate: null,
        allGates: [],
        mode: "CHECK_IN",
      }).outcome,
    ).toBe("wrong_event");

    // 7. Already checked-in
    expect(
      evaluateAuthoritativeTicketVerification({
        selectedEventId: EVENT_A,
        pass: { eventId: EVENT_A, tierId: null, status: "CHECKED_IN", isInside: true },
        order: { status: "CONFIRMED", totalPriceMinor: 10000n, paymentMethod: "MTN_MOMO" },
        paymentIntent: { status: "SUCCEEDED" },
        gate: null,
        allGates: [],
        mode: "CHECK_IN",
      }).outcome,
    ).toBe("already_checked_in");
  });

  it("enforces sliding-window rate limits for ticket verification and login", () => {
    const limiter = new SlidingWindowRateLimiter(3, 10_000);
    const t0 = 1_700_000_000_000;
    expect(limiter.consume("staff-1", t0).allowed).toBe(true);
    expect(limiter.consume("staff-1", t0 + 100).allowed).toBe(true);
    expect(limiter.consume("staff-1", t0 + 200).allowed).toBe(true);
    const blocked = limiter.consume("staff-1", t0 + 300);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    // Window clears after 10s
    expect(limiter.consume("staff-1", t0 + 10_500).allowed).toBe(true);
  });

  it("derives attendee dashboard payment statuses accurately", () => {
    expect(
      deriveOrderPaymentStatus({
        orderStatus: "CONFIRMED",
        totalPriceMinor: 25000n,
        paymentMethod: "MTN_MOMO",
        paymentIntentStatus: "SUCCEEDED",
      }),
    ).toBe("paid");
    expect(
      deriveOrderPaymentStatus({
        orderStatus: "CONFIRMED",
        totalPriceMinor: 0n,
        paymentMethod: "FREE",
      }),
    ).toBe("free");
    expect(
      deriveOrderPaymentStatus({
        orderStatus: "REFUNDED",
        totalPriceMinor: 25000n,
        paymentMethod: "MTN_MOMO",
      }),
    ).toBe("refunded");
    expect(
      deriveOrderPaymentStatus({
        orderStatus: "PENDING_PAYMENT",
        totalPriceMinor: 25000n,
        paymentMethod: "MTN_MOMO",
      }),
    ).toBe("pending");
  });
});
