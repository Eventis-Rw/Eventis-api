import { Module } from "@nestjs/common";

import { PaypackModule } from "../../../infrastructure/payment-gateways/paypack/index.js";
import { StorageModule } from "../../../infrastructure/storage/storage.module.js";
import { PlatformModule } from "../../platform/index.js";
import { LiveDirectoryModule } from "../live-directory/index.js";
import { WithdrawalsModule } from "../withdrawals/withdrawals.module.js";

import {
  AdminLiveCoinsController,
  AdminLiveGiftsController,
  AdminLivePurchasesController,
  AdminLiveReconciliationController,
  AdminLiveWalletsController,
  LiveCoinsController,
  LiveGiftsController,
} from "./api/live-coins.controller.js";
import { LiveCoinsAdminService } from "./application/live-coins-admin.service.js";
import { LiveCoinsReconciliationService } from "./application/live-coins-reconciliation.service.js";
import { LiveCoinsService } from "./application/live-coins.service.js";
import { LiveCoinsRepository } from "./infrastructure/live-coins.repository.js";

@Module({
  imports: [StorageModule, PlatformModule, PaypackModule, LiveDirectoryModule, WithdrawalsModule],
  controllers: [
    LiveCoinsController,
    LiveGiftsController,
    AdminLiveCoinsController,
    AdminLiveGiftsController,
    AdminLiveWalletsController,
    AdminLivePurchasesController,
    AdminLiveReconciliationController,
  ],
  providers: [LiveCoinsService, LiveCoinsAdminService, LiveCoinsReconciliationService, LiveCoinsRepository],
  exports: [LiveCoinsService],
})
export class LiveCoinsModule {}
