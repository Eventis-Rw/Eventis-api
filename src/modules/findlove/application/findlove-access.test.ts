import { rejects } from "node:assert/strict";

import { describe, expect, test } from "bun:test";

import { FixedClock } from "../../../common/clock.js";
import type { Env } from "../../../config/env.js";
import type { StorageService } from "../../../infrastructure/storage/storage.service.js";
import type { FindLoveRepository } from "../infrastructure/findlove.repository.js";

import { FindLoveChatService } from "./findlove-chat.service.js";
import { FindLoveService } from "./findlove.service.js";

const clock = new FixedClock(new Date("2026-12-01T12:00:00Z"));
const profile = (userId: string, country = "RW") => ({
  id: userId,
  userId,
  country,
  isHidden: false,
  photos: [],
  username: userId,
  dateOfBirth: new Date("2000-01-01"),
  createdAt: clock.now(),
});
const facts = (paid = false, type = "PUBLIC") => ({
  user: { status: "ACTIVE", deletedAt: null, findLoveProfileType: type },
  verification: { status: "VERIFIED", dateOfBirth: new Date("2000-01-01") },
  subscription: paid ? { accountType: type, permissionsSnapshot: null } : null,
});
const storage = { getPublicUrl: () => null } as unknown as StorageService;

describe("FindLove browsing during review and verified interactions", () => {
  test("a Private member with a submitted payment can browse while approval is pending", async () => {
    const queries: unknown[] = [];
    const repository = {
      accessFacts: () => Promise.resolve(facts(false, "PRIVATE")),
      hasSubmittedPrivatePayment: () => Promise.resolve(true),
      getProfile: () => Promise.resolve(profile("me")),
      findProfileById: () => Promise.resolve(profile("other")),
      touchProfile: () => Promise.resolve(),
      discover: (input: unknown) => {
        queries.push(input);
        return Promise.resolve({ items: [profile("other")], total: 1 });
      },
    };
    const service = new FindLoveService(
      repository as unknown as FindLoveRepository,
      clock,
      storage,
      {} as never,
      {} as Env,
    );
    expect(
      (await service.discover("me", { page: 1, limit: 20, country: "KE" }))
        .total,
    ).toBe(1);
    expect(queries[0]).not.toHaveProperty("country");
    expect((await service.getProfileById("me", "other")).userId).toBe("other");
    await rejects(
      service.sendConnection("me", { profileId: "other" }),
      /active FindLove membership/,
    );
    await rejects(service.like("me", "other"), /active FindLove membership/);
    await rejects(
      service.respondToConnection("me", "connection", "ACCEPTED"),
      /active FindLove membership/,
    );
    await rejects(
      service.respondToConnection("me", "connection", "REMOVED"),
      /active FindLove membership/,
    );
    await rejects(
      service.listConnections("me", "accepted"),
      /active FindLove membership/,
    );
  });

  test("pending review permits cross-country profile views after payment submission but prevents connections", async () => {
    const repository = {
      accessFacts: (id: string) =>
        Promise.resolve({
          ...facts(false, "PUBLIC"),
          verification: {
            status: id === "me" ? "MANUAL_REVIEW" : "VERIFIED",
            dateOfBirth: new Date("2000-01-01"),
          },
        }),
      hasSubmittedMembershipPayment: () => Promise.resolve(true),
      getProfile: () => Promise.resolve(profile("me")),
      findProfileById: () => Promise.resolve(profile("other", "KE")),
      touchProfile: () => Promise.resolve(),
      discover: () =>
        Promise.resolve({ items: [profile("other", "KE")], total: 1 }),
    };
    const service = new FindLoveService(
      repository as unknown as FindLoveRepository,
      clock,
      storage,
      {} as never,
      {} as Env,
    );
    expect((await service.getProfileById("me", "other")).country).toBe("KE");
    expect((await service.discover("me", { page: 1, limit: 20 })).total).toBe(
      1,
    );
    await rejects(
      service.sendConnection("me", { profileId: "other" }),
      /Verified adult/,
    );
    await rejects(service.like("me", "other"), /Verified adult/);
  });

  test("verified Public members with an active Public membership can connect with Public members", async () => {
    let requests = 0;
    const repository = {
      accessFacts: () => Promise.resolve(facts(true, "PUBLIC")),
      getProfile: () => Promise.resolve(profile("me")),
      findProfileById: () => Promise.resolve(profile("other")),
      findConnectionBetween: () => Promise.resolve(null),
      createConnection: () => {
        requests++;
        return Promise.resolve({
          id: "connection",
          status: "PENDING",
          createdAt: clock.now(),
        });
      },
    };
    const service = new FindLoveService(
      repository as unknown as FindLoveRepository,
      clock,
      storage,
      { requestReceived: () => Promise.resolve() } as never,
      {} as Env,
    );
    expect(
      (await service.sendConnection("me", { profileId: "other" })).connection
        .id,
    ).toBe("connection");
    expect(requests).toBe(1);
  });

  test("Public members cannot discover or view Private profiles unless already connected", async () => {
    const queries: Array<{ viewerTier?: string }> = [];
    const repository = {
      accessFacts: (id: string) =>
        Promise.resolve(
          id === "me" ? facts(true, "PUBLIC") : facts(true, "PRIVATE"),
        ),
      getProfile: () => Promise.resolve(profile("me")),
      findProfileById: () => Promise.resolve(profile("vip")),
      findConnectionBetween: () => Promise.resolve(null),
      touchProfile: () => Promise.resolve(),
      discover: (input: { viewerTier?: string }) => {
        queries.push(input);
        return Promise.resolve({ items: [], total: 0 });
      },
    };
    const service = new FindLoveService(
      repository as unknown as FindLoveRepository,
      clock,
      storage,
      {} as never,
      {} as Env,
    );
    await service.discover("me", { page: 1, limit: 20 });
    expect(queries[0]?.viewerTier).toBe("PUBLIC");
    await rejects(service.getProfileById("me", "vip"), /not found|could not be found/i);
  });

  test("unverified Public members cannot chat even if they have paid", async () => {
    const repository = {
      accessFacts: () =>
        Promise.resolve({
          ...facts(true),
          verification: {
            status: "MANUAL_REVIEW",
            dateOfBirth: new Date("2000-01-01"),
          },
        }),
      getProfile: () => Promise.resolve(profile("me")),
    };
    const service = new FindLoveChatService(
      repository as unknown as FindLoveRepository,
      {} as never,
      storage,
      clock,
    );
    await rejects(
      service.sendMessage("me", "other", { text: "hello" }),
      /Verified adult/,
    );
    await rejects(service.listChats("me"), /Verified adult/);
  });

  test("verified Public members with an active Public membership can open their inbox", async () => {
    const repository = {
      accessFacts: () => Promise.resolve(facts(true, "PUBLIC")),
      getProfile: () => Promise.resolve(profile("me")),
    };
    const chats = {
      listOpenConnections: () => Promise.resolve([]),
      summaries: () => Promise.resolve(new Map()),
    };
    const service = new FindLoveChatService(
      repository as unknown as FindLoveRepository,
      chats as never,
      storage,
      clock,
    );
    expect((await service.listChats("me")).items).toEqual([]);
  });

  test("both Public and Private chat interactions require an active membership after verification", async () => {
    for (const tier of ["PUBLIC", "PRIVATE"] as const) {
      const repository = {
        accessFacts: () => Promise.resolve(facts(false, tier)),
        getProfile: () => Promise.resolve(profile("me")),
      };
      const service = new FindLoveChatService(
        repository as unknown as FindLoveRepository,
        {} as never,
        storage,
        clock,
      );
      await rejects(service.listChats("me"), /active FindLove membership/);
      await rejects(
        service.listMessages("me", "other", { limit: 20 }),
        /active FindLove membership/,
      );
      await rejects(
        service.sendMessage("me", "other", { text: "hello" }),
        /active FindLove membership/,
      );
      await rejects(service.markRead("me", "other"), /active FindLove membership/);
    }
  });
});

