import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, test } from "bun:test";

import type { PrismaService } from "../../src/infrastructure/database/prisma.service.js";
import { AssistantRepository } from "../../src/modules/assistant/infrastructure/assistant.repository.js";

const database = process.env.EFFICIENCY_TEST_DATABASE_URL;

(database ? describe : describe.skip)("assistant storage", () => {
  const prisma = new PrismaClient({ datasourceUrl: database ?? "" });
  const repository = new AssistantRepository(
    prisma as unknown as PrismaService,
  );
  // Far in the past, so the clean-up below can only ever touch this test's rows.
  const at = (minute: number) => new Date(Date.UTC(2001, 0, 1, 0, minute));
  const exchange = (
    conversationId: string,
    minute: number,
    outcome: "ANSWERED" | "UNAVAILABLE" = "ANSWERED",
  ) => ({
    conversationId,
    question: `question ${minute}`,
    answer: `answer ${minute}`,
    outcome,
    model: outcome === "ANSWERED" ? "test-model" : null,
    latencyMs: 10,
    promptTokens: 1,
    completionTokens: 1,
    costMicros: 5,
    createdAt: at(minute),
  });

  afterAll(async () => {
    await repository.deleteBefore(at(60));
    await prisma.$disconnect();
  });

  test("keeps conversations to their owner and platform", async () => {
    const user = await prisma.user.create({ data: {} });
    try {
      const id = await repository.createConversation({
        userId: user.id,
        platform: "EVENTIS",
        createdAt: at(0),
      });
      const find = (
        userId: string | null,
        platform: "EVENTIS" | "FINDLOVE" = "EVENTIS",
        since = at(0),
      ) => repository.findConversation({ id, userId, platform, since });
      expect(await find(user.id)).toBe(id);
      expect(await find(null)).toBeNull();
      expect(await find(user.id, "FINDLOVE")).toBeNull();
      expect(await find(user.id, "EVENTIS", at(1))).toBeNull();
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
    expect(
      await prisma.assistantConversation.count({ where: { userId: user.id } }),
    ).toBe(0);
  });

  test("returns recent answers in order, then deletes only what expired", async () => {
    const id = await repository.createConversation({
      userId: null,
      platform: "FINDLOVE",
      createdAt: at(0),
    });
    await repository.saveExchange(exchange(id, 1));
    await repository.saveExchange(exchange(id, 2, "UNAVAILABLE"));
    await repository.saveExchange(exchange(id, 3));
    await repository.saveExchange(exchange(id, 4));
    expect(await repository.recentExchanges(id, 2)).toEqual([
      { question: "question 3", answer: "answer 3" },
      { question: "question 4", answer: "answer 4" },
    ]);
    const summary = await repository.summary(at(0));
    expect(
      summary.find(
        (row) => row.platform === "FINDLOVE" && row.outcome === "UNAVAILABLE",
      ),
    ).toMatchObject({ messages: expect.any(Number) as number });

    expect(await repository.deleteBefore(at(4))).toBe(3);
    expect(await repository.recentExchanges(id, 9)).toHaveLength(1);
    expect(await repository.deleteBefore(at(5))).toBe(1);
    expect(
      await prisma.assistantConversation.count({ where: { id } }),
    ).toBe(0);
  });
});
