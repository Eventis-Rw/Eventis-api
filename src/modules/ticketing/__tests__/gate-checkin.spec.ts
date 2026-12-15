import { describe, expect, it } from "bun:test";

import {
  buildBulkGateDefinitions,
  buildGateInviteQrPayload,
  evaluateGateScanDecision,
  evaluateGateTierAccess,
  generateGateInviteCode,
  generateScannerSessionToken,
  hashScannerSessionToken,
  normalizeGateInviteCode,
  resolveAssignedGateLabelForTier,
  type EventGate,
} from "../domain/gate-checkin.js";
import { buildEventTicketPdf } from "../domain/ticket-pdf.js";
import { fallbackEventPalette } from "../domain/ticket-palette.js";

function makeGate(overrides: Partial<EventGate> & { id: string; name: string; code: string }): EventGate {
  const now = new Date("2026-12-20T16:00:00Z");
  return {
    eventId: "11111111-1111-4111-8111-111111111111",
    zoneLabel: null,
    allowedTierIds: [],
    allowReentry: false,
    status: "OPEN",
    position: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("Multi-Gate Door Check-In Domain", () => {
  it("generates 50 unique gates in bulk without code collisions", () => {
    const existing = ["GATE-01", "GATE-02"];
    const drafts = buildBulkGateDefinitions({
      prefix: "Gate",
      startNumber: 1,
      count: 50,
      zoneLabel: "General Bowl",
      allowedTierIds: ["tier-gen"],
      allowReentry: false,
      existingCodes: existing,
    });

    expect(drafts.length).toBe(50);
    expect(drafts[0]?.name).toBe("Gate 1");
    expect(drafts[49]?.name).toBe("Gate 50");
    expect(drafts[0]?.code).toBe("GATE-01-1");
    expect(drafts[2]?.code).toBe("GATE-03");
    const uniqueCodes = new Set(drafts.map((d) => d.code));
    expect(uniqueCodes.size).toBe(50);
  });

  it("generates and normalizes 8-char invite codes from raw text, QR payloads, and deep links", () => {
    const code = generateGateInviteCode();
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

    const qr = buildGateInviteQrPayload(code);
    expect(normalizeGateInviteCode(qr)).toBe(code);
    expect(normalizeGateInviteCode(`mobile://scanner/${code}`)).toBe(code);
    expect(normalizeGateInviteCode(code.replace("-", "").toLowerCase())).toBe(code);
    expect(normalizeGateInviteCode("bad")).toBeNull();
  });

  it("hashes scanner tokens deterministically", () => {
    const { rawToken, tokenHash } = generateScannerSessionToken();
    expect(rawToken.startsWith("evgs_")).toBe(true);
    expect(tokenHash.length).toBe(64);
    expect(hashScannerSessionToken(rawToken)).toBe(tokenHash);
  });

  it("routes VIP and General passes to their configured entrances without consuming wrong-gate passes", () => {
    const vipGate1 = makeGate({
      id: "g-vip-1",
      name: "Gate 1",
      code: "VIP-01",
      zoneLabel: "VIP Entrance",
      allowedTierIds: ["tier-vip"],
    });
    const vipGate2 = makeGate({
      id: "g-vip-2",
      name: "Gate 2",
      code: "VIP-02",
      zoneLabel: "VIP Entrance",
      allowedTierIds: ["tier-vip"],
    });
    const genGate = makeGate({
      id: "g-gen-6",
      name: "Gate 6",
      code: "GEN-06",
      zoneLabel: "General",
      allowedTierIds: ["tier-gen"],
    });
    const allGates = [vipGate1, vipGate2, genGate];

    // VIP pass scanned at General gate -> WRONG_GATE with VIP suggestions
    const wrongGate = evaluateGateScanDecision({
      pass: {
        eventId: vipGate1.eventId,
        tierId: "tier-vip",
        status: "ISSUED",
        isInside: false,
      },
      eventId: vipGate1.eventId,
      gate: genGate,
      allGates,
      mode: "CHECK_IN",
    });
    expect(wrongGate.outcome).toBe("wrong_gate");
    if (wrongGate.outcome === "wrong_gate") {
      expect(wrongGate.suggestedGates.map((g) => g.id)).toEqual(["g-vip-1", "g-vip-2"]);
    }

    // VIP pass scanned at VIP gate -> allow_check_in
    const allowed = evaluateGateScanDecision({
      pass: {
        eventId: vipGate1.eventId,
        tierId: "tier-vip",
        status: "ISSUED",
        isInside: false,
      },
      eventId: vipGate1.eventId,
      gate: vipGate1,
      allGates,
      mode: "CHECK_IN",
    });
    expect(allowed).toEqual({ outcome: "allow_check_in", isReentry: false });
  });

  it("blocks duplicate scans while allowing authorized re-entry when a gate enables re-entry", () => {
    const reentryGate = makeGate({
      id: "g-reentry",
      name: "Gate 1",
      code: "G-01",
      allowReentry: true,
    });
    const singleEntryGate = makeGate({
      id: "g-single",
      name: "Gate 2",
      code: "G-02",
      allowReentry: false,
    });
    const allGates = [reentryGate, singleEntryGate];

    // Already inside -> duplicate blocked
    const dup = evaluateGateScanDecision({
      pass: {
        eventId: reentryGate.eventId,
        tierId: null,
        status: "CHECKED_IN",
        isInside: true,
      },
      eventId: reentryGate.eventId,
      gate: reentryGate,
      allGates,
      mode: "CHECK_IN",
    });
    expect(dup.outcome).toBe("already_checked_in");

    // Check out while inside -> allowed
    const out = evaluateGateScanDecision({
      pass: {
        eventId: reentryGate.eventId,
        tierId: null,
        status: "CHECKED_IN",
        isInside: true,
      },
      eventId: reentryGate.eventId,
      gate: reentryGate,
      allGates,
      mode: "CHECK_OUT",
    });
    expect(out.outcome).toBe("allow_check_out");

    // Re-enter at re-entry gate while outside -> allowed with isReentry=true
    const reentry = evaluateGateScanDecision({
      pass: {
        eventId: reentryGate.eventId,
        tierId: null,
        status: "CHECKED_IN",
        isInside: false,
      },
      eventId: reentryGate.eventId,
      gate: reentryGate,
      allGates,
      mode: "CHECK_IN",
    });
    expect(reentry).toEqual({ outcome: "allow_check_in", isReentry: true });

    // Re-enter at single-entry gate -> blocked
    const blockedReentry = evaluateGateScanDecision({
      pass: {
        eventId: reentryGate.eventId,
        tierId: null,
        status: "CHECKED_IN",
        isInside: false,
      },
      eventId: reentryGate.eventId,
      gate: singleEntryGate,
      allGates,
      mode: "CHECK_IN",
    });
    expect(blockedReentry.outcome).toBe("already_checked_in");
  });

  it("blocks scans at paused gates without consuming passes", () => {
    const paused = makeGate({
      id: "g-paused",
      name: "Gate 9",
      code: "G-09",
      status: "PAUSED",
    });
    const decision = evaluateGateScanDecision({
      pass: {
        eventId: paused.eventId,
        tierId: null,
        status: "ISSUED",
        isInside: false,
      },
      eventId: paused.eventId,
      gate: paused,
      allGates: [paused],
      mode: "CHECK_IN",
    });
    expect(decision.outcome).toBe("gate_paused");
  });

  it("formats concise entrance labels for Digital Passes & PDFs", () => {
    const vipGates = [1, 2, 3, 4, 5].map((n) =>
      makeGate({
        id: `vip-${n}`,
        name: `Gate ${n}`,
        code: `VIP-0${n}`,
        zoneLabel: "VIP Entrance",
        allowedTierIds: ["tier-vip"],
      }),
    );
    const generalGates = Array.from({ length: 35 }, (_, i) =>
      makeGate({
        id: `gen-${i + 6}`,
        name: `Gate ${i + 6}`,
        code: `GEN-${i + 6}`,
        zoneLabel: "General",
        allowedTierIds: ["tier-gen"],
      }),
    );
    const allGates = [...vipGates, ...generalGates];

    expect(resolveAssignedGateLabelForTier(allGates, "tier-vip")).toBe(
      "VIP Entrance (Gates 1-5)",
    );
    expect(resolveAssignedGateLabelForTier(allGates, "tier-gen")).toBe(
      "General (Gates 6-40)",
    );
    expect(evaluateGateTierAccess(vipGates[0]!, "tier-vip", allGates).allowed).toBe(true);

    // Confirm PDF generator cleanly accepts entranceLabel
    const pdf = buildEventTicketPdf({
      passes: [
        {
          eventTitle: "BK Arena Live Concert",
          eventDate: new Date("2026-12-20T00:00:00Z"),
          eventTime: "19:00",
          eventLocation: "BK Arena, Kigali",
          attendeeName: "Pacific Uwitonze",
          ticketCode: "EVT-9K2M-4P8Q",
          qrPayload: "eventis:ticket:v1:1111:EVT-9K2M-4P8Q",
          tierName: "VIP Pass",
          entranceLabel: "VIP Entrance (Gates 1-5)",
          unitPriceMinor: 25000n,
          currency: "RWF",
          orderCode: "ORD-1234",
          isFree: false,
        },
      ],
      palette: fallbackEventPalette("bk-arena-live"),
      bannerImage: null,
    });
    expect(pdf.subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");
    expect(pdf.length).toBeGreaterThan(2000);
  });
});
