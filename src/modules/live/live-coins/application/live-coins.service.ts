import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable } from "@nestjs/common";

import { AppError } from "../../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../../config/env.js";
import { LiveCoinsRepository } from "../infrastructure/live-coins.repository.js";

@Injectable()
export class LiveCoinsService {
  constructor(
    private readonly repo: LiveCoinsRepository,
    @Inject(ENV) private readonly env: Env,
  ) {}

  get purchaseEnabled(): boolean {
    return this.env.LIVE_COINS_PURCHASE_ENABLED;
  }

  async packages() {
    return { purchaseEnabled: this.purchaseEnabled, items: await this.repo.listActivePackages() };
  }

  gifts() {
    return this.repo.listActiveGifts();
  }

  wallet(userId: string) {
    return this.repo.getOrCreateWallet(userId);
  }

  checkout(): never {
    throw new AppError(
      ERROR_CODES.LIVE_PURCHASES_UNAVAILABLE,
      "Coin purchases aren't available yet.",
      503,
    );
  }

  paymentStatus(): never {
    throw new AppError(
      ERROR_CODES.LIVE_PURCHASES_UNAVAILABLE,
      "Coin purchases aren't available yet.",
      503,
    );
  }
}
