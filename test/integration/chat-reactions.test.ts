import { rejects } from "node:assert/strict";

import { PrismaClient } from "@prisma/client";
import { describe, expect, test } from "bun:test";

import { FixedClock } from "../../src/common/clock.js";
import type { PrismaService } from "../../src/infrastructure/database/prisma.service.js";
import { ChatService } from "../../src/modules/chat/application/chat.service.js";
import { ChatRepository } from "../../src/modules/chat/infrastructure/chat.repository.js";
import { toMessageResponse } from "../../src/modules/chat/mappers/chat.mapper.js";

const database = process.env.EFFICIENCY_TEST_DATABASE_URL;
(database ? describe : describe.skip)("persistent message reactions", () => {
  test("retries, replacement, removal and concurrent actors preserve one reaction each", async () => {
    const prisma = new PrismaClient({ datasourceUrl: database! });
    const userIds: string[] = [];
    const conversationIds: string[] = [];
    try {
      const me = await prisma.user.create({ data: {} });
      userIds.push(me.id);
      const other = await prisma.user.create({ data: {} });
      userIds.push(other.id);
      const conversation = await prisma.conversation.create({
        data: { service: "EVENTIS" },
      });
      const conversationId = conversation.id;
      conversationIds.push(conversationId);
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
      // Reactions enter through the shared chat API even when FindLove owns the connection.
      const profiles = [];
      for (const [index, user] of [me, other].entries()) {
        await prisma.user.update({
          where: { id: user.id },
          data: { findLoveProfileType: "PUBLIC" },
        });
        profiles.push(
          await prisma.loveProfile.create({
            data: {
              userId: user.id,
              username: `check_${user.id.replaceAll("-", "").slice(0, 12)}`,
              gender: "WOMAN",
              interestedIn: "EVERYONE",
              dateOfBirth: new Date("2000-01-01"),
              country: index ? "KE" : "RW",
              city: "",
              neighborhood: "",
              isHidden: true,
            },
          }),
        );
        await prisma.ageVerification.create({
          data: {
            userId: user.id,
            documentType: "PASSPORT",
            frontKey: "test/reactions",
            status: "VERIFIED",
            dateOfBirth: new Date("2000-01-01"),
          },
        });
      }
      const loveConversation = await prisma.conversation.create({
        data: {
          service: "FINDLOVE",
          participants: { create: [{ userId: me.id }, { userId: other.id }] },
        },
      });
      conversationIds.push(loveConversation.id);
      await prisma.loveConnection.create({
        data: {
          fromProfileId: profiles[0]!.id,
          toProfileId: profiles[1]!.id,
          status: "ACCEPTED",
          conversationId: loveConversation.id,
        },
      });
      const loveMessage = await prisma.message.create({
        data: {
          conversationId: loveConversation.id,
          senderId: other.id,
          content: "Hello",
        },
      });
      const service = new ChatService(
        repository,
        {} as never,
        {} as never,
        new FixedClock(new Date("2026-12-01T12:00:00Z")),
        { consume: () => undefined } as never,
        { emitToUsers: () => undefined } as never,
        {} as never,
        {} as never,
        {} as never,
      );
      expect(
        (await service.reactToMessage(me.id, loveMessage.id, "❤️")).reactions,
      ).toEqual([{ userId: me.id, emoji: "❤️" }]);
      await prisma.ageVerification.updateMany({
        where: { userId: me.id },
        data: { status: "PROCESSING" },
      });
      await rejects(service.reactToMessage(me.id, loveMessage.id, "👍"));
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
      await prisma.conversation.deleteMany({
        where: { id: { in: conversationIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      await prisma.$disconnect();
    }
  });
});
