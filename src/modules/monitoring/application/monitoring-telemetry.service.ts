import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { ENV, type Env } from "../../../config/env.js";
import {
  classifyEndpoint,
  normalizeEndpointPath,
} from "../domain/endpoint-registry.js";
import type { EndpointCheckRecord } from "../domain/monitoring.types.js";
import { MonitoringRepository } from "../infrastructure/monitoring.repository.js";

import { MonitoringAlertService } from "./monitoring-alert.service.js";

interface WindowSample {
  readonly timestampMs: number;
  readonly statusCode: number;
  readonly latencyMs: number;
  readonly endpointKey: string;
  readonly category: string;
}

const ROLLING_WINDOW_MS = 5 * 60 * 1000;
const BUFFER_FLUSH_BATCH_SIZE = 50;
const BUFFER_FLUSH_INTERVAL_MS = 5_000;
const MAX_BUFFER_SIZE = 1_000;
const MIN_REQUESTS_FOR_RATE_ALERT = 20;
const AUTH_FAILURE_BURST_THRESHOLD = 10;
const RATE_LIMIT_BURST_THRESHOLD = 15;

/**
 * Captures live HTTP request telemetry with zero impact on API response latency.
 * Buffers checks in memory and flushes asynchronously to Postgres, while
 * detecting real-time error spikes, failing endpoints, payment failures,
 * auth bursts, and slow responses.
 */
