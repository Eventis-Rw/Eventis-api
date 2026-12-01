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
  test("an unpaid Private member can browse globally while interactions require payment", async () => {
    const queries: unknown[] = [];
    const repository = {
      accessFacts: () => Promise.resolve(facts(false, "PRIVATE")),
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
      /active membership/,
    );
    await rejects(service.like("me", "other"), /active membership/);
    await rejects(
      service.respondToConnection("me", "connection", "ACCEPTED"),
      /active membership/,
    );
    await rejects(
      service.respondToConnection("me", "connection", "REMOVED"),
      /active membership/,
    );
    await rejects(
      service.listConnections("me", "accepted"),
      /active membership/,
    );
  });

  test("pending review permits cross-country profile views but prevents connections", async () => {
    const repository = {
      accessFacts: (id: string) =>
        Promise.resolve({
          ...facts(),
          verification: {
            status: id === "me" ? "MANUAL_REVIEW" : "VERIFIED",
            dateOfBirth: new Date("2000-01-01"),
          },
        }),
      getProfile: () => Promise.resolve(null),
      findProfileById: () => Promise.resolve(profile("other", "KE")),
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

  test("verified Public members can connect without paying", async () => {
    let requests = 0;
    const repository = {
      accessFacts: () => Promise.resolve(facts()),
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

  test("verified Public members can open their inbox without paying", async () => {
    const repository = {
      accessFacts: () => Promise.resolve(facts()),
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

  test("Private chat interactions require payment after verification", async () => {
    const repository = {
      accessFacts: () => Promise.resolve(facts(false, "PRIVATE")),
      getProfile: () => Promise.resolve(profile("me")),
    };
    const service = new FindLoveChatService(
      repository as unknown as FindLoveRepository,
      {} as never,
      storage,
      clock,
    );
    await rejects(service.listChats("me"), /active membership/);
    await rejects(
      service.listMessages("me", "other", { limit: 20 }),
      /active membership/,
    );
    await rejects(
      service.sendMessage("me", "other", { text: "hello" }),
      /active membership/,
    );
    await rejects(service.markRead("me", "other"), /active membership/);
  });
});
