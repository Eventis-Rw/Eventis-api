import { Module } from "@nestjs/common";

import { AuthGuard } from "../../common/guards/auth.guard.js";
import { RolesGuard } from "../../common/guards/roles.guard.js";
import { ConfigModule } from "../../config/config.module.js";
import { PrismaModule } from "../../infrastructure/database/prisma.module.js";
import { EmailModule } from "../../infrastructure/email/email.module.js";
import { StorageModule } from "../../infrastructure/storage/storage.module.js";
import { PlatformModule } from "../platform/index.js";

import { AdminMembershipController } from "./api/admin-membership.controller.js";
import { FindLoveController } from "./api/findlove.controller.js";
import { AdminMembershipService } from "./application/admin-membership.service.js";
import { FindLoveChatService } from "./application/findlove-chat.service.js";
import { FindLoveNotificationService } from "./application/findlove-notification.service.js";
import { FindLovePasscodeResetService } from "./application/findlove-passcode-reset.service.js";
import { FindLoveService } from "./application/findlove.service.js";
import { AdminMembershipRepository } from "./infrastructure/admin-membership.repository.js";
import { FindLoveChatRepository } from "./infrastructure/findlove-chat.repository.js";
import { FindLoveNotificationRepository } from "./infrastructure/findlove-notification.repository.js";
import { FindLoveRepository } from "./infrastructure/findlove.repository.js";

@Module({
  imports: [PrismaModule, PlatformModule, ConfigModule, StorageModule, EmailModule],
  controllers: [FindLoveController, AdminMembershipController],
  providers: [
    AuthGuard,
    RolesGuard,
    FindLoveService,
    FindLoveRepository,
    FindLovePasscodeResetService,
    AdminMembershipService,
    AdminMembershipRepository,
    FindLoveChatService,
    FindLoveChatRepository,
    FindLoveNotificationService,
    FindLoveNotificationRepository,
  ],
  exports: [FindLoveService],
})
export class FindLoveModule {}
