import { describe, expect, it } from "bun:test";

import type { Clock } from "../../../common/clock.js";
import { loadEnv } from "../../../config/env.js";
import { emptyStatusBreakdown } from "../domain/monitoring.rules.js";
import type { DependencyProbeClient } from "../infrastructure/dependency-probe.client.js";
import type { MonitoringRepository } from "../infrastructure/monitoring.repository.js";
import type { SystemMetricsCollector } from "../infrastructure/system-metrics.collector.js";
import type { TelegramClient } from "../infrastructure/telegram.client.js";

import type { MonitoringHealthService } from "./monitoring-health.service.js";
import type { MonitoringReportService } from "./monitoring-report.service.js";
import { TelegramBotService } from "./telegram-bot.service.js";

const env = loadEnv({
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
});

const sampleResources = {
  cpuPercent: 18,
  cpuCores: 4,
  loadAvg1m: 0.2,
  loadAvg5m: 0.2,
  loadAvg15m: 0.15,
  memoryUsedMb: 512,
  memoryTotalMb: 4096,
  memoryPercent: 12.5,
  heapUsedMb: 60,
  heapTotalMb: 90,
  rssMb: 120,
  diskUsedGb: 10,
  diskTotalGb: 100,
  diskPercent: 10,
  processUptimeSeconds: 7200,
  hostUptimeSeconds: 86400,
};

function buildBotHarness() {
  const replies: Array<{ text: string; chatId?: string }> = [];

  const telegram = {
    hasBotToken: () => true,
    isAuthorizedChat: (chatId: string | number) => String(chatId) === "12345",
    sendMessage: async (text: string, chatId?: string) => {
      replies.push({ text, ...(chatId ? { chatId } : {}) });
      return true;
    },
    registerCommands: async () => true,
    getUpdates: async () => [],
  } as unknown as TelegramClient;

  const health = {
    runHealthSweep: async () => ({
      overallStatus: "HEALTHY",
      reasons: [],
      database: {
        name: "PostgreSQL",
        category: "database",
        status: "up",
        latencyMs: 9,
        activeConnections: 5,
        checkedAt: "2026-12-31T08:00:00.000Z",
      },
      redis: {
        name: "Redis",
        category: "redis",
        status: "up",
        latencyMs: 3,
        checkedAt: "2026-12-31T08:00:00.000Z",
      },
      resources: sampleResources,
      frontends: [],
      thirdPartyServices: [],
      workerJobs: [],
      openIncidents: [],
      errorRatePercent: 0,
      avgLatencyMs: 35,
      checkedAt: "2026-12-31T08:00:00.000Z",
    }),
  } as unknown as MonitoringHealthService;

  const reports = {
    generateDailyReport: async () => ({
      report: null,
      metrics: null,
      sent: true,
    }),
  } as unknown as MonitoringReportService;

  const repo = {
    summarizeEndpointTraffic: async () => ({
      totalRequests: 120,
      successfulRequests: 118,
      failedRequests: 2,
      errorRatePercent: 0,
      avgLatencyMs: 42,
      statusBreakdown: { ...emptyStatusBreakdown(), "200": 100, "201": 18, "400": 1, "401": 1 },
      endpoints: [],
      problematicEndpoints: [],
      consistentlyFailingEndpoints: [],
    }),
    listIncidents: async () => [],
    listRecentEventLogs: async () => [],
    getPaymentActivitySince: async () => ({
      intentsTotal: 10,
      intentsSucceeded: 9,
      intentsFailed: 1,
      intentsPending: 0,
      ticketOrdersConfirmed: 6,
      ticketOrdersFailed: 1,
      liveCoinPurchasesSucceeded: 3,
      liveCoinPurchasesFailed: 0,
      manualSubmissionsPending: 0,
      totalVolumeMinor: "50000",
      currency: "RWF",
    }),
    getAvailabilitySince: async () => ({
      totalSnapshots: 100,
      healthySnapshots: 99,
      warningSnapshots: 1,
      criticalSnapshots: 0,
      availabilityPercent: 99,
    }),
  } as unknown as MonitoringRepository;

  const metrics = {
    collect: async () => sampleResources,
  } as unknown as SystemMetricsCollector;

  const probes = {
    checkDatabase: async () => ({
      name: "PostgreSQL",
      category: "database",
      status: "up",
      latencyMs: 8,
      activeConnections: 4,
      checkedAt: "2026-12-31T08:00:00.000Z",
    }),
    checkRedis: async () => ({
      name: "Redis",
      category: "redis",
      status: "up",
      latencyMs: 2,
      checkedAt: "2026-12-31T08:00:00.000Z",
    }),
    checkPaymentGateways: async () => [
      {
        name: "Paypack Gateway",
        category: "payment",
        status: "up",
        latencyMs: 110,
        checkedAt: "2026-12-31T08:00:00.000Z",
      },
    ],
  } as unknown as DependencyProbeClient;

  const nowMs = new Date("2026-12-31T08:00:00.000Z").getTime();
  const clock: Clock = {
    now: () => new Date(nowMs),
    nowMs: () => nowMs,
    nowUnix: () => Math.floor(nowMs / 1000),
  };

  const bot = new TelegramBotService(
    env,
    telegram,
    health,
    reports,
    repo,
    metrics,
    probes,
    clock,
  );

  return { bot, replies };
}

describe("TelegramBotService", () => {
  it("rejects commands from unauthorized Telegram chats", async () => {
    const { bot, replies } = buildBotHarness();
    const result = await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        chat: { id: 99999 },
        text: "/status",
      },
    });
    expect(result.handled).toBe(false);
    expect(replies.length).toBe(0);
  });

  it("handles all 9 monitoring bot commands for authorized chats without errors", async () => {
    const commands = [
      "/status",
      "/apis",
      "/errors",
      "/server",
      "/database",
      "/payments",
      "/uptime",
      "/report",
      "/help",
    ];

    for (const cmd of commands) {
      const { bot, replies } = buildBotHarness();
      const result = await bot.handleUpdate({
        update_id: 10,
        message: {
          message_id: 10,
          chat: { id: 12345 },
          text: `${cmd}@EventisMonitorBot`,
        },
      });
      expect(result.handled, cmd).toBe(true);
      if (cmd !== "/report") {
        expect(replies.length, cmd).toBe(1);
        expect(replies[0]?.text, cmd).not.toContain("Could not execute");
        expect(replies[0]?.text, cmd).not.toContain("Unable to complete");
        expect(replies[0]?.text.length, cmd).toBeGreaterThan(20);
      }
    }
  });
});
