import type {
  DailyReportMetrics,
  DependencyCheckResult,
  EndpointStatsSummary,
  MonitoringEventLogRecord,
  MonitoringHealthStatus,
  MonitoringIncidentRecord,
  MonitoringSeverity,
  PaymentActivitySummary,
  StatusCodeBreakdown,
  SystemResourceMetrics,
  WorkerJobStatus,
} from "./monitoring.types.js";

const SEVERITY_RANK: Record<MonitoringSeverity, number> = {
  INFO: 0,
  WARNING: 1,
  ERROR: 2,
  CRITICAL: 3,
};

export function severityEmoji(severity: MonitoringSeverity): string {
  switch (severity) {
    case "CRITICAL":
      return "🚨";
    case "ERROR":
      return "❌";
    case "WARNING":
      return "⚠️";
    case "INFO":
      return "ℹ️";
  }
}

export function healthStatusEmoji(status: MonitoringHealthStatus): string {
  switch (status) {
    case "HEALTHY":
      return "🟢";
    case "WARNING":
      return "🟡";
    case "CRITICAL":
      return "🔴";
  }
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const days = Math.floor(safe / 86400);
  const hours = Math.floor((safe % 86400) / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0 || days > 0) parts.push(`${hours}h`);
  if (mins > 0 || hours > 0 || days > 0) parts.push(`${mins}m`);
  if (parts.length === 0) parts.push(`${secs}s`);
  return parts.join(" ");
}

export function formatTimestamp(date: Date, timeZone = "Africa/Kigali"): string {
  try {
    const formatted = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date);
    return `${formatted} (${timeZone})`;
  } catch {
    return date.toISOString();
  }
}

export function localDateKey(date: Date, timeZone = "Africa/Kigali"): {
  readonly dateKey: string;
  readonly hour: number;
  readonly minute: number;
} {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(date);
    const get = (type: string) =>
      parts.find((p) => p.type === type)?.value ?? "00";
    const rawHour = Number(get("hour"));
    return {
      dateKey: `${get("year")}-${get("month")}-${get("day")}`,
      hour: rawHour === 24 ? 0 : rawHour,
      minute: Number(get("minute")),
    };
  } catch {
    return {
      dateKey: date.toISOString().slice(0, 10),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
    };
  }
}

/**
 * Pure deduplication & anti-spam decision for real-time Telegram alerts.
 * - Always sends for a brand-new incident.
 * - Always sends immediately if an open incident escalates to a higher severity.
 * - Suppresses duplicate alerts within the cooldown window.
 */
export function shouldSendAlertNotification(params: {
  readonly existingIncident: MonitoringIncidentRecord | null;
  readonly incomingSeverity: MonitoringSeverity;
  readonly now: Date;
  readonly cooldownMinutes: number;
}): { readonly send: boolean; readonly escalated: boolean } {
  const { existingIncident, incomingSeverity, now, cooldownMinutes } = params;
  if (!existingIncident || existingIncident.status === "RESOLVED") {
    return { send: true, escalated: false };
  }

  const escalated =
    SEVERITY_RANK[incomingSeverity] > SEVERITY_RANK[existingIncident.severity];
  if (escalated) {
    return { send: true, escalated: true };
  }

  if (!existingIncident.lastNotifiedAt) {
    return { send: true, escalated: false };
  }

  const elapsedMs = now.getTime() - existingIncident.lastNotifiedAt.getTime();
  const cooldownMs = Math.max(1, cooldownMinutes) * 60_000;
  return { send: elapsedMs >= cooldownMs, escalated: false };
}

