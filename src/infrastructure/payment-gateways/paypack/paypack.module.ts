import { Module } from "@nestjs/common";

import { ConfigModule } from "../../../config/config.module.js";
import { ENV, type Env } from "../../../config/env.js";

import {
  PAYPACK_CLIENT_CONFIG,
  PaypackClientService,
  type PaypackClientConfig,
} from "./paypack-client.service.js";

/**
 * Wires PaypackClientService to the Live-coins Paypack application's own credentials.
 * See paypack-subscriptions.module.ts for the fully separate application used by
 * automatic Organiser/FindLove subscription payments — the two never share credentials
 * or a webhook URL.
 */
@Module({
  imports: [ConfigModule],
  providers: [
    PaypackClientService,
    {
      provide: PAYPACK_CLIENT_CONFIG,
      inject: [ENV],
      useFactory: (env: Env): PaypackClientConfig => ({
        clientId: env.PAYPACK_CLIENT_ID,
        clientSecret: env.PAYPACK_CLIENT_SECRET,
        baseUrl: env.PAYPACK_BASE_URL,
        webhookMode: env.PAYPACK_WEBHOOK_MODE,
      }),
    },
  ],
  exports: [PaypackClientService],
})
export class PaypackModule {}
