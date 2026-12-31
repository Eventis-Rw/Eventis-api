import { Inject, Injectable, Logger } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { ENV, type Env } from "../../../config/env.js";
import { evaluateOverallHealth } from "../domain/monitoring.rules.js";
import type {
  DependencyCheckResult,
  MonitoringHealthStatus,
  SystemResourceMetrics,
  WorkerJobStatus,
} from "../domain/monitoring.types.js";
import { DependencyProbeClient } from "../infrastructure/dependency-probe.client.js";
import { MonitoringRepository } from "../infrastructure/monitoring.repository.js";
import { SystemMetricsCollector } from "../infrastructure/system-metrics.collector.js";

import { MonitoringAlertService } from "./monitoring-alert.service.js";
import { MonitoringTelemetryService } from "./monitoring-telemetry.service.js";

export interface PlatformHealthSweepResult {
  readonly overallStatus: MonitoringHealthStatus;
  readonly reasons: readonly string[];
  readonly resources: SystemResourceMetrics;
  readonly database: DependencyCheckResult & { readonly activeConnections?: number };
  readonly redis: DependencyCheckResult;
  readonly frontends: readonly DependencyCheckResult[];
  readonly thirdPartyServices: readonly DependencyCheckResult[];
  readonly workerJobs: readonly WorkerJobStatus[];
  readonly errorRatePercent: number;
  readonly openIncidentsCount: number;
  readonly checkedAt: string;
}

