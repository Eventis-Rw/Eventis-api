import { Module } from "@nestjs/common";

import { ConfigModule } from "../../../config/config.module.js";

import { PaypackSubscriptionsPaymentProvider } from "./paypack-subscriptions-payment.provider.js";
import {
  SUBSCRIPTIONS_PAYPACK_CLIENT,
  subscriptionsPaypackClientProvider,
} from "./subscriptions-paypack-client.provider.js";

/**
 * The automatic-payment Paypack application dedicated to Organiser and FindLove
 * subscriptions — entirely separate credentials, client instance and webhook secret
 * from the Live-coins Paypack application (see ../paypack/paypack.module.ts).
 */
@Module({
  imports: [ConfigModule],
  providers: [subscriptionsPaypackClientProvider, PaypackSubscriptionsPaymentProvider],
  exports: [SUBSCRIPTIONS_PAYPACK_CLIENT, PaypackSubscriptionsPaymentProvider],
})
export class PaypackSubscriptionsModule {}
