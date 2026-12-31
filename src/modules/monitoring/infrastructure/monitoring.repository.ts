import { Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import { emptyStatusBreakdown } from "../domain/monitoring.rules.js";
import type {
  DailyReportMetrics,
  DailyReportRecord,
  DependencyCheckResult,
  EndpointCheckRecord,
  EndpointStatsSummary,
  MonitoringEventCategory,
  MonitoringEventLogRecord,
  MonitoringHealthStatus,
  MonitoringIncidentRecord,
  MonitoringIncidentStatus,
  MonitoringReportTrigger,
  MonitoringSeverity,
  PaymentActivitySummary,
  PlatformActivitySummary,
  StatusCodeBreakdown,
  SystemResourceMetrics,
} from "../domain/monitoring.types.js";

const STATUS_BUCKET_KEYS = new Set([
  "200",
  "201",
  "400",
  "401",
  "403",
  "404",
  "422",
  "429",
  "500",
  "502",
  "503",
]);

@Injectable()
export class MonitoringRepository {
  private readonly logger = new Logger(MonitoringRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  async insertEndpointChecks(records: readonly EndpointCheckRecord[]): Promise<void> {
    if (records.length === 0) return;
    await this.prisma.monitoringEndpointCheck.createMany({
      data: records.map((r) => ({
        endpointKey: r.endpointKey.slice(0, 180),
        method: r.method.slice(0, 12),
        path: r.path.slice(0, 160),
        category: r.category.slice(0, 40),
        source: r.source,
        statusCode: r.statusCode,
        latencyMs: Math.max(0, Math.round(r.latencyMs)),
        ok: r.ok,
        errorMessage: r.errorMessage ? r.errorMessage.slice(0, 500) : null,
        requestId: r.requestId ? r.requestId.slice(0, 80) : null,
        checkedAt: r.checkedAt,
      })),
    });
  }

  async findOpenIncidentByFingerprint(
    fingerprint: string,
  ): Promise<MonitoringIncidentRecord | null> {
    const row = await this.prisma.monitoringIncident.findFirst({
      where: { fingerprint, status: "OPEN" },
      orderBy: { lastSeenAt: "desc" },
    });
    return row ? mapIncident(row) : null;
  }

  async createIncident(input: {
    readonly fingerprint: string;
    readonly service: string;
    readonly endpoint?: string | null;
    readonly severity: MonitoringSeverity;
    readonly title: string;
    readonly description: string;
    readonly now: Date;
    readonly notified: boolean;
    readonly metadata?: Record<string, unknown>;
  }): Promise<MonitoringIncidentRecord> {
    const row = await this.prisma.monitoringIncident.create({
      data: {
        fingerprint: input.fingerprint.slice(0, 200),
        service: input.service.slice(0, 80),
        endpoint: input.endpoint ? input.endpoint.slice(0, 180) : null,
        severity: input.severity,
        status: "OPEN",
        title: input.title.slice(0, 200),
        description: input.description,
        occurrences: 1,
        firstSeenAt: input.now,
        lastSeenAt: input.now,
        lastNotifiedAt: input.notified ? input.now : null,
        ...(input.metadata
          ? { metadata: input.metadata as Prisma.InputJsonValue }
          : {}),
      },
    });
    return mapIncident(row);
  }

  async touchOpenIncident(input: {
    readonly id: string;
    readonly severity: MonitoringSeverity;
    readonly description: string;
    readonly now: Date;
    readonly notified: boolean;
    readonly metadata?: Record<string, unknown>;
  }): Promise<MonitoringIncidentRecord> {
    const row = await this.prisma.monitoringIncident.update({
      where: { id: input.id },
      data: {
        severity: input.severity,
        description: input.description,
        occurrences: { increment: 1 },
        lastSeenAt: input.now,
        ...(input.notified ? { lastNotifiedAt: input.now } : {}),
        ...(input.metadata
          ? { metadata: input.metadata as Prisma.InputJsonValue }
          : {}),
      },
    });
    return mapIncident(row);
  }

  async resolveIncident(
    id: string,
    resolvedAt: Date,
  ): Promise<MonitoringIncidentRecord> {
    const row = await this.prisma.monitoringIncident.update({
      where: { id },
      data: {
        status: "RESOLVED",
        resolvedAt,
      },
    });
    return mapIncident(row);
  }

  async listIncidents(params?: {
    readonly status?: MonitoringIncidentStatus;
    readonly severity?: MonitoringSeverity;
    readonly limit?: number;
  }): Promise<MonitoringIncidentRecord[]> {
    const rows = await this.prisma.monitoringIncident.findMany({
      where: {
        ...(params?.status ? { status: params.status } : {}),
        ...(params?.severity ? { severity: params.severity } : {}),
      },
      orderBy: { lastSeenAt: "desc" },
      take: params?.limit ?? 50,
    });
    return rows.map(mapIncident);
  }

  async insertEventLog(input: {
    readonly category: MonitoringEventCategory;
    readonly severity: MonitoringSeverity;
    readonly service: string;
    readonly endpoint?: string | null;
    readonly statusCode?: number | null;
    readonly message: string;
    readonly metadata?: Record<string, unknown>;
    readonly notified: boolean;
    readonly createdAt: Date;
  }): Promise<MonitoringEventLogRecord> {
    const row = await this.prisma.monitoringEventLog.create({
      data: {
        category: input.category,
        severity: input.severity,
        service: input.service.slice(0, 80),
        endpoint: input.endpoint ? input.endpoint.slice(0, 180) : null,
        statusCode: input.statusCode ?? null,
        message: input.message,
        ...(input.metadata
          ? { metadata: input.metadata as Prisma.InputJsonValue }
          : {}),
        notified: input.notified,
        createdAt: input.createdAt,
      },
    });
    return mapEventLog(row);
  }

  async listRecentEventLogs(params?: {
    readonly since?: Date;
    readonly severities?: readonly MonitoringSeverity[];
    readonly category?: MonitoringEventCategory;
    readonly limit?: number;
  }): Promise<MonitoringEventLogRecord[]> {
    const rows = await this.prisma.monitoringEventLog.findMany({
      where: {
        ...(params?.since ? { createdAt: { gte: params.since } } : {}),
        ...(params?.severities?.length
          ? { severity: { in: [...params.severities] } }
          : {}),
        ...(params?.category ? { category: params.category } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: params?.limit ?? 30,
    });
    return rows.map(mapEventLog);
  }

  async insertHealthSnapshot(input: {
    readonly overallStatus: MonitoringHealthStatus;
    readonly resources: SystemResourceMetrics;
    readonly db: DependencyCheckResult;
    readonly redis: DependencyCheckResult;
    readonly errorRatePercent: number;
    readonly checks: Record<string, unknown>;
    readonly recordedAt: Date;
  }): Promise<void> {
    await this.prisma.monitoringHealthSnapshot.create({
      data: {
        overallStatus: input.overallStatus,
        cpuPercent: input.resources.cpuPercent,
        memoryUsedMb: input.resources.memoryUsedMb,
        memoryTotalMb: input.resources.memoryTotalMb,
        memoryPercent: input.resources.memoryPercent,
        diskUsedGb: input.resources.diskUsedGb,
        diskTotalGb: input.resources.diskTotalGb,
        diskPercent: input.resources.diskPercent,
        dbOk: input.db.status !== "down",
        dbLatencyMs: input.db.latencyMs,
        redisOk: input.redis.status !== "down",
        redisLatencyMs: input.redis.latencyMs,
        errorRatePercent: input.errorRatePercent,
        uptimeSeconds: input.resources.processUptimeSeconds,
        checks: input.checks as Prisma.InputJsonValue,
        recordedAt: input.recordedAt,
      },
    });
  }

  async getAvailabilitySince(since: Date): Promise<{
    readonly totalSnapshots: number;
    readonly healthySnapshots: number;
    readonly availabilityPercent: number;
  }> {
    const [total, healthy] = await Promise.all([
      this.prisma.monitoringHealthSnapshot.count({
        where: { recordedAt: { gte: since } },
      }),
      this.prisma.monitoringHealthSnapshot.count({
        where: {
          recordedAt: { gte: since },
          dbOk: true,
          overallStatus: { not: "CRITICAL" },
        },
      }),
    ]);
    const availabilityPercent =
      total > 0 ? Number(((healthy / total) * 100).toFixed(2)) : 100;
    return { totalSnapshots: total, healthySnapshots: healthy, availabilityPercent };
  }

  async summarizeEndpointTraffic(since: Date): Promise<{
    readonly totalRequests: number;
    readonly successfulRequests: number;
    readonly failedRequests: number;
    readonly serverErrors: number;
    readonly errorRatePercent: number;
    readonly avgLatencyMs: number;
    readonly statusBreakdown: StatusCodeBreakdown;
    readonly endpoints: EndpointStatsSummary[];
    readonly problematicEndpoints: EndpointStatsSummary[];
    readonly consistentlyFailingEndpoints: EndpointStatsSummary[];
  }> {
    const [statusGroups, endpointRows] = await Promise.all([
      this.prisma.monitoringEndpointCheck.groupBy({
        by: ["statusCode"],
        where: { checkedAt: { gte: since } },
        _count: { _all: true },
      }),
      this.prisma.monitoringEndpointCheck.findMany({
        where: { checkedAt: { gte: since } },
        select: {
          endpointKey: true,
          method: true,
          path: true,
          category: true,
          statusCode: true,
          latencyMs: true,
          checkedAt: true,
        },
        orderBy: { checkedAt: "desc" },
        take: 15_000,
      }),
    ]);

    const breakdownMutable: Record<string, number> = {
      ...emptyStatusBreakdown(),
    };
    let totalRequests = 0;
    let successfulRequests = 0;
    let failedRequests = 0;
    let serverErrors = 0;

    for (const g of statusGroups) {
      const count = g._count._all;
      totalRequests += count;
      if (g.statusCode >= 200 && g.statusCode < 400) {
        successfulRequests += count;
      } else {
        failedRequests += count;
        if (g.statusCode >= 500) serverErrors += count;
      }
      const key = String(g.statusCode);
      if (STATUS_BUCKET_KEYS.has(key)) {
        breakdownMutable[key] = (breakdownMutable[key] ?? 0) + count;
      } else {
        breakdownMutable["other"] = (breakdownMutable["other"] ?? 0) + count;
      }
    }

    const byKey = new Map<
      string,
      {
        method: string;
        path: string;
        category: string;
        total: number;
        success: number;
        clientErr: number;
        serverErr: number;
        latencySum: number;
        maxLatency: number;
        lastStatusCode: number;
        lastCheckedAt: Date;
      }
    >();

    let latencySumTotal = 0;
    for (const r of endpointRows) {
      latencySumTotal += r.latencyMs;
      let acc = byKey.get(r.endpointKey);
      if (!acc) {
        acc = {
          method: r.method,
          path: r.path,
          category: r.category,
          total: 0,
          success: 0,
          clientErr: 0,
          serverErr: 0,
          latencySum: 0,
          maxLatency: 0,
          lastStatusCode: r.statusCode,
          lastCheckedAt: r.checkedAt,
        };
        byKey.set(r.endpointKey, acc);
      }
      acc.total += 1;
      if (r.statusCode >= 200 && r.statusCode < 400) acc.success += 1;
      else if (r.statusCode >= 500) acc.serverErr += 1;
      else acc.clientErr += 1;
      acc.latencySum += r.latencyMs;
      if (r.latencyMs > acc.maxLatency) acc.maxLatency = r.latencyMs;
    }

    const endpoints: EndpointStatsSummary[] = [...byKey.entries()].map(
      ([endpointKey, acc]) => {
        const errors = acc.serverErr + acc.clientErr;
        return {
          endpointKey,
          method: acc.method,
          path: acc.path,
          category: acc.category,
          totalRequests: acc.total,
          successCount: acc.success,
          clientErrorCount: acc.clientErr,
          serverErrorCount: acc.serverErr,
          errorRatePercent:
            acc.total > 0 ? Number(((errors / acc.total) * 100).toFixed(2)) : 0,
          avgLatencyMs:
            acc.total > 0 ? Math.round(acc.latencySum / acc.total) : 0,
          maxLatencyMs: acc.maxLatency,
          lastStatusCode: acc.lastStatusCode,
          lastCheckedAt: acc.lastCheckedAt.toISOString(),
        };
      },
    );

    const problematicEndpoints = endpoints
      .filter((e) => e.serverErrorCount > 0 || e.errorRatePercent >= 10)
      .sort(
        (a, b) =>
          b.serverErrorCount - a.serverErrorCount ||
          b.errorRatePercent - a.errorRatePercent,
      )
      .slice(0, 10);

    const consistentlyFailingEndpoints = endpoints
      .filter(
        (e) =>
          e.totalRequests >= 3 &&
          (e.serverErrorCount >= 3 ||
            (e.serverErrorCount / e.totalRequests) >= 0.5),
      )
      .sort((a, b) => b.serverErrorCount - a.serverErrorCount);

    const avgLatencyMs =
      endpointRows.length > 0
        ? Math.round(latencySumTotal / endpointRows.length)
        : 0;
    const errorRatePercent =
      totalRequests > 0
        ? Number(((serverErrors / totalRequests) * 100).toFixed(2))
        : 0;

    return {
      totalRequests,
      successfulRequests,
      failedRequests,
      serverErrors,
      errorRatePercent,
      avgLatencyMs,
      statusBreakdown: breakdownMutable as unknown as StatusCodeBreakdown,
      endpoints: endpoints.sort((a, b) => b.totalRequests - a.totalRequests),
      problematicEndpoints,
      consistentlyFailingEndpoints,
    };
  }

  async getPaymentActivitySince(since: Date): Promise<PaymentActivitySummary> {
    const [
      intentGroups,
      intentVolume,
      ticketGroups,
      ticketVolume,
      coinGroups,
      coinVolume,
      manualPending,
    ] = await Promise.all([
      this.prisma.paymentIntent.groupBy({
        by: ["status"],
        where: { createdAt: { gte: since } },
        _count: { _all: true },
      }),
      this.prisma.paymentIntent.aggregate({
        where: { createdAt: { gte: since }, status: "SUCCEEDED" },
        _sum: { amountMinor: true },
      }),
      this.prisma.ticketOrder.groupBy({
        by: ["status"],
        where: { createdAt: { gte: since } },
        _count: { _all: true },
      }),
      this.prisma.ticketOrder.aggregate({
        where: { createdAt: { gte: since }, status: "CONFIRMED" },
        _sum: { totalPriceMinor: true },
      }),
      this.prisma.liveCoinPurchaseIntent.groupBy({
        by: ["status"],
        where: { createdAt: { gte: since } },
        _count: { _all: true },
      }),
      this.prisma.liveCoinPurchaseIntent.aggregate({
        where: { createdAt: { gte: since }, status: "SUCCEEDED" },
        _sum: { amountMinor: true },
      }),
      this.prisma.manualPaymentSubmission.count({
        where: { status: "PENDING" },
      }),
    ]);

    const countOf = (
      groups: ReadonlyArray<{ status: string; _count: { _all: number } }>,
      statuses: readonly string[],
    ) =>
      groups
        .filter((g) => statuses.includes(g.status))
        .reduce((sum, g) => sum + g._count._all, 0);

    const intentsTotal = intentGroups.reduce((s, g) => s + g._count._all, 0);
    const totalVolumeMinor =
      (intentVolume._sum.amountMinor ?? 0n) +
      (ticketVolume._sum.totalPriceMinor ?? 0n) +
      (coinVolume._sum.amountMinor ?? 0n);

    return {
      intentsTotal,
      intentsSucceeded: countOf(intentGroups, ["SUCCEEDED"]),
      intentsFailed: countOf(intentGroups, ["FAILED", "EXPIRED"]),
      intentsPending: countOf(intentGroups, [
        "CREATED",
        "PROVIDER_REQUESTED",
        "AWAITING_USER",
        "UNKNOWN",
        "RECONCILING",
      ]),
      ticketOrdersConfirmed: countOf(ticketGroups, ["CONFIRMED"]),
      ticketOrdersFailed: countOf(ticketGroups, ["FAILED", "EXPIRED"]),
      liveCoinPurchasesSucceeded: countOf(coinGroups, ["SUCCEEDED"]),
      liveCoinPurchasesFailed: countOf(coinGroups, ["FAILED", "EXPIRED", "UNKNOWN"]),
      manualSubmissionsPending: manualPending,
      totalVolumeMinor: totalVolumeMinor.toString(10),
      currency: "RWF",
    };
  }

  async getPlatformActivitySince(since: Date): Promise<PlatformActivitySummary> {
    const [
      newUsers,
      totalUsers,
      newEvents,
      newTicketOrders,
      newOrganiserApplications,
      failedAuthEvents,
      securityEvents,
    ] = await Promise.all([
      this.prisma.user.count({ where: { createdAt: { gte: since } } }),
      this.prisma.user.count(),
      this.prisma.event.count({ where: { createdAt: { gte: since } } }),
      this.prisma.ticketOrder.count({ where: { createdAt: { gte: since } } }),
      this.prisma.organiserApplication.count({
        where: { createdAt: { gte: since } },
      }),
      this.prisma.monitoringEventLog.count({
        where: { createdAt: { gte: since }, category: "AUTH" },
      }),
      this.prisma.monitoringEventLog.count({
        where: { createdAt: { gte: since }, category: "SECURITY" },
      }),
    ]);

    return {
      newUsers,
      totalUsers,
      newEvents,
      newTicketOrders,
      newOrganiserApplications,
      failedAuthEvents,
      securityEvents,
    };
  }

  async hasScheduledReportForDate(reportDate: string): Promise<boolean> {
    const existing = await this.prisma.monitoringDailyReport.findFirst({
      where: { reportDate, trigger: "SCHEDULED" },
      select: { id: true },
    });
    return Boolean(existing);
  }

  async saveDailyReport(input: {
    readonly reportDate: string;
    readonly overallStatus: MonitoringHealthStatus;
    readonly summaryText: string;
    readonly metrics: DailyReportMetrics;
    readonly sentToTelegram: boolean;
    readonly trigger: MonitoringReportTrigger;
  }): Promise<DailyReportRecord> {
    const row = await this.prisma.monitoringDailyReport.create({
      data: {
        reportDate: input.reportDate,
        overallStatus: input.overallStatus,
        summaryText: input.summaryText,
        metrics: input.metrics as unknown as Prisma.InputJsonValue,
        sentToTelegram: input.sentToTelegram,
        trigger: input.trigger,
      },
    });
    return mapDailyReport(row);
  }

  async listDailyReports(limit = 30): Promise<DailyReportRecord[]> {
    const rows = await this.prisma.monitoringDailyReport.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return rows.map(mapDailyReport);
  }

  async pruneOlderThan(cutoff: Date): Promise<{
    readonly checks: number;
    readonly logs: number;
    readonly snapshots: number;
  }> {
    try {
      const [checks, logs, snapshots] = await Promise.all([
        this.prisma.monitoringEndpointCheck.deleteMany({
          where: { checkedAt: { lt: cutoff } },
        }),
        this.prisma.monitoringEventLog.deleteMany({
          where: { createdAt: { lt: cutoff } },
        }),
        this.prisma.monitoringHealthSnapshot.deleteMany({
          where: { recordedAt: { lt: cutoff } },
        }),
      ]);
      return {
        checks: checks.count,
        logs: logs.count,
        snapshots: snapshots.count,
      };
    } catch (error) {
      this.logger.warn(
        `Monitoring retention prune skipped: ${error instanceof Error ? error.message : "unknown"}`,
      );
      return { checks: 0, logs: 0, snapshots: 0 };
    }
  }
}

function mapIncident(row: {
  id: string;
  fingerprint: string;
  service: string;
  endpoint: string | null;
  severity: MonitoringSeverity;
  status: MonitoringIncidentStatus;
  title: string;
  description: string;
  occurrences: number;
  firstSeenAt: Date;
  lastSeenAt: Date;
  lastNotifiedAt: Date | null;
  resolvedAt: Date | null;
  metadata: Prisma.JsonValue | null;
}): MonitoringIncidentRecord {
  return {
    id: row.id,
    fingerprint: row.fingerprint,
    service: row.service,
    endpoint: row.endpoint,
    severity: row.severity,
    status: row.status,
    title: row.title,
    description: row.description,
    occurrences: row.occurrences,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    lastNotifiedAt: row.lastNotifiedAt,
    resolvedAt: row.resolvedAt,
    metadata:
      row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, unknown>)
        : null,
  };
}

function mapEventLog(row: {
  id: string;
  category: MonitoringEventCategory;
  severity: MonitoringSeverity;
  service: string;
  endpoint: string | null;
  statusCode: number | null;
  message: string;
  metadata: Prisma.JsonValue | null;
  notified: boolean;
  createdAt: Date;
}): MonitoringEventLogRecord {
  return {
    id: row.id,
    category: row.category,
    severity: row.severity,
    service: row.service,
    endpoint: row.endpoint,
    statusCode: row.statusCode,
    message: row.message,
    metadata:
      row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, unknown>)
        : null,
    notified: row.notified,
    createdAt: row.createdAt,
  };
}

function mapDailyReport(row: {
  id: string;
  reportDate: string;
  overallStatus: MonitoringHealthStatus;
  summaryText: string;
  metrics: Prisma.JsonValue;
  sentToTelegram: boolean;
  trigger: MonitoringReportTrigger;
  createdAt: Date;
}): DailyReportRecord {
  return {
    id: row.id,
    reportDate: row.reportDate,
    overallStatus: row.overallStatus,
    summaryText: row.summaryText,
    metrics: row.metrics as unknown as DailyReportMetrics,
    sentToTelegram: row.sentToTelegram,
    trigger: row.trigger,
    createdAt: row.createdAt,
  };
}