@Injectable()
export class MonitoringTelemetryService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(MonitoringTelemetryService.name);
  private readonly pendingChecks: EndpointCheckRecord[] = [];
  private readonly windowSamples: WindowSample[] = [];
  private readonly consecutiveEndpoint5xx = new Map<string, number>();
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private flushing = false;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly repo: MonitoringRepository,
    private readonly alerts: MonitoringAlertService,
    private readonly clock: Clock,
  ) {}

  onModuleInit(): void {
    if (!this.env.MONITORING_ENABLED || this.env.NODE_ENV === "test") return;
    this.flushTimer = setInterval(() => {
      void this.flushPendingChecks();
    }, BUFFER_FLUSH_INTERVAL_MS);
    this.flushTimer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flushPendingChecks();
  }

  recordHttpExchange(input: {
    readonly method: string;
    readonly url: string;
    readonly statusCode: number;
    readonly latencyMs: number;
    readonly requestId?: string | null;
    readonly errorMessage?: string | null;
  }): void {
    if (!this.env.MONITORING_ENABLED) return;

    try {
      const normalizedPath = normalizeEndpointPath(input.url);
      // Skip self-monitoring webhook/admin polling noise from triggering recursive loops.
      if (normalizedPath.startsWith("/api/v1/monitoring/telegram/webhook")) {
        return;
      }

      const classified = classifyEndpoint(input.method, normalizedPath);
      const now = this.clock.now();
      const ok = input.statusCode >= 200 && input.statusCode < 400;

      const record: EndpointCheckRecord = {
        endpointKey: classified.key,
        method: input.method.toUpperCase(),
        path: normalizedPath,
        category: classified.category,
        source: "TRAFFIC",
        statusCode: input.statusCode,
        latencyMs: Math.max(0, Math.round(input.latencyMs)),
        ok,
        errorMessage: input.errorMessage ?? null,
        requestId: input.requestId ?? null,
        checkedAt: now,
      };

      this.enqueueCheck(record);
      this.trackRollingWindow(record);
      this.evaluateRealtimeRules(record, classified.critical, classified.label);
    } catch (error) {
      this.logger.warn(
        `MonitoringTelemetryService.recordHttpExchange error: ${error instanceof Error ? error.message : "unknown"}`,
      );
    }
  }

  getRollingErrorRatePercent(): {
    readonly total: number;
    readonly serverErrors: number;
    readonly errorRatePercent: number;
  } {
    this.pruneWindow();
    const total = this.windowSamples.length;
    if (total === 0) return { total: 0, serverErrors: 0, errorRatePercent: 0 };
    const serverErrors = this.windowSamples.filter(
      (s) => s.statusCode >= 500,
    ).length;
    return {
      total,
      serverErrors,
      errorRatePercent: Number(((serverErrors / total) * 100).toFixed(2)),
    };
  }

  async flushPendingChecks(): Promise<void> {
    if (this.flushing || this.pendingChecks.length === 0) return;
    this.flushing = true;
    const batch = this.pendingChecks.splice(0, BUFFER_FLUSH_BATCH_SIZE);
    try {
      await this.repo.insertEndpointChecks(batch);
    } catch (error) {
      this.logger.warn(
        `Could not flush ${batch.length} endpoint check(s): ${error instanceof Error ? error.message : "unknown"}`,
      );
    } finally {
      this.flushing = false;
    }
  }

  private enqueueCheck(record: EndpointCheckRecord): void {
    if (this.pendingChecks.length >= MAX_BUFFER_SIZE) {
      this.pendingChecks.shift();
    }
    this.pendingChecks.push(record);
    if (this.pendingChecks.length >= BUFFER_FLUSH_BATCH_SIZE) {
      void this.flushPendingChecks();
    }
  }

  private trackRollingWindow(record: EndpointCheckRecord): void {
    this.windowSamples.push({
      timestampMs: record.checkedAt.getTime(),
      statusCode: record.statusCode,
      latencyMs: record.latencyMs,
      endpointKey: record.endpointKey,
      category: record.category,
    });
    this.pruneWindow();
  }

  private pruneWindow(): void {
    const cutoff = this.clock.nowMs() - ROLLING_WINDOW_MS;
    while (
      this.windowSamples.length > 0 &&
      (this.windowSamples[0]?.timestampMs ?? 0) < cutoff
    ) {
      this.windowSamples.shift();
    }
  }

  private evaluateRealtimeRules(
    record: EndpointCheckRecord,
    critical: boolean,
    label: string,
  ): void {
    const epFingerprint = `endpoint:5xx:${record.endpointKey}`;

    // 1. Server errors (500 / 502 / 503 / 5xx)
    if (record.statusCode >= 500) {
      const streak = (this.consecutiveEndpoint5xx.get(record.endpointKey) ?? 0) + 1;
      this.consecutiveEndpoint5xx.set(record.endpointKey, streak);

      const isPayment =
        record.category === "payments" || record.category === "ticketing";
      const severity =
        isPayment || streak >= 3 || (critical && record.statusCode >= 502)
          ? "CRITICAL"
          : "ERROR";

      void this.alerts.reportIssue({
        fingerprint: epFingerprint,
        category: isPayment ? "PAYMENT" : "API_ERROR",
        severity,
        service: isPayment ? "Payments & Ticketing API" : "Eventis API",
        endpoint: record.endpointKey,
        statusCode: record.statusCode,
        title:
          streak >= 3
            ? `Endpoint Consistently Failing (${label})`
            : `API ${record.statusCode} Server Error (${label})`,
        description:
          record.errorMessage ||
          `HTTP ${record.statusCode} in ${record.latencyMs}ms (consecutive failures: ${streak})`,
        metadata: {
          statusCode: record.statusCode,
          latencyMs: record.latencyMs,
          requestId: record.requestId,
          consecutiveFailures: streak,
        },
      });
    } else if (record.ok) {
      const prevStreak = this.consecutiveEndpoint5xx.get(record.endpointKey) ?? 0;
      if (prevStreak > 0) {
        this.consecutiveEndpoint5xx.delete(record.endpointKey);
        void this.alerts.resolveIssue(
          epFingerprint,
          `Recovered with HTTP ${record.statusCode} (${record.latencyMs}ms)`,
        );
      }
    }

    // 2. Payment / transaction failures (402 / 409 / 422 / 5xx on payment routes)
    if (
      record.category === "payments" &&
      record.statusCode >= 400 &&
      record.statusCode !== 401 &&
      record.statusCode !== 404
    ) {
      void this.alerts.reportIssue({
        fingerprint: `payment:error:${record.endpointKey}:${record.statusCode}`,
        category: "PAYMENT",
        severity: record.statusCode >= 500 ? "CRITICAL" : "ERROR",
        service: "Payments Service",
        endpoint: record.endpointKey,
        statusCode: record.statusCode,
        title: `Payment Processing Error (HTTP ${record.statusCode})`,
        description:
          record.errorMessage ||
          `Payment request failed with HTTP ${record.statusCode} in ${record.latencyMs}ms`,
        metadata: {
          statusCode: record.statusCode,
          latencyMs: record.latencyMs,
          requestId: record.requestId,
        },
      });
    }

    // 3. Unusual slow response / near-timeout
    if (record.latencyMs >= this.env.MONITORING_SLOW_RESPONSE_MS) {
      void this.alerts.reportIssue({
        fingerprint: `endpoint:slow:${record.endpointKey}`,
        category: "API_ERROR",
        severity:
          record.latencyMs >= this.env.MONITORING_SLOW_RESPONSE_MS * 2
            ? "ERROR"
            : "WARNING",
        service: "Eventis API",
        endpoint: record.endpointKey,
        statusCode: record.statusCode,
        title: `Slow API Response (${label})`,
        description: `Response took ${record.latencyMs}ms (threshold ${this.env.MONITORING_SLOW_RESPONSE_MS}ms, HTTP ${record.statusCode})`,
        metadata: { latencyMs: record.latencyMs, statusCode: record.statusCode },
      });
    }

    // 4. Authentication & login failure burst (401/403 on auth endpoints)
    if (
      record.category === "auth" &&
      (record.statusCode === 401 || record.statusCode === 403 || record.statusCode === 429)
    ) {
      const authFailures = this.windowSamples.filter(
        (s) =>
          s.category === "auth" &&
          (s.statusCode === 401 || s.statusCode === 403 || s.statusCode === 429),
      ).length;

      if (record.path.includes("/admin/login") && record.statusCode === 401) {
        void this.alerts.reportIssue({
          fingerprint: "security:admin-login-failed",
          category: "SECURITY",
          severity: "WARNING",
          service: "Admin Authentication",
          endpoint: record.endpointKey,
          statusCode: record.statusCode,
          title: "Failed Admin Console Login Attempt",
          description: `Unauthorized admin login attempt (${authFailures} auth failures in last 5m)`,
        });
      } else if (authFailures >= AUTH_FAILURE_BURST_THRESHOLD) {
        void this.alerts.reportIssue({
          fingerprint: "auth:failure-burst",
          category: "AUTH",
          severity: authFailures >= AUTH_FAILURE_BURST_THRESHOLD * 3 ? "ERROR" : "WARNING",
          service: "Authentication Service",
          endpoint: record.endpointKey,
          statusCode: record.statusCode,
          title: "Elevated Authentication Failure Rate",
          description: `${authFailures} failed auth/login requests in the last 5 minutes.`,
        });
      }
    }

    // 5. Security rate-limit (429) storm across platform
    if (record.statusCode === 429) {
      const rateLimited = this.windowSamples.filter(
        (s) => s.statusCode === 429,
      ).length;
      if (rateLimited >= RATE_LIMIT_BURST_THRESHOLD) {
        void this.alerts.reportIssue({
          fingerprint: "security:rate-limit-burst",
          category: "SECURITY",
          severity: "WARNING",
          service: "API Gateway / Security",
          endpoint: record.endpointKey,
          statusCode: 429,
          title: "High Rate-Limiting Activity (HTTP 429)",
          description: `${rateLimited} requests rate-limited in the last 5 minutes.`,
        });
      }
    }

    // 6. Platform-wide 5xx error rate spike
    const rolling = this.getRollingErrorRatePercent();
    if (rolling.total >= MIN_REQUESTS_FOR_RATE_ALERT) {
      if (rolling.errorRatePercent >= this.env.MONITORING_ERROR_RATE_CRITICAL_PCT) {
        void this.alerts.reportIssue({
          fingerprint: "platform:error-rate-spike",
          category: "SYSTEM",
          severity: "CRITICAL",
          service: "Eventis API",
          title: "Critical Server Error Rate Spike",
          description: `5xx error rate reached ${rolling.errorRatePercent.toFixed(1)}% (${rolling.serverErrors}/${rolling.total} requests in 5m).`,
        });
      } else if (
        rolling.errorRatePercent >= this.env.MONITORING_ERROR_RATE_WARNING_PCT
      ) {
        void this.alerts.reportIssue({
          fingerprint: "platform:error-rate-spike",
          category: "SYSTEM",
          severity: "WARNING",
          service: "Eventis API",
          title: "Elevated Server Error Rate",
          description: `5xx error rate reached ${rolling.errorRatePercent.toFixed(1)}% (${rolling.serverErrors}/${rolling.total} requests in 5m).`,
        });
      } else if (rolling.errorRatePercent < this.env.MONITORING_ERROR_RATE_WARNING_PCT / 2) {
        void this.alerts.resolveIssue(
          "platform:error-rate-spike",
          `Error rate normalized to ${rolling.errorRatePercent.toFixed(1)}%`,
        );
      }
    }
  }
}
