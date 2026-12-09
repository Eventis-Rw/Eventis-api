import { Injectable } from "@nestjs/common";

import { Clock } from "../../../../common/clock.js";
import { AppError } from "../../../../common/errors/app-error.js";
import { StorageService } from "../../../../infrastructure/storage/storage.service.js";
import type {
  CreateGiftFieldsDto,
  CreatePackageDto,
  ReorderDto,
  UpdateGiftFieldsDto,
  UpdatePackageDto,
} from "../api/dto/live-coins.dto.js";
import { giftHasVisual, hasDuplicateIds } from "../domain/live-coins.js";
import {
  LiveCoinsRepository,
  type PageFilters,
  type PurchaseIntentPageFilters,
} from "../infrastructure/live-coins.repository.js";

export interface UploadedIconFile {
  readonly filename: string;
  readonly mimetype: string;
  readonly data: Buffer;
}

@Injectable()
export class LiveCoinsAdminService {
  constructor(
    private readonly repo: LiveCoinsRepository,
    private readonly storage: StorageService,
    private readonly clock: Clock,
  ) {}

  listPackages() {
    return this.repo.listAllPackages();
  }

  async createPackage(input: CreatePackageDto, adminId: string) {
    const row = await this.repo.createPackage(
      { name: input.name, coins: input.coins, priceMinor: input.priceMinor, currency: "RWF", badge: input.badge ?? null },
      adminId,
    );
    await this.repo.auditLog({
      actorId: adminId,
      action: "live.coin_package.created",
      subjectType: "LiveCoinPackage",
      subjectId: row.id,
      changes: { name: row.name, coins: row.coins, priceMinor: row.priceMinor.toString() },
    });
    return row;
  }

  async updatePackage(id: string, input: UpdatePackageDto, adminId: string) {
    const before = await this.repo.findPackage(id);
    if (!before) throw AppError.notFound("Coin package");
    const row = await this.repo.updatePackage(
      id,
      {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.coins !== undefined ? { coins: input.coins } : {}),
        ...(input.priceMinor !== undefined ? { priceMinor: input.priceMinor } : {}),
        ...(input.badge !== undefined ? { badge: input.badge } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      },
      adminId,
    );
    await this.repo.auditLog({
      actorId: adminId,
      action: input.isActive !== undefined && Object.keys(input).length === 1
        ? "live.coin_package.deactivated"
        : "live.coin_package.updated",
      subjectType: "LiveCoinPackage",
      subjectId: id,
      changes: {
        before: { name: before.name, coins: before.coins, priceMinor: before.priceMinor.toString(), isActive: before.isActive },
        after: { name: row.name, coins: row.coins, priceMinor: row.priceMinor.toString(), isActive: row.isActive },
      },
    });
    return row;
  }

  async reorderPackages(body: ReorderDto, adminId: string) {
    if (hasDuplicateIds(body.order)) {
      throw AppError.validation({ order: ["Duplicate package ids in reorder payload"] });
    }
    await this.repo.reorderPackages(body.order, adminId);
    await this.repo.auditLog({
      actorId: adminId,
      action: "live.coin_package.reordered",
      subjectType: "LiveCoinPackage",
      subjectId: body.order[0]!.id,
      changes: { order: body.order },
    });
    return this.repo.listAllPackages();
  }

  listGifts() {
    return this.repo.listAllGifts();
  }

  async createGift(fields: CreateGiftFieldsDto, icon: UploadedIconFile | undefined, adminId: string) {
    const iconUrl = icon
      ? await this.storage.uploadPublicPurposeImage(adminId, "live_gift", icon)
      : null;
    const emoji = fields.emoji ?? null;
    if (!giftHasVisual({ emoji, iconUrl })) {
      throw AppError.validation({ emoji: ["Provide an emoji or upload an icon"] });
    }
    const row = await this.repo.createGift(
      { name: fields.name, emoji, iconUrl, coinCost: fields.coinCost, animationKey: fields.animationKey ?? null },
      adminId,
    );
    await this.repo.auditLog({
      actorId: adminId,
      action: "live.gift.created",
      subjectType: "LiveGift",
      subjectId: row.id,
      changes: { name: row.name, coinCost: row.coinCost },
    });
    return row;
  }

  async updateGift(
    id: string,
    fields: UpdateGiftFieldsDto,
    icon: UploadedIconFile | undefined,
    adminId: string,
  ) {
    const before = await this.repo.findGift(id);
    if (!before) throw AppError.notFound("Gift");
    const iconUrl = icon
      ? await this.storage.uploadPublicPurposeImage(adminId, "live_gift", icon)
      : fields.removeIcon
        ? null
        : undefined;
    const nextEmoji = fields.emoji !== undefined ? fields.emoji : before.emoji;
    const nextIconUrl = iconUrl !== undefined ? iconUrl : before.iconUrl;
    if (!giftHasVisual({ emoji: nextEmoji, iconUrl: nextIconUrl })) {
      throw AppError.validation({ emoji: ["A gift needs an emoji or an icon"] });
    }
    const row = await this.repo.updateGift(
      id,
      {
        ...(fields.name !== undefined ? { name: fields.name } : {}),
        ...(fields.coinCost !== undefined ? { coinCost: fields.coinCost } : {}),
        ...(fields.animationKey !== undefined ? { animationKey: fields.animationKey } : {}),
        ...(fields.emoji !== undefined ? { emoji: fields.emoji } : {}),
        ...(iconUrl !== undefined ? { iconUrl } : {}),
        ...(fields.isActive !== undefined ? { isActive: fields.isActive } : {}),
        ...(fields.sortOrder !== undefined ? { sortOrder: fields.sortOrder } : {}),
      },
      adminId,
    );
    await this.repo.auditLog({
      actorId: adminId,
      action: "live.gift.updated",
      subjectType: "LiveGift",
      subjectId: id,
      changes: {
        before: { name: before.name, coinCost: before.coinCost, isActive: before.isActive },
        after: { name: row.name, coinCost: row.coinCost, isActive: row.isActive },
      },
    });
    return row;
  }

  async reorderGifts(body: ReorderDto, adminId: string) {
    if (hasDuplicateIds(body.order)) {
      throw AppError.validation({ order: ["Duplicate gift ids in reorder payload"] });
    }
    await this.repo.reorderGifts(body.order, adminId);
    await this.repo.auditLog({
      actorId: adminId,
      action: "live.gift.reordered",
      subjectType: "LiveGift",
      subjectId: body.order[0]!.id,
      changes: { order: body.order },
    });
    return this.repo.listAllGifts();
  }

  listWallets(filters: PageFilters) {
    return this.repo.listWallets(filters);
  }

  listPurchases(filters: PurchaseIntentPageFilters) {
    return this.repo.listPurchaseIntents(filters, this.clock.now());
  }

  async listReconciliation(filters: PurchaseIntentPageFilters) {
    const now = this.clock.now();
    const [page, stats] = await Promise.all([
      this.repo.listPurchaseIntents(filters, now),
      this.repo.purchaseStats(now),
    ]);
    return { ...page, stats };
  }
}
