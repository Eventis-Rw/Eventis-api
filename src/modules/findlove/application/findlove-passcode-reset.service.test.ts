import { rejects } from "node:assert/strict";

import { describe, expect, test } from "bun:test";

import { FixedClock } from "../../../common/clock.js";
import type { Env } from "../../../config/env.js";
import type { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import type { EmailService } from "../../../infrastructure/email/email.service.js";

import { FindLovePasscodeResetService } from "./findlove-passcode-reset.service.js";

function setup(email: string | null = "hope@example.com") {
  const clock = new FixedClock(new Date("2026-12-25T12:00:00Z"));
  const records: Array<{
    id: string;
    email: string;
    purpose: string;
    codeHash: string;
    attempts: number;
    expiresAt: Date;
    consumedAt: Date | null;
    createdAt: Date;
  }> = [];
  const sentEmails: Array<{ to: string; subject: string; text: string }> = [];

  const prisma = {
    user: {
      findUnique: () =>
        Promise.resolve({
          email,
          status: "ACTIVE",
          deletedAt: null,
        }),
    },
    emailSignInCode: {
      findFirst: ({ where }: { where: Record<string, unknown> }) => {
        const matches = records
          .filter(
            (r) =>
              r.email === where.email &&
              r.purpose === where.purpose &&
              (where.consumedAt === null ? r.consumedAt === null : true),
          )
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return Promise.resolve(matches[0] ?? null);
      },
      count: () => Promise.resolve(records.length),
      updateMany: ({ data }: { data: { consumedAt: Date } }) => {
        for (const r of records) {
          if (r.consumedAt === null) r.consumedAt = data.consumedAt;
        }
        return Promise.resolve({ count: records.length });
      },
      create: ({
        data,
      }: {
        data: {
          email: string;
          purpose: string;
          codeHash: string;
          expiresAt: Date;
        };
      }) => {
        const created = {
          id: `code-${records.length + 1}`,
          ...data,
          attempts: 0,
          consumedAt: null,
          createdAt: clock.now(),
        };
        records.push(created);
        return Promise.resolve(created);
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: { attempts?: number; consumedAt?: Date };
      }) => {
        const target = records.find((r) => r.id === where.id)!;
        if (data.attempts !== undefined) target.attempts = data.attempts;
        if (data.consumedAt !== undefined) target.consumedAt = data.consumedAt;
        return Promise.resolve(target);
      },
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(prisma),
  };

  const emails = {
    sendWithRetry: (msg: { to: string; subject: string; text: string }) => {
      sentEmails.push(msg);
      return Promise.resolve();
    },
  };

  const env = {
    JWT_REFRESH_SECRET: "test-refresh-secret-value",
    BREVO_SENDER_EMAIL: "noreply@eventis.rw",
    BREVO_SENDER_NAME: "Eventis",
  } as unknown as Env;

  const service = new FindLovePasscodeResetService(
    prisma as unknown as PrismaService,
    emails as unknown as EmailService,
    clock,
    env,
  );

  return { service, clock, records, sentEmails };
}

describe("FindLovePasscodeResetService", () => {
  test("sends a 6-digit email code and verifies it once", async () => {
    const { service, sentEmails, records } = setup("pacific@eventis.rw");
    const res = await service.requestReset("user-1");

    expect(res.destination).toBe("pa•••••@eventis.rw");
    expect(res.resendAfterSeconds).toBe(60);
    expect(sentEmails).toHaveLength(1);

    const codeMatch = sentEmails[0]!.text.match(/\b(\d{6})\b/);
    expect(codeMatch).toBeTruthy();
    const code = codeMatch![1]!;

    await rejects(service.verifyReset("user-1", "000000"), /isn't right/);
    expect(records[0]!.attempts).toBe(1);

    expect(await service.verifyReset("user-1", code)).toEqual({
      verified: true,
    });
    expect(records[0]!.consumedAt).not.toBeNull();

    // Replay is rejected after consumption
    await rejects(service.verifyReset("user-1", code), /expired/);
  });

  test("enforces resend cooldown and requires an email on file", async () => {
    const { service } = setup("pacific@eventis.rw");
    await service.requestReset("user-1");
    await rejects(service.requestReset("user-1"), /Too many attempts/i);

    const noEmail = setup(null);
    await rejects(noEmail.service.requestReset("user-2"), /email address/i);
  });
});
