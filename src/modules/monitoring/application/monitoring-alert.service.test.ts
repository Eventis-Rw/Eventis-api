import { describe, expect, it } from "bun:test";

import type { Clock } from "../../../common/clock.js";
import { loadEnv } from "../../../config/env.js";
import type {
  MonitoringIncidentRecord,
  MonitoringSeverity,
} from "../domain/monitoring.types.js";
import type { MonitoringRepository } from "../infrastructure/monitoring.repository.js";
import type { TelegramClient } from "../infrastructure/telegram.client.js";

import { MonitoringAlertService } from "./monitoring-alert.service.js";

const baseEnv = loadEnv({
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://u:p@localhost:5432/eventis",
  REDIS_URL: "redis://localhost:6379",
  JWT_ACCESS_SECRET: "a".repeat(32),
  JWT_REFRESH_SECRET: "b".repeat(32),
  TICKET_SIGNING_PRIVATE_KEY: "priv",
  TICKET_SIGNING_PUBLIC_KEY: "pub",
  STORAGE_ENDPOINT: "http://localhost:9000",
  STORAGE_BUCKET: "eventis-dev",
  STORAGE_ACCESS_KEY_ID: "key",
  STORAGE_SECRET_ACCESS_KEY: "secret",
  MONITORING_ALERT_COOLDOWN_MINUTES: "15",
});

function createFakeClock(
  initialIso: string,
): Clock & { advanceMs(ms: number): void } {
  let current = new Date(initialIso).getTime();
  return {
    now: () => new Date(current),
    nowMs: () => current,
    nowUnix: () => Math.floor(current / 1000),
    advanceMs(ms: number) {
      current += ms;
    },
  };
}

describe("MonitoringAlertService", () => {
  it("deduplicates repeated alerts inside cooldown and sends RESOLVED on recovery", async () => {
    const clock = createFakeClock("2026-12-31T08:00:00.000Z");
    const incidents = new Map<string, MonitoringIncidentRecord>();
    const sentMessages: string[] = [];

    const repo = {
      findOpenIncidentByFingerprint: async (fp: string) =>
        incidents.get(fp) ?? null,
      createIncident: async (input: {
        fingerprint: string;
        service: string;
        endpoint?: string | null;
        severity: MonitoringSeverity;
        title: string;
        description: string;
        now: Date;
        notified: boolean;
        metadata?: Record<string, unknown>;
      }) => {
        const rec: MonitoringIncidentRecord = {
          id: `inc-${incidents.size + 1}`,
          fingerprint: input.fingerprint,
          service: input.service,
          endpoint: input.endpoint ?? null,
          severity: input.severity,
          status: "OPEN",
          title: input.title,
          description: input.description,
          occurrences: 1,
          firstSeenAt: input.now,
          lastSeenAt: input.now,
          lastNotifiedAt: input.notified ? input.now : null,
          resolvedAt: null,
          metadata: input.metadata ?? null,
        };
        incidents.set(input.fingerprint, rec);
        return rec;
      },
      touchOpenIncident: async (input: {
        id: string;
        severity: MonitoringSeverity;
        description: string;
        now: Date;
        notified: boolean;
        metadata?: Record<string, unknown>;
      }) => {
        const existing = [...incidents.values()].find((i) => i.id === input.id);
        if (!existing) throw new Error("Incident not found");
        const updated: MonitoringIncidentRecord = {
          ...existing,
          severity: input.severity,
          description: input.description,
          occurrences: existing.occurrences + 1,
          lastSeenAt: input.now,
          lastNotifiedAt: input.notified ? input.now : existing.lastNotifiedAt,
          metadata: input.metadata ?? existing.metadata,
        };
        incidents.set(existing.fingerprint, updated);
        return updated;
      },
      resolveIncident: async (id: string, resolvedAt: Date) => {
        const existing = [...incidents.values()].find((i) => i.id === id);
        if (!existing) throw new Error("Incident not found");
        incidents.delete(existing.fingerprint);
        return { ...existing, status: "RESOLVED" as const, resolvedAt };
      },
      insertEventLog: async () => undefined,
    } as unknown as MonitoringRepository;

    const telegram = {
      sendMessage: async (text: string) => {
        sentMessages.push(text);
        return true;
      },
    } as unknown as TelegramClient;

    const service = new MonitoringAlertService(baseEnv, repo, telegram, clock);

    const first = await service.reportIssue({
      fingerprint: "payment:failure",
      category: "PAYMENT",
      severity: "ERROR",
      service: "Eventis API",
      endpoint: "POST /api/v1/payments",
      statusCode: 502,
      title: "Payment Failure",
      description: "Paypack timeout",
    });
    expect(first.notified).toBe(true);
    expect(sentMessages.length).toBe(1);

    clock.advanceMs(2 * 60_000);
    const second = await service.reportIssue({
      fingerprint: "payment:failure",
      category: "PAYMENT",
      severity: "ERROR",
      service: "Eventis API",
      endpoint: "POST /api/v1/payments",
      statusCode: 502,
      title: "Payment Failure",
      description: "Paypack timeout",
    });
    expect(second.notified).toBe(false);
    expect(sentMessages.length).toBe(1);

    clock.advanceMs(3 * 60_000);
    const resolved = await service.resolveIssue("payment:failure");
    expect(resolved).toBe(true);
    expect(sentMessages.length).toBe(2);
    expect(sentMessages[1]).toContain("RESOLVED");
  });

  it("falls back to in-memory deduplication when the database itself is unreachable", async () => {
    const clock = createFakeClock("2026-12-31T08:00:00.000Z");
    const sentMessages: string[] = [];

    const brokenRepo = {
      findOpenIncidentByFingerprint: async () => {
        throw new Error("Connection refused");
      },
      createIncident: async () => {
        throw new Error("Connection refused");
      },
      touchOpenIncident: async () => {
        throw new Error("Connection refused");
      },
      resolveIncident: async () => {
        throw new Error("Connection refused");
      },
      insertEventLog: async () => {
        throw new Error("Connection refused");
      },
    } as unknown as MonitoringRepository;

    const telegram = {
      sendMessage: async (text: string) => {
        sentMessages.push(text);
        return true;
      },
    } as unknown as TelegramClient;

    const service = new MonitoringAlertService(
      baseEnv,
      brokenRepo,
      telegram,
      clock,
    );

    const first = await service.reportIssue({
      fingerprint: "dep:database:down",
      category: "DATABASE",
      severity: "CRITICAL",
      service: "PostgreSQL",
      title: "PostgreSQL Unreachable",
      description: "ECONNREFUSED",
    });
    expect(first.notified).toBe(true);
    expect(sentMessages.length).toBe(1);

    clock.advanceMs(60_000);
    const second = await service.reportIssue({
      fingerprint: "dep:database:down",
      category: "DATABASE",
      severity: "CRITICAL",
      service: "PostgreSQL",
      title: "PostgreSQL Unreachable",
      description: "ECONNREFUSED",
    });
    expect(second.notified).toBe(false);
    expect(sentMessages.length).toBe(1);
  });
});