export function evaluateOverallHealth(input: {
  readonly db: DependencyCheckResult;
  readonly redis: DependencyCheckResult;
  readonly resources: SystemResourceMetrics;
  readonly errorRatePercent: number;
  readonly errorRateWarningPct: number;
  readonly errorRateCriticalPct: number;
  readonly openIncidents: readonly { readonly severity: MonitoringSeverity }[];
  readonly frontends?: readonly DependencyCheckResult[];
  readonly thirdPartyServices?: readonly DependencyCheckResult[];
  readonly workerJobs?: readonly WorkerJobStatus[];
}): { readonly status: MonitoringHealthStatus; readonly reasons: string[] } {
  const reasons: string[] = [];
  const state: { level: MonitoringHealthStatus } = { level: "HEALTHY" };

  const bump = (next: MonitoringHealthStatus, reason: string) => {
    reasons.push(reason);
    if (next === "CRITICAL") {
      state.level = "CRITICAL";
    } else if (next === "WARNING" && state.level === "HEALTHY") {
      state.level = "WARNING";
    }
  };

  if (input.db.status === "down") {
    bump("CRITICAL", "PostgreSQL database unreachable");
  } else if (input.db.status === "degraded") {
    bump("WARNING", `Database latency elevated (${input.db.latencyMs}ms)`);
  }

  if (input.redis.status === "down") {
    bump("CRITICAL", "Redis unreachable");
  } else if (input.redis.status === "degraded") {
    bump("WARNING", `Redis latency elevated (${input.redis.latencyMs}ms)`);
  }

  if (input.resources.cpuPercent >= 95) {
    bump("CRITICAL", `CPU critical (${input.resources.cpuPercent.toFixed(1)}%)`);
  } else if (input.resources.cpuPercent >= 85) {
    bump("WARNING", `CPU high (${input.resources.cpuPercent.toFixed(1)}%)`);
  }

  if (input.resources.memoryPercent >= 95) {
    bump("CRITICAL", `RAM critical (${input.resources.memoryPercent.toFixed(1)}%)`);
  } else if (input.resources.memoryPercent >= 85) {
    bump("WARNING", `RAM high (${input.resources.memoryPercent.toFixed(1)}%)`);
  }

  if (input.resources.diskPercent !== null) {
    if (input.resources.diskPercent >= 95) {
      bump("CRITICAL", `Disk space critical (${input.resources.diskPercent.toFixed(1)}%)`);
    } else if (input.resources.diskPercent >= 85) {
      bump("WARNING", `Disk space high (${input.resources.diskPercent.toFixed(1)}%)`);
    }
  }

  if (input.errorRatePercent >= input.errorRateCriticalPct) {
    bump(
      "CRITICAL",
      `5xx error rate critical (${input.errorRatePercent.toFixed(1)}%)`,
    );
  } else if (input.errorRatePercent >= input.errorRateWarningPct) {
    bump(
      "WARNING",
      `5xx error rate elevated (${input.errorRatePercent.toFixed(1)}%)`,
    );
  }

  for (const fe of input.frontends ?? []) {
    if (fe.status === "down") {
      bump("CRITICAL", `${fe.name} is down`);
    } else if (fe.status === "degraded") {
      bump("WARNING", `${fe.name} degraded (${fe.latencyMs}ms)`);
    }
  }

  for (const tp of input.thirdPartyServices ?? []) {
    if (tp.status === "down") {
      bump("WARNING", `Third-party service down: ${tp.name}`);
    } else if (tp.status === "degraded") {
      bump("WARNING", `Third-party service slow: ${tp.name}`);
    }
  }

  for (const job of input.workerJobs ?? []) {
    if (!job.ok && job.consecutiveFailures >= 3) {
      bump("CRITICAL", `Worker job failing repeatedly: ${job.jobName}`);
    } else if (!job.ok) {
      bump("WARNING", `Worker job failed: ${job.jobName}`);
    }
  }

  const criticalOpen = input.openIncidents.filter(
    (i) => i.severity === "CRITICAL",
  ).length;
  const errorOpen = input.openIncidents.filter(
    (i) => i.severity === "ERROR",
  ).length;

  if (criticalOpen > 0 && state.level !== "CRITICAL") {
    bump("CRITICAL", `${criticalOpen} open CRITICAL incident(s)`);
  } else if (errorOpen > 0 && state.level === "HEALTHY") {
    bump("WARNING", `${errorOpen} open ERROR incident(s)`);
  }

  return { status: state.level, reasons };
}

export function emptyStatusBreakdown(): StatusCodeBreakdown {
  return {
    "200": 0,
    "201": 0,
    "400": 0,
    "401": 0,
    "403": 0,
    "404": 0,
    "422": 0,
    "429": 0,
    "500": 0,
    "502": 0,
    "503": 0,
    other: 0,
  };
}