@Injectable()
export class MonitoringHealthService {
  private readonly logger = new Logger(MonitoringHealthService.name);
  private readonly workerJobs = new Map<string, WorkerJobStatus>();
  private lastSweep: PlatformHealthSweepResult | null = null;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly metricsCollector: SystemMetricsCollector,
    private readonly probes: DependencyProbeClient,
    private readonly repo: MonitoringRepository,
    private readonly alerts: MonitoringAlertService,
    private readonly telemetry: MonitoringTelemetryService,
    private readonly clock: Clock,
  ) {}

  getLastSweep(): PlatformHealthSweepResult | null {
    return this.lastSweep;
  }

  getWorkerJobStatuses(): WorkerJobStatus[] {
    return [...this.workerJobs.values()];
  }

  /**
   * Called by background worker jobs (worker.ts) after each execution.
   * Immediately alerts Telegram on job failures and auto-resolves on recovery.
   */
  async recordWorkerJobResult(params: {
    readonly jobName: string;
    readonly ok: boolean;
    readonly durationMs: number;
    readonly error?: unknown;
  }): Promise<void> {
    const prev = this.workerJobs.get(params.jobName);
    const consecutiveFailures = params.ok
      ? 0
      : (prev?.consecutiveFailures ?? 0) + 1;
    const errMsg = params.error
      ? params.error instanceof Error
        ? params.error.message
        : String(params.error)
      : undefined;

    const status: WorkerJobStatus = {
      jobName: params.jobName,
      ok: params.ok,
      lastRunAt: this.clock.now().toISOString(),
      durationMs: Math.max(0, Math.round(params.durationMs)),
      consecutiveFailures,
      ...(errMsg ? { lastError: errMsg.slice(0, 300) } : {}),
    };
    this.workerJobs.set(params.jobName, status);

    const fingerprint = `worker:job:${params.jobName}`;
    if (!params.ok) {
      await this.alerts.reportIssue({
        fingerprint,
        category: "WORKER",
        severity: consecutiveFailures >= 3 ? "CRITICAL" : "ERROR",
        service: "Background Worker",
        endpoint: params.jobName,
        title: `Background Job Failed: ${params.jobName}`,
        description:
          errMsg || `Job failed (${consecutiveFailures} consecutive failure(s))`,
        metadata: {
          jobName: params.jobName,
          durationMs: status.durationMs,
          consecutiveFailures,
        },
      });
    } else if (prev && !prev.ok) {
      await this.alerts.resolveIssue(
        fingerprint,
        `Job completed cleanly in ${status.durationMs}ms`,
      );
    }
  }

  /**
   * Executes a full platform health sweep: server resources, DB, Redis,
   * frontends, synthetic public API endpoints, and third-party services.
   */
  async runHealthSweep(options?: {
    readonly includeSyntheticProbes?: boolean;
    readonly persistSnapshot?: boolean;
  }): Promise<PlatformHealthSweepResult> {
    const includeSynthetic = options?.includeSyntheticProbes ?? true;
    const persist = options?.persistSnapshot ?? true;
    const now = this.clock.now();

    const [resources, database, redis, frontends, thirdPartyServices, syntheticChecks] =
      await Promise.all([
        this.metricsCollector.collect(),
        this.probes.checkDatabase(),
        this.probes.checkRedis(),
        this.probes.checkFrontends(),
        this.probes.checkThirdPartyServices(),
        includeSynthetic ? this.probes.checkSyntheticApiEndpoints() : Promise.resolve([]),
      ]);

    // Persist synthetic endpoint checks safely.
    if (syntheticChecks.length > 0 && persist) {
      try {
        await this.repo.insertEndpointChecks(syntheticChecks);
      } catch (error) {
        this.logger.warn(
          `Could not store synthetic checks: ${error instanceof Error ? error.message : "unknown"}`,
        );
      }
    }

    // Trigger or resolve incidents for every monitored dependency & resource.
    await this.evaluateSweepAlerts({
      resources,
      database,
      redis,
      frontends,
      thirdPartyServices,
      syntheticChecks,
    });

    const rolling = this.telemetry.getRollingErrorRatePercent();
    let openIncidents: Array<{ severity: "INFO" | "WARNING" | "ERROR" | "CRITICAL" }> = [];
    try {
      openIncidents = await this.repo.listIncidents({ status: "OPEN", limit: 50 });
    } catch {
      openIncidents = [];
    }

    const evaluation = evaluateOverallHealth({
      db: database,
      redis,
      resources,
      errorRatePercent: rolling.errorRatePercent,
      errorRateWarningPct: this.env.MONITORING_ERROR_RATE_WARNING_PCT,
      errorRateCriticalPct: this.env.MONITORING_ERROR_RATE_CRITICAL_PCT,
      openIncidents,
      frontends,
      thirdPartyServices,
      workerJobs: this.getWorkerJobStatuses(),
    });

    const result: PlatformHealthSweepResult = {
      overallStatus: evaluation.status,
      reasons: evaluation.reasons,
      resources,
      database,
      redis,
      frontends,
      thirdPartyServices,
      workerJobs: this.getWorkerJobStatuses(),
      errorRatePercent: rolling.errorRatePercent,
      openIncidentsCount: openIncidents.length,
      checkedAt: now.toISOString(),
    };
    this.lastSweep = result;

    if (persist) {
      try {
        await this.repo.insertHealthSnapshot({
          overallStatus: result.overallStatus,
          resources,
          db: database,
          redis,
          errorRatePercent: rolling.errorRatePercent,
          checks: {
            reasons: result.reasons,
            frontends,
            thirdPartyServices,
            workerJobs: result.workerJobs,
          },
          recordedAt: now,
        });
      } catch (error) {
        this.logger.warn(
          `Could not persist health snapshot: ${error instanceof Error ? error.message : "unknown"}`,
        );
      }
    }

    return result;
  }

  private async evaluateSweepAlerts(params: {
    readonly resources: SystemResourceMetrics;
    readonly database: DependencyCheckResult;
    readonly redis: DependencyCheckResult;
    readonly frontends: readonly DependencyCheckResult[];
    readonly thirdPartyServices: readonly DependencyCheckResult[];
    readonly syntheticChecks: readonly {
      readonly endpointKey: string;
      readonly ok: boolean;
      readonly statusCode: number;
      readonly latencyMs: number;
      readonly errorMessage?: string | null;
    }[];
  }): Promise<void> {
    // Database
    if (params.database.status === "down") {
      await this.alerts.reportIssue({
        fingerprint: "infra:database:down",
        category: "DATABASE",
        severity: "CRITICAL",
        service: "PostgreSQL Database",
        title: "Database Connection Failure",
        description: params.database.detail || "PostgreSQL health query failed",
      });
    } else {
      await this.alerts.resolveIssue(
        "infra:database:down",
        `PostgreSQL healthy (${params.database.latencyMs}ms)`,
      );
    }

    // Redis
    if (params.redis.status === "down") {
      await this.alerts.reportIssue({
        fingerprint: "infra:redis:down",
        category: "SYSTEM",
        severity: "CRITICAL",
        service: "Redis Cache & Queues",
        title: "Redis Connection Failure",
        description: params.redis.detail || "Redis PING failed",
      });
    } else {
      await this.alerts.resolveIssue(
        "infra:redis:down",
        `Redis healthy (${params.redis.latencyMs}ms)`,
      );
    }

    // CPU
    if (params.resources.cpuPercent >= 85) {
      await this.alerts.reportIssue({
        fingerprint: "server:cpu:high",
        category: "SYSTEM",
        severity: params.resources.cpuPercent >= 95 ? "CRITICAL" : "WARNING",
        service: "Server Resources",
        title: "High CPU Usage",
        description: `CPU usage at ${params.resources.cpuPercent.toFixed(1)}% (load ${params.resources.loadAvg1m.toFixed(2)} across ${params.resources.cpuCores} cores)`,
      });
    } else {
      await this.alerts.resolveIssue(
        "server:cpu:high",
        `CPU normalized to ${params.resources.cpuPercent.toFixed(1)}%`,
      );
    }

    // Memory
    if (params.resources.memoryPercent >= 85) {
      await this.alerts.reportIssue({
        fingerprint: "server:ram:high",
        category: "SYSTEM",
        severity: params.resources.memoryPercent >= 95 ? "CRITICAL" : "WARNING",
        service: "Server Resources",
        title: "High Memory Usage",
        description: `RAM at ${params.resources.memoryPercent.toFixed(1)}% (${params.resources.memoryUsedMb}/${params.resources.memoryTotalMb} MB)`,
      });
    } else {
      await this.alerts.resolveIssue(
        "server:ram:high",
        `RAM normalized to ${params.resources.memoryPercent.toFixed(1)}%`,
      );
    }

    // Disk
    if (params.resources.diskPercent !== null && params.resources.diskPercent >= 85) {
      await this.alerts.reportIssue({
        fingerprint: "server:disk:high",
        category: "SYSTEM",
        severity: params.resources.diskPercent >= 95 ? "CRITICAL" : "WARNING",
        service: "Server Storage",
        title: "Low Disk Space",
        description: `Disk utilization at ${params.resources.diskPercent.toFixed(1)}% (${params.resources.diskUsedGb ?? "?"}/${params.resources.diskTotalGb ?? "?"} GB)`,
      });
    } else if (params.resources.diskPercent !== null) {
      await this.alerts.resolveIssue(
        "server:disk:high",
        `Disk usage at ${params.resources.diskPercent.toFixed(1)}%`,
      );
    }

    // Frontends
    for (const fe of params.frontends) {
      const fp = `frontend:down:${fe.name}`;
      if (fe.status === "down") {
        await this.alerts.reportIssue({
          fingerprint: fp,
          category: "SYSTEM",
          severity: "CRITICAL",
          service: fe.name,
          title: `${fe.name} Unavailable`,
          description: fe.detail || `Frontend check failed (${fe.latencyMs}ms)`,
        });
      } else {
        await this.alerts.resolveIssue(fp, `${fe.name} back online (${fe.latencyMs}ms)`);
      }
    }

    // Third-party & payment gateways
    for (const svc of params.thirdPartyServices) {
      if (svc.status === "not_configured") continue;
      const fp = `thirdparty:down:${svc.name}`;
      if (svc.status === "down") {
        await this.alerts.reportIssue({
          fingerprint: fp,
          category: svc.category === "payment" ? "PAYMENT" : "THIRD_PARTY",
          severity: svc.category === "payment" ? "ERROR" : "WARNING",
          service: svc.name,
          title: `${svc.name} Unreachable`,
          description: svc.detail || `Probe failed after ${svc.latencyMs}ms`,
        });
      } else {
        await this.alerts.resolveIssue(fp, `${svc.name} reachable (${svc.latencyMs}ms)`);
      }
    }

    // Synthetic API endpoint probes
    for (const check of params.syntheticChecks) {
      const fp = `synthetic:${check.endpointKey}`;
      if (!check.ok) {
        await this.alerts.reportIssue({
          fingerprint: fp,
          category: "API_ERROR",
          severity: "CRITICAL",
          service: "Eventis API",
          endpoint: check.endpointKey,
          statusCode: check.statusCode,
          title: `API Endpoint Down: ${check.endpointKey}`,
          description:
            check.errorMessage || `Synthetic probe failed with HTTP ${check.statusCode}`,
        });
      } else {
        await this.alerts.resolveIssue(
          fp,
          `Probe recovered with HTTP ${check.statusCode} (${check.latencyMs}ms)`,
        );
      }
    }
  }
}
