import { describe, expect, it } from "bun:test";

import {
  REGISTERED_ENDPOINTS,
  classifyEndpoint,
  getSyntheticProbeEndpoints,
  normalizeEndpointPath,
} from "./endpoint-registry.js";
import {
  emptyStatusBreakdown,
  evaluateOverallHealth,
  formatDailyReportMessage,
  formatDuration,
  formatRealtimeAlertMessage,
  formatResolvedAlertMessage,
  localDateKey,
  shouldSendAlertNotification,
} from "./monitoring.rules.js";
import type {
  DailyReportMetrics,
  DependencyCheckResult,
  MonitoringIncidentRecord,
  SystemResourceMetrics,
} from "./monitoring.types.js";

const healthyDb: DependencyCheckResult & { readonly activeConnections?: number } = {
  name: "PostgreSQL",
  category: "database",
  status: "up",
  latencyMs: 12,
  activeConnections: 6,
  checkedAt: "2026-12-31T05:00:00.000Z",
};

const healthyRedis: DependencyCheckResult = {
  name: "Redis",
  category: "redis",
  status: "up",
  latencyMs: 4,
  checkedAt: "2026-12-31T05:00:00.000Z",
};

const healthyResources: SystemResourceMetrics = {
  cpuPercent: 22.5,
  cpuCores: 4,
  loadAvg1m: 0.4,
  loadAvg5m: 0.35,
  loadAvg15m: 0.3,
  memoryUsedMb: 1024,
  memoryTotalMb: 4096,
  memoryPercent: 25,
  heapUsedMb: 78,
  heapTotalMb: 120,
  rssMb: 140,
  diskUsedGb: 20,
  diskTotalGb: 100,
  diskPercent: 20,
  processUptimeSeconds: 93_600,
  hostUptimeSeconds: 400_000,
};

describe("endpoint-registry", () => {
  it("registers critical platform endpoints across auth, payments, ticketing and users", () => {
    expect(REGISTERED_ENDPOINTS.length).toBeGreaterThanOrEqual(25);
    expect(getSyntheticProbeEndpoints().length).toBeGreaterThan(0);
    expect(
      REGISTERED_ENDPOINTS.some((ep) => ep.path === "/api/v1/auth/login"),
    ).toBe(true);
    expect(
      REGISTERED_ENDPOINTS.some((ep) => ep.path === "/api/v1/payments"),
    ).toBe(true);
  });

  it("normalizes UUIDs, numeric IDs, and query strings cleanly", () => {
    expect(
      normalizeEndpointPath(
        "/api/v1/events/550e8400-e29b-41d4-a716-446655440000/venue-layout?include=seats",
      ),
    ).toBe("/api/v1/events/:id/venue-layout");

    expect(normalizeEndpointPath("/api/v1/tickets/12345/verify/")).toBe(
      "/api/v1/tickets/:id/verify",
    );
  });

  it("classifies registered and fallback endpoints by domain", () => {
    const login = classifyEndpoint("POST", "/api/v1/auth/login");
    expect(login.category).toBe("auth");
    expect(login.critical).toBe(true);

    const dynamicPayment = classifyEndpoint("POST", "/api/v1/payments/custom");
    expect(dynamicPayment.category).toBe("payments");
    expect(dynamicPayment.critical).toBe(true);

    const unknown = classifyEndpoint("GET", "/api/v1/misc/ping");
    expect(unknown.category).toBe("other");
    expect(unknown.critical).toBe(false);
  });
});

