-- CreateEnum
CREATE TYPE "monitoring_severity" AS ENUM ('INFO', 'WARNING', 'ERROR', 'CRITICAL');

-- CreateEnum
CREATE TYPE "monitoring_health_status" AS ENUM ('HEALTHY', 'WARNING', 'CRITICAL');

-- CreateEnum
CREATE TYPE "monitoring_incident_status" AS ENUM ('OPEN', 'RESOLVED');

-- CreateEnum
CREATE TYPE "monitoring_check_source" AS ENUM ('TRAFFIC', 'SYNTHETIC');

-- CreateEnum
CREATE TYPE "monitoring_event_category" AS ENUM ('API_ERROR', 'PAYMENT', 'AUTH', 'SECURITY', 'DATABASE', 'WORKER', 'SYSTEM', 'THIRD_PARTY', 'ACTIVITY');

-- CreateEnum
CREATE TYPE "monitoring_report_trigger" AS ENUM ('SCHEDULED', 'MANUAL');

-- CreateTable
CREATE TABLE "monitoring_endpoint_checks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "endpoint_key" VARCHAR(180) NOT NULL,
    "method" VARCHAR(12) NOT NULL,
    "path" VARCHAR(160) NOT NULL,
    "category" VARCHAR(40) NOT NULL,
    "source" "monitoring_check_source" NOT NULL DEFAULT 'TRAFFIC',
    "status_code" INTEGER NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "error_message" VARCHAR(500),
    "request_id" VARCHAR(80),
    "checked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "monitoring_endpoint_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "monitoring_incidents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fingerprint" VARCHAR(200) NOT NULL,
    "service" VARCHAR(80) NOT NULL,
    "endpoint" VARCHAR(180),
    "severity" "monitoring_severity" NOT NULL,
    "status" "monitoring_incident_status" NOT NULL DEFAULT 'OPEN',
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT NOT NULL,
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_notified_at" TIMESTAMPTZ(6),
    "resolved_at" TIMESTAMPTZ(6),
    "metadata" JSONB,

    CONSTRAINT "monitoring_incidents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "monitoring_event_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "category" "monitoring_event_category" NOT NULL,
    "severity" "monitoring_severity" NOT NULL,
    "service" VARCHAR(80) NOT NULL,
    "endpoint" VARCHAR(180),
    "status_code" INTEGER,
    "message" TEXT NOT NULL,
    "metadata" JSONB,
    "notified" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "monitoring_event_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "monitoring_health_snapshots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "overall_status" "monitoring_health_status" NOT NULL,
    "cpu_percent" DOUBLE PRECISION NOT NULL,
    "memory_used_mb" INTEGER NOT NULL,
    "memory_total_mb" INTEGER NOT NULL,
    "memory_percent" DOUBLE PRECISION NOT NULL,
    "disk_used_gb" DOUBLE PRECISION,
    "disk_total_gb" DOUBLE PRECISION,
    "disk_percent" DOUBLE PRECISION,
    "db_ok" BOOLEAN NOT NULL,
    "db_latency_ms" INTEGER NOT NULL,
    "redis_ok" BOOLEAN NOT NULL,
    "redis_latency_ms" INTEGER NOT NULL,
    "error_rate_percent" DOUBLE PRECISION NOT NULL,
    "uptime_seconds" INTEGER NOT NULL,
    "checks" JSONB NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "monitoring_health_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "monitoring_daily_reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "report_date" VARCHAR(16) NOT NULL,
    "overall_status" "monitoring_health_status" NOT NULL,
    "summary_text" TEXT NOT NULL,
    "metrics" JSONB NOT NULL,
    "sent_to_telegram" BOOLEAN NOT NULL DEFAULT false,
    "trigger" "monitoring_report_trigger" NOT NULL DEFAULT 'SCHEDULED',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "monitoring_daily_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "monitoring_endpoint_checks_checked_at_idx" ON "monitoring_endpoint_checks"("checked_at");

-- CreateIndex
CREATE INDEX "monitoring_endpoint_checks_endpoint_checked_idx" ON "monitoring_endpoint_checks"("endpoint_key", "checked_at");

-- CreateIndex
CREATE INDEX "monitoring_endpoint_checks_status_checked_idx" ON "monitoring_endpoint_checks"("status_code", "checked_at");

-- CreateIndex
CREATE INDEX "monitoring_endpoint_checks_ok_checked_idx" ON "monitoring_endpoint_checks"("ok", "checked_at");

-- CreateIndex
CREATE INDEX "monitoring_incidents_fingerprint_status_idx" ON "monitoring_incidents"("fingerprint", "status");

-- CreateIndex
CREATE INDEX "monitoring_incidents_status_last_seen_idx" ON "monitoring_incidents"("status", "last_seen_at");

-- CreateIndex
CREATE INDEX "monitoring_incidents_severity_status_idx" ON "monitoring_incidents"("severity", "status");

-- CreateIndex
CREATE INDEX "monitoring_event_logs_created_at_idx" ON "monitoring_event_logs"("created_at");

-- CreateIndex
CREATE INDEX "monitoring_event_logs_category_created_idx" ON "monitoring_event_logs"("category", "created_at");

-- CreateIndex
CREATE INDEX "monitoring_event_logs_severity_created_idx" ON "monitoring_event_logs"("severity", "created_at");

-- CreateIndex
CREATE INDEX "monitoring_health_snapshots_recorded_at_idx" ON "monitoring_health_snapshots"("recorded_at");

-- CreateIndex
CREATE INDEX "monitoring_daily_reports_date_trigger_idx" ON "monitoring_daily_reports"("report_date", "trigger");

-- CreateIndex
CREATE INDEX "monitoring_daily_reports_created_at_idx" ON "monitoring_daily_reports"("created_at");