export function formatRealtimeAlertMessage(params: {
  readonly severity: MonitoringSeverity;
  readonly service: string;
  readonly endpoint?: string | null;
  readonly title: string;
  readonly description: string;
  readonly occurrences: number;
  readonly escalated?: boolean;
  readonly timestamp: Date;
  readonly timeZone?: string;
}): string {
  const icon = severityEmoji(params.severity);
  const escalatedTag = params.escalated ? " [ESCALATED]" : "";
  const lines = [
    `${icon} <b>[${params.severity}${escalatedTag}] ${escapeHtml(params.title)}</b>`,
    ``,
    `<b>Service:</b> ${escapeHtml(params.service)}`,
    ...(params.endpoint
      ? [`<b>Endpoint:</b> <code>${escapeHtml(params.endpoint)}</code>`]
      : []),
    `<b>Severity:</b> ${params.severity}`,
    `<b>Details:</b> ${escapeHtml(params.description)}`,
    ...(params.occurrences > 1
      ? [`<b>Occurrences:</b> ${params.occurrences}`]
      : []),
    `<b>Time:</b> ${escapeHtml(formatTimestamp(params.timestamp, params.timeZone))}`,
  ];
  return lines.join("\n");
}

export function formatResolvedAlertMessage(params: {
  readonly incident: MonitoringIncidentRecord;
  readonly resolvedAt: Date;
  readonly resolutionNote?: string;
  readonly timeZone?: string;
}): string {
  const durationSec = Math.max(
    1,
    Math.round(
      (params.resolvedAt.getTime() - params.incident.firstSeenAt.getTime()) /
        1000,
    ),
  );
  const lines = [
    `✅ <b>[RESOLVED] ${escapeHtml(params.incident.title)}</b>`,
    ``,
    `<b>Service:</b> ${escapeHtml(params.incident.service)}`,
    ...(params.incident.endpoint
      ? [`<b>Endpoint:</b> <code>${escapeHtml(params.incident.endpoint)}</code>`]
      : []),
    `<b>Previous Severity:</b> ${params.incident.severity}`,
    `<b>Duration:</b> ${formatDuration(durationSec)} (${params.incident.occurrences} event${params.incident.occurrences === 1 ? "" : "s"})`,
    ...(params.resolutionNote
      ? [`<b>Note:</b> ${escapeHtml(params.resolutionNote)}`]
      : []),
    `<b>Resolved At:</b> ${escapeHtml(formatTimestamp(params.resolvedAt, params.timeZone))}`,
  ];
  return lines.join("\n");
}

