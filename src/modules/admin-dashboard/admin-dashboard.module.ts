import { Module } from "@nestjs/common";

import { AuthGuard } from "../../common/guards/auth.guard.js";
import { RolesGuard } from "../../common/guards/roles.guard.js";
import { PrismaModule } from "../../infrastructure/database/prisma.module.js";
import { StorageModule } from "../../infrastructure/storage/storage.module.js";
import { ChatModule } from "../chat/index.js";
import { PlatformModule } from "../platform/index.js";
import { TicketingModule } from "../ticketing/index.js";

import { AdminDashboardController } from "./api/admin-dashboard.controller.js";
import { ChatManagementController } from "./api/chat-management.controller.js";
import { ConsoleSettingsController } from "./api/console-settings.controller.js";
import { PlatformMonitorController } from "./api/platform-monitor.controller.js";
import { AdminDashboardService } from "./application/admin-dashboard.service.js";
import { ChatManagementService } from "./application/chat-management.service.js";
import { ConsoleSettingsService } from "./application/console-settings.service.js";
import { PlatformMonitorService } from "./application/platform-monitor.service.js";
import { AdminDashboardRepository } from "./infrastructure/admin-dashboard.repository.js";
import { ConsoleSettingsRepository } from "./infrastructure/console-settings.repository.js";
import { PlatformMonitorRepository } from "./infrastructure/platform-monitor.repository.js";

@Module({
  imports: [PrismaModule, StorageModule, PlatformModule, ChatModule, TicketingModule],
  controllers: [
    AdminDashboardController,
    ConsoleSettingsController,
    ChatManagementController,
    PlatformMonitorController,
  ],
  providers: [
    AuthGuard,
    RolesGuard,
    AdminDashboardRepository,
    ConsoleSettingsRepository,
    PlatformMonitorRepository,
    ConsoleSettingsService,
    AdminDashboardService,
    ChatManagementService,
    PlatformMonitorService,
  ],
})
export class AdminDashboardModule {}
