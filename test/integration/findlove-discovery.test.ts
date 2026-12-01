import { rejects } from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";
import { describe, expect, test } from "bun:test";

import { FixedClock } from "../../src/common/clock.js";
import type { PrismaService } from "../../src/infrastructure/database/prisma.service.js";
import { ChatRepository } from "../../src/modules/chat/infrastructure/chat.repository.js";
import { FindLoveService } from "../../src/modules/findlove/application/findlove.service.js";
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
            const user = await tx.user.create({
              data: { findLoveProfileType: "PUBLIC" },
            });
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
          const messagingInput = {
            service: "FINDLOVE" as const,
            actorId: me.userId,
            peerId: foreign.userId,
            contextId: null,
            conversationId: null,
            now: clock.now(),
          };
          const verifiedFacts =
            await messaging.loadMessagingFacts(messagingInput);
          expect(verifiedFacts.actor.hasEligibleSubscription).toBe(true);
          expect(verifiedFacts.peer.hasEligibleSubscription).toBe(true);
          const pendingFacts = await messaging.loadMessagingFacts({
            ...messagingInput,
            actorId: pending.userId,
          });
          expect(pendingFacts.actor.hasEligibleSubscription).toBe(false);
          await tx.user.update({
            where: { id: me.userId },
            data: { findLoveProfileType: "PRIVATE" },
          });
          const privateFacts =
            await messaging.loadMessagingFacts(messagingInput);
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
  test("real onboarding waits for submissions and synchronizes DOB after approval", async () => {
    const prisma = new PrismaClient({ datasourceUrl: database! });
    const rollback = new Error("rollback onboarding fixtures");
    const clock = new FixedClock(new Date("2026-12-01T12:00:00Z"));
    try {
      await prisma.$transaction(
        async (tx) => {
          const user = await tx.user.create({
            data: { findLoveProfileType: "PUBLIC" },
          });
          // Reuse the outer rollback transaction for repository transaction scopes.
          const scoped = new Proxy(tx, {
            get(target, key) {
              if (key === "$transaction")
                return (callback: (client: typeof tx) => unknown) =>
                  callback(tx);
              return Reflect.get(target, key) as unknown;
            },
          });
          const repo = new FindLoveRepository(
            scoped as unknown as PrismaService,
            clock,
          );
          const service = new FindLoveService(
            repo,
            clock,
            { getPublicUrl: () => null } as never,
            {} as never,
            {} as never,
          );
          expect(await service.getOnboarding(user.id)).toEqual({
            step: "verification",
          });
          await rejects(
            service.discover(user.id, { page: 1, limit: 20 }),
            /onboarding submissions/,
          );
          const verification = await tx.ageVerification.create({
            data: {
              userId: user.id,
              documentType: "PASSPORT",
              frontKey: "private/test",
              status: "MANUAL_REVIEW",
              dateOfBirth: new Date("2000-01-01"),
            },
          });
          expect(await service.getOnboarding(user.id)).toEqual({
            step: "profile",
          });
          await service.createProfile(user.id, {
            username: randomUUID().replaceAll("-", "").slice(0, 20),
            photoKeys: ["love/profile.jpg", "love/background.jpg"],
            gender: "MAN",
            interestedIn: "EVERYONE",
            dateOfBirth: new Date("1999-01-01"),
            country: "RW",
          });
          const owned = await repo.getProfile(user.id);
          expect(owned?.photos.map((photo) => photo.key)).toEqual([
            "love/profile.jpg",
            "love/background.jpg",
          ]);
          await tx.loveProfilePhoto.updateMany({
            where: { profileId: owned!.id },
            data: { moderationStatus: "approved" },
          });
          const edited = await service.replacePhotos(user.id, [
            "love/profile.jpg",
            "love/background.jpg",
            "love/extra.jpg",
          ]);
          expect(edited.photos.map((photo) => photo.role)).toEqual([
            "PROFILE",
            "BACKGROUND",
            "EXTRA",
          ]);
          expect(
            (
              await tx.loveProfilePhoto.findMany({
                where: { profileId: owned!.id },
                orderBy: { position: "asc" },
              })
            ).map((photo) => photo.moderationStatus),
          ).toEqual(["approved", "approved", "pending"]);
          expect((await repo.findProfileById(owned!.id))?.photos).toHaveLength(
            2,
          );
          await service.replacePhotos(user.id, [
            "love/new-profile.jpg",
            "love/background.jpg",
          ]);
          const visible = await repo.findProfileById(owned!.id);
          expect(visible?.photos.map((photo) => photo.position)).toEqual([1]);
          expect(await service.getOnboarding(user.id)).toEqual({
            step: "complete",
          });
          await service.discover(user.id, { page: 1, limit: 20 });
          await rejects(service.like(user.id, randomUUID()), /Verified adult/);
          await tx.user.update({
            where: { id: user.id },
            data: { findLoveProfileType: "PRIVATE" },
          });
          expect(await service.getOnboarding(user.id)).toEqual({
            step: "payment",
          });
          const payment = await tx.manualPaymentSubmission.create({
            data: {
              userId: user.id,
              reference: randomUUID().replaceAll("-", ""),
              platform: "FINDLOVE",
              planSnapshot: { accountType: "PRIVATE" },
              amountMinor: 5000n,
              currency: "RWF",
              paymentMethodSnapshot: {},
              receiptUploadId: randomUUID(),
              status: "PENDING",
            },
          });
          expect(await service.getOnboarding(user.id)).toEqual({
            step: "complete",
          });
          await service.discover(user.id, { page: 1, limit: 20 });
          await tx.manualPaymentSubmission.update({
            where: { id: payment.id },
            data: { status: "REJECTED" },
          });
          expect(await service.getOnboarding(user.id)).toEqual({
            step: "payment",
          });
          await tx.manualPaymentSubmission.update({
            where: { id: payment.id },
            data: { status: "UNDER_REVIEW" },
          });
          expect(await service.getOnboarding(user.id)).toEqual({
            step: "complete",
          });
          await repo.reviewAgeVerification({
            id: verification.id,
            status: "VERIFIED",
            reviewerId: user.id,
            dateOfBirth: new Date("2001-02-03"),
            rejectionReason: null,
            now: clock.now(),
          });
          expect((await repo.getProfile(user.id))?.dateOfBirth).toEqual(
            new Date("2001-02-03"),
          );
          await rejects(
            service.like(user.id, randomUUID()),
            /active membership/,
          );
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
