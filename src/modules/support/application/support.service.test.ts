import { describe, expect, it, mock } from "bun:test";

import { AppError } from "../../../common/errors/app-error.js";
import type { StorageService } from "../../../infrastructure/storage/storage.service.js";
import type { SupportRepository } from "../infrastructure/support.repository.js";
import { SupportService } from "./support.service.js";

function makeRow(overrides: Partial<Record<string, unknown>> = {}) {
  const now = new Date("2026-12-29T12:00:00.000Z");
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Alice Uwimana",
    email: "alice@example.com",
    message: "We would love to partner on our upcoming Kigali concert.",
    status: "OPEN" as const,
    adminNote: null,
    ipAddress: "192.0.2.10",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeService() {
  const repo = {
    createContactMessage: mock(async (input: Record<string, unknown>) =>
      makeRow(input),
    ),
    listContactMessages: mock(async () => ({
      items: [makeRow()],
      total: 1,
      openCount: 1,
    })),
    updateContactMessage: mock(
      async (id: string, data: Record<string, unknown>) =>
        id === "missing" ? null : makeRow({ id, ...data }),
    ),
  };
  const service = new SupportService(
    repo as unknown as SupportRepository,
    {} as unknown as StorageService,
  );
  return { service, repo };
}

describe("SupportService contact messages", () => {
  it("normalizes and persists valid contact submissions", async () => {
    const { service, repo } = makeService();
    const res = await service.createContactMessage({
      name: "  Alice Uwimana  ",
      email: "  Alice@Example.COM ",
      message: "  Hello Eventis team!  ",
      ipAddress: "198.51.100.7",
    });

    expect(res.ok).toBe(true);
    expect(repo.createContactMessage).toHaveBeenCalledTimes(1);
    expect(repo.createContactMessage).toHaveBeenCalledWith({
      name: "Alice Uwimana",
      email: "alice@example.com",
      message: "Hello Eventis team!",
      ipAddress: "198.51.100.7",
    });
  });

  it("silently drops honeypot bot submissions without touching the DB", async () => {
    const { service, repo } = makeService();
    const res = await service.createContactMessage({
      name: "Bot",
      email: "bot@spam.test",
      message: "Buy cheap links",
      website: "https://spam.example",
      ipAddress: "203.0.113.5",
    });

    expect(res).toEqual({ ok: true, id: null });
    expect(repo.createContactMessage).not.toHaveBeenCalled();
  });

  it("rate-limits repeated submissions from the same IP", async () => {
    const { service } = makeService();
    for (let i = 0; i < 5; i++) {
      await service.createContactMessage({
        name: "Guest",
        email: "guest@example.com",
        message: "Testing message",
        ipAddress: "203.0.113.42",
      });
    }

    await expect(
      service.createContactMessage({
        name: "Guest",
        email: "guest@example.com",
        message: "One too many",
        ipAddress: "203.0.113.42",
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it("lists contact messages with pagination and openCount", async () => {
    const { service } = makeService();
    const res = await service.listContactMessages({
      page: 1,
      limit: 20,
      status: "OPEN",
      q: "Alice",
    });
    expect(res.total).toBe(1);
    expect(res.openCount).toBe(1);
    expect(res.items[0]?.email).toBe("alice@example.com");
  });

  it("updates contact message status and trims adminNote", async () => {
    const { service, repo } = makeService();
    const res = await service.updateContactMessage(
      "11111111-1111-4111-8111-111111111111",
      { status: "RESOLVED", adminNote: "  Replied via info@eventis.today  " },
    );
    expect(res.status).toBe("RESOLVED");
    expect(repo.updateContactMessage).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      { status: "RESOLVED", adminNote: "Replied via info@eventis.today" },
    );
  });
});
