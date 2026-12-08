import { Module } from "@nestjs/common";

import { PaypackModule } from "../../../infrastructure/payment-gateways/paypack/index.js";
import { PlatformModule } from "../../platform/index.js";

import { AdminWithdrawalsController, WithdrawalsController } from "./api/withdrawals.controller.js";
import { WithdrawalsService } from "./application/withdrawals.service.js";
import { WithdrawalsRepository } from "./infrastructure/withdrawals.repository.js";

@Module({
  imports: [PaypackModule, PlatformModule],
  controllers: [WithdrawalsController, AdminWithdrawalsController],
  providers: [WithdrawalsService, WithdrawalsRepository],
  exports: [WithdrawalsService],
})
export class WithdrawalsModule {}
