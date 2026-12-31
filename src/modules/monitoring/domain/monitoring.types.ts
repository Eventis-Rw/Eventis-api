export const MONITORING_SEVERITIES = [
  "INFO",
  "WARNING",
  "ERROR",
  "CRITICAL",
] as const;
export type MonitoringSeverity = (typeof MONITORING_SEVERITIES)[number];

export const MONITORING_HEALTH_STATUSES = [
  "HEALTHY",
  "WARNING",
  "CRITICAL",
] as const;
export type MonitoringHealthStatus =
  (typeof MONITORING_HEALTH_STATUSES)[number];

export const MONITORING_INCIDENT_STATUSES = ["OPEN", "RESOLVED"] as const;
export type MonitoringIncidentStatus =
  (typeof MONITORING_INCIDENT_STATUSES)[number];

export const MONITORING_CHECK_SOURCES = ["TRAFFIC", "SYNTHETIC"] as const;
export type MonitoringCheckSource = (typeof MONITORING_CHECK_SOURCES)[number];

export const MONITORING_EVENT_CATEGORIES = [
  "API_ERROR",
  "PAYMENT",
  "AUTH",
  "SECURITY",
  "DATABASE",
  "WORKER",
  "SYSTEM",
  "THIRD_PARTY",
  "ACTIVITY",
] as const;
export type MonitoringEventCategory =
  (typeof MONITORING_EVENT_CATEGORIES)[number];

export const MONITORING_REPORT_TRIGGERS = ["SCHEDULED", "MANUAL"] as const;
export type MonitoringReportTrigger =
  (typeof MONITORING_REPORT_TRIGGERS)[number];

export const TRACKED_HTTP_STATUS_CODES = [
  200, 201, 400, 401, 403, 404, 422, 429, 500, 502, 503,
] as const;
export type TrackedHttpStatusCode = (typeof TRACKED_HTTP_STATUS_CODES)[number];

export type EndpointCategory =
  | "platform"
  | "auth"
  | "events"
  | "payments"
  | "ticketing"
  | "users"
  | "organiser"
  | "chat"
  | "live"
  | "findlove"
  | "assistant"
  | "admin"
  | "frontend"
  | "third_party"
  | "other";

export interface RegisteredEndpoint {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
  readonly key: string;
  readonly label: string;
  readonly category: EndpointCategory;
  readonly critical: boolean;
  /** Safe to probe periodically without authentication or side effects. */
  readonly syntheticProbePath?: string;
}

export interface EndpointCheckRecord {
  readonly endpointKey: string;
  readonly method: string;
  readonly path: string;
  readonly category: EndpointCategory;
  readonly source: MonitoringCheckSource;
  readonly statusCode: number;
  readonly latencyMs: number;
  readonly ok: boolean;
  readonly errorMessage?: string | null;
  readonly requestId?: string | null;
  readonly checkedAt: Date;
}

export interface MonitoringIncidentRecord {
  readonly id: string;
  readonly fingerprint: string;
  readonly service: string;
  readonly endpoint: string | null;
  readonly severity: MonitoringSeverity;
  readonly status: MonitoringIncidentStatus;
  readonly title: string;
  readonly description: string;
  readonly occurrences: number;
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date;
  readonly lastNotifiedAt: Date | null;
  readonly resolvedAt: Date | null;
  readonly metadata: Record<string, unknown> | null;
}

export interface MonitoringEventLogRecord {
  readonly id: string;
  readonly category: MonitoringEventCategory;
  readonly severity: MonitoringSeverity;
  readonly service: string;
  readonly endpoint: string | null;
  readonly statusCode: number | null;
  readonly message: string;
  readonly metadata: Record<string, unknown> | null;
  readonly notified: boolean;
  readonly createdAt: Date;
}

export interface SystemResourceMetrics {
  readonly cpuPercent: number;
  readonly cpuCores: number;
  readonly loadAvg1m: number;
  readonly loadAvg5m: number;
  readonly loadAvg15m: number;
  readonly memoryUsedMb: number;
  readonly memoryTotalMb: number;
  readonly memoryPercent: number;
  readonly heapUsedMb: number;
  readonly heapTotalMb: number;
  readonly rssMb: number;
  readonly diskUsedGb: number | null;
  readonly diskTotalGb: number | null;
  readonly diskPercent: number | null;
  readonly processUptimeSeconds: number;
  readonly hostUptimeSeconds: number;
}

