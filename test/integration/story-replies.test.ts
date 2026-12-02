import { rejects } from "node:assert/strict";

import { PrismaClient } from "@prisma/client";
import { describe, expect, test } from "bun:test";

import { FixedClock } from "../../src/common/clock.js";
import type { PrismaService } from "../../src/infrastructure/database/prisma.service.js";
import { ChatService } from "../../src/modules/chat/application/chat.service.js";
import { ChatRepository } from "../../src/modules/chat/infrastructure/chat.repository.js";
import { toMessageResponse } from "../../src/modules/chat/mappers/chat.mapper.js";

const database = process.env.EFFICIENCY_TEST_DATABASE_URL;
(database ? describe : describe.skip)("persistent story replies", () => {
  test("recipient history preserves text and authoritative story context after the story is deleted", async () => {
    const prisma = new PrismaClient({ datasourceUrl: database! });
    const userIds: string[] = [];
    let conversationId: string | undefined;
    try {
      const sender = await prisma.user.create({ data: {} });
      userIds.push(sender.id);
      const owner = await prisma.user.create({
        data: { displayName: "Organiser" },
      });
      userIds.push(owner.id);
      const stranger = await prisma.user.create({ data: {} });
      userIds.push(stranger.id);
      const organisation = await prisma.organisation.create({
        data: {
          ownerId: owner.id,
          name: "Kigali Universe",
          description: "",
          activities: "Events",
          location: "Kigali",
        },
      });
      const story = await prisma.status.create({
        data: {
          userId: owner.id,
          organisationId: organisation.id,
          mediaType: "image",
          mediaUrl: "https://cdn.example/story.jpg",
          expiresAt: new Date("2026-12-03"),
        },
      });
      const otherStory = await prisma.status.create({
        data: {
          userId: stranger.id,
          mediaType: "text",
          expiresAt: new Date("2026-12-03"),
        },
      });
      const conversation = await prisma.conversation.create({
        data: {
          service: "EVENTIS",
          participants: {
            create: [{ userId: sender.id }, { userId: owner.id }],
          },
        },
      });
      conversationId = conversation.id;
      const events: unknown[][] = [];
      const repository = new ChatRepository(prisma as unknown as PrismaService);
      const service = new ChatService(
        repository,
        {} as never,
        {} as never,
        new FixedClock(new Date("2026-12-02T12:00:00Z")),
        { consume: () => undefined } as never,
        { emitToUsers: (...args: unknown[]) => events.push(args) } as never,
        {} as never,
        {} as never,
        {} as never,
      );
      await rejects(
        service.sendMessage(sender.id, conversation.id, {
          content: "forged",
          storyReply: { storyId: otherStory.id },
        }),
      );
      const sent = await service.sendMessage(sender.id, conversation.id, {
        content: "Nice event!",
        clientMessageId: "story-reply-1",
        storyReply: { storyId: story.id },
      });
      expect(sent.content).toBe("Nice event!");
      expect(sent.storyReply?.ownerName).toBe("Kigali Universe");
      expect((events[0]?.[2] as typeof sent).storyReply).toEqual(
        sent.storyReply,
      );
      await prisma.status.delete({ where: { id: story.id } });
      const freshRepository = new ChatRepository(
        prisma as unknown as PrismaService,
      );
      const history = await freshRepository.listMessages({
        conversationId: conversation.id,
        limit: 10,
      });
      expect(history).toHaveLength(1);
      const received = toMessageResponse(history[0]!);
      expect(received.content).toBe("Nice event!");
      expect(received.storyReply).toEqual(sent.storyReply);
      // Retrying an acknowledged reply still succeeds after the original story expires/deletes.
      expect(
        (
          await service.sendMessage(sender.id, conversation.id, {
            content: "Nice event!",
            clientMessageId: "story-reply-1",
            storyReply: { storyId: story.id },
          })
        ).id,
      ).toBe(sent.id);
      await prisma.message.update({
        where: { id: sent.id },
        data: { deletedAt: new Date() },
      });
      const deleted = toMessageResponse(
        (await freshRepository.findMessageById(sent.id))!,
      );
      expect(deleted.content).toBeNull();
      expect(deleted.storyReply).toBeNull();
    } finally {
      if (conversationId)
        await prisma.conversation.delete({ where: { id: conversationId } });
      await prisma.organisation.deleteMany({
        where: { ownerId: { in: userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      await prisma.$disconnect();
    }
  });
});
