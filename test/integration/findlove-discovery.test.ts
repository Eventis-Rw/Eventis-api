import { randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import { describe, expect, test } from "bun:test";

import { FixedClock } from "../../src/common/clock.js";
import type { PrismaService } from "../../src/infrastructure/database/prisma.service.js";
import { ChatRepository } from "../../src/modules/chat/infrastructure/chat.repository.js";
import { FindLoveRepository } from "../../src/modules/findlove/infrastructure/findlove.repository.js";

const database = process.env.EFFICIENCY_TEST_DATABASE_URL;
(database ? describe : describe.skip)("verified FindLove discovery", () => {
  test("filters latest verification before pagination and includes other countries", async () => {
    const prisma = new PrismaClient({ datasourceUrl: database! });
    const rollback = new Error("rollback fixtures");
    const clock = new FixedClock(new Date("2026-12-01T12:00:00Z"));
    try {
      await prisma.$transaction(
        async (tx) => {
          const add = async (
            country: string,
            status: "VERIFIED" | "PROCESSING" = "VERIFIED",
            isHidden = false,
          ) => {
            const user = await tx.user.create({ data: { findLoveProfileType: "PUBLIC" } });
            const profile = await tx.loveProfile.create({
              data: {
                userId: user.id,
                username: randomUUID().slice(0, 20),
                gender: "WOMAN",
                interestedIn: "WOMEN",
                dateOfBirth: new Date("2000-01-01"),
                country,
                city: "",
                neighborhood: "",
                isHidden,
              },
            });
            await tx.ageVerification.create({
              data: {
                userId: user.id,
                documentType: "PASSPORT",
                frontKey: "private/test",
                status,
                dateOfBirth: new Date("2000-01-01"),
                submittedAt: new Date("2026-11-01"),
              },
            });
            return profile;
          };
          const me = await add("RW");
          await add("RW");
          const foreign = await add("KE");
          const pending = await add("RW", "PROCESSING");
          await add("RW", "VERIFIED", true);
          const rejected = await add("RW");
          await tx.ageVerification.create({
            data: {
              userId: rejected.userId,
              documentType: "PASSPORT",
              frontKey: "private/test",
              status: "REJECTED",
              submittedAt: new Date("2026-11-02"),
              dateOfBirth: new Date("2000-01-01"),
            },
          });
          const underage = await add("RW");
          await tx.ageVerification.updateMany({
            where: { userId: underage.userId },
            data: { dateOfBirth: new Date("2010-01-01") },
          });
          const messaging = new ChatRepository(tx as unknown as PrismaService);
          const messagingInput = { service: "FINDLOVE" as const, actorId: me.userId, peerId: foreign.userId,
            contextId: null, conversationId: null, now: clock.now() };
          const verifiedFacts = await messaging.loadMessagingFacts(messagingInput);
          expect(verifiedFacts.actor.hasEligibleSubscription).toBe(true);
          expect(verifiedFacts.peer.hasEligibleSubscription).toBe(true);
          const pendingFacts = await messaging.loadMessagingFacts({ ...messagingInput, actorId: pending.userId });
          expect(pendingFacts.actor.hasEligibleSubscription).toBe(false);
          await tx.user.update({ where: { id: me.userId }, data: { findLoveProfileType: "PRIVATE" } });
          const privateFacts = await messaging.loadMessagingFacts(messagingInput);
          expect(privateFacts.actor.hasEligibleSubscription).toBe(false);
          const repository = new FindLoveRepository(
            tx as unknown as PrismaService,
            clock,
          );
          const input = {
            requesterId: me.userId,
            requesterGender: "MAN" as const,
            requesterInterestedIn: "MEN" as const,
            country: "RW",
            skip: 0,
            take: 1,
          };
          const first = await repository.discover(input);
          expect(first.total).toBe(2);
          expect(first.items).toHaveLength(1);
          const second = await repository.discover({ ...input, skip: 1 });
          expect(second.items).toHaveLength(1);
          expect(
            new Set(
              [...first.items, ...second.items].map((item) => item.country),
            ),
          ).toEqual(new Set(["RW", "KE"]));
          expect(second.total).toBe(2);
          expect(
            (await repository.discover({ ...input, country: undefined })).total,
          ).toBe(2);
          throw rollback;
        },
        { timeout: 15000 },
      );
      throw new Error("Expected rollback");
    } catch (error) {
      expect(error).toBe(rollback);
    } finally {
      await prisma.$disconnect();
    }
  });
});
