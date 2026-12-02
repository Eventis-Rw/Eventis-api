import { rejects } from "node:assert/strict";

import { PrismaClient } from "@prisma/client";
import { describe, expect, test } from "bun:test";

import { FixedClock } from "../../src/common/clock.js";
import type { PrismaService } from "../../src/infrastructure/database/prisma.service.js";
import { AnalyticsService } from "../../src/modules/analytics/application/analytics.service.js";
import { AnalyticsRepository } from "../../src/modules/analytics/infrastructure/analytics.repository.js";
import { StatusRepository } from "../../src/modules/events/infrastructure/status.repository.js";

const database = process.env.EFFICIENCY_TEST_DATABASE_URL;
(database ? describe : describe.skip)("guest event views", () => {
  test("anonymous views persist and increment totals, while draft views and anonymous shares are blocked", async () => {
    const prisma = new PrismaClient({ datasourceUrl: database! });
    const rollback = new Error("rollback guest fixtures");
    try {
      await prisma.$transaction(
        async (tx) => {
          const owner = await tx.user.create({ data: {} });
          const fields = {
            posterId: owner.id,
            title: "Public event",
            location: "Kigali",
            startDate: new Date("2026-12-20"),
            time: "19:00",
          };
          const event = await tx.event.create({
            data: { ...fields, status: "published" },
          });
          const draft = await tx.event.create({
            data: { ...fields, status: "draft" },
          });
          const scoped = new Proxy(tx, {
            get(target, key) {
              if (key === "$transaction")
                return (callback: (client: typeof tx) => unknown) =>
                  callback(tx);
              return Reflect.get(target, key) as unknown;
            },
          });
          const service = new AnalyticsService(
            new AnalyticsRepository(scoped as unknown as PrismaService),
            new FixedClock(new Date("2026-12-02T09:00:00Z")),
          );
          await service.record(event.eventId, {
            userId: null,
            type: "VIEW",
            source: "home",
          });
          expect(
            (
              await tx.event.findUniqueOrThrow({
                where: { eventId: event.eventId },
              })
            ).viewsCount,
          ).toBe(1);
          const records = await tx.analyticsEvent.findMany({
            where: { eventId: event.eventId },
          });
          expect(records).toHaveLength(1);
          expect(records[0]?.userId).toBeNull();
          expect(records[0]?.type).toBe("VIEW");
          expect(
            (
              await tx.eventStatDaily.findFirst({
                where: { eventId: event.eventId },
              })
            )?.views,
          ).toBe(1);
          await rejects(
            service.record(draft.eventId, { userId: null, type: "VIEW" }),
            /not found/,
          );
          await rejects(
            service.record(event.eventId, { userId: null, type: "SHARE" }),
            /Create an account or log in/,
          );
          expect(
            await tx.analyticsEvent.count({
              where: { eventId: event.eventId },
            }),
          ).toBe(1);
          expect(
            (
              await tx.event.findUniqueOrThrow({
                where: { eventId: draft.eventId },
              })
            ).viewsCount,
          ).toBe(0);
          const activeStory = await tx.status.create({ data: { userId: owner.id, mediaType: "image", mediaUrl: "https://cdn.example/story.jpg", expiresAt: new Date("2026-12-03T00:00:00Z") } });
        await tx.status.create({ data: { userId: owner.id, mediaType: "image", mediaUrl: "https://cdn.example/expired.jpg", expiresAt: new Date("2026-12-01T00:00:00Z") } });
        const stories = new StatusRepository(tx as unknown as PrismaService);
        expect((await stories.listFeed(undefined, new Date("2026-12-02T09:00:00Z"))).map((story) => story.id)).toEqual([activeStory.id]);
        expect(await stories.listFeed(owner.id, new Date("2026-12-02T09:00:00Z"))).toEqual([]);
        throw rollback;
        },
        { timeout: 15000 },
      );
      throw new Error("Expected rollback");
    } catch (error) {
      expect(error).toBe(rollback);
    } finally {
      await prisma.$disconnect();
    }
  });
});