export function formatDailyReportMessage(
  metrics: DailyReportMetrics,
  timeZone = "Africa/Kigali",
): string {
  const statusIcon = healthStatusEmoji(metrics.overallStatus);
  const lines: string[] = [
    `${statusIcon} <b>Eventis Daily Platform Report — ${escapeHtml(metrics.reportDate)}</b>`,
    `<b>Overall Status:</b> <b>${metrics.overallStatus}</b>`,
  ];

  if (metrics.statusReasons.length > 0) {
    lines.push(
      `<b>Attention:</b> ${escapeHtml(metrics.statusReasons.slice(0, 4).join(" · "))}`,
    );
  }

  lines.push(
    ``,
    `<b>📡 API Traffic (Last ${metrics.windowHours}h)</b>`,
    `• Total Requests: <b>${metrics.totalRequests.toLocaleString()}</b>`,
    `• Successful (2xx/3xx): <b>${metrics.successfulRequests.toLocaleString()}</b>`,
    `• Failed (4xx/5xx): <b>${metrics.failedRequests.toLocaleString()}</b> (5xx rate: ${metrics.errorRatePercent.toFixed(2)}%)`,
    `• Avg Latency: <b>${Math.round(metrics.avgLatencyMs)}ms</b>`,
    `• Status Codes: 200=${metrics.statusBreakdown["200"]} | 201=${metrics.statusBreakdown["201"]} | 400=${metrics.statusBreakdown["400"]} | 401=${metrics.statusBreakdown["401"]} | 403=${metrics.statusBreakdown["403"]} | 404=${metrics.statusBreakdown["404"]} | 422=${metrics.statusBreakdown["422"]} | 429=${metrics.statusBreakdown["429"]} | 500=${metrics.statusBreakdown["500"]} | 502=${metrics.statusBreakdown["502"]} | 503=${metrics.statusBreakdown["503"]}`,
  );

  lines.push(``, `<b>🎯 Problematic Endpoints</b>`);
  if (metrics.problematicEndpoints.length === 0) {
    lines.push(`• None — all monitored endpoints operated cleanly.`);
  } else {
    for (const ep of metrics.problematicEndpoints.slice(0, 5)) {
      lines.push(
        `• <code>${escapeHtml(ep.endpointKey)}</code> — ${ep.serverErrorCount}x 5xx / ${ep.clientErrorCount}x 4xx (${ep.errorRatePercent.toFixed(1)}%, avg ${Math.round(ep.avgLatencyMs)}ms)`,
      );
    }
  }

  lines.push(
    ``,
    `<b>🐞 Errors Recorded (Last 24h)</b>`,
    `• Total Errors: <b>${metrics.errorsRecorded24h}</b> (Critical: ${metrics.criticalErrors24h})`,
  );
  if (metrics.recentErrors.length > 0) {
    for (const err of metrics.recentErrors.slice(0, 4)) {
      lines.push(
        `• [${err.severity}] ${escapeHtml(err.service)}${err.endpoint ? ` (${escapeHtml(err.endpoint)})` : ""}: ${escapeHtml(err.message.slice(0, 120))}`,
      );
    }
  }

  const r = metrics.resources;
  const diskText =
    r.diskPercent !== null && r.diskUsedGb !== null && r.diskTotalGb !== null
      ? `${r.diskUsedGb.toFixed(1)}/${r.diskTotalGb.toFixed(1)} GB (${r.diskPercent.toFixed(1)}%)`
      : "n/a";
  lines.push(
    ``,
    `<b>🖥️ Server &amp; Database Health</b>`,
    `• CPU: <b>${r.cpuPercent.toFixed(1)}%</b> (${r.cpuCores} cores, load ${r.loadAvg1m.toFixed(2)})`,
    `• RAM: <b>${r.memoryUsedMb}/${r.memoryTotalMb} MB (${r.memoryPercent.toFixed(1)}%)</b> · Heap: ${r.heapUsedMb} MB`,
    `• Disk: <b>${diskText}</b>`,
    `• Uptime: <b>${formatDuration(r.processUptimeSeconds)}</b>`,
    `• PostgreSQL: <b>${metrics.database.status.toUpperCase()}</b> (${metrics.database.latencyMs}ms${metrics.database.activeConnections !== undefined ? `, ${metrics.database.activeConnections} conns` : ""})`,
    `• Redis: <b>${metrics.redis.status.toUpperCase()}</b> (${metrics.redis.latencyMs}ms)`,
  );

  const p = metrics.payments;
  lines.push(
    ``,
    `<b>💳 Payments &amp; Transactions (24h)</b>`,
    `• Subscription Intents: ${p.intentsSucceeded} succeeded / ${p.intentsFailed} failed / ${p.intentsPending} pending`,
    `• Ticket Orders: ${p.ticketOrdersConfirmed} confirmed / ${p.ticketOrdersFailed} failed`,
    `• Live Coin Purchases: ${p.liveCoinPurchasesSucceeded} succeeded / ${p.liveCoinPurchasesFailed} failed`,
    `• Manual Receipts Pending Review: ${p.manualSubmissionsPending}`,
    `• Total Settled Volume: <b>${escapeHtml(p.totalVolumeMinor)} ${escapeHtml(p.currency)}</b>`,
  );

  const a = metrics.activity;
  lines.push(
    ``,
    `<b>👥 Platform Activity (24h)</b>`,
    `• New Users: <b>${a.newUsers}</b> (Total: ${a.totalUsers.toLocaleString()})`,
    `• New Events Published: <b>${a.newEvents}</b>`,
    `• New Organiser Applications: <b>${a.newOrganiserApplications}</b>`,
    `• Auth Failures: ${a.failedAuthEvents} · Security Events: ${a.securityEvents}`,
  );

  const external = [...metrics.frontends, ...metrics.thirdPartyServices];
  lines.push(``, `<b>🌐 Services &amp; Integrations</b>`);
  if (external.length === 0) {
    lines.push(`• No external services configured.`);
  } else {
    for (const svc of external) {
      const dot =
        svc.status === "up"
          ? "🟢"
          : svc.status === "degraded"
            ? "🟡"
            : svc.status === "down"
              ? "🔴"
              : "⚪";
      lines.push(
        `• ${dot} ${escapeHtml(svc.name)}: ${svc.status.toUpperCase()}${svc.status !== "not_configured" ? ` (${svc.latencyMs}ms)` : ""}`,
      );
    }
  }

  lines.push(``, `<b>📌 Outstanding Issues</b>`);
  if (metrics.openIncidents.length === 0) {
    lines.push(`• None — all systems operating normally.`);
  } else {
    for (const inc of metrics.openIncidents.slice(0, 6)) {
      lines.push(
        `• ${severityEmoji(inc.severity)} [${inc.severity}] ${escapeHtml(inc.title)} (${inc.occurrences}x)`,
      );
    }
  }

  lines.push(
    ``,
    `<i>Generated: ${escapeHtml(formatTimestamp(new Date(metrics.generatedAt), timeZone))}</i>`,
  );

  return lines.join("\n");
}

