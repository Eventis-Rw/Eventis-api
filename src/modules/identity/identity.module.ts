import { Module } from "@nestjs/common";

import { RolesGuard } from "../../common/guards/roles.guard.js";
import { ENV, type Env } from "../../config/env.js";
import { EmailModule } from "../../infrastructure/email/email.module.js";
import { StorageModule } from "../../infrastructure/storage/storage.module.js";
import { PlatformModule } from "../platform/index.js";

import { AdminUsersController } from "./api/admin-users.controller.js";
import { AuthController } from "./api/auth.controller.js";
import { JwtAuthGuard } from "./api/jwt-auth.guard.js";
import { UsersController } from "./api/users.controller.js";
import { AccountTypeService } from "./application/account-type.service.js";
import { AdminLoginService } from "./application/admin-login.service.js";
import { AdminUsersService } from "./application/admin-users.service.js";
import { AlternativeAuthService } from "./application/alternative-auth.service.js";
import { GetMeService } from "./application/get-me.service.js";
import { LoginService } from "./application/login.service.js";
import { LogoutService } from "./application/logout.service.js";
import { LookupUsersService } from "./application/lookup-users.service.js";
import { RefreshTokenService } from "./application/refresh-token.service.js";
import { RequestOtpService } from "./application/request-otp.service.js";
import { UpdateProfileService } from "./application/update-profile.service.js";
import { VerifyAccessTokenService } from "./application/verify-access-token.service.js";
import { VerifyOtpService } from "./application/verify-otp.service.js";
import { AdminAuthRepository } from "./infrastructure/admin-auth.repository.js";
import {
  OtpRepository,
  RefreshSessionRepository,
  UserRepository,
} from "./infrastructure/identity.repository.js";
import { AfricasTalkingSmsProvider } from "./infrastructure/sms/africas-talking.provider.js";
import { FakeSmsProvider } from "./infrastructure/sms/fake-sms.provider.js";
import {
  MetaWhatsAppOtpProvider,
  WhatsAppWithSmsFallbackProvider,
} from "./infrastructure/sms/meta-whatsapp.provider.js";
import { SMS_PROVIDER } from "./infrastructure/sms/sms-provider.js";
import { TokenService } from "./infrastructure/token.service.js";

@Module({
  imports: [PlatformModule, StorageModule, EmailModule],
  controllers: [AuthController, UsersController, AdminUsersController],
  providers: [
    RequestOtpService,
    VerifyOtpService,
    RefreshTokenService,
    LogoutService,
    GetMeService,
    AccountTypeService,
    AdminUsersService,
    LoginService,
    AdminLoginService,
    AdminAuthRepository,
    AlternativeAuthService,
    UpdateProfileService,
    LookupUsersService,
    VerifyAccessTokenService,
    OtpRepository,
    UserRepository,
    RefreshSessionRepository,
    TokenService,
    JwtAuthGuard,
    RolesGuard,
    FakeSmsProvider,
    AfricasTalkingSmsProvider,
    MetaWhatsAppOtpProvider,
    WhatsAppWithSmsFallbackProvider,
    {
      provide: SMS_PROVIDER,
      inject: [
        ENV,
        FakeSmsProvider,
        AfricasTalkingSmsProvider,
        MetaWhatsAppOtpProvider,
        WhatsAppWithSmsFallbackProvider,
      ],
      useFactory: (
        env: Env,
        fake: FakeSmsProvider,
        at: AfricasTalkingSmsProvider,
        whatsapp: MetaWhatsAppOtpProvider,
        whatsappWithSmsFallback: WhatsAppWithSmsFallbackProvider,
      ) => {
        switch (env.SMS_PROVIDER) {
          case "africas_talking":
            return at;
          case "whatsapp_meta":
            return whatsapp;
          case "whatsapp_with_sms_fallback":
            return whatsappWithSmsFallback;
          default:
            return fake;
        }
      },
    },
  ],
  exports: [
    UpdateProfileService,
    RequestOtpService,
    VerifyOtpService,
    RefreshTokenService,
    LogoutService,
    GetMeService,
    AccountTypeService,
    LookupUsersService,
    VerifyAccessTokenService,
    TokenService,
    JwtAuthGuard,
    FakeSmsProvider,
    SMS_PROVIDER,
  ],
})
export class IdentityModule {}
