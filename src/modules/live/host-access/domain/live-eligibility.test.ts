import { describe, expect, it } from "bun:test";

import {
  canRequestHostAccess,
  isValidHostRequestTransition,
  meetsAutomaticEligibility,
  nextHostRequestStatus,
  resolveHostAccess,
  type AutomaticEligibilityInput,
} from "./live-eligibility.js";

const NOW = Date.parse("2026-01-08T00:00:00.000Z");
const DAY = 86_400_000;

function baseInput(overrides: Partial<AutomaticEligibilityInput> = {}): AutomaticEligibilityInput {
  return {
    organisationVerified: false,
    phoneVerifiedAt: new Date(NOW - 10 * DAY),
    accountCreatedAt: new Date(NOW - 10 * DAY),
    publishedEventsCount: 1,
    totalEventViews: 500,
    ...overrides,
  };
}

describe("meetsAutomaticEligibility", () => {
  it("is eligible with a verified organisation regardless of anything else", () => {
    expect(
      meetsAutomaticEligibility(
        baseInput({
          organisationVerified: true,
          phoneVerifiedAt: null,
          accountCreatedAt: new Date(NOW),
          publishedEventsCount: 0,
          totalEventViews: 0,
        }),
        NOW,
      ),
    ).toBe(true);
  });

  it("is eligible with an active paid organiser subscription regardless of anything else", () => {
    expect(
      meetsAutomaticEligibility(
        baseInput({
          organisationVerified: false,
          hasActiveOrganiserSubscription: true,
          phoneVerifiedAt: null,
          accountCreatedAt: new Date(NOW),
          publishedEventsCount: 0,
          totalEventViews: 0,
        }),
        NOW,
      ),
    ).toBe(true);
  });

  it("is eligible with a 7-day-old verified account, a published event, and 500+ views", () => {
    expect(meetsAutomaticEligibility(baseInput(), NOW)).toBe(true);
  });

  it("is not eligible without phone verification", () => {
    expect(meetsAutomaticEligibility(baseInput({ phoneVerifiedAt: null }), NOW)).toBe(false);
  });

  it("is not eligible when the account is younger than 7 days", () => {
    expect(
      meetsAutomaticEligibility(
        baseInput({ accountCreatedAt: new Date(NOW - 2 * DAY), phoneVerifiedAt: new Date(NOW - 2 * DAY) }),
        NOW,
      ),
    ).toBe(false);
  });

  it("is not eligible with zero published events", () => {
    expect(meetsAutomaticEligibility(baseInput({ publishedEventsCount: 0 }), NOW)).toBe(false);
  });

  it("is not eligible below 500 cumulative views", () => {
    expect(meetsAutomaticEligibility(baseInput({ totalEventViews: 499 }), NOW)).toBe(false);
  });

  it("is eligible at exactly the 7-day boundary", () => {
    expect(
      meetsAutomaticEligibility(
        baseInput({ accountCreatedAt: new Date(NOW - 7 * DAY), phoneVerifiedAt: new Date(NOW - 7 * DAY) }),
        NOW,
      ),
    ).toBe(true);
  });
});

describe("resolveHostAccess", () => {
  it("automatic-only: eligible via automatic", () => {
    expect(resolveHostAccess(true, null)).toEqual({ eligible: true, via: "automatic" });
  });

  it("approved-only: eligible via admin_approved", () => {
    expect(resolveHostAccess(false, "APPROVED")).toEqual({ eligible: true, via: "admin_approved" });
  });

  it("both automatic and approved: reports automatic", () => {
    expect(resolveHostAccess(true, "APPROVED")).toEqual({ eligible: true, via: "automatic" });
  });

  it("neither: not eligible", () => {
    expect(resolveHostAccess(false, null)).toEqual({ eligible: false, via: null });
    expect(resolveHostAccess(false, "PENDING")).toEqual({ eligible: false, via: null });
    expect(resolveHostAccess(false, "REJECTED")).toEqual({ eligible: false, via: null });
  });

  it("revoked without automatic eligibility: not eligible", () => {
    expect(resolveHostAccess(false, "REVOKED")).toEqual({ eligible: false, via: null });
  });

  it("revoked but still automatically eligible: stays eligible via automatic", () => {
    expect(resolveHostAccess(true, "REVOKED")).toEqual({ eligible: true, via: "automatic" });
  });

  it("openAccess allows any active user unless explicitly revoked by an admin", () => {
    expect(resolveHostAccess(false, null, true)).toEqual({ eligible: true, via: "automatic" });
    expect(resolveHostAccess(false, "PENDING", true)).toEqual({ eligible: true, via: "automatic" });
    expect(resolveHostAccess(false, "REJECTED", true)).toEqual({ eligible: true, via: "automatic" });
    expect(resolveHostAccess(false, "REVOKED", true)).toEqual({ eligible: false, via: null });
    expect(resolveHostAccess(true, "REVOKED", true)).toEqual({ eligible: false, via: null });
  });
});

