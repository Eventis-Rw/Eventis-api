import { describe, expect, it } from "bun:test";

import { EventPublishNotificationService } from "./event-publish-notification.service.js";

function makePrisma(overrides: {
  organisation?: { name: string } | null;
  savers?: { userId: string }[];
}) {
  const created: unknown[] = [];
  const prisma = {
    organisation: {
      findUnique: () => Promise.resolve(overrides.organisation ?? null),
    },
    savedOrganiser: {
      findMany: () => Promise.resolve(overrides.savers ?? []),
    },
    notification: {
      createMany: ({ data }: { data: unknown[] }) => {
        created.push(...data);
        return Promise.resolve({ count: data.length });
      },
    },
  } as never;
  return { prisma, created };
}

describe("EventPublishNotificationService", () => {
  it("skips events with no organisation", async () => {
    const { prisma, created } = makePrisma({});
    const service = new EventPublishNotificationService(prisma);

    await service.notifyEventPublished({
      eventId: "event-1",
      title: "Jazz Night",
      organisationId: null,
      posterId: "poster-1",
    });

    expect(created).toHaveLength(0);
  });

  it("skips when nobody saved the organiser", async () => {
    const { prisma, created } = makePrisma({
      organisation: { name: "Kigali Arena" },
      savers: [],
    });
    const service = new EventPublishNotificationService(prisma);

    await service.notifyEventPublished({
      eventId: "event-1",
      title: "Jazz Night",
      organisationId: "org-1",
      posterId: "poster-1",
    });

    expect(created).toHaveLength(0);
  });

  it("notifies every saver of the organiser, excluding the poster", async () => {
    const { prisma, created } = makePrisma({
      organisation: { name: "Kigali Arena" },
      savers: [{ userId: "fan-1" }, { userId: "fan-2" }],
    });
    const service = new EventPublishNotificationService(prisma);

    await service.notifyEventPublished({
      eventId: "event-1",
      title: "Jazz Night",
      organisationId: "org-1",
      posterId: "poster-1",
    });

    expect(created).toHaveLength(2);
    expect(created).toMatchObject([
      {
        userId: "fan-1",
        category: "EVENTS",
        type: "EVENT_PUBLISHED",
        title: "New event from Kigali Arena",
        body: "Jazz Night",
        dedupeKey: "event-published:event-1",
      },
      {
        userId: "fan-2",
        category: "EVENTS",
        type: "EVENT_PUBLISHED",
        dedupeKey: "event-published:event-1",
      },
    ]);
  });

  it("swallows errors so a notification failure never surfaces to the caller", async () => {
    const prisma = {
      organisation: {
        findUnique: () => Promise.reject(new Error("db down")),
      },
      savedOrganiser: { findMany: () => Promise.resolve([]) },
      notification: { createMany: () => Promise.resolve({ count: 0 }) },
    } as never;
    const service = new EventPublishNotificationService(prisma);

    await expect(
      service.notifyEventPublished({
        eventId: "event-1",
        title: "Jazz Night",
        organisationId: "org-1",
        posterId: "poster-1",
      }),
    ).resolves.toBeUndefined();
  });
});
