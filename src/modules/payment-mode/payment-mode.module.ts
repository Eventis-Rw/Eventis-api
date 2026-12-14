import { Module } from "@nestjs/common";

import { ConfigModule } from "../../config/config.module.js";
import { PrismaModule } from "../../infrastructure/database/prisma.module.js";

import { PaymentModeService } from "./application/payment-mode.service.js";
import { PaymentModeRepository } from "./infrastructure/payment-mode.repository.js";

/**
 * Admin-switchable Manual/Automatic payment mode, one row per service
 * (FINDLOVE/ORGANISER). A dependency-free leaf module, like PlatformModule, so both
 * PaymentsModule and OrganisationsModule can import it directly without risking a cycle.
 */
@Module({
  imports: [ConfigModule, PrismaModule],
  providers: [PaymentModeService, PaymentModeRepository],
  exports: [PaymentModeService],
})
export class PaymentModeModule {}