export function formatTelegramHelp(): string {
  return [
    `🤖 <b>Eventis Platform Monitoring Commands</b>`,
    ``,
    `/status — Current platform health &amp; active issues`,
    `/apis — API endpoint monitoring &amp; status code overview`,
    `/errors — Recent system errors &amp; open incidents`,
    `/server — CPU, RAM, Disk &amp; runtime resource metrics`,
    `/database — PostgreSQL health, latency &amp; connections`,
    `/payments — Payment gateway &amp; 24h transaction summary`,
    `/uptime — API &amp; host uptime and 24h availability`,
    `/report — Generate &amp; send a full platform report now`,
    `/help — Show this command list`,
  ].join("\n");
}

export function formatServerCommand(
  resources: SystemResourceMetrics,
  runtime: string,
): string {
  const disk =
    resources.diskPercent !== null &&
    resources.diskUsedGb !== null &&
    resources.diskTotalGb !== null
      ? `${resources.diskUsedGb.toFixed(1)} / ${resources.diskTotalGb.toFixed(1)} GB (${resources.diskPercent.toFixed(1)}%)`
      : "Not available";

  return [
    `🖥️ <b>Server Resources</b>`,
    ``,
    `• <b>CPU Usage:</b> ${resources.cpuPercent.toFixed(1)}% (${resources.cpuCores} cores)`,
    `• <b>Load Average:</b> ${resources.loadAvg1m.toFixed(2)} / ${resources.loadAvg5m.toFixed(2)} / ${resources.loadAvg15m.toFixed(2)}`,
    `• <b>System RAM:</b> ${resources.memoryUsedMb} / ${resources.memoryTotalMb} MB (${resources.memoryPercent.toFixed(1)}%)`,
    `• <b>Process Memory:</b> RSS ${resources.rssMb} MB · Heap ${resources.heapUsedMb}/${resources.heapTotalMb} MB`,
    `• <b>Disk Space:</b> ${disk}`,
    `• <b>Runtime:</b> ${escapeHtml(runtime)}`,
    `• <b>Process Uptime:</b> ${formatDuration(resources.processUptimeSeconds)}`,
  ].join("\n");
}

export function formatDatabaseCommand(
  db: DependencyCheckResult & { readonly activeConnections?: number },
  redis: DependencyCheckResult,
): string {
  const dbDot = db.status === "up" ? "🟢" : db.status === "degraded" ? "🟡" : "🔴";
  const rdDot =
    redis.status === "up" ? "🟢" : redis.status === "degraded" ? "🟡" : "🔴";
  return [
    `🗄️ <b>Database &amp; Cache Health</b>`,
    ``,
    `${dbDot} <b>PostgreSQL:</b> ${db.status.toUpperCase()} (${db.latencyMs}ms)`,
    ...(db.activeConnections !== undefined
      ? [`• Active Connections: <b>${db.activeConnections}</b>`]
      : []),
    ...(db.detail ? [`• Detail: ${escapeHtml(db.detail)}`] : []),
    ``,
    `${rdDot} <b>Redis:</b> ${redis.status.toUpperCase()} (${redis.latencyMs}ms)`,
    ...(redis.detail ? [`• Detail: ${escapeHtml(redis.detail)}`] : []),
  ].join("\n");
}

