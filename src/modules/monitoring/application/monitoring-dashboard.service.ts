import { Inject, Injectable } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { ENV, type Env } from "../../../config/env.js";
import { REGISTERED_ENDPOINTS } from "../domain/endpoint-registry.js";
import type {
  MonitoringEventCategory,
  MonitoringIncidentStatus,
  MonitoringSeverity,
} from "../domain/monitoring.types.js";
import { MonitoringRepository } from "../infrastructure/monitoring.repository.js";
import {
  TelegramClient,
  type TelegramUpdate,
} from "../infrastructure/telegram.client.js";

import { MonitoringAlertService } from "./monitoring-alert.service.js";
import { MonitoringHealthService } from "./monitoring-health.service.js";
import { MonitoringReportService } from "./monitoring-report.service.js";
import { TelegramBotService } from "./telegram-bot.service.js";

const HOUR_MS = 60 * 60 * 1000;

@Injectable()
export class MonitoringDashboardService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly repo: MonitoringRepository,
    private readonly health: MonitoringHealthService,
    private readonly reports: MonitoringReportService,
    private readonly alerts: MonitoringAlertService,
    private readonly telegram: TelegramClient,
    private readonly bot: TelegramBotService,
    private readonly clock: Clock,
  ) {}

  async getOverview(hours = 24) {
    const since = new Date(this.clock.nowMs() - hours * HOUR_MS);
    const [sweep, traffic, openIncidents, availability, payments, activity] =
      await Promise.all([
        this.health.getLastSweep()
          ? Promise.resolve(this.health.getLastSweep()!)
          : this.health.runHealthSweep({
              includeSyntheticProbes: false,
              persistSnapshot: false,
            }),
        this.repo.summarizeEndpointTraffic(since),
        this.repo.listIncidents({ status: "OPEN", limit: 20 }),
        this.repo.getAvailabilitySince(since),
        this.repo.getPaymentActivitySince(since),
        this.repo.getPlatformActivitySince(since),
      ]);

    return {
      monitoringEnabled: this.env.MONITORING_ENABLED,
      telegramConfigured: this.telegram.isConfigured(),
      windowHours: hours,
      overallStatus: sweep.overallStatus,
      reasons: sweep.reasons,
      checkedAt: sweep.checkedAt,
      resources: sweep.resources,
      database: sweep.database,
      redis: sweep.redis,
      frontends: sweep.frontends,
      thirdPartyServices: sweep.thirdPartyServices,
      workerJobs: sweep.workerJobs,
      availability,
      traffic: {
        totalRequests: traffic.totalRequests,
        successfulRequests: traffic.successfulRequests,
        failedRequests: traffic.failedRequests,
        serverErrors: traffic.serverErrors,
        errorRatePercent: traffic.errorRatePercent,
        avgLatencyMs: traffic.avgLatencyMs,
        statusBreakdown: traffic.statusBreakdown,
      },
      payments,
      activity,
      openIncidentsCount: openIncidents.length,
      openIncidents,
    };
  }

  async getEndpoints(hours = 24) {
    const since = new Date(this.clock.nowMs() - hours * HOUR_MS);
    const traffic = await this.repo.summarizeEndpointTraffic(since);
    return {
      windowHours: hours,
      registeredCount: REGISTERED_ENDPOINTS.length,
      registered: REGISTERED_ENDPOINTS,
      totalRequests: traffic.totalRequests,
      errorRatePercent: traffic.errorRatePercent,
      statusBreakdown: traffic.statusBreakdown,
      endpoints: traffic.endpoints,
      problematicEndpoints: traffic.problematicEndpoints,
      consistentlyFailingEndpoints: traffic.consistentlyFailingEndpoints,
    };
  }

  async listIncidents(params: {
    readonly status?: MonitoringIncidentStatus;
    readonly severity?: MonitoringSeverity;
    readonly limit?: number;
  }) {
    const items = await this.repo.listIncidents(params);
    return { items };
  }

  async listEvents(params: {
    readonly hours?: number;
    readonly severity?: MonitoringSeverity;
    readonly category?: MonitoringEventCategory;
    readonly limit?: number;
  }) {
    const since =
      params.hours !== undefined
        ? new Date(this.clock.nowMs() - params.hours * HOUR_MS)
        : undefined;
    const items = await this.repo.listRecentEventLogs({
      ...(since ? { since } : {}),
      ...(params.severity ? { severities: [params.severity] } : {}),
      ...(params.category ? { category: params.category } : {}),
      limit: params.limit ?? 50,
    });
    return { items };
  }

  async listReports(limit = 30) {
    const items = await this.repo.listDailyReports(limit);
    return { items };
  }

  async triggerReport() {
    return this.reports.generateDailyReport("MANUAL");
  }

  async runChecksNow() {
    return this.health.runHealthSweep({
      includeSyntheticProbes: true,
      persistSnapshot: true,
    });
  }

  async sendTestAlert(message?: string) {
    const sent = await this.telegram.sendMessage(
      message?.trim()
        ? `ℹ️ <b>[TEST ALERT] Eventis Monitoring</b>\n\n${message.trim()}`
        : `ℹ️ <b>[TEST ALERT] Eventis Platform Monitoring</b>\n\nTelegram notifications are connected and operational.`,
    );
    await this.alerts.recordEvent({
      category: "SYSTEM",
      severity: "INFO",
      service: "Monitoring System",
      title: "Manual Test Alert",
      description: sent
        ? "Delivered test alert to Telegram"
        : "Telegram not configured or delivery failed",
      notify: false,
    });
    return {
      sent,
      telegramConfigured: this.telegram.isConfigured(),
    };
  }

  async pruneOldData() {
    const cutoff = new Date(
      this.clock.nowMs() - this.env.MONITORING_RETENTION_DAYS * 24 * HOUR_MS,
    );
    return this.repo.pruneOlderThan(cutoff);
  }

  verifyTelegramWebhook(secretHeader: string | undefined): boolean {
    return this.telegram.verifyWebhookSecret(secretHeader);
  }

  handleTelegramWebhookUpdate(update: TelegramUpdate) {
    return this.bot.handleUpdate(update);
  }
}