describe("monitoring.rules", () => {
  it("deduplicates alerts inside cooldown and escalates immediately on higher severity", () => {
    const now = new Date("2026-12-31T08:00:00.000Z");

    expect(
      shouldSendAlertNotification({
        existingIncident: null,
        incomingSeverity: "ERROR",
        now,
        cooldownMinutes: 15,
      }),
    ).toEqual({ send: true, escalated: false });

    const recentIncident: MonitoringIncidentRecord = {
      id: "inc-1",
      fingerprint: "api:5xx:POST /api/v1/payments",
      severity: "WARNING",
      status: "OPEN",
      service: "Eventis API",
      endpoint: "POST /api/v1/payments",
      title: "Payment gateway error",
      description: "Bad gateway",
      occurrences: 2,
      firstSeenAt: new Date("2026-12-31T07:50:00.000Z"),
      lastSeenAt: new Date("2026-12-31T07:55:00.000Z"),
      lastNotifiedAt: new Date("2026-12-31T07:55:00.000Z"),
      resolvedAt: null,
      metadata: null,
    };

    expect(
      shouldSendAlertNotification({
        existingIncident: recentIncident,
        incomingSeverity: "WARNING",
        now,
        cooldownMinutes: 15,
      }),
    ).toEqual({ send: false, escalated: false });

    expect(
      shouldSendAlertNotification({
        existingIncident: recentIncident,
        incomingSeverity: "CRITICAL",
        now,
        cooldownMinutes: 15,
      }),
    ).toEqual({ send: true, escalated: true });

    expect(
      shouldSendAlertNotification({
        existingIncident: recentIncident,
        incomingSeverity: "WARNING",
        now: new Date("2026-12-31T08:15:00.000Z"),
        cooldownMinutes: 15,
      }),
    ).toEqual({ send: true, escalated: false });
  });

  it("evaluates HEALTHY, WARNING, and CRITICAL states accurately", () => {
    const ok = evaluateOverallHealth({
      db: healthyDb,
      redis: healthyRedis,
      resources: healthyResources,
      errorRatePercent: 0.2,
      errorRateWarningPct: 2,
      errorRateCriticalPct: 5,
      openIncidents: [],
    });
    expect(ok.status).toBe("HEALTHY");
    expect(ok.reasons).toEqual([]);

    const warn = evaluateOverallHealth({
      db: healthyDb,
      redis: healthyRedis,
      resources: { ...healthyResources, memoryPercent: 89 },
      errorRatePercent: 0.5,
      errorRateWarningPct: 2,
      errorRateCriticalPct: 5,
      openIncidents: [],
    });
    expect(warn.status).toBe("WARNING");
    expect(warn.reasons.some((r) => r.includes("RAM high"))).toBe(true);

    const crit = evaluateOverallHealth({
      db: { ...healthyDb, status: "down", detail: "ECONNREFUSED" },
      redis: healthyRedis,
      resources: healthyResources,
      errorRatePercent: 0,
      errorRateWarningPct: 2,
      errorRateCriticalPct: 5,
      openIncidents: [],
    });
    expect(crit.status).toBe("CRITICAL");
    expect(crit.reasons.some((r) => r.includes("PostgreSQL"))).toBe(true);
  });

  it("formats real-time alerts, resolved notices, and zero-error daily reports", () => {
    const alertMsg = formatRealtimeAlertMessage({
      severity: "CRITICAL",
      service: "Eventis API",
      endpoint: "POST /api/v1/payments",
      title: "Payment Endpoint Failing",
      description: "Gateway timeout <upstream>",
      timestamp: new Date("2026-12-31T07:00:00.000Z"),
      occurrences: 3,
      timeZone: "Africa/Kigali",
    });
    expect(alertMsg).toContain("CRITICAL");
    expect(alertMsg).toContain("POST /api/v1/payments");
    expect(alertMsg).toContain("&lt;upstream&gt;");

    const resolvedIncident: MonitoringIncidentRecord = {
      id: "inc-db",
      fingerprint: "dep:database:down",
      service: "PostgreSQL",
      endpoint: null,
      severity: "CRITICAL",
      status: "RESOLVED",
      title: "Database Connection Failure",
      description: "ECONNREFUSED",
      occurrences: 4,
      firstSeenAt: new Date("2026-12-31T07:05:00.000Z"),
      lastSeenAt: new Date("2026-12-31T07:09:00.000Z"),
      lastNotifiedAt: new Date("2026-12-31T07:05:00.000Z"),
      resolvedAt: new Date("2026-12-31T07:10:00.000Z"),
      metadata: null,
    };

    const resolvedMsg = formatResolvedAlertMessage({
      incident: resolvedIncident,
      resolvedAt: new Date("2026-12-31T07:10:00.000Z"),
      resolutionNote: "Database connection restored",
      timeZone: "Africa/Kigali",
    });
    expect(resolvedMsg).toContain("RESOLVED");
    expect(resolvedMsg).toContain("5m");

    const reportMetrics: DailyReportMetrics = {
      reportDate: "2026-12-31",
      generatedAt: "2026-12-31T05:00:00.000Z",
      windowHours: 24,
      overallStatus: "HEALTHY",
      statusReasons: [],
      totalRequests: 0,
      successfulRequests: 0,
      failedRequests: 0,
      errorRatePercent: 0,
      avgLatencyMs: 0,
      statusBreakdown: emptyStatusBreakdown(),
      problematicEndpoints: [],
      consistentlyFailingEndpoints: [],
      errorsRecorded24h: 0,
      criticalErrors24h: 0,
      recentErrors: [],
      resources: healthyResources,
      database: healthyDb,
      redis: healthyRedis,
      frontends: [],
      thirdPartyServices: [healthyDb],
      workerJobs: [],
      payments: {
        intentsTotal: 0,
        intentsSucceeded: 0,
        intentsFailed: 0,
        intentsPending: 0,
        ticketOrdersConfirmed: 0,
        ticketOrdersFailed: 0,
        liveCoinPurchasesSucceeded: 0,
        liveCoinPurchasesFailed: 0,
        manualSubmissionsPending: 0,
        totalVolumeMinor: "0",
        currency: "RWF",
      },
      activity: {
        newUsers: 0,
        totalUsers: 120,
        newEvents: 0,
        newTicketOrders: 0,
        newOrganiserApplications: 0,
        failedAuthEvents: 0,
        securityEvents: 0,
      },
      openIncidents: [],
    };

    const reportText = formatDailyReportMessage(reportMetrics, "Africa/Kigali");
    expect(reportText).toContain("HEALTHY");
    expect(reportText).toContain("2026-12-31");
  });

  it("formats durations and local date keys in Africa/Kigali", () => {
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(3665)).toBe("1h 1m");
    expect(formatDuration(90_000)).toBe("1d 1h 0m");

    const kigali = localDateKey(
      new Date("2026-12-31T05:05:00.000Z"),
      "Africa/Kigali",
    );
    expect(kigali).toEqual({
      dateKey: "2026-12-31",
      hour: 7,
      minute: 5,
    });
  });
});
