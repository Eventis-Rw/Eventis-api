import { describe, expect, it } from "bun:test";

import { generateQrMatrix } from "./qr-matrix.js";
import {
  derivePaletteFromSamples,
  fallbackEventPalette,
} from "./ticket-palette.js";
import { buildEventTicketPdf } from "./ticket-pdf.js";

describe("QR matrix v1-v14", () => {
  it("encodes short EVT codes into a compact valid QR matrix", () => {
    const matrix = generateQrMatrix("EVT-8K2M4-Q9P1");
    expect(matrix.length).toBeGreaterThanOrEqual(21);
    expect(matrix.length).toBe(matrix[0]!.length);
    // Top-left 7x7 finder outer border must be dark
    expect(matrix[0]![0]).toBe(true);
    expect(matrix[0]![6]).toBe(true);
    expect(matrix[6]![0]).toBe(true);
    expect(matrix[3]![3]).toBe(true);
  });

  it("encodes full ~260-byte Ed25519 signed QR payloads without truncation", () => {
    const signedPayload =
      "ev1.eyJ0IjoiMTExMTExMTEtMTExMS0xMTExLTExMTEtMTExMTExMTExMTExIiwiZSI6IjIyMjIyMjIyLTIyMjItMjIyMi0yMjIyLTIyMjIyMjIyMjIyMiLCJjIjoiRVZULThLMk00LVE5UDEiLCJ4IjoxODAwMDAwMDAwLCJ2IjoxfQ.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    expect(signedPayload.length).toBeGreaterThan(220);
    const matrix = generateQrMatrix(signedPayload);
    // Needs Version 11+ (61x61 or larger) for ~260 bytes at ECC Level M
    expect(matrix.length).toBeGreaterThanOrEqual(61);
    expect(matrix.length).toBe(matrix[0]!.length);
    // All 3 finder centers must be dark
    const n = matrix.length;
    expect(matrix[3]![3]).toBe(true);
    expect(matrix[3]![n - 4]).toBe(true);
    expect(matrix[n - 4]![3]).toBe(true);
  });
});

describe("Event banner ticket palette derivation", () => {
  it("adopts crimson & gold branding from a red/gold concert banner", () => {
    const samples = [
      ...Array.from({ length: 40 }, () => ({ r: 165, g: 24, b: 28 })),
      ...Array.from({ length: 20 }, () => ({ r: 245, g: 184, b: 46 })),
    ];
    const palette = derivePaletteFromSamples(samples);
    expect(palette.bgDeep).toMatch(/^#[0-9A-F]{6}$/);
    expect(palette.accentPrimary).toMatch(/^#[0-9A-F]{6}$/);
    expect(palette.accentSecondary).toMatch(/^#[0-9A-F]{6}$/);
    expect(["#111111", "#FFFFFF"]).toContain(palette.textOnPrimary);
    // Dominant crimson should make red channel significantly higher than blue in bgDeep
    const r = Number.parseInt(palette.bgDeep.slice(1, 3), 16);
    const b = Number.parseInt(palette.bgDeep.slice(5, 7), 16);
    expect(r).toBeGreaterThan(b);
  });

  it("adopts blue branding from a blue tech summit banner", () => {
    const samples = Array.from({ length: 50 }, () => ({ r: 24, g: 92, b: 215 }));
    const palette = derivePaletteFromSamples(samples);
    const r = Number.parseInt(palette.bgDeep.slice(1, 3), 16);
    const b = Number.parseInt(palette.bgDeep.slice(5, 7), 16);
    expect(b).toBeGreaterThan(r);
  });
});

describe("Event-branded boarding-pass PDF ticket generator", () => {
  it("builds a valid multi-page PDF 1.4 for paid and free tickets adopting event colors", () => {
    const palette = fallbackEventPalette("worship-experience-2026");
    const pdf = buildEventTicketPdf({
      palette,
      bannerImage: null,
      passes: [
        {
          eventTitle: "Worship Experience Live in Kigali",
          eventDate: new Date("2026-12-20T17:00:00.000Z"),
          eventTime: "5:00 PM",
          eventEndTime: "9:00 PM",
          eventLocation: "BK Arena, Kigali",
          attendeeName: "Pacific Uwitonze",
          ticketCode: "EVT-8K2M4-Q9P1",
          qrPayload: "eventis:ticket:v1:evt-1:EVT-8K2M4-Q9P1",
          tierName: "VIP Pass",
          tableLabel: "VIP Table 1",
          unitPriceMinor: 25000n,
          currency: "RWF",
          orderCode: "ORD-9911AA",
          isFree: false,
        },
        {
          eventTitle: "Community Tech Meetup",
          eventDate: new Date("2026-12-21T15:00:00.000Z"),
          eventTime: "3:00 PM",
          eventLocation: "Norrsken House, Kigali",
          attendeeName: "Aline Keza",
          ticketCode: "EVT-7P1M2-A4B9",
          qrPayload: "eventis:ticket:v1:evt-2:EVT-7P1M2-A4B9",
          tierName: "General RSVP",
          unitPriceMinor: 0n,
          currency: "RWF",
          orderCode: "ORD-9911BB",
          isFree: true,
        },
      ],
    });

    const text = pdf.toString("latin1");
    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(text).toContain("/Count 2");
    expect(text).toContain("(TICKET) Tj");
    expect(text).toContain("(EVT-8K2M4-Q9P1) Tj");
    expect(text).toContain("(FREE) Tj");
    expect(text).toContain("(RSVP) Tj");
    expect(text).toContain("(25,000) Tj");
  });

  it("renders crisp short tier labels for General Admission and Early Bird passes", () => {
    const palette = fallbackEventPalette("kigali-festival");
    const pdf = buildEventTicketPdf({
      palette,
      bannerImage: null,
      passes: [
        {
          eventTitle: "Kigali Summer Festival",
          eventDate: new Date("2026-12-24T18:00:00.000Z"),
          eventTime: "6:00 PM",
          eventLocation: "Amahoro Stadium, Kigali",
          attendeeName: "Jean Bosco",
          ticketCode: "EVT-1A2B3-C4D5",
          qrPayload: "eventis:ticket:v1:evt-3:EVT-1A2B3-C4D5",
          tierName: "General Admission",
          unitPriceMinor: 10000n,
          currency: "RWF",
          orderCode: "ORD-1001",
          isFree: false,
        },
        {
          eventTitle: "Kigali Summer Festival",
          eventDate: new Date("2026-12-24T18:00:00.000Z"),
          eventTime: "6:00 PM",
          eventLocation: "Amahoro Stadium, Kigali",
          attendeeName: "Claudine M",
          ticketCode: "EVT-6E7F8-G9H0",
          qrPayload: "eventis:ticket:v1:evt-3:EVT-6E7F8-G9H0",
          tierName: "Early Bird",
          unitPriceMinor: 5000n,
          currency: "RWF",
          orderCode: "ORD-1002",
          isFree: false,
        },
      ],
    });
    const text = pdf.toString("latin1");
    expect(text).toContain("(GEN:) Tj");
    expect(text).toContain("(TIER: GENERAL ADMISSION) Tj");
    expect(text).toContain("(EARLY:) Tj");
    expect(text).toContain("(TIER: EARLY BIRD) Tj");
  });
});
