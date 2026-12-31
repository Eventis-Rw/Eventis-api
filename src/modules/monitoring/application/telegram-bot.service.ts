import { Inject, Injectable, Logger } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { ENV, type Env } from "../../../config/env.js";
import {
  runtimeName,
  runtimeVersion,
} from "../../../infrastructure/runtime/runtime.js";
import { REGISTERED_ENDPOINTS } from "../domain/endpoint-registry.js";
import {
  escapeHtml,
  formatApisCommand,
  formatDatabaseCommand,
  formatDuration,
  formatErrorsCommand,
  formatPaymentsCommand,
  formatServerCommand,
  formatTelegramHelp,
  healthStatusEmoji,
  severityEmoji,
} from "../domain/monitoring.rules.js";
import { DependencyProbeClient } from "../infrastructure/dependency-probe.client.js";
import { MonitoringRepository } from "../infrastructure/monitoring.repository.js";
import { SystemMetricsCollector } from "../infrastructure/system-metrics.collector.js";
import {
  TelegramClient,
  type TelegramBotCommandSpec,
  type TelegramUpdate,
} from "../infrastructure/telegram.client.js";

import { MonitoringHealthService } from "./monitoring-health.service.js";
import { MonitoringReportService } from "./monitoring-report.service.js";

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export const TELEGRAM_BOT_COMMANDS: readonly TelegramBotCommandSpec[] = [
  { command: "status", description: "Current platform health" },
  { command: "apis", description: "API endpoint monitoring overview" },
  { command: "errors", description: "Recent system errors & incidents" },
  { command: "server", description: "Server CPU, RAM & disk resources" },
  { command: "database", description: "PostgreSQL & Redis health" },
  { command: "payments", description: "Payment service & 24h transactions" },
  { command: "uptime", description: "Platform uptime & availability" },
  { command: "report", description: "Generate an immediate full report" },
  { command: "help", description: "List available monitoring commands" },
];

