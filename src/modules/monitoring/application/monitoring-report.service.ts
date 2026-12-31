import { Inject, Injectable, Logger } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { ENV, type Env } from "../../../config/env.js";
import {
  evaluateOverallHealth,
  formatDailyReportMessage,
  localDateKey,
} from "../domain/monitoring.rules.js";
import type {
  DailyReportMetrics,
  DailyReportRecord,
  MonitoringReportTrigger,
} from "../domain/monitoring.types.js";
import { MonitoringRepository } from "../infrastructure/monitoring.repository.js";
import { TelegramClient } from "../infrastructure/telegram.client.js";

import { MonitoringHealthService } from "./monitoring-health.service.js";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class MonitoringReportService {
  private readonly logger = new Logger(MonitoringReportService.name);
  private generatingScheduled = false;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly health: MonitoringHealthService,
    private readonly repo: MonitoringRepository,
    private readonly telegram: TelegramClient,
    private readonly clock: Clock,
  ) {}

  /**
   * Builds, stores, and delivers a comprehensive 24-hour platform report —
   * even when zero errors occurred.
   */
  async generateDailyReport(
    trigger: MonitoringReportTrigger = "MANUAL",
    targetChatId?: string,
  ): Promise<DailyReportRecord> {
    const now = this.clock.now();
    const since = new Date(now.getTime() - ONE_DAY_MS);
    const { dateKey } = localDateKey(now, this.env.MONITORING_TIMEZONE);

    const [sweep, traffic, recentErrorLogs, openIncidents, payments, activity] =
      await Promise.all([
        this.health.runHealthSweep({
          includeSyntheticProbes: false,
          persistSnapshot: false,
        }),
        this.repo.summarizeEndpointTraffic(since),
        this.repo.listRecentEventLogs({
          since,
          severities: ["WARNING", "ERROR", "CRITICAL"],
          limit: 100,
        }),
        this.repo.listIncidents({ status: "OPEN", limit: 30 }),
        this.repo.getPaymentActivitySince(since),
        this.repo.getPlatformActivitySince(since),
      ]);

    const evaluation = evaluateOverallHealth({
      db: sweep.database,
      redis: sweep.redis,
      resources: sweep.resources,
      errorRatePercent: traffic.errorRatePercent,
      errorRateWarningPct: this.env.MONITORING_ERROR_RATE_WARNING_PCT,
      errorRateCriticalPct: this.env.MONITORING_ERROR_RATE_CRITICAL_PCT,
      openIncidents,
      frontends: sweep.frontends,
      thirdPartyServices: sweep.thirdPartyServices,
      workerJobs: sweep.workerJobs,
    });

    const criticalErrors24h = recentErrorLogs.filter(
      (e) => e.severity === "CRITICAL",
    ).length;

    const metrics: DailyReportMetrics = {
      reportDate: dateKey,
      generatedAt: now.toISOString(),
      windowHours: 24,
      overallStatus: evaluation.status,
      statusReasons: evaluation.reasons,
      totalRequests: traffic.totalRequests,
      successfulRequests: traffic.successfulRequests,
      failedRequests: traffic.failedRequests,
      errorRatePercent: traffic.errorRatePercent,
      avgLatencyMs: traffic.avgLatencyMs,
      statusBreakdown: traffic.statusBreakdown,
      problematicEndpoints: traffic.problematicEndpoints,
      consistentlyFailingEndpoints: traffic.consistentlyFailingEndpoints,
      errorsRecorded24h: recentErrorLogs.length,
      criticalErrors24h,
      recentErrors: recentErrorLogs.slice(0, 10).map((e) => ({
        severity: e.severity,
        service: e.service,
        endpoint: e.endpoint,
        message: e.message,
        createdAt: e.createdAt.toISOString(),
      })),
      resources: sweep.resources,
      database: sweep.database,
      redis: sweep.redis,
      frontends: sweep.frontends,
      thirdPartyServices: sweep.thirdPartyServices,
      workerJobs: sweep.workerJobs,
      payments,
      activity,
      openIncidents: openIncidents.map((inc) => ({
        fingerprint: inc.fingerprint,
        severity: inc.severity,
        service: inc.service,
        endpoint: inc.endpoint,
        title: inc.title,
        occurrences: inc.occurrences,
        firstSeenAt: inc.firstSeenAt.toISOString(),
      })),
    };

    const summaryText = formatDailyReportMessage(
      metrics,
      this.env.MONITORING_TIMEZONE,
    );

    const sentToTelegram = await this.telegram.sendMessage(summaryText, {
      ...(targetChatId ? { chatId: targetChatId } : {}),
    });

    return this.repo.saveDailyReport({
      reportDate: dateKey,
      overallStatus: metrics.overallStatus,
      summaryText,
      metrics,
      sentToTelegram,
      trigger,
    });
  }

  /**
   * Called every minute by the worker. Sends the morning report once per local
   * calendar date at or after MONITORING_DAILY_REPORT_HOUR:MONITORING_DAILY_REPORT_MINUTE.
   */
  async checkAndSendScheduledDailyReport(): Promise<boolean> {
    if (!this.env.MONITORING_ENABLED || this.generatingScheduled) return false;

    const now = this.clock.now();
    const local = localDateKey(now, this.env.MONITORING_TIMEZONE);
    const targetMinutes =
      this.env.MONITORING_DAILY_REPORT_HOUR * 60 +
      this.env.MONITORING_DAILY_REPORT_MINUTE;
    const currentMinutes = local.hour * 60 + local.minute;

    if (currentMinutes < targetMinutes) return false;

    this.generatingScheduled = true;
    try {
      const alreadySent = await this.repo.hasScheduledReportForDate(local.dateKey);
      if (alreadySent) return false;

      const report = await this.generateDailyReport("SCHEDULED");
      this.logger.log(
        `Daily morning monitoring report generated for ${report.reportDate} (${report.overallStatus}, telegram=${report.sentToTelegram})`,
      );
      return true;
    } catch (error) {
      this.logger.error(
        `Scheduled daily report failed: ${error instanceof Error ? error.message : "unknown"}`,
      );
      return false;
    } finally {
      // Single-threaded reentrancy guard; nothing else mutates generatingScheduled.
      // eslint-disable-next-line require-atomic-updates
      this.generatingScheduled = false;
    }
  }
}