describe("canRequestHostAccess", () => {
  it("openAccess only lets revoked users submit a new request", () => {
    expect(canRequestHostAccess(false, null, NOW, 24, true)).toEqual({
      canRequest: false,
      cooldownUntil: null,
    });
    expect(
      canRequestHostAccess(false, { status: "REVOKED", reviewedAt: new Date(NOW) }, NOW, 24, true),
    ).toEqual({
      canRequest: true,
      cooldownUntil: null,
    });
  });

  it("cannot request when already automatically eligible", () => {
    expect(canRequestHostAccess(true, null, NOW, 24)).toEqual({ canRequest: false, cooldownUntil: null });
  });

  it("can request with no prior request", () => {
    expect(canRequestHostAccess(false, null, NOW, 24)).toEqual({ canRequest: true, cooldownUntil: null });
  });

  it("cannot request while a request is PENDING", () => {
    expect(
      canRequestHostAccess(false, { status: "PENDING", reviewedAt: null }, NOW, 24),
    ).toEqual({ canRequest: false, cooldownUntil: null });
  });

  it("cannot request while APPROVED (already eligible via admin, no need to request again)", () => {
    expect(
      canRequestHostAccess(false, { status: "APPROVED", reviewedAt: new Date(NOW) }, NOW, 24),
    ).toEqual({ canRequest: false, cooldownUntil: null });
  });

  it("cannot request within the cooldown window after a rejection", () => {
    const reviewedAt = new Date(NOW - 10 * 3_600_000); // 10h ago
    const result = canRequestHostAccess(false, { status: "REJECTED", reviewedAt }, NOW, 24);
    expect(result.canRequest).toBe(false);
    expect(result.cooldownUntil).toBe(reviewedAt.getTime() + 24 * 3_600_000);
  });

  it("can request again once the rejection cooldown has elapsed", () => {
    const reviewedAt = new Date(NOW - 25 * 3_600_000); // 25h ago
    expect(canRequestHostAccess(false, { status: "REJECTED", reviewedAt }, NOW, 24)).toEqual({
      canRequest: true,
      cooldownUntil: null,
    });
  });

  it("can request again immediately after a revoke (no cooldown)", () => {
    expect(
      canRequestHostAccess(false, { status: "REVOKED", reviewedAt: new Date(NOW) }, NOW, 24),
    ).toEqual({ canRequest: true, cooldownUntil: null });
  });
});

describe("host request state machine", () => {
  it("allows PENDING -> approve/reject only", () => {
    expect(isValidHostRequestTransition("PENDING", "approve")).toBe(true);
    expect(isValidHostRequestTransition("PENDING", "reject")).toBe(true);
    expect(isValidHostRequestTransition("PENDING", "revoke")).toBe(false);
  });

  it("allows APPROVED -> revoke only", () => {
    expect(isValidHostRequestTransition("APPROVED", "revoke")).toBe(true);
    expect(isValidHostRequestTransition("APPROVED", "approve")).toBe(false);
    expect(isValidHostRequestTransition("APPROVED", "reject")).toBe(false);
  });

  it("allows no transitions out of REJECTED or REVOKED", () => {
    for (const action of ["approve", "reject", "revoke"] as const) {
      expect(isValidHostRequestTransition("REJECTED", action)).toBe(false);
      expect(isValidHostRequestTransition("REVOKED", action)).toBe(false);
    }
  });

  it("maps actions to their resulting status", () => {
    expect(nextHostRequestStatus("approve")).toBe("APPROVED");
    expect(nextHostRequestStatus("reject")).toBe("REJECTED");
    expect(nextHostRequestStatus("revoke")).toBe("REVOKED");
  });
});
