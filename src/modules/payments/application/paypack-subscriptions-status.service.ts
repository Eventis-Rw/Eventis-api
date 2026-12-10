import { randomUUID } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";

import { ENV, type Env } from "../../../config/env.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import {
  PaypackApiError,
  type PaypackClientService,
} from "../../../infrastructure/payment-gateways/paypack/paypack-client.service.js";
import { SUBSCRIPTIONS_PAYPACK_CLIENT } from "../../../infrastructure/payment-gateways/paypack-subscriptions/index.js";

export interface PaypackSubscriptionsStatus {
  readonly configured: boolean;
  readonly webhookSecretConfigured: boolean;
  readonly killSwitchEnabled: boolean;
  readonly environment: "development" | "production";
  readonly lastWebhookReceivedAt: string | null;
  readonly lastWebhookEventType: string | null;
}

export interface TestConnectionResult {
  readonly ok: boolean;
  readonly detail: string;
}

/**
 * Read-only status and connectivity check for the subscriptions Paypack application —
 * never exposes PAYPACK_SUBSCRIPTIONS_CLIENT_SECRET / _WEBHOOK_SECRET values, only
 * whether they are present.
 */
@Injectable()
export class PaypackSubscriptionsStatusService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(SUBSCRIPTIONS_PAYPACK_CLIENT) private readonly client: PaypackClientService,
    private readonly prisma: PrismaService,
  ) {}

  async getStatus(): Promise<PaypackSubscriptionsStatus> {
    const lastEvent = await this.prisma.providerWebhookEvent.findFirst({
      where: { provider: "paypack_subscriptions" },
      orderBy: { receivedAt: "desc" },
      select: { receivedAt: true, eventType: true },
    });
    return {
      configured: Boolean(
        this.env.PAYPACK_SUBSCRIPTIONS_CLIENT_ID && this.env.PAYPACK_SUBSCRIPTIONS_CLIENT_SECRET,
      ),
      webhookSecretConfigured: Boolean(this.env.PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET),
      killSwitchEnabled: this.env.SUBSCRIPTION_PAYPACK_ENABLED,
      environment: this.env.PAYPACK_SUBSCRIPTIONS_WEBHOOK_MODE,
      lastWebhookReceivedAt: lastEvent?.receivedAt.toISOString() ?? null,
      lastWebhookEventType: lastEvent?.eventType ?? null,
    };
  }

  /**
   * Exercises the real Paypack auth flow with a harmless `findTransaction` lookup on a
   * random ref — Paypack has no dedicated "ping" endpoint, so a 404-style not-found
   * response (meaning the credentials authenticated fine) is treated as success, while a
   * 401 means the credentials themselves were rejected.
   */
  async testConnection(): Promise<TestConnectionResult> {
    if (!this.env.PAYPACK_SUBSCRIPTIONS_CLIENT_ID || !this.env.PAYPACK_SUBSCRIPTIONS_CLIENT_SECRET) {
      return { ok: false, detail: "Paypack subscriptions credentials are not configured." };
    }
    try {
      await this.client.findTransaction(randomUUID());
      return { ok: true, detail: "Credentials valid; Paypack responded successfully." };
    } catch (error) {
      if (error instanceof PaypackApiError) {
        if (error.status === 401) {
          return { ok: false, detail: "Paypack rejected the credentials (401)." };
        }
        if (error.status === 404) {
          return {
            ok: true,
            detail: "Credentials valid; Paypack reached and responded with a not-found as expected.",
          };
        }
        return { ok: false, detail: `Paypack returned HTTP ${error.status ?? "unknown"}.` };
      }
      return {
        ok: false,
        detail: error instanceof Error ? error.message : "Could not reach Paypack.",
      };
    }
  }
}