export interface DependencyCheckResult {
  readonly name: string;
  readonly category:
    | "database"
    | "redis"
    | "frontend"
    | "api"
    | "payment"
    | "third_party";
  readonly status: "up" | "degraded" | "down" | "not_configured";
  readonly latencyMs: number;
  readonly statusCode?: number;
  readonly detail?: string;
  readonly checkedAt: string;
}

export interface WorkerJobStatus {
  readonly jobName: string;
  readonly ok: boolean;
  readonly lastRunAt: string;
  readonly durationMs: number;
  readonly consecutiveFailures: number;
  readonly lastError?: string;
}

export interface EndpointStatsSummary {
  readonly endpointKey: string;
  readonly method: string;
  readonly path: string;
  readonly category: string;
  readonly totalRequests: number;
  readonly successCount: number;
  readonly clientErrorCount: number;
  readonly serverErrorCount: number;
  readonly errorRatePercent: number;
  readonly avgLatencyMs: number;
  readonly maxLatencyMs: number;
  readonly lastStatusCode: number;
  readonly lastCheckedAt: string;
}

export interface StatusCodeBreakdown {
  readonly "200": number;
  readonly "201": number;
  readonly "400": number;
  readonly "401": number;
  readonly "403": number;
  readonly "404": number;
  readonly "422": number;
  readonly "429": number;
  readonly "500": number;
  readonly "502": number;
  readonly "503": number;
  readonly other: number;
}

export interface PaymentActivitySummary {
  readonly intentsTotal: number;
  readonly intentsSucceeded: number;
  readonly intentsFailed: number;
  readonly intentsPending: number;
  readonly ticketOrdersConfirmed: number;
  readonly ticketOrdersFailed: number;
  readonly liveCoinPurchasesSucceeded: number;
  readonly liveCoinPurchasesFailed: number;
  readonly manualSubmissionsPending: number;
  readonly totalVolumeMinor: string;
  readonly currency: string;
}

export interface PlatformActivitySummary {
  readonly newUsers: number;
  readonly totalUsers: number;
  readonly newEvents: number;
  readonly newTicketOrders: number;
  readonly newOrganiserApplications: number;
  readonly failedAuthEvents: number;
  readonly securityEvents: number;
}

export interface DailyReportMetrics {
  readonly reportDate: string;
  readonly generatedAt: string;
  readonly windowHours: number;
  readonly overallStatus: MonitoringHealthStatus;
  readonly statusReasons: readonly string[];
  readonly totalRequests: number;
  readonly successfulRequests: number;
  readonly failedRequests: number;
  readonly errorRatePercent: number;
  readonly avgLatencyMs: number;
  readonly statusBreakdown: StatusCodeBreakdown;
  readonly problematicEndpoints: readonly EndpointStatsSummary[];
  readonly consistentlyFailingEndpoints: readonly EndpointStatsSummary[];
  readonly errorsRecorded24h: number;
  readonly criticalErrors24h: number;
  readonly recentErrors: readonly {
    readonly severity: MonitoringSeverity;
    readonly service: string;
    readonly endpoint: string | null;
    readonly message: string;
    readonly createdAt: string;
  }[];
  readonly resources: SystemResourceMetrics;
  readonly database: DependencyCheckResult & { readonly activeConnections?: number };
  readonly redis: DependencyCheckResult;
  readonly frontends: readonly DependencyCheckResult[];
  readonly thirdPartyServices: readonly DependencyCheckResult[];
  readonly workerJobs: readonly WorkerJobStatus[];
  readonly payments: PaymentActivitySummary;
  readonly activity: PlatformActivitySummary;
  readonly openIncidents: readonly {
    readonly fingerprint: string;
    readonly severity: MonitoringSeverity;
    readonly service: string;
    readonly endpoint: string | null;
    readonly title: string;
    readonly occurrences: number;
    readonly firstSeenAt: string;
  }[];
}

export interface DailyReportRecord {
  readonly id: string;
  readonly reportDate: string;
  readonly overallStatus: MonitoringHealthStatus;
  readonly summaryText: string;
  readonly metrics: DailyReportMetrics;
  readonly sentToTelegram: boolean;
  readonly trigger: MonitoringReportTrigger;
  readonly createdAt: Date;
}
