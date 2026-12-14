import { ENV, type Env } from "../../../config/env.js";
import { PaypackClientService } from "../paypack/paypack-client.service.js";

export const SUBSCRIPTIONS_PAYPACK_CLIENT = Symbol("SUBSCRIPTIONS_PAYPACK_CLIENT");

/**
 * Builds a second, fully independent `PaypackClientService` instance for the
 * subscriptions Paypack application — its own client id/secret/webhook mode, entirely
 * separate from the Live-coins Paypack application in `../paypack/paypack.module.ts`.
 * Constructed directly (not via Nest's class-token resolution) since both instances
 * share the same class but must never share credentials or a token cache.
 */
export const subscriptionsPaypackClientProvider = {
  provide: SUBSCRIPTIONS_PAYPACK_CLIENT,
  inject: [ENV],
  useFactory: (env: Env): PaypackClientService =>
    new PaypackClientService({
      clientId: env.PAYPACK_SUBSCRIPTIONS_CLIENT_ID,
      clientSecret: env.PAYPACK_SUBSCRIPTIONS_CLIENT_SECRET,
      baseUrl: env.PAYPACK_SUBSCRIPTIONS_BASE_URL,
      webhookMode: env.PAYPACK_SUBSCRIPTIONS_WEBHOOK_MODE,
    }),
};
