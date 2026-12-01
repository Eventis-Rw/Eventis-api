import { PrismaClient } from "@prisma/client";
import { describe, expect, test } from "bun:test";

import type { PrismaService } from "../../src/infrastructure/database/prisma.service.js";
import { ChatRepository } from "../../src/modules/chat/infrastructure/chat.repository.js";
import { toMessageResponse } from "../../src/modules/chat/mappers/chat.mapper.js";

const database = process.env.EFFICIENCY_TEST_DATABASE_URL;
(database ? describe : describe.skip)("persistent message reactions", () => {
  test("retries, replacement, removal and concurrent actors preserve one reaction each", async () => {
    const prisma = new PrismaClient({ datasourceUrl: database! });
    const userIds: string[] = [];
    let conversationId: string | undefined;
    try {
      const me = await prisma.user.create({ data: {} });
      userIds.push(me.id);
      const other = await prisma.user.create({ data: {} });
      userIds.push(other.id);
      const conversation = await prisma.conversation.create({
        data: { service: "EVENTIS" },
      });
      conversationId = conversation.id;
      const message = await prisma.message.create({
        data: { conversationId, senderId: me.id, content: "Hello" },
      });
      const repository = new ChatRepository(prisma as unknown as PrismaService);
      await Promise.all([
        repository.setMessageReaction(message.id, me.id, "👍"),
        repository.setMessageReaction(message.id, other.id, "❤️"),
      ]);
      await repository.setMessageReaction(message.id, me.id, "👍");
      expect(
        await prisma.messageReaction.count({
          where: { messageId: message.id },
        }),
      ).toBe(2);
      await repository.setMessageReaction(message.id, me.id, "😂");
      expect(
        (await repository.findMessageById(message.id))?.reactions,
      ).toContainEqual({ userId: me.id, emoji: "😂" });
      await repository.setMessageReaction(message.id, me.id, null);
      await repository.setMessageReaction(message.id, me.id, null);
      const loaded = await repository.listMessages({
        conversationId,
        limit: 10,
      });
      expect(toMessageResponse(loaded[0]!).reactions).toEqual([
        { userId: other.id, emoji: "❤️" },
      ]);
      await prisma.message.update({
        where: { id: message.id },
        data: { deletedAt: new Date() },
      });
      expect(
        await repository.setMessageReaction(message.id, me.id, "🙏"),
      ).toBeNull();
      expect(
        toMessageResponse((await repository.findMessageById(message.id))!)
          .reactions,
      ).toEqual([]);
    } finally {
      if (conversationId)
        await prisma.conversation.delete({ where: { id: conversationId } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      await prisma.$disconnect();
    }
  });
});