describe("FindLove onboarding submissions", () => {
  const setup = (
    options: {
      verification?: string | null;
      profile?: boolean;
      private?: boolean;
      submitted?: boolean;
      paid?: boolean;
    } = {},
  ) => {
    let paymentChecks = 0;
    const repository = {
      accessFacts: () =>
        Promise.resolve({
          ...facts(options.paid, options.private ? "PRIVATE" : "PUBLIC"),
          verification:
            options.verification === null
              ? null
              : {
                  status: options.verification ?? "MANUAL_REVIEW",
                  dateOfBirth: new Date("2000-01-01"),
                },
        }),
      getProfile: () => Promise.resolve(options.profile ? profile("me") : null),
      hasSubmittedMembershipPayment: () => {
        paymentChecks++;
        return Promise.resolve(!!options.submitted);
      },
      hasSubmittedPrivatePayment: () => {
        paymentChecks++;
        return Promise.resolve(!!options.submitted);
      },
      discover: () => Promise.resolve({ items: [], total: 0 }),
      touchProfile: () => Promise.resolve(),
    };
    const service = new FindLoveService(
      repository as unknown as FindLoveRepository,
      clock,
      storage,
      {} as never,
      {} as Env,
    );
    return { service, paymentChecks: () => paymentChecks };
  };

  test("missing, failed and rejected ID submissions cannot browse even with an existing profile", async () => {
    for (const verification of [null, "FAILED", "REJECTED"]) {
      const { service } = setup({ verification, profile: true });
      expect(await service.getOnboarding("me")).toEqual({
        step: "verification",
      });
      await rejects(
        service.discover("me", { page: 1, limit: 20 }),
        /onboarding submissions/,
      );
      await rejects(
        service.getProfileById("me", "other"),
        /onboarding submissions/,
      );
    }
  });

  test("pending ID review still requires profile setup", async () => {
    const { service } = setup();
    expect(await service.getOnboarding("me")).toEqual({ step: "profile" });
    await rejects(
      service.discover("me", { page: 1, limit: 20 }),
      /onboarding submissions/,
    );
  });

  test("Public must submit payment before browsing, even after profile creation", async () => {
    const { service } = setup({ profile: true, verification: "VERIFIED" });
    expect(await service.getOnboarding("me")).toEqual({ step: "payment" });
    await rejects(
      service.discover("me", { page: 1, limit: 20 }),
      /onboarding submissions/,
    );
  });

  test("Public payment submission unlocks browsing while approval still controls interactions", async () => {
    const { service } = setup({
      profile: true,
      submitted: true,
      verification: "MANUAL_REVIEW",
    });
    expect(await service.getOnboarding("me")).toEqual({ step: "complete" });
    expect((await service.discover("me", { page: 1, limit: 20 })).total).toBe(
      0,
    );
    await rejects(service.like("me", "other"), /Verified adult/);
  });

  test("Private must submit payment before browsing, even after age approval", async () => {
    const { service } = setup({
      profile: true,
      private: true,
      verification: "VERIFIED",
    });
    expect(await service.getOnboarding("me")).toEqual({ step: "payment" });
    await rejects(
      service.discover("me", { page: 1, limit: 20 }),
      /onboarding submissions/,
    );
  });

  test("Private payment submission unlocks browsing but approval still controls interactions", async () => {
    const { service } = setup({
      profile: true,
      private: true,
      submitted: true,
      verification: "VERIFIED",
    });
    expect(await service.getOnboarding("me")).toEqual({ step: "complete" });
    expect((await service.discover("me", { page: 1, limit: 20 })).total).toBe(
      0,
    );
    await rejects(service.like("me", "other"), /active FindLove membership/);
  });

  test("an active Private subscription already satisfies the payment step", async () => {
    const { service } = setup({
      profile: true,
      private: true,
      paid: true,
    });
    expect(await service.getOnboarding("me")).toEqual({ step: "complete" });
  });

  test("profile creation accepts pending review and uses the submitted date of birth", async () => {
    let saved: Record<string, unknown> | undefined;
    const repository = {
      getLatestAgeVerification: () =>
        Promise.resolve({
          status: "MANUAL_REVIEW",
          dateOfBirth: new Date("2000-01-01"),
        }),
      getProfile: () => Promise.resolve(null),
      usernameExists: () => Promise.resolve(false),
      createProfile: (input: Record<string, unknown>) => {
        saved = input;
        return Promise.resolve({ ...profile("me"), ...input });
      },
    };
    const service = new FindLoveService(
      repository as unknown as FindLoveRepository,
      clock,
      storage,
      {} as never,
      {} as Env,
    );
    await service.createProfile("me", {
      username: "member",
      photoKeys: ["love/profile.jpg", "love/background.jpg"],
      gender: "MAN",
      interestedIn: "EVERYONE",
      dateOfBirth: new Date("1999-01-01"),
      country: "RW",
    });
    expect(saved?.dateOfBirth).toEqual(new Date("2000-01-01"));
  });
});

