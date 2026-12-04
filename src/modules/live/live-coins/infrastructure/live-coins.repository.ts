import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/database/prisma.service.js";
import type { CoinPackageInput, GiftInput } from "../domain/live-coins.js";
import type {
  AdminWalletRecord,
  LiveCoinPackageRecord,
  LiveCoinWalletRecord,
  LiveGiftRecord,
} from "../domain/records.js";

export interface PageFilters {
  readonly q?: string | undefined;
  readonly page: number;
  readonly pageSize: number;
}

@Injectable()
export class LiveCoinsRepository {
  constructor(private readonly db: PrismaService) {}

  listActivePackages(): Promise<LiveCoinPackageRecord[]> {
    return this.db.liveCoinPackage.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: "asc" },
    });
  }

  listAllPackages(): Promise<LiveCoinPackageRecord[]> {
    return this.db.liveCoinPackage.findMany({ orderBy: { sortOrder: "asc" } });
  }

  createPackage(input: CoinPackageInput, createdById: string): Promise<LiveCoinPackageRecord> {
    return this.db.liveCoinPackage.create({
      data: { ...input, createdById, updatedById: createdById },
    });
  }

  async updatePackage(
    id: string,
    input: Partial<CoinPackageInput> & { isActive?: boolean; sortOrder?: number },
    updatedById: string,
  ): Promise<LiveCoinPackageRecord> {
    return this.db.liveCoinPackage.update({
      where: { id },
      data: { ...input, updatedById },
    });
  }

  findPackage(id: string): Promise<LiveCoinPackageRecord | null> {
    return this.db.liveCoinPackage.findUnique({ where: { id } });
  }

  async reorderPackages(order: { id: string; sortOrder: number }[], updatedById: string): Promise<void> {
    await this.db.$transaction(
      order.map((item) =>
        this.db.liveCoinPackage.update({
          where: { id: item.id },
          data: { sortOrder: item.sortOrder, updatedById },
        }),
      ),
    );
  }

  listActiveGifts(): Promise<LiveGiftRecord[]> {
    return this.db.liveGift.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" } });
  }

  listAllGifts(): Promise<LiveGiftRecord[]> {
    return this.db.liveGift.findMany({ orderBy: { sortOrder: "asc" } });
  }

  createGift(input: GiftInput, createdById: string): Promise<LiveGiftRecord> {
    return this.db.liveGift.create({ data: { ...input, createdById, updatedById: createdById } });
  }

  async updateGift(
    id: string,
    input: Partial<GiftInput> & { isActive?: boolean; sortOrder?: number },
    updatedById: string,
  ): Promise<LiveGiftRecord> {
    return this.db.liveGift.update({ where: { id }, data: { ...input, updatedById } });
  }

  findGift(id: string): Promise<LiveGiftRecord | null> {
    return this.db.liveGift.findUnique({ where: { id } });
  }

  async reorderGifts(order: { id: string; sortOrder: number }[], updatedById: string): Promise<void> {
    await this.db.$transaction(
      order.map((item) =>
        this.db.liveGift.update({
          where: { id: item.id },
          data: { sortOrder: item.sortOrder, updatedById },
        }),
      ),
    );
  }

  async getOrCreateWallet(userId: string): Promise<LiveCoinWalletRecord> {
    return this.db.liveCoinWallet.upsert({
      where: { userId },
      update: {},
      create: { userId, balance: 0n },
    });
  }

  async listWallets(filters: PageFilters): Promise<{ items: AdminWalletRecord[]; total: number }> {
    const where: Prisma.LiveCoinWalletWhereInput = filters.q
      ? {
          user: {
            OR: [
              { displayName: { contains: filters.q, mode: "insensitive" } },
              { email: { contains: filters.q, mode: "insensitive" } },
              { phone: { contains: filters.q } },
            ],
          },
        }
      : {};
    const [items, total] = await Promise.all([
      this.db.liveCoinWallet.findMany({
        where,
        include: {
          user: { select: { displayName: true, firstName: true, lastName: true, email: true, phone: true } },
        },
        orderBy: { updatedAt: "desc" },
        skip: (filters.page - 1) * filters.pageSize,
        take: filters.pageSize,
      }),
      this.db.liveCoinWallet.count({ where }),
    ]);
    return { items, total };
  }

  auditLog(data: {
    actorId: string;
    action: string;
    subjectType: "LiveCoinPackage" | "LiveGift";
    subjectId: string;
    changes: Prisma.InputJsonValue;
  }): Promise<unknown> {
    return this.db.auditLog.create({
      data: {
        actorId: data.actorId,
        actorRole: "admin",
        action: data.action,
        subjectType: data.subjectType,
        subjectId: data.subjectId,
        changes: data.changes,
      },
    });
  }
}
