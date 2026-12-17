import { describe, expect, it } from "bun:test";
import { Prisma } from "@prisma/client";

import { FixedClock } from "../../../common/clock.js";

import { LocationNotificationService } from "./location-notification.service.js";

describe("location event notifications", () => {
  it("notifies once for an event in range and queues push delivery", async () => {
    let markerCreated = false;
    let pushCount = 0;
    const tx = {
      userNotificationPreference: { findUnique: () => Promise.resolve(null) },
      userLocationNotification: {
        create: () => {
          if (markerCreated) return Promise.reject(new Error("duplicate"));
          markerCreated = true;
          return Promise.resolve({});
        },
      },
      notification: { create: () => Promise.resolve({}) },
      pushToken: { findMany: () => Promise.resolve([{ id: "token-1" }]) },
      pushDelivery: {
        createMany: ({ data }: { data: unknown[] }) => {
          pushCount += data.length;
          return Promise.resolve({ count: data.length });
        },
      },
    };
    const prisma = {
      userLocation: { upsert: () => Promise.resolve({}) },
      event: {
        findMany: () => Promise.resolve([{
          eventId: "11111111-1111-1111-1111-111111111111",
          title: "Jazz Night",
          location: "Kigali Arena",
          latitude: new Prisma.Decimal(" -1.9500".trim()),
          longitude: new Prisma.Decimal("30.0600"),
          radiusMeters: 500,
          startDate: new Date("2026-12-15T00:00:00.000Z"),
          time: "12:00",
          endDate: null,
          endTime: null,
          timezone: "Africa/Kigali",
        }]),
      },
      $transaction: (callback: (value: typeof tx) => Promise<boolean>) => callback(tx),
    } as never;
    const service = new LocationNotificationService(
      prisma,
      new FixedClock(new Date("2026-12-15T10:00:00.000Z")),
    );

    expect(await service.recordLocation("user-1", {
      latitude: -1.95,
      longitude: 30.06,
    })).toMatchObject({ accepted: true, notified: 1 });
    expect(await service.recordLocation("user-1", {
      latitude: -1.95,
      longitude: 30.06,
    })).toMatchObject({ accepted: true, notified: 0 });
    expect(pushCount).toBe(1);
  });
});