describe("FindLove picture roles and limits", () => {
  const setup = () => {
    let saved: unknown;
    const repo = {
      getLatestAgeVerification: () =>
        Promise.resolve({
          status: "MANUAL_REVIEW",
          dateOfBirth: new Date("2000-01-01"),
        }),
      getProfile: () => Promise.resolve(null),
      usernameExists: () => Promise.resolve(false),
      createProfile: (input: Record<string, unknown>) => {
        saved = input.photoKeys;
        return Promise.resolve({ ...profile("me"), ...input });
      },
    };
    return {
      service: new FindLoveService(
        repo as unknown as FindLoveRepository,
        clock,
        storage,
        {} as never,
        {} as Env,
      ),
      saved: () => saved,
    };
  };
  const input = {
    username: "member",
    gender: "MAN" as const,
    interestedIn: "EVERYONE" as const,
    dateOfBirth: new Date("2000-01-01"),
    country: "RW",
  };
  test("creation and replacement require both pictures and reject more than two extras", async () => {
    const { service } = setup();
    for (const photoKeys of [
      [],
      ["profile"],
      ["profile", "background", "extra1", "extra2", "extra3"],
    ]) {
      await rejects(
        service.createProfile("me", { ...input, photoKeys }),
        /Some fields need attention/,
      );
      await rejects(
        service.replacePhotos("me", photoKeys),
        /Some fields need attention/,
      );
    }
    await rejects(
      service.createProfile("me", { ...input, photoKeys: ["profile", " "] }),
      /Some fields need attention/,
    );
  });
  test("two required pictures and zero to two extras keep their persisted order", async () => {
    for (const photoKeys of [
      ["profile", "background"],
      ["profile", "background", "extra1"],
      ["profile", "background", "extra1", "extra2"],
    ]) {
      const { service, saved } = setup();
      await service.createProfile("me", { ...input, photoKeys });
      expect(saved()).toEqual(photoKeys);
    }
  });
});

