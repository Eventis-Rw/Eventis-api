import { rejects } from "node:assert/strict";

import { describe, expect, test } from "bun:test";

import { FixedClock } from "../../../common/clock.js";
import type { ChatRepository } from "../infrastructure/chat.repository.js";

import { ChatService } from "./chat.service.js";

function fixture(active = true, eligible = true, deleted = false) {
  let writes = 0;
  const events: unknown[] = [];
  const repository = {
    findMessageById: () =>
      Promise.resolve({
        id: "message",
        conversationId: "conversation",
        deletedAt: deleted ? new Date() : null,
      }),
    findConversationById: () =>
      Promise.resolve({
        id: "conversation",
        service: "FINDLOVE",
        contextId: null,
        type: "DIRECT",
        participants: [
          { userId: "me", status: active ? "ACTIVE" : "LEFT" },
          { userId: "other", status: "ACTIVE" },
        ],
      }),
    loadMessagingFacts: () =>
      Promise.resolve({
        blocked: false,
        actor: { hasEligibleSubscription: eligible },
        peer: {},
        connection: { status: "ACCEPTED", messagesSentByActor: 0 },
        event: null,
      }),
    setMessageReaction: (_id: string, userId: string, emoji: string | null) => {
      writes++;
      return Promise.resolve(emoji ? [{ userId, emoji }] : []);
    },
  };
  const service = new ChatService(
    repository as unknown as ChatRepository,
    {} as never,
    {} as never,
    new FixedClock(new Date("2026-12-01")),
    { consume: () => undefined } as never,
    {
      emitToUsers: (...args: unknown[]) => {
        events.push(args);
      },
    } as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, events, writes: () => writes };
}

describe("message reactions", () => {
  test("uses the authenticated actor and emits a reaction update", async () => {
    const { service, events, writes } = fixture();
    expect(
      (await service.reactToMessage("me", "message", "👍")).reactions,
    ).toEqual([{ userId: "me", emoji: "👍" }]);
    expect(
      (await service.reactToMessage("me", "message", null)).reactions,
    ).toEqual([]);
    expect(events.length).toBe(2);
    expect(events[0]).toEqual([
      ["me", "other"],
      "chat:message:reactions",
      {
        messageId: "message",
        conversationId: "conversation",
        service: "FINDLOVE",
        reactions: [{ userId: "me", emoji: "👍" }],
      },
    ]);
    expect(writes()).toBe(2);
  });
  test("prevents nonparticipants, unverified users and deleted-message reactions", async () => {
    for (const args of [
      [false, true, false],
      [true, false, false],
      [true, true, true],
    ] as const) {
      const { service, writes } = fixture(...args);
      await rejects(service.reactToMessage("me", "message", "❤️"));
      expect(writes()).toBe(0);
    }
  });
  test("rejects unsupported reaction values", async () => {
    const { service, writes } = fixture();
    await rejects(service.reactToMessage("me", "message", "invalid"));
    expect(writes()).toBe(0);
  });
});
