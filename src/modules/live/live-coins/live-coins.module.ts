import { Module } from "@nestjs/common";

import { StorageModule } from "../../../infrastructure/storage/storage.module.js";

import {
  AdminLiveCoinsController,
  AdminLiveGiftsController,
  AdminLiveWalletsController,
  LiveCoinsController,
  LiveGiftsController,
} from "./api/live-coins.controller.js";
import { LiveCoinsAdminService } from "./application/live-coins-admin.service.js";
import { LiveCoinsService } from "./application/live-coins.service.js";
import { LiveCoinsRepository } from "./infrastructure/live-coins.repository.js";

@Module({
  imports: [StorageModule],
  controllers: [
    LiveCoinsController,
    LiveGiftsController,
    AdminLiveCoinsController,
    AdminLiveGiftsController,
    AdminLiveWalletsController,
  ],
  providers: [LiveCoinsService, LiveCoinsAdminService, LiveCoinsRepository],
  exports: [LiveCoinsService],
})
export class LiveCoinsModule {}