describe("FindLove connection cancel / remove", () => {
  function connection(overrides: {
    fromProfileId: string;
    toProfileId: string;
    status: "PENDING" | "ACCEPTED" | "DECLINED" | "CANCELLED" | "REMOVED";
  }) {
    return {
      id: "connection",
      message: null,
      conversationId: null,
      createdAt: clock.now(),
      respondedAt: null,
      ...overrides,
    };
  }

  function setup(row: ReturnType<typeof connection>) {
    const updates: Array<{ status: string }> = [];
    const repository = {
      accessFacts: () => Promise.resolve(facts(true, "PUBLIC")),
      getProfile: (userId: string) => Promise.resolve(profile(userId)),
      findConnection: () => Promise.resolve(row),
      updateConnectionStatus: (
        _id: string,
        status: string,
        respondedAt: Date | null,
      ) => {
        updates.push({ status });
        return Promise.resolve({ ...row, status, respondedAt });
      },
    };
    const service = new FindLoveService(
      repository as unknown as FindLoveRepository,
      clock,
      storage,
      {} as never,
      {} as Env,
    );
    return { service, updates };
  }

  test("the sender can cancel their own pending request", async () => {
    const { service, updates } = setup(
      connection({ fromProfileId: "me", toProfileId: "other", status: "PENDING" }),
    );
    const result = await service.cancelConnection("me", "connection");
    expect(result.connection.status).toBe("CANCELLED");
    expect(updates).toEqual([{ status: "CANCELLED" }]);
  });

  test("the recipient cannot cancel a pending request sent to them", async () => {
    const { service } = setup(
      connection({ fromProfileId: "other", toProfileId: "me", status: "PENDING" }),
    );
    await rejects(
      service.cancelConnection("me", "connection"),
      /Only the sender can cancel/,
    );
  });

  test("cancelling races with acceptance and conflicts", async () => {
    const { service } = setup(
      connection({ fromProfileId: "me", toProfileId: "other", status: "ACCEPTED" }),
    );
    await rejects(
      service.cancelConnection("me", "connection"),
      /no longer pending/,
    );
  });

  test("removeConnection cancels a pending request for the sender", async () => {
    const { service, updates } = setup(
      connection({ fromProfileId: "me", toProfileId: "other", status: "PENDING" }),
    );
    const result = await service.removeConnection("me", "connection");
    expect(result.connection.status).toBe("CANCELLED");
    expect(updates).toEqual([{ status: "CANCELLED" }]);
  });

  test("removeConnection forbids the recipient from cancelling a pending request", async () => {
    const { service } = setup(
      connection({ fromProfileId: "other", toProfileId: "me", status: "PENDING" }),
    );
    await rejects(
      service.removeConnection("me", "connection"),
      /Only the sender can cancel/,
    );
  });

  test("removeConnection lets either side remove an accepted connection", async () => {
    for (const viewer of ["me", "other"]) {
      const { service, updates } = setup(
        connection({ fromProfileId: "me", toProfileId: "other", status: "ACCEPTED" }),
      );
      const result = await service.removeConnection(viewer, "connection");
      expect(result.connection.status).toBe("REMOVED");
      expect(updates).toEqual([{ status: "REMOVED" }]);
    }
  });

  test("removeConnection conflicts once the connection is already resolved", async () => {
    const { service } = setup(
      connection({ fromProfileId: "me", toProfileId: "other", status: "DECLINED" }),
    );
    await rejects(
      service.removeConnection("me", "connection"),
      /cannot be removed/,
    );
  });

  test("removeConnection rejects an uninvolved viewer", async () => {
    const { service } = setup(
      connection({ fromProfileId: "other", toProfileId: "another", status: "ACCEPTED" }),
    );
    await rejects(
      service.removeConnection("me", "connection"),
      /do not have access/,
    );
  });
});

