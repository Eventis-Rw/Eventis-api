import { describe, expect, it } from "bun:test";

import { createEventDto } from "./create-event.dto.js";
import { updateEventDto } from "./update-event.dto.js";

const event = { title: "Kigali Jazz Night", location: "KG 9 Ave", start_date: "2026-10-01", time: "18:00" };
const tickets = "https://tickets.example.rw/jazz";

describe("event admission request rules", () => {
  it("accepts free entry, paid in-app entry with a price, and paid external entry with a link", () => {
    expect(createEventDto.safeParse({ ...event }).success).toBe(true);
    // Paid in-app Eventis ticketing (no external booking_url needed)
    const inApp = createEventDto.parse({ ...event, is_paid: true, price_minor: "15000" });
    expect(inApp.is_paid).toBe(true);
    expect(inApp.price_minor).toBe(15000n);
    expect(inApp.booking_url).toBeUndefined();
    // Paid external platform ticketing
    expect(createEventDto.safeParse({ ...event, is_paid: "true", booking_url: tickets }).success).toBe(true);
    expect(createEventDto.safeParse({ ...event, is_paid: "true", booking_url: tickets, price_minor: "" }).success).toBe(true);
    const priced = createEventDto.parse({ ...event, is_paid: true, booking_url: tickets, price_minor: "5000" });
    expect(priced.price_minor).toBe(5000n);
  });

  it("rejects paid entry with neither a positive price nor a ticket link, or with a zero price", () => {
    expect(createEventDto.safeParse({ ...event, is_paid: true }).success).toBe(false);
    expect(createEventDto.safeParse({ ...event, is_paid: true, booking_url: "" }).success).toBe(false);
    expect(createEventDto.safeParse({ ...event, is_paid: true, price_minor: "0" }).success).toBe(false);
    expect(createEventDto.safeParse({ ...event, is_paid: true, booking_url: tickets, price_minor: "0" }).success).toBe(false);
  });

  it("only accepts web links for tickets", () => {
    expect(createEventDto.safeParse({ ...event, is_paid: true, booking_url: "javascript:alert(1)" }).success).toBe(false);
    expect(createEventDto.safeParse({ ...event, is_paid: true, booking_url: "ftp://tickets.example.rw" }).success).toBe(false);
    expect(updateEventDto.safeParse({ booking_url: "javascript:alert(1)" }).success).toBe(false);
    expect(updateEventDto.parse({ booking_url: "" }).booking_url).toBeNull();
  });

  it("multipart \"null\" clears the price and link, like capacity", () => {
    const update = updateEventDto.parse({ is_paid: "true", price_minor: "null", booking_url: tickets });
    expect(update.price_minor).toBeNull();
    expect(updateEventDto.parse({ booking_url: "null" }).booking_url).toBeNull();
  });
});
