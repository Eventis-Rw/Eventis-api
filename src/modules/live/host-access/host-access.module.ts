import { Module } from "@nestjs/common";

import { PushModule } from "../../../infrastructure/push/push.module.js";
import { PlatformModule } from "../../platform/platform.module.js";
import { SettingsModule } from "../../settings/index.js";

import {
  AdminLiveHostRequestsController,
  LiveHostAccessController,
  LiveHostRequestsController,
} from "./api/live-host-access.controller.js";
import { LiveHostAccessService } from "./application/live-host-access.service.js";
import { HostAccessRateLimiter } from "./infrastructure/host-access-rate-limiter.js";
import { LiveHostAccessRepository } from "./infrastructure/live-host-access.repository.js";

@Module({
  imports: [PlatformModule, PushModule, SettingsModule],
  controllers: [
    LiveHostAccessController,
    LiveHostRequestsController,
    AdminLiveHostRequestsController,
  ],
  providers: [LiveHostAccessService, LiveHostAccessRepository, HostAccessRateLimiter],
  exports: [LiveHostAccessService],
})
export class HostAccessModule {}
