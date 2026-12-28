import { Inject, Injectable } from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../config/env.js";
import type {
  PaymentModeCode,
  PaymentModeConfig,
  PaymentPlatformCode,
} from "../domain/payment-mode.js";
import { PaymentModeRepository } from "../infrastructure/payment-mode.repository.js";

const MODE_CACHE_TTL_MS = 5_000;

@Injectable()
export class PaymentModeService {
  private readonly modeCache = new Map<
    PaymentPlatformCode,
    { mode: PaymentModeCode; expiresAt: number }
  >();
  private readonly inFlight = new Map<PaymentPlatformCode, Promise<PaymentModeCode>>();

  constructor(
    private readonly repo: PaymentModeRepository,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async getMode(platform: PaymentPlatformCode): Promise<PaymentModeCode> {
    const now = Date.now();
    const cached = this.modeCache.get(platform);
    if (cached && cached.expiresAt > now) {
      return cached.mode;
    }

    const pending = this.inFlight.get(platform);
    if (pending) return pending;

    const load = this.repo
      .get(platform)
      .then((row) => {
        this.modeCache.set(platform, {
          mode: row.mode,
          expiresAt: Date.now() + MODE_CACHE_TTL_MS,
        });
        return row.mode;
      })
      .finally(() => {
        this.inFlight.delete(platform);
      });

    this.inFlight.set(platform, load);
    return load;
  }

  async getAll(): Promise<PaymentModeConfig[]> {
    const rows = await this.repo.getAll();
    const expiresAt = Date.now() + MODE_CACHE_TTL_MS;
    for (const row of rows) {
      this.modeCache.set(row.platform, { mode: row.mode, expiresAt });
    }
    return rows;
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
    const updated = await this.repo.setMode(platform, mode, adminId);
    this.modeCache.set(platform, {
      mode: updated.mode,
      expiresAt: Date.now() + MODE_CACHE_TTL_MS,
    });
    return updated;
  }
}