@Injectable()
export class TelegramBotService {
  private readonly logger = new Logger(TelegramBotService.name);
  private pollingOffset: number | undefined;
  private pollingActive = false;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly telegram: TelegramClient,
    private readonly health: MonitoringHealthService,
    private readonly reports: MonitoringReportService,
    private readonly repo: MonitoringRepository,
    private readonly metrics: SystemMetricsCollector,
    private readonly probes: DependencyProbeClient,
    private readonly clock: Clock,
  ) {}

  async registerBotCommands(): Promise<void> {
    if (!this.telegram.hasBotToken()) return;
    const ok = await this.telegram.registerCommands(TELEGRAM_BOT_COMMANDS);
    if (ok) {
      this.logger.log("Registered Eventis monitoring commands with Telegram");
    }
  }

  /**
   * Starts a resilient background getUpdates loop when TELEGRAM_POLLING_ENABLED=true.
   * Returns a stop callback for graceful shutdown.
   */
  startPollingLoop(): () => void {
    if (!this.env.TELEGRAM_POLLING_ENABLED || !this.telegram.hasBotToken()) {
      return () => undefined;
    }

    this.pollingActive = true;
    void this.registerBotCommands();

    const loop = async () => {
      while (this.pollingActive) {
        try {
          const updates = await this.telegram.getUpdates(this.pollingOffset, 20);
          for (const update of updates) {
            this.pollingOffset = update.update_id + 1;
            await this.handleUpdate(update);
          }
        } catch (error) {
          this.logger.warn(
            `Telegram polling cycle failed: ${error instanceof Error ? error.message : "unknown"}`,
          );
          await new Promise((r) => setTimeout(r, 3_000));
        }
      }
    };

    void loop();
    this.logger.log("Started Telegram monitoring bot polling loop");
    return () => {
      this.pollingActive = false;
    };
  }

  async handleUpdate(update: TelegramUpdate): Promise<{ readonly handled: boolean }> {
    const text = update.message?.text?.trim();
    const chatId = update.message?.chat?.id;
    if (!text || chatId === undefined) {
      return { handled: false };
    }

    if (!this.telegram.isAuthorizedChat(chatId)) {
      this.logger.warn(`Rejected Telegram monitoring command from unauthorized chat ${chatId}`);
      return { handled: false };
    }

    const command = normalizeCommand(text);
    if (!command) {
      return { handled: false };
    }

    const response = await this.executeCommand(command, String(chatId));
    if (response) {
      await this.telegram.sendMessage(response, { chatId: String(chatId) });
    }
    return { handled: true };
  }

  async executeCommand(command: string, chatId?: string): Promise<string | null> {
    try {
      switch (command) {
        case "/status":
          return await this.buildStatusReply();
        case "/apis":
          return await this.buildApisReply();
        case "/errors":
          return await this.buildErrorsReply();
        case "/server":
          return await this.buildServerReply();
        case "/database":
          return await this.buildDatabaseReply();
        case "/payments":
          return await this.buildPaymentsReply();
        case "/uptime":
          return await this.buildUptimeReply();
        case "/report": {
          // generateDailyReport already sends the formatted report to chatId.
          await this.reports.generateDailyReport("MANUAL", chatId);
          return null;
        }
        case "/help":
        case "/start":
          return formatTelegramHelp();
        default:
          return `Unknown command <code>${escapeHtml(command)}</code>.\n\n${formatTelegramHelp()}`;
      }
    } catch (error) {
      this.logger.warn(
        `Telegram command ${command} failed: ${error instanceof Error ? error.message : "unknown"}`,
      );
      return `⚠️ Unable to run <code>${escapeHtml(command)}</code> right now: ${escapeHtml(error instanceof Error ? error.message : "internal error")}`;
    }
  }

  private async buildStatusReply(): Promise<string> {
    const sweep = await this.health.runHealthSweep({
      includeSyntheticProbes: false,
      persistSnapshot: false,
    });
    const openIncidents = await this.repo.listIncidents({
      status: "OPEN",
      limit: 5,
    });

    const lines = [
      `${healthStatusEmoji(sweep.overallStatus)} <b>Eventis Platform Status: ${sweep.overallStatus}</b>`,
      ``,
      `• <b>PostgreSQL:</b> ${sweep.database.status.toUpperCase()} (${sweep.database.latencyMs}ms)`,
      `• <b>Redis:</b> ${sweep.redis.status.toUpperCase()} (${sweep.redis.latencyMs}ms)`,
      `• <b>CPU / RAM:</b> ${sweep.resources.cpuPercent.toFixed(1)}% / ${sweep.resources.memoryPercent.toFixed(1)}%`,
      `• <b>5m Error Rate:</b> ${sweep.errorRatePercent.toFixed(2)}%`,
      `• <b>Uptime:</b> ${formatDuration(sweep.resources.processUptimeSeconds)}`,
      `• <b>Open Incidents:</b> ${sweep.openIncidentsCount}`,
    ];

    if (sweep.reasons.length > 0) {
      lines.push(
        ``,
        `<b>Notes:</b>`,
        ...sweep.reasons.slice(0, 5).map((r) => `• ${escapeHtml(r)}`),
      );
    }

    if (openIncidents.length > 0) {
      lines.push(
        ``,
        `<b>Active Incidents:</b>`,
        ...openIncidents.map(
          (i) =>
            `• ${severityEmoji(i.severity)} [${i.severity}] ${escapeHtml(i.title)} (${i.occurrences}x)`,
        ),
      );
    }

    return lines.join("\n");
  }

  private async buildApisReply(): Promise<string> {
    const since = new Date(this.clock.nowMs() - ONE_DAY_MS);
    const traffic = await this.repo.summarizeEndpointTraffic(since);
    const slowest = [...traffic.endpoints]
      .sort((a, b) => b.avgLatencyMs - a.avgLatencyMs)
      .slice(0, 4);

    return formatApisCommand({
      registeredCount: REGISTERED_ENDPOINTS.length,
      totalRequests24h: traffic.totalRequests,
      errorRatePercent: traffic.errorRatePercent,
      breakdown: traffic.statusBreakdown,
      problematic: traffic.problematicEndpoints,
      slowest,
    });
  }

  private async buildErrorsReply(): Promise<string> {
    const since = new Date(this.clock.nowMs() - ONE_DAY_MS);
    const [openIncidents, recentLogs] = await Promise.all([
      this.repo.listIncidents({ status: "OPEN", limit: 8 }),
      this.repo.listRecentEventLogs({
        since,
        severities: ["ERROR", "CRITICAL", "WARNING"],
        limit: 8,
      }),
    ]);

    return formatErrorsCommand({
      openIncidents,
      recentLogs,
      timeZone: this.env.MONITORING_TIMEZONE,
    });
  }

  private async buildServerReply(): Promise<string> {
    const resources = await this.metrics.collect();
    return formatServerCommand(
      resources,
      `${runtimeName()} ${runtimeVersion()} (${this.env.NODE_ENV})`,
    );
  }

  private async buildDatabaseReply(): Promise<string> {
    const [db, redis] = await Promise.all([
      this.probes.checkDatabase(),
      this.probes.checkRedis(),
    ]);
    return formatDatabaseCommand(db, redis);
  }

  private async buildPaymentsReply(): Promise<string> {
    const since = new Date(this.clock.nowMs() - ONE_DAY_MS);
    const [summary, gatewayChecks] = await Promise.all([
      this.repo.getPaymentActivitySince(since),
      this.probes.checkPaymentGateways(),
    ]);
    return formatPaymentsCommand({ summary, gatewayChecks });
  }

  private async buildUptimeReply(): Promise<string> {
    const since = new Date(this.clock.nowMs() - ONE_DAY_MS);
    const [resources, availability] = await Promise.all([
      this.metrics.collect(),
      this.repo.getAvailabilitySince(since),
    ]);
    const startedAt = new Date(
      this.clock.nowMs() - resources.processUptimeSeconds * 1000,
    );

    return [
      `⏱️ <b>Platform Uptime &amp; Availability</b>`,
      ``,
      `• <b>API Process Uptime:</b> ${formatDuration(resources.processUptimeSeconds)}`,
      `• <b>Host Uptime:</b> ${formatDuration(resources.hostUptimeSeconds)}`,
      `• <b>Started At:</b> ${escapeHtml(startedAt.toISOString())}`,
      `• <b>24h Availability:</b> <b>${availability.availabilityPercent.toFixed(2)}%</b> (${availability.healthySnapshots}/${availability.totalSnapshots} healthy checks)`,
    ].join("\n");
  }
}

export function normalizeCommand(rawText: string): string | null {
  const firstToken = rawText.trim().split(/\s+/)[0] ?? "";
  if (!firstToken.startsWith("/")) return null;
  // Strip @BotUsername suffix sent in Telegram group chats (e.g. /status@EventisMonitorBot).
  const base = firstToken.split("@")[0]?.toLowerCase() ?? "";
  return base.length > 1 ? base : null;
}
