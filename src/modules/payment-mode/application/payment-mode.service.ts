import { Inject, Injectable } from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";
import type {
  PaymentModeCode,
  PaymentModeConfig,
  PaymentPlatformCode,
} from "../domain/payment-mode.js";
import { PaymentModeRepository } from "../infrastructure/payment-mode.repository.js";

@Injectable()
export class PaymentModeService {
  constructor(
    private readonly repo: PaymentModeRepository,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async getMode(platform: PaymentPlatformCode): Promise<PaymentModeCode> {
    return (await this.repo.get(platform)).mode;
  }

  async getAll(): Promise<PaymentModeConfig[]> {
    return this.repo.getAll();
  }

  /** Whether the subscriptions-Paypack integration can be switched on at all right now —
   * the kill switch plus the three required credentials. Never exposes the values. */
  subscriptionsPaypackConfigured(): boolean {
    return (
      this.env.SUBSCRIPTION_PAYPACK_ENABLED &&
      Boolean(
        this.env.PAYPACK_SUBSCRIPTIONS_CLIENT_ID &&
          this.env.PAYPACK_SUBSCRIPTIONS_CLIENT_SECRET &&
          this.env.PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET,
      )
    );
  }

  async setMode(
    platform: PaymentPlatformCode,
    mode: PaymentModeCode,
    adminId: string,
  ): Promise<PaymentModeConfig> {
    if (mode === "AUTOMATIC" && !this.subscriptionsPaypackConfigured()) {
      throw AppError.validation({
        mode: [
          "Configure the subscriptions Paypack credentials and set SUBSCRIPTION_PAYPACK_ENABLED=true before switching to Automatic.",
        ],
      });
    }
    return this.repo.setMode(platform, mode, adminId);
  }
}
