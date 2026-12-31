import type { IncomingMessage } from "node:http";

import { Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";

import { ConfigModule } from "./config/config.module.js";
import { ENV, type Env } from "./config/env.js";
import { PrismaModule } from "./infrastructure/database/prisma.module.js";
import { StorageModule } from "./infrastructure/storage/storage.module.js";
import { AdminDashboardModule } from "./modules/admin-dashboard/index.js";
import { AnalyticsModule } from "./modules/analytics/index.js";
import { AssistantModule } from "./modules/assistant/index.js";
import { ChatModule } from "./modules/chat/index.js";
import { EngagementModule } from "./modules/engagement/index.js";
import { EventInstallmentsModule } from "./modules/event-installments/index.js";
import { EventsModule } from "./modules/events/index.js";
import { FindLoveModule } from "./modules/findlove/index.js";
import { IdentityModule } from "./modules/identity/index.js";
import { LiveModule } from "./modules/live/live.module.js";
import { MonitoringModule } from "./modules/monitoring/index.js";
import { OrganisationsModule } from "./modules/organisations/index.js";
import { PaymentsModule } from "./modules/payments/index.js";
import { PlatformModule } from "./modules/platform/index.js";
import { SettingsModule } from "./modules/settings/index.js";
import { SupportModule } from "./modules/support/index.js";
import { TicketingModule } from "./modules/ticketing/index.js";

@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: Env) => ({
        pinoHttp: {
          level: env.LOG_LEVEL,

          ...(env.NODE_ENV === "development"
            ? { transport: { target: "pino-pretty" } }
            : {}),

          redact: {
            paths: [
              "req.headers.authorization",
              "req.headers.cookie",
              'req.headers["idempotency-key"]',
              'req.headers["x-telegram-bot-api-secret-token"]',
              "req.body.phone",
              "req.body.password",
              "req.body.adminPassword",
              "req.body.code",
              "req.body.payerPhone",
              "req.body.refreshToken",
              'res.headers["set-cookie"]',
            ],
            censor: "[redacted]",
          },
          customProps: (req: IncomingMessage & { id?: string }) => ({
            requestId: req.id,
          }),

          autoLogging: {
            ignore: (req: IncomingMessage) => req.url === "/healthz",
          },
        },
      }),
    }),
    PrismaModule,
    StorageModule,
    PlatformModule,
    IdentityModule,
    EventsModule,
    EventInstallmentsModule,
    ChatModule,
    PaymentsModule,
    EngagementModule,
    OrganisationsModule,
    SettingsModule,
    LiveModule,
    AnalyticsModule,
    FindLoveModule,
    SupportModule,
    AssistantModule,
    AdminDashboardModule,
    TicketingModule,
    MonitoringModule,
  ],
})
export class AppModule {}
