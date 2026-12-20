import { describe, expect, it } from "bun:test";

import {
  availableSeatsForItem,
  generateDefaultSeatsForItem,
  isBookableKind,
  isVenueItemSoldOut,
  resolveEffectiveUnitPriceMinor,
  resolveItemAvailabilityStatus,
  resolveSeatAvailabilityStatus,
  seatsConsumedForBooking,
  summarizeVenueLayout,
  validateVenueItemInvariants,
  type VenueLayoutItem,
} from "./venue-layout.js";

function makeItem(overrides: Partial<VenueLayoutItem> = {}): VenueLayoutItem {
  return {
    id: "item-1",
    layoutId: "layout-1",
    clientKey: "vvip-1",
    objectCode: "VVIP-1",
    sectionName: "VVIP Terrace",
    kind: "vip_booth",
    shape: "rectangle",
    label: "VVIP Booth 1",
    x: 24,
    y: 40,
    width: 18,
    height: 14,
    rotation: 0,
    elevation: 1,
    bookable: true,
    bookMode: "TABLE",
    seats: 6,
    minSeats: 1,
    soldSeats: 0,
    priceMinor: 250000n,
    currency: "RWF",
    tierId: null,
    perk: "Bottle service + stage view",
    description: "Front-row VIP lounge booth",
    isBlocked: false,
    isLocked: false,
    layerIndex: 0,
    groupId: null,
    meta: { floor: 1 },
    ...overrides,
  };
}

