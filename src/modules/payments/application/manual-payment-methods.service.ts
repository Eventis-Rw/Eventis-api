import { ERROR_CODES } from "@eventis/contracts";
import { Injectable } from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error.js";
import type {
  ManualPaymentMethod,
  ManualPaymentMethodPlatform,
  ManualPaymentPlatform,
} from "../domain/manual-payment.js";
import type { PaymentMethod } from "../domain/payment.js";
import { ManualPaymentRepository } from "../infrastructure/manual-payment.repository.js";

const ACTIVE_METHODS_CACHE_TTL_MS = 5_000;

@Injectable()
export class ManualPaymentMethodsService {
  private readonly activeCache = new Map<
    ManualPaymentPlatform,
    { items: ManualPaymentMethod[]; expiresAt: number }
  >();
  private readonly inFlight = new Map<
    ManualPaymentPlatform,
    Promise<ManualPaymentMethod[]>
  >();

  constructor(private readonly repo: ManualPaymentRepository) {}

  private invalidateActiveCache() {
    this.activeCache.clear();
  }

  /** What a user picks from when paying: active methods for their platform (or scoped to BOTH), in display order. */
  async listActive(platform: ManualPaymentPlatform): Promise<ManualPaymentMethod[]> {
    const now = Date.now();
    const cached = this.activeCache.get(platform);
    if (cached && cached.expiresAt > now) {
      return cached.items;
    }

    const pending = this.inFlight.get(platform);
    if (pending) return pending;

    const load = this.repo
      .listMethods({ platform, activeOnly: true })
      .then((items) => {
        this.activeCache.set(platform, {
          items,
          expiresAt: Date.now() + ACTIVE_METHODS_CACHE_TTL_MS,
        });
        return items;
      })
      .finally(() => {
        this.inFlight.delete(platform);
      });

    this.inFlight.set(platform, load);
    return load;
  }

  async listAll(platform: ManualPaymentPlatform | undefined) {
    return this.repo.listMethods({ platform, activeOnly: false });
  }

  async create(
    input: {
      provider: PaymentMethod;
      platform: ManualPaymentMethodPlatform;
      accountName: string | null;
      momoCode: string | null;
      phoneNumber: string | null;
      instructions: string | null;
      currency: string;
      isActive: boolean;
      displayOrder: number;
    },
    actorId?: string,
  ) {
    if (!input.momoCode && !input.phoneNumber) {
      throw AppError.validation({
        momo_code: ["Provide a MoMo code, a phone number, or both."],
      });
    }
    const row = await this.repo.createMethod(input, actorId);
    this.invalidateActiveCache();
    return row;
  }

  async update(
    id: string,
    patch: Partial<{
      provider: PaymentMethod;
      platform: ManualPaymentMethodPlatform;
      accountName: string | null;
      momoCode: string | null;
      phoneNumber: string | null;
      instructions: string | null;
      currency: string;
      isActive: boolean;
      displayOrder: number;
    }>,
    actorId?: string,
  ) {
    const existing = await this.repo.findMethodById(id);
    if (!existing) throw AppError.notFound("That payment method");
    const nextMomoCode = patch.momoCode !== undefined ? patch.momoCode : existing.momoCode;
    const nextPhoneNumber = patch.phoneNumber !== undefined ? patch.phoneNumber : existing.phoneNumber;
    if (!nextMomoCode && !nextPhoneNumber) {
      throw AppError.validation({
        momo_code: ["Provide a MoMo code, a phone number, or both."],
      });
    }
    const row = await this.repo.updateMethod(id, patch, actorId, "updated");
    if (!row) throw AppError.notFound("That payment method");
    this.invalidateActiveCache();
    return row;
  }

  async setActive(id: string, isActive: boolean, actorId?: string) {
    const row = await this.repo.updateMethod(id, { isActive }, actorId, "toggled");
    if (!row) throw AppError.notFound("That payment method");
    this.invalidateActiveCache();
    return row;
  }

  async delete(id: string, actorId?: string): Promise<void> {
    const method = await this.repo.findMethodById(id);
    if (!method) throw AppError.notFound("That payment method");
    const deleted = await this.repo.deleteMethod(id, actorId);
    if (!deleted) {
      throw AppError.conflict(
        ERROR_CODES.VALIDATION_FAILED,
        "This payment method was used in a submission and can't be deleted. Deactivate it instead.",
      );
    }
    this.invalidateActiveCache();
  }
}