export function formatApisCommand(params: {
  readonly registeredCount: number;
  readonly totalRequests24h: number;
  readonly errorRatePercent: number;
  readonly breakdown: StatusCodeBreakdown;
  readonly problematic: readonly EndpointStatsSummary[];
  readonly slowest: readonly EndpointStatsSummary[];
}): string {
  const lines = [
    `📡 <b>API Endpoint Monitoring (Last 24h)</b>`,
    ``,
    `• Registered Critical Endpoints: <b>${params.registeredCount}</b>`,
    `• Total Requests: <b>${params.totalRequests24h.toLocaleString()}</b>`,
    `• 5xx Error Rate: <b>${params.errorRatePercent.toFixed(2)}%</b>`,
    `• Statuses: 200=${params.breakdown["200"]} | 201=${params.breakdown["201"]} | 400=${params.breakdown["400"]} | 401=${params.breakdown["401"]} | 403=${params.breakdown["403"]} | 404=${params.breakdown["404"]} | 422=${params.breakdown["422"]} | 429=${params.breakdown["429"]} | 500=${params.breakdown["500"]} | 502=${params.breakdown["502"]} | 503=${params.breakdown["503"]}`,
  ];

  lines.push(``, `<b>Problematic Endpoints:</b>`);
  if (params.problematic.length === 0) {
    lines.push(`• None — all endpoints healthy.`);
  } else {
    for (const ep of params.problematic.slice(0, 5)) {
      lines.push(
        `• <code>${escapeHtml(ep.endpointKey)}</code> — ${ep.serverErrorCount}x 5xx (${ep.errorRatePercent.toFixed(1)}%)`,
      );
    }
  }

  if (params.slowest.length > 0) {
    lines.push(``, `<b>Slowest Endpoints (avg latency):</b>`);
    for (const ep of params.slowest.slice(0, 4)) {
      lines.push(
        `• <code>${escapeHtml(ep.endpointKey)}</code> — avg ${Math.round(ep.avgLatencyMs)}ms (max ${ep.maxLatencyMs}ms)`,
      );
    }
  }

  return lines.join("\n");
}

export function formatErrorsCommand(params: {
  readonly openIncidents: readonly MonitoringIncidentRecord[];
  readonly recentLogs: readonly MonitoringEventLogRecord[];
  readonly timeZone?: string;
}): string {
  const lines = [`🐞 <b>Recent System Errors &amp; Open Incidents</b>`];

  lines.push(``, `<b>Open Incidents (${params.openIncidents.length}):</b>`);
  if (params.openIncidents.length === 0) {
    lines.push(`• No open incidents.`);
  } else {
    for (const inc of params.openIncidents.slice(0, 6)) {
      lines.push(
        `• ${severityEmoji(inc.severity)} <b>[${inc.severity}]</b> ${escapeHtml(inc.title)}${inc.endpoint ? ` (<code>${escapeHtml(inc.endpoint)}</code>)` : ""} — ${inc.occurrences}x`,
      );
    }
  }

  lines.push(``, `<b>Latest Error Events:</b>`);
  if (params.recentLogs.length === 0) {
    lines.push(`• No recent errors logged.`);
  } else {
    for (const log of params.recentLogs.slice(0, 6)) {
      lines.push(
        `• ${severityEmoji(log.severity)} [${log.category}] ${escapeHtml(log.service)}: ${escapeHtml(log.message.slice(0, 120))} <i>(${escapeHtml(formatTimestamp(log.createdAt, params.timeZone))})</i>`,
      );
    }
  }

  return lines.join("\n");
}

export function formatPaymentsCommand(params: {
  readonly summary: PaymentActivitySummary;
  readonly gatewayChecks: readonly DependencyCheckResult[];
}): string {
  const p = params.summary;
  const lines = [
    `💳 <b>Payment Service Monitoring (Last 24h)</b>`,
    ``,
    `<b>Gateway Connectivity:</b>`,
  ];
  if (params.gatewayChecks.length === 0) {
    lines.push(`• No external payment gateways enabled.`);
  } else {
    for (const g of params.gatewayChecks) {
      const dot =
        g.status === "up"
          ? "🟢"
          : g.status === "degraded"
            ? "🟡"
            : g.status === "down"
              ? "🔴"
              : "⚪";
      lines.push(
        `• ${dot} ${escapeHtml(g.name)}: ${g.status.toUpperCase()}${g.status !== "not_configured" ? ` (${g.latencyMs}ms)` : ""}`,
      );
    }
  }

  lines.push(
    ``,
    `<b>24h Transaction Activity:</b>`,
    `• Subscription Intents: <b>${p.intentsSucceeded}</b> succeeded · <b>${p.intentsFailed}</b> failed · ${p.intentsPending} pending`,
    `• Ticket Orders: <b>${p.ticketOrdersConfirmed}</b> confirmed · <b>${p.ticketOrdersFailed}</b> failed`,
    `• Live Coin Purchases: <b>${p.liveCoinPurchasesSucceeded}</b> succeeded · <b>${p.liveCoinPurchasesFailed}</b> failed`,
    `• Pending Manual Receipts: <b>${p.manualSubmissionsPending}</b>`,
    `• Settled Volume (24h): <b>${escapeHtml(p.totalVolumeMinor)} ${escapeHtml(p.currency)}</b>`,
  );

  return lines.join("\n");
}