describe("venue-layout domain", () => {
  it("distinguishes bookable tables/zones from architectural fixtures", () => {
    expect(isBookableKind("round_table")).toBe(true);
    expect(isBookableKind("vip_booth")).toBe(true);
    expect(isBookableKind("standing_zone")).toBe(true);
    expect(isBookableKind("stage")).toBe(false);
    expect(isBookableKind("dj_booth")).toBe(false);
    expect(isBookableKind("bar")).toBe(false);
    expect(isBookableKind("dance_floor")).toBe(false);
    expect(isBookableKind("entrance")).toBe(false);
  });

  it("handles whole-table availability and active holds atomically", () => {
    const booth = makeItem({ bookMode: "TABLE", seats: 6, soldSeats: 0 });
    expect(availableSeatsForItem(booth, 0)).toBe(6);
    expect(isVenueItemSoldOut(booth, 0)).toBe(false);
    expect(seatsConsumedForBooking(booth, 2)).toBe(6);

    // An active hold by another buyer locks the entire whole-table booth.
    expect(availableSeatsForItem(booth, 6)).toBe(0);
    expect(isVenueItemSoldOut(booth, 6)).toBe(true);

    // Once sold, table has 0 available seats.
    const soldBooth = makeItem({ bookMode: "TABLE", seats: 6, soldSeats: 6 });
    expect(availableSeatsForItem(soldBooth, 0)).toBe(0);
    expect(isVenueItemSoldOut(soldBooth, 0)).toBe(true);
  });

  it("handles per-seat / standing-zone availability minus sold and active holds", () => {
    const zone = makeItem({
      kind: "standing_zone",
      label: "Main Floor",
      bookMode: "SEAT",
      seats: 50,
      soldSeats: 32,
      priceMinor: 15000n,
    });
    expect(availableSeatsForItem(zone, 0)).toBe(18);
    expect(availableSeatsForItem(zone, 10)).toBe(8);
    expect(availableSeatsForItem(zone, 18)).toBe(0);
    expect(isVenueItemSoldOut(zone, 18)).toBe(true);
    expect(seatsConsumedForBooking(zone, 3)).toBe(3);
  });

  it("summarizes venue capacity and lowest bigint price accurately", () => {
    const items = [
      makeItem({ id: "stage", kind: "stage", bookable: false, seats: 0, priceMinor: 0n, elevation: 2 }),
      makeItem({ id: "vip-1", bookMode: "TABLE", seats: 6, soldSeats: 0, priceMinor: 300000n }),
      makeItem({ id: "tbl-1", kind: "round_table", bookMode: "TABLE", seats: 4, soldSeats: 4, priceMinor: 120000n }),
      makeItem({ id: "floor", kind: "standing_zone", bookMode: "SEAT", seats: 100, soldSeats: 20, priceMinor: 10000n }),
    ];
    const holds = new Map<string, number>([["floor", 15]]);
    const summary = summarizeVenueLayout(items, holds);

    expect(summary.totalBookable).toBe(3);
    expect(summary.availableTables).toBe(2); // vip-1 + floor
    expect(summary.totalSeats).toBe(110);
    expect(summary.availableSeats).toBe(71); // 6 + 0 + (100 - 20 - 15)
    expect(summary.lowestPriceMinor).toBe(10000n);
  });

  it("validates 2D/3D coordinate, elevation, seat, and non-negative price invariants", () => {
    expect(validateVenueItemInvariants(makeItem())).toEqual([]);
    const errors = validateVenueItemInvariants(
      makeItem({
        label: "   ",
        x: 105,
        y: -2,
        width: 0,
        height: 150,
        elevation: 4 as never,
        bookable: true,
        seats: 0,
        priceMinor: -1n,
      }),
    );
    expect(errors.length).toBeGreaterThanOrEqual(6);
  });

  it("resolves 8-state availability for tables and individual seats", () => {
    const booth = makeItem({ bookMode: "TABLE", seats: 6, soldSeats: 0 });
    expect(
      resolveItemAvailabilityStatus({ item: booth, heldSeats: 0, pendingPaymentSeats: 0 }),
    ).toBe("available");
    expect(
      resolveItemAvailabilityStatus({ item: booth, heldSeats: 6, pendingPaymentSeats: 0 }),
    ).toBe("temporarily_reserved");
    expect(
      resolveItemAvailabilityStatus({ item: booth, heldSeats: 6, pendingPaymentSeats: 6 }),
    ).toBe("payment_pending");
    expect(
      resolveItemAvailabilityStatus({
        item: makeItem({ isBlocked: true }),
        heldSeats: 0,
        pendingPaymentSeats: 0,
      }),
    ).toBe("blocked");
    expect(
      resolveItemAvailabilityStatus({
        item: makeItem({ soldSeats: 6 }),
        heldSeats: 0,
        pendingPaymentSeats: 0,
      }),
    ).toBe("sold");

    expect(
      resolveSeatAvailabilityStatus({
        seatStatus: "AVAILABLE",
        isHeld: true,
        isPaymentPending: false,
      }),
    ).toBe("temporarily_reserved");
    expect(
      resolveSeatAvailabilityStatus({
        seatStatus: "AVAILABLE",
        isHeld: true,
        isPaymentPending: true,
      }),
    ).toBe("payment_pending");
    expect(
      resolveSeatAvailabilityStatus({
        seatStatus: "BLOCKED",
        isHeld: false,
        isPaymentPending: false,
      }),
    ).toBe("blocked");
    expect(
      resolveSeatAvailabilityStatus({
        seatStatus: "SOLD",
        isHeld: false,
        isPaymentPending: false,
      }),
    ).toBe("sold");
  });

  it("applies Early Bird / promotional tier pricing within active sales window", () => {
    const now = new Date("2026-12-15T12:00:00.000Z");
    const activeEarlyBird = {
      priceMinor: 15000n,
      isActive: true,
      salesStartAt: new Date("2026-12-01T00:00:00.000Z"),
      salesEndAt: new Date("2026-12-20T00:00:00.000Z"),
    };
    const expiredEarlyBird = {
      ...activeEarlyBird,
      salesEndAt: new Date("2026-12-10T00:00:00.000Z"),
    };

    expect(
      resolveEffectiveUnitPriceMinor({
        itemPriceMinor: 25000n,
        linkedTier: activeEarlyBird,
        now,
      }),
    ).toBe(15000n);
    expect(
      resolveEffectiveUnitPriceMinor({
        itemPriceMinor: 25000n,
        seatPriceMinor: 22000n,
        linkedTier: expiredEarlyBird,
        now,
      }),
    ).toBe(22000n);
  });

  it("auto-generates numbered seats around round tables and along seating rows", () => {
    const roundSeats = generateDefaultSeatsForItem({
      kind: "round_table",
      shape: "round",
      label: "Table 1",
      objectCode: "T1",
      sectionName: "Main Hall",
      x: 50,
      y: 50,
      width: 10,
      height: 10,
      seats: 8,
    });
    expect(roundSeats).toHaveLength(8);
    expect(roundSeats[0]?.seatCode).toBe("T1-S1");
    expect(roundSeats[7]?.seatCode).toBe("T1-S8");

    const rowSeats = generateDefaultSeatsForItem({
      kind: "seat_row",
      label: "Row A",
      objectCode: "RA",
      x: 50,
      y: 30,
      width: 40,
      height: 4,
      seats: 10,
    });
    expect(rowSeats).toHaveLength(10);
    expect(rowSeats[0]?.rowLabel).toBe("Row A");
    expect(rowSeats[9]?.seatNumber).toBe(10);
  });
});
