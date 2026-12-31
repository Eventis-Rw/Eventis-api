import { describe, expect, it } from "bun:test";

import { FixedClock } from "../../../common/clock.js";
import {
  AssistantModel,
  AssistantModelError,
  type ModelReply,
  type ModelRequest,
} from "../domain/assistant-model.js";
import {
  GUEST_MAX_PER_WINDOW,
  RATE_WINDOW_MS,
  RETENTION_MS,
  UNAVAILABLE_REPLY,
  type PastExchange,
} from "../domain/assistant.js";
import type {
  AssistantRepository,
  NewExchange,
} from "../infrastructure/assistant.repository.js";

import { AssistantService } from "./assistant.service.js";

const answered: ModelReply = {
  answer: "Open the event and choose your ticket.",
  status: "answered",
  links: ["help"],
  model: "test-model",
  promptTokens: 10,
  completionTokens: 5,
  costMicros: 7,
};

class FakeModel extends AssistantModel {
  configured = true;
  next: ModelReply | Error = answered;
  readonly requests: ModelRequest[] = [];
  reply(request: ModelRequest): Promise<ModelReply> {
    this.requests.push(request);
    return this.next instanceof Error
      ? Promise.reject(this.next)
      : Promise.resolve(this.next);
  }
}

function setup(dailyMessages = 100) {
  const conversations: Array<{
    id: string;
    userId: string | null;
    platform: string;
  }> = [];
  const saved: NewExchange[] = [];
  let cutoff: Date | null = null;
  const repository = {
    findConversation: (input: {
      id: string;
      userId: string | null;
      platform: string;
    }) =>
      Promise.resolve(
        conversations.find(
          (row) =>
            row.id === input.id &&
            row.userId === input.userId &&
            row.platform === input.platform,
        )?.id ?? null,
      ),
    createConversation: (input: { userId: string | null; platform: string }) => {
      const id = `conversation-${conversations.length + 1}`;
      conversations.push({ id, ...input });
      return Promise.resolve(id);
    },
    recentExchanges: (id: string): Promise<PastExchange[]> =>
      Promise.resolve(saved.filter((row) => row.conversationId === id)),
    saveExchange: (row: NewExchange) => {
      saved.push(row);
      return Promise.resolve(`message-${saved.length}`);
    },
    countBilledSince: () =>
      Promise.resolve(saved.filter((row) => row.model).length),
    deleteBefore: (date: Date) => {
      cutoff = date;
      return Promise.resolve(0);
    },
  };
  const model = new FakeModel();
  const clock = new FixedClock(new Date("2026-12-30T12:00:00Z"));
  const service = new AssistantService(
    repository as unknown as AssistantRepository,
    model,
    { dailyMessages },
    clock,
  );
  return { service, model, clock, saved, cutoff: () => cutoff };
}

const guest = {
  platform: "EVENTIS" as const,
  message: "How do I book?",
  userId: null,
  ip: "203.0.113.1",
};

describe("AssistantService", () => {
  it("answers, links and remembers the conversation", async () => {
    const { service, model } = setup();
    const first = await service.ask(guest);
    expect(first.outcome).toBe("ANSWERED");
    expect(first.actions).toEqual([
      {
        type: "link",
        label: "Help Center",
        url: "https://eventis.today/help",
      },
    ]);
    const second = await service.ask({
      ...guest,
      message: "And then?",
      conversationId: first.conversationId,
    });
    expect(second.conversationId).toBe(first.conversationId);
    expect(model.requests[1]?.history).toHaveLength(1);
  });

  it("uses only the current platform's knowledge", async () => {
    const { service, model } = setup();
    await service.ask({ ...guest, platform: "FINDLOVE" });
    expect(model.requests[0]?.system).toContain("Private VIP");
    expect(model.requests[0]?.system).not.toContain("seat map");
  });

  it("never sends or stores private details", async () => {
    const { service, model, saved } = setup();
    await service.ask({ ...guest, message: "I am a@b.co, PIN is 1234" });
    expect(model.requests[0]?.question).toBe("I am [email], PIN is [removed]");
    expect(saved[0]?.question).toBe("I am [email], PIN is [removed]");
  });

  it("does not let another user, a guest or the other platform continue a conversation", async () => {
    const { service, model } = setup();
    const mine = await service.ask({ ...guest, userId: "user-a" });
    const conversationId = mine.conversationId;
    for (const intruder of [
      { userId: "user-b" },
      { userId: null },
      { userId: "user-a", platform: "FINDLOVE" as const },
    ]) {
      const reply = await service.ask({ ...guest, ...intruder, conversationId });
      expect(reply.conversationId).not.toBe(conversationId);
      expect(model.requests.at(-1)?.history).toEqual([]);
    }
  });

  it("hands over to support when the AI is down", async () => {
    const { service, model, saved } = setup();
    model.next = new AssistantModelError("timeout");
    const reply = await service.ask(guest);
    expect(reply.outcome).toBe("UNAVAILABLE");
    expect(reply.reply).toBe(UNAVAILABLE_REPLY);
    expect(reply.actions).toEqual([
      { type: "contact_support", label: "Contact support" },
    ]);
    expect(saved[0]?.model).toBeNull();
  });

  it("still responds without an API key", async () => {
    const { service, model } = setup();
    model.configured = false;
    expect(service.config("EVENTIS").available).toBe(false);
    expect((await service.ask(guest)).outcome).toBe("UNAVAILABLE");
    expect(model.requests).toHaveLength(0);
  });

  it("does not hide a programming error", async () => {
    const { service, model } = setup();
    model.next = new TypeError("bug");
    await expect(service.ask(guest)).rejects.toThrow(TypeError);
  });

  it("stops paying for replies at the daily limit", async () => {
    const { service, model } = setup(1);
    await service.ask(guest);
    expect((await service.ask(guest)).outcome).toBe("UNAVAILABLE");
    expect(model.requests).toHaveLength(1);
  });

  it("limits a guest, then lets them back in after the window", async () => {
    const { service, clock } = setup();
    for (let i = 0; i < GUEST_MAX_PER_WINDOW; i += 1) await service.ask(guest);
    await expect(service.ask(guest)).rejects.toMatchObject({ status: 429 });
    await service.ask({ ...guest, ip: "203.0.113.2" });
    await service.ask({ ...guest, userId: "user-a" });
    clock.advanceMs(RATE_WINDOW_MS);
    expect((await service.ask(guest)).outcome).toBe("ANSWERED");
  });

  it("deletes messages older than 30 days", async () => {
    const { service, clock, cutoff } = setup();
    await service.purgeExpired();
    expect(cutoff()?.getTime()).toBe(clock.nowMs() - RETENTION_MS);
  });
});