describe("FindLove profile updates", () => {
  test("updateProfile updates username after normalizing and checking uniqueness", async () => {
    const updates: Record<string, unknown>[] = [];
    const checked: string[] = [];
    const current = profile("me");
    const repository = {
      getProfile: () => Promise.resolve({ ...current, username: "old.name" }),
      usernameExists: (name: string) => {
        checked.push(name);
        return Promise.resolve(false);
      },
      updateProfile: (_userId: string, data: Record<string, unknown>) => {
        updates.push(data);
        return Promise.resolve({
          ...current,
          username: (data.username as string | undefined) ?? "old.name",
          bio: (data.bio as string | null | undefined) ?? null,
          city: (data.city as string | undefined) ?? "",
          neighborhood: (data.neighborhood as string | undefined) ?? "",
        });
      },
    };
    const service = new FindLoveService(
      repository as unknown as FindLoveRepository,
      clock,
      storage,
      {} as never,
      {} as Env,
    );

    const updated = await service.updateProfile("me", {
      username: "  @New.Handle ",
      bio: "  ",
      city: "",
      neighborhood: "",
    });
    expect(checked).toEqual(["new.handle"]);
    expect(updates[0]).toMatchObject({
      username: "new.handle",
      bio: null,
      city: "",
      neighborhood: "",
    });
    expect(updated.username).toBe("new.handle");
  });

  test("updateProfile rejects a username already taken by another member", async () => {
    const repository = {
      getProfile: () =>
        Promise.resolve({ ...profile("me"), username: "old.name" }),
      usernameExists: () => Promise.resolve(true),
      updateProfile: () => Promise.resolve(profile("me")),
    };
    const service = new FindLoveService(
      repository as unknown as FindLoveRepository,
      clock,
      storage,
      {} as never,
      {} as Env,
    );

    await rejects(
      service.updateProfile("me", { username: "taken.name" }),
      /already taken/,
    );
  });

  test("updateProfile allows keeping the current username without a false conflict", async () => {
    let checked = false;
    const updates: Record<string, unknown>[] = [];
    const repository = {
      getProfile: () =>
        Promise.resolve({ ...profile("me"), username: "same.name" }),
      usernameExists: () => {
        checked = true;
        return Promise.resolve(true);
      },
      updateProfile: (_userId: string, data: Record<string, unknown>) => {
        updates.push(data);
        return Promise.resolve({
          ...profile("me"),
          username: "same.name",
          bio: (data.bio as string | null | undefined) ?? null,
        });
      },
    };
    const service = new FindLoveService(
      repository as unknown as FindLoveRepository,
      clock,
      storage,
      {} as never,
      {} as Env,
    );

    const updated = await service.updateProfile("me", {
      username: "SAME.NAME",
      bio: "Updated bio",
    });
    expect(checked).toBe(false);
    expect(updates[0]).not.toHaveProperty("username");
    expect(updated.username).toBe("same.name");
    expect(updated.bio).toBe("Updated bio");
  });
});
