import { Module } from "@nestjs/common";

import { AuthGuard } from "../../common/guards/auth.guard.js";
import { RolesGuard } from "../../common/guards/roles.guard.js";
import { PrismaModule } from "../../infrastructure/database/prisma.module.js";
import { EmailModule } from "../../infrastructure/email/email.module.js";
import { NotificationsModule } from "../../infrastructure/notifications/notifications.module.js";
import { StorageModule } from "../../infrastructure/storage/storage.module.js";
import { FindLoveModule } from "../findlove/index.js";
import { IdentityModule } from "../identity/index.js";
import { OrganisationsModule } from "../organisations/index.js";
import { PlatformModule } from "../platform/index.js";

import { AccountReactivationController } from "./api/account-reactivation.controller.js";
import { SettingsController } from "./api/settings.controller.js";
import { AccountPurgeService } from "./application/account-purge.service.js";
import { AccountReactivationService } from "./application/account-reactivation.service.js";
import { LocationNotificationService } from "./application/location-notification.service.js";
import { PushDeliveryService } from "./application/push-delivery.service.js";
import { SettingsService } from "./application/settings.service.js";
import { SettingsRepository } from "./infrastructure/settings.repository.js";

@Module({
  imports: [
    PrismaModule,
    IdentityModule,
    PlatformModule,
    EmailModule,
    StorageModule,
    OrganisationsModule,
    FindLoveModule,
    NotificationsModule,
  ],
  controllers: [SettingsController, AccountReactivationController],
  providers: [
    AuthGuard,
    RolesGuard,
    SettingsService,
    SettingsRepository,
    PushDeliveryService,
    LocationNotificationService,
    AccountPurgeService,
    AccountReactivationService,
  ],
  exports: [SettingsService, AccountPurgeService],
})
export class SettingsModule {}
