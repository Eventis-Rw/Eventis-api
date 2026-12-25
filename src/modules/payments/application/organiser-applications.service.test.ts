import { describe, expect, it } from "bun:test";

import { OrganiserApplicationsService } from "./organiser-applications.service.js";

function createTestHarness(initialPosterKind: "INDIVIDUAL" | "BUSINESS" = "INDIVIDUAL") {
  let userPosterKind: "INDIVIDUAL" | "BUSINESS" = initialPosterKind;
  let storedApp: Record<string, unknown> | null = null;
  let createdOrganisationData: Record<string, unknown> | null = null;
  let lastListWhere: unknown = undefined;

  const tx = {
    $queryRaw: async () => [],
    user: {
      findUniqueOrThrow: async () => ({
        accountType: "CUSTOMER",
        posterKind: userPosterKind,
      }),
      findUnique: async () => ({
        email: "host@eventis.rw",
        posterKind: userPosterKind,
      }),
      update: async ({ data }: { data: { posterKind?: "INDIVIDUAL" | "BUSINESS" } }) => {
        if (data.posterKind) userPosterKind = data.posterKind;
        return { posterKind: userPosterKind };
      },
    },
    organiserApplication: {
      findFirst: async () => storedApp,
      findUnique: async () => storedApp,
      findUniqueOrThrow: async () => storedApp,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        storedApp = {
          id: "app-1",
          status: "PENDING_PAYMENT",
          createdAt: new Date("2026-01-01T00:00:00Z"),
          ...data,
        };
        return storedApp;
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        storedApp = { ...(storedApp ?? { id: "app-1", status: "PENDING_PAYMENT" }), ...data };
        return storedApp;
      },
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        if (storedApp) storedApp = { ...storedApp, ...data };
        return { count: 1 };
      },
    },
    manualPaymentSubmission: {
      findFirst: async () => null,
      findUnique: async () => ({
        id: "pay-1",
        userId: "user-1",
        status: "APPROVED",
        platform: "ORGANISER",
        organiserPlanId: "plan-1",
        amountMinor: 50000n,
        planSnapshot: { durationDays: 30, postQuota: 10 },
      }),
    },
    organisation: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        createdOrganisationData = data;
        return { id: "org-1", ...data };
      },
    },
    organisationMember: {
      create: async () => ({ id: "member-1" }),
    },
    notification: {
      createMany: async () => ({ count: 1 }),
    },
    auditLog: {
      create: async () => ({ id: 1n }),
    },
  };

  const prisma = {
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    user: {
      findUnique: tx.user.findUnique,
      findMany: async () => [
        {
          id: "user-1",
          displayName: "Kigali Jazz",
          email: "host@eventis.rw",
          phone: "+250788000001",
          posterKind: userPosterKind,
        },
      ],
    },
    organiserApplication: {
      findFirst: tx.organiserApplication.findFirst,
      findMany: async ({ where }: { where?: unknown }) => {
        lastListWhere = where;
        return storedApp ? [storedApp] : [];
      },
      count: async () => (storedApp ? 1 : 0),
    },
    manualPaymentSubmission: {
      findMany: async () => [],
    },
    paymentIntent: {
      findMany: async () => [],
    },
  };

  const organisations = {
    activateFromManualPayment: async () => undefined,
    grantAccessIfSubscriptionActive: async () => false,
  };

  const emails = {
    sendBestEffort: async () => undefined,
  };

  const service = new OrganiserApplicationsService(
    prisma as never,
    organisations as never,
    emails as never,
    { now: () => new Date("2026-01-01T00:00:00Z") } as never,
  );

  return {
    service,
    getUserPosterKind: () => userPosterKind,
    setStoredApp: (app: Record<string, unknown>) => {
      storedApp = app;
    },
    getCreatedOrganisationData: () => createdOrganisationData,
    getLastListWhere: () => lastListWhere,
  };
}

describe("OrganiserApplicationsService posterKind persistence", () => {
  it("persists BUSINESS posterKind when applying as an organisation and returns it on mine() and list()", async () => {
    const harness = createTestHarness("INDIVIDUAL");

    const created = await harness.service.create("user-1", {
      name: "Kigali Jazz Collective",
      description: "Live jazz nights and music showcases across Kigali.",
      activities: "Music, Art",
      location: "Kigali, Rwanda",
      posterKind: "BUSINESS",
    });

    expect(created.posterKind).toBe("BUSINESS");
    expect(harness.getUserPosterKind()).toBe("BUSINESS");

    const mine = await harness.service.mine("user-1");
    expect(mine?.posterKind).toBe("BUSINESS");

    const listed = await harness.service.list(1, 20, "BUSINESS");
    expect(harness.getLastListWhere()).toEqual({ user: { posterKind: "BUSINESS" } });
    expect(listed.items[0]?.posterKind).toBe("BUSINESS");
    expect(listed.items[0]?.user?.posterKind).toBe("BUSINESS");
  });

  it("updates posterKind when editing a pending application", async () => {
    const harness = createTestHarness("INDIVIDUAL");
    harness.setStoredApp({
      id: "app-1",
      userId: "user-1",
      status: "PENDING_PAYMENT",
      name: "DJ Eventis",
      description: "Independent DJ hosting weekend rooftop sessions.",
      activities: "Music",
      location: "Kigali, Rwanda",
      website: null,
      manualPaymentId: null,
    });

    const updated = await harness.service.updatePending("user-1", {
      name: "Eventis Live Ltd",
      description: "Full-service event production house based in Kigali.",
      activities: "Music, Business",
      location: "Kigali, Rwanda",
      posterKind: "BUSINESS",
    });

    expect(updated.posterKind).toBe("BUSINESS");
    expect(harness.getUserPosterKind()).toBe("BUSINESS");
  });

  it("copies the applicant's posterKind onto Organisation.businessType on manual payment approval", async () => {
    const harness = createTestHarness("BUSINESS");
    harness.setStoredApp({
      id: "app-1",
      userId: "user-1",
      status: "IN_REVIEW",
      name: "Kigali Jazz Collective",
      description: "Live jazz nights and music showcases across Kigali.",
      activities: "Music, Art",
      location: "Kigali, Rwanda",
      website: "https://kigalijazz.rw",
      manualPaymentId: "pay-1",
    });

    await harness.service.review("app-1", "admin-1", "APPROVED");

    expect(harness.getCreatedOrganisationData()?.businessType).toBe("BUSINESS");
  });
});
