import { Module } from "@nestjs/common";

import { AuthGuard } from "../../common/guards/auth.guard.js";
import { RolesGuard } from "../../common/guards/roles.guard.js";
import { PrismaModule } from "../../infrastructure/database/prisma.module.js";
import { PlatformModule } from "../platform/index.js";

import { MonitoringController } from "./api/monitoring.controller.js";
import { MonitoringAlertService } from "./application/monitoring-alert.service.js";
import { MonitoringDashboardService } from "./application/monitoring-dashboard.service.js";
import { MonitoringHealthService } from "./application/monitoring-health.service.js";
import { MonitoringReportService } from "./application/monitoring-report.service.js";
import { MonitoringTelemetryService } from "./application/monitoring-telemetry.service.js";
import { TelegramBotService } from "./application/telegram-bot.service.js";
import { DependencyProbeClient } from "./infrastructure/dependency-probe.client.js";
import { MonitoringRepository } from "./infrastructure/monitoring.repository.js";
import { SystemMetricsCollector } from "./infrastructure/system-metrics.collector.js";
import { TelegramClient } from "./infrastructure/telegram.client.js";

@Module({
  imports: [PrismaModule, PlatformModule],
  controllers: [MonitoringController],
  providers: [
    AuthGuard,
    RolesGuard,
    TelegramClient,
    SystemMetricsCollector,
    DependencyProbeClient,
    MonitoringRepository,
    MonitoringAlertService,
    MonitoringTelemetryService,
    MonitoringHealthService,
    MonitoringReportService,
    TelegramBotService,
    MonitoringDashboardService,
  ],
  exports: [
    MonitoringAlertService,
    MonitoringTelemetryService,
    MonitoringHealthService,
    MonitoringReportService,
    TelegramBotService,
    MonitoringDashboardService,
  ],
})
export class MonitoringModule {}
