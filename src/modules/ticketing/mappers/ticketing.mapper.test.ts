import { describe, expect, it } from "bun:test";

import {
  toGuestSummaryWire,
  toTicketOrderWire,
  toTicketPassWire,
  toVenueLayoutWire,
} from "./ticketing.mapper.js";

describe("ticketing mappers", () => {
  it("serializes all bigint money amounts as base-10 strings", () => {
    const now = new Date("2026-12-13T18:00:00.000Z");

    const layoutWire = toVenueLayoutWire(
      {
        id: "layout-1",
        eventId: "event-1",
        name: "Kigali Sky Lounge",
        templateId: "club_vip",
        aspectRatio: 1.05,
        version: 2,
        layoutMeta: { camera: "isometric" },
        items: [
          {
            id: "item-1",
            layoutId: "layout-1",
            clientKey: "vvip_1",
            objectCode: "VVIP-1",
            sectionName: "VVIP Balcony",
            kind: "vip_booth",
            shape: "rectangle",
            label: "VVIP 1",
            x: 20,
            y: 35,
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
            perk: "1 bottle included",
            description: "Prime stage view",
            isBlocked: false,
            isLocked: false,
            layerIndex: 1,
            groupId: null,
            meta: { floor: 1 },
          },
        ],
        createdAt: now,
        updatedAt: now,
      },
      new Map([["item-1", 6]]),
      {
        totalBookable: 1,
        availableTables: 0,
        totalSeats: 6,
        availableSeats: 0,
        soldSeats: 0,
        heldSeats: 6,
        blockedSeats: 0,
        lowestPriceMinor: 250000n,
      },
    );

    expect(typeof layoutWire.items[0]?.price_minor).toBe("string");
    expect(layoutWire.items[0]?.price_minor).toBe("250000");
    expect(layoutWire.items[0]?.held_seats).toBe(6);
    expect(layoutWire.items[0]?.available_seats).toBe(0);
    expect(layoutWire.items[0]?.is_sold_out).toBe(true);
    expect(layoutWire.items[0]?.availability_status).toBe("temporarily_reserved");
    expect(layoutWire.summary.lowest_price_minor).toBe("250000");

    const orderWire = toTicketOrderWire({
      id: "order-1",
      orderCode: "ORD-ABCD-1234",
      eventId: "event-1",
      userId: "user-1",
      tierId: null,
      tierName: "VVIP 1",
      venueItemId: "item-1",
      sectionName: "VVIP Balcony",
      tableLabel: "VVIP 1",
      seatIds: [],
      seatLabels: ["Seat 1", "Seat 2"],
      quantity: 2,
      unitPriceMinor: 250000n,
      totalPriceMinor: 250000n,
      currency: "RWF",
      paymentMethod: "MTN_MOMO",
      paymentIntentId: "pi-1",
      deliveryEmail: "guest@eventis.rw",
      attendeePhone: "+250788123456",
      guestNames: ["Pacific", "Aline"],
      status: "CONFIRMED",
      expiresAt: null,
      paidAt: now,
      refundedAt: null,
      refundReason: null,
      createdAt: now,
      updatedAt: now,
    });
    expect(orderWire.unit_price_minor).toBe("250000");
    expect(orderWire.total_price_minor).toBe("250000");
    expect(orderWire.status).toBe("confirmed");
    expect(orderWire.section_name).toBe("VVIP Balcony");

    const passWire = toTicketPassWire({
      id: "pass-1",
      orderId: "order-1",
      eventId: "event-1",
      userId: "user-1",
      tierId: null,
      tierName: "VVIP 1",
      venueItemId: "item-1",
      sectionName: "VVIP Balcony",
      tableLabel: "VVIP 1",
      tableNumber: "VVIP-1",
      seatId: null,
      seatLabel: "Seat 1",
      ticketCode: "EVT-1234-5678",
      qrPayload: "ev1.abc.def",
      keyVersion: 1,
      attendeeName: "Pacific",
      attendeeEmail: "guest@eventis.rw",
      unitPriceMinor: 250000n,
      currency: "RWF",
      status: "ISSUED",
      checkedInAt: null,
      checkedInBy: null,
      clientScanId: null,
      createdAt: now,
      updatedAt: now,
    });
    expect(passWire.unit_price_minor).toBe("250000");
    expect(passWire.status).toBe("issued");
    expect(passWire.section_name).toBe("VVIP Balcony");
    expect(passWire.table_number).toBe("VVIP-1");
    expect(passWire.seat_label).toBe("Seat 1");

    const summaryWire = toGuestSummaryWire({
      totalIssued: 4,
      checkedIn: 2,
      cancelled: 1,
      revenueMinor: 500000n,
      currency: "RWF",
    });
    expect(summaryWire.revenue_minor).toBe("500000");
  });
});
