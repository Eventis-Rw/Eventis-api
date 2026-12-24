import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/database/prisma.service.js";
import type { CoinPackageInput, GiftInput } from "../domain/live-coins.js";
import type {
  AdminPurchaseIntentRecord,
  AdminWalletRecord,
  GiftRevenueDistributionInput,
  GiftSendResult,
  LiveCoinPackageRecord,
  LiveCoinPurchaseIntentRecord,
  LiveCoinWalletRecord,
  LiveGiftRecord,
  MyRevenueSummaryRecord,
  PurchaseReconciliationStats,
  RoomRevenueRecord,
} from "../domain/records.js";

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

export interface PageFilters {
  readonly q?: string | undefined;
  readonly page: number;
  readonly pageSize: number;
}

export interface PurchaseIntentPageFilters extends PageFilters {
  readonly status?: LiveCoinPurchaseIntentRecord["status"] | undefined;
  readonly from?: Date | undefined;
  readonly to?: Date | undefined;
  /** Non-terminal and either past its own expiry or already flagged by a
   * reconciliation-sweep mismatch — see `purchaseWhereRequiresInvestigation`. */
  readonly requiresInvestigation?: boolean | undefined;
}

const NON_TERMINAL_PURCHASE_STATUSES = ["CREATED", "PENDING", "UNKNOWN"] as const;

function purchaseWhereRequiresInvestigation(now: Date): Prisma.LiveCoinPurchaseIntentWhereInput {
  return {
    status: { in: [...NON_TERMINAL_PURCHASE_STATUSES] },
    OR: [{ expiresAt: { lt: now } }, { failureReason: { not: null } }],
  };
}

/**
 * Packages and gifts are near-static catalog data read on nearly every live-room
 * entry and every gift-tray open — a short in-memory TTL cache avoids hitting
 * Postgres for every one of those reads. An admin edit becomes visible within
 * this window rather than instantly; that trade is fine for a catalog that
 * changes rarely and is reviewed in the admin dashboard, not time-critical.
 */
const CATALOG_CACHE_TTL_MS = 30_000;

@Injectable()
export class LiveCoinsRepository {
  constructor(private readonly db: PrismaService) {}

  private packagesCache: { at: number; value: Promise<LiveCoinPackageRecord[]> } | null = null;
  private giftsCache: { at: number; value: Promise<LiveGiftRecord[]> } | null = null;

  async getFeatureFlags(): Promise<{ coinsEnabled: boolean; giftsEnabled: boolean; liveEnabled: boolean }> {
    const row = await this.db.eventisGlobalSettings.findUnique({
      where: { id: "global" },
      select: { coinsEnabled: true, giftsEnabled: true, liveEnabled: true },
    });
    return {
      coinsEnabled: row?.coinsEnabled ?? false,
      giftsEnabled: row?.giftsEnabled ?? false,
      liveEnabled: row?.liveEnabled ?? true,
    };
  }

  listActivePackages(): Promise<LiveCoinPackageRecord[]> {
    const now = Date.now();
    if (!this.packagesCache || now - this.packagesCache.at > CATALOG_CACHE_TTL_MS) {
      const value = this.db.liveCoinPackage.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: "asc" },
      });
      this.packagesCache = { at: now, value };
      value.catch(() => {
        if (this.packagesCache?.value === value) this.packagesCache = null;
      });
    }
    return this.packagesCache.value;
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
    const now = Date.now();
    if (!this.giftsCache || now - this.giftsCache.at > CATALOG_CACHE_TTL_MS) {
      const value = this.db.liveGift.findMany({ where: { isActive: true }, orderBy: { sortOrder: "asc" } });
      this.giftsCache = { at: now, value };
      value.catch(() => {
        if (this.giftsCache?.value === value) this.giftsCache = null;
      });
    }
    return this.giftsCache.value;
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

  async listPurchaseIntents(
    filters: PurchaseIntentPageFilters,
    now: Date,
  ): Promise<{ items: AdminPurchaseIntentRecord[]; total: number }> {
    const and: Prisma.LiveCoinPurchaseIntentWhereInput[] = [];
    // `requiresInvestigation` and a plain `status` filter both set `status`, and
    // each of these conditions carries its own `OR` — kept in a Prisma `AND` array
    // (rather than spread into one object) so they never clobber each other.
    if (filters.status) and.push({ status: filters.status });
    if (filters.q) {
      and.push({
        OR: [
          { phoneNumber: { contains: filters.q } },
          { paypackRef: { contains: filters.q, mode: "insensitive" } },
          {
            user: {
              OR: [
                { displayName: { contains: filters.q, mode: "insensitive" } },
                { email: { contains: filters.q, mode: "insensitive" } },
                { phone: { contains: filters.q } },
              ],
            },
          },
        ],
      });
    }
    if (filters.from || filters.to) {
      and.push({
        createdAt: {
          ...(filters.from ? { gte: filters.from } : {}),
          ...(filters.to ? { lte: filters.to } : {}),
        },
      });
    }
    if (filters.requiresInvestigation) {
      and.push(purchaseWhereRequiresInvestigation(now));
    }
    const where: Prisma.LiveCoinPurchaseIntentWhereInput = and.length ? { AND: and } : {};
    const [items, total] = await Promise.all([
      this.db.liveCoinPurchaseIntent.findMany({
        where,
        include: {
          user: { select: { displayName: true, firstName: true, lastName: true, email: true, phone: true } },
          package: { select: { name: true } },
        },
        orderBy: { createdAt: "desc" },
        skip: (filters.page - 1) * filters.pageSize,
        take: filters.pageSize,
      }),
      this.db.liveCoinPurchaseIntent.count({ where }),
    ]);
    return { items, total };
  }

  auditLog(data: {
    actorId: string | null;
    actorRole?: string;
    action: string;
    subjectType: "LiveCoinPackage" | "LiveGift" | "LiveCoinPurchaseIntent";
    subjectId: string;
    changes: Prisma.InputJsonValue;
  }): Promise<unknown> {
    return this.db.auditLog.create({
      data: {
        actorId: data.actorId,
        actorRole: data.actorRole ?? "admin",
        action: data.action,
        subjectType: data.subjectType,
        subjectId: data.subjectId,
        changes: data.changes,
      },
    });
  }

  async purchaseStats(now: Date): Promise<PurchaseReconciliationStats> {
    const [pending, succeeded, failed, requiresInvestigation, reconciled] = await Promise.all([
      this.db.liveCoinPurchaseIntent.count({ where: { status: { in: [...NON_TERMINAL_PURCHASE_STATUSES] } } }),
      this.db.liveCoinPurchaseIntent.count({ where: { status: "SUCCEEDED" } }),
      this.db.liveCoinPurchaseIntent.count({ where: { status: { in: ["FAILED", "EXPIRED", "CANCELLED"] } } }),
      this.db.liveCoinPurchaseIntent.count({ where: purchaseWhereRequiresInvestigation(now) }),
      this.db.liveCoinPurchaseIntent.count({ where: { reconciledAt: { not: null } } }),
    ]);
    return { pending, succeeded, failed, requiresInvestigation, reconciled };
  }

  /** Non-terminal, has a Paypack ref to check, and old enough that it's past both
   * the mobile app's own ~2-minute poll window and simple in-flight latency — the
   * scheduled reconciliation sweep's input. Ordered oldest-first and capped so one
   * run never issues an unbounded number of Paypack calls. */
  findStalePendingIntents(cutoff: Date, limit: number): Promise<LiveCoinPurchaseIntentRecord[]> {
    return this.db.liveCoinPurchaseIntent.findMany({
      where: {
        status: { in: [...NON_TERMINAL_PURCHASE_STATUSES] },
        paypackRef: { not: null },
        createdAt: { lt: cutoff },
      },
      orderBy: { createdAt: "asc" },
      take: limit,
    });
  }

  // ---------- Coin purchase (Paypack cash-in) ----------

  createPurchaseIntent(input: {
    userId: string;
    packageId: string;
    coins: number;
    amountMinor: bigint;
    currency: string;
    phoneNumber: string;
    idempotencyKey: string;
    expiresAt: Date;
  }): Promise<LiveCoinPurchaseIntentRecord> {
    return this.db.liveCoinPurchaseIntent.create({ data: input });
  }

  findPurchaseIntentById(id: string): Promise<LiveCoinPurchaseIntentRecord | null> {
    return this.db.liveCoinPurchaseIntent.findUnique({ where: { id } });
  }

  findPurchaseIntentByIdempotencyKey(
    userId: string,
    idempotencyKey: string,
  ): Promise<LiveCoinPurchaseIntentRecord | null> {
    return this.db.liveCoinPurchaseIntent.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
    });
  }

  findPurchaseIntentByPaypackRef(
    paypackRef: string,
  ): Promise<LiveCoinPurchaseIntentRecord | null> {
    return this.db.liveCoinPurchaseIntent.findUnique({ where: { paypackRef } });
  }

  updatePurchaseIntent(
    id: string,
    data: Partial<{
      status: LiveCoinPurchaseIntentRecord["status"];
      paypackRef: string | null;
      failureReason: string | null;
    }>,
  ): Promise<LiveCoinPurchaseIntentRecord> {
    return this.db.liveCoinPurchaseIntent.update({ where: { id }, data });
  }

  /**
   * Transitions an intent to SUCCEEDED and credits the wallet, atomically and exactly
   * once — safe to call concurrently from both the webhook handler and a status poll.
   * Returns `credited: false` if another caller already completed this (idempotent no-op).
   *
   * `reconciliation` is passed only by the admin reconcile action and the automatic
   * stale-purchase sweep — it stamps `reconciledAt`/`reconciledByAdminId` (null admin id
   * for the automatic sweep) so those purchases are distinguishable from the normal
   * webhook/poll path, which never passes it and leaves both columns null.
   */
  async creditWalletForPurchase(
    intentId: string,
    paidAt: Date,
    reconciliation?: { reconciledByAdminId: string | null },
  ): Promise<{ credited: boolean; intent: LiveCoinPurchaseIntentRecord }> {
    return this.db.$transaction(async (tx) => {
      const result = await tx.liveCoinPurchaseIntent.updateMany({
        where: { id: intentId, status: { not: "SUCCEEDED" } },
        data: {
          status: "SUCCEEDED",
          paidAt,
          ...(reconciliation
            ? { reconciledAt: paidAt, reconciledByAdminId: reconciliation.reconciledByAdminId }
            : {}),
        },
      });
      const intent = await tx.liveCoinPurchaseIntent.findUniqueOrThrow({
        where: { id: intentId },
      });
      if (result.count === 0) {
        return { credited: false, intent };
      }
      const coins = BigInt(intent.coins);
      await tx.liveCoinWallet.upsert({
        where: { userId: intent.userId },
        update: { balance: { increment: coins } },
        create: { userId: intent.userId, balance: coins },
      });
      await tx.liveCoinLedgerEntry.create({
        data: {
          userId: intent.userId,
          delta: coins,
          reason: "TOPUP",
          paymentIntentId: intent.id,
        },
      });
      return { credited: true, intent };
    });
  }

  /**
   * Debits the sender's spendable coins (sending still costs real coins) and credits
   * every earning participant's `earningsMinor` with their FRW share of the gift's
   * value (host, and co-hosts when the room's policy has opted in) — the gift's coin
   * cost no longer lands in the recipient's spendable `balance` at all, so purchased
   * coins and gift earnings never become the same fungible pool. `revenue` is always
   * present now (every gift generates a distribution); `clientTransactionId` is the
   * idempotency anchor — on a unique-constraint conflict (a retried send), re-reads and
   * returns current wallet state instead of reprocessing. Throws `INSUFFICIENT_BALANCE`
   * (caller maps to a validation error) if the sender can't afford it; balance check and
   * debit happen in one transaction so a concurrent send can never overdraw.
   */
  async sendGift(input: {
    senderId: string;
    recipientId: string;
    giftId: string;
    coinCost: number;
    liveRoomId: string;
    revenue: GiftRevenueDistributionInput;
  }): Promise<GiftSendResult> {
    try {
      return await this.db.$transaction(async (tx) => {
        const recipient = await tx.user.findUnique({ where: { id: input.recipientId }, select: { id: true } });
        if (!recipient) {
          throw new Error("RECIPIENT_NOT_FOUND");
        }
        const cost = BigInt(input.coinCost);
        const debited = await tx.liveCoinWallet.updateMany({
          where: { userId: input.senderId, balance: { gte: cost } },
          data: { balance: { decrement: cost } },
        });
        if (debited.count === 0) {
          throw new Error("INSUFFICIENT_BALANCE");
        }
        await tx.liveCoinLedgerEntry.create({
          data: { userId: input.senderId, delta: -cost, reason: "GIFT_SENT", liveRoomId: input.liveRoomId },
        });

        const r = input.revenue;
        await tx.liveGiftDistribution.create({
          data: {
            liveRoomId: r.liveRoomId,
            giftId: r.giftId,
            senderId: r.senderId,
            hostId: r.hostId,
            clientTransactionId: r.clientTransactionId,
            coinCost: r.coinCost,
            payoutRateMinor: r.payoutRateMinor,
            totalAmountMinor: r.totalAmountMinor,
            platformFeePercent: r.platformFeePercent,
            shareWithCoHosts: r.shareWithCoHosts,
            coHostIds: [...r.coHostIds],
            participantCount: r.participantCount,
            platformShareMinor: r.platformShareMinor,
            shares: {
              create: r.shares.map((s) => ({
                userId: s.userId,
                role: s.role,
                amountMinor: s.amountMinor,
              })),
            },
          },
        });

        for (const share of r.shares) {
          await tx.liveCoinWallet.upsert({
            where: { userId: share.userId },
            update: { earningsMinor: { increment: share.amountMinor } },
            create: { userId: share.userId, earningsMinor: share.amountMinor },
          });
        }

        const recipientWallet = await tx.liveCoinWallet.findUniqueOrThrow({ where: { userId: input.recipientId } });
        const senderWallet = await tx.liveCoinWallet.findUniqueOrThrow({ where: { userId: input.senderId } });
        return {
          senderBalance: senderWallet.balance,
          recipientBalance: recipientWallet.balance,
        };
      });
    } catch (error) {
      if (!isUniqueConstraintError(error)) throw error;
      // A retried gift-send with the same client transaction id — it already landed,
      // so return current wallet state honestly rather than reprocessing or trying to
      // reconstruct the historical response.
      const [senderWallet, recipientWallet] = await Promise.all([
        this.db.liveCoinWallet.findUnique({ where: { userId: input.senderId } }),
        this.db.liveCoinWallet.findUnique({ where: { userId: input.recipientId } }),
      ]);
      return {
        senderBalance: senderWallet?.balance ?? 0n,
        recipientBalance: recipientWallet?.balance ?? 0n,
      };
    }
  }

  /** Any authenticated user may read this (a prospective co-host needs to see it
   * before accepting an invite); defaults to false when the host hasn't set one. */
  async getRevenuePolicy(liveRoomId: string): Promise<boolean> {
    const row = await this.db.liveRoomRevenuePolicy.findUnique({ where: { liveRoomId } });
    return row?.shareWithCoHosts ?? false;
  }

  upsertRevenuePolicy(input: { liveRoomId: string; hostId: string; shareWithCoHosts: boolean }): Promise<void> {
    return this.db.liveRoomRevenuePolicy
      .upsert({
        where: { liveRoomId: input.liveRoomId },
        update: { shareWithCoHosts: input.shareWithCoHosts, hostId: input.hostId },
        create: input,
      })
      .then(() => undefined);
  }

  async myRevenueSummary(userId: string): Promise<MyRevenueSummaryRecord> {
    const shares = await this.db.liveGiftRevenueShare.findMany({
      where: { userId },
      include: { distribution: { select: { liveRoomId: true, coHostIds: true } } },
      orderBy: { createdAt: "desc" },
    });
    const bySession = new Map<string, { amountMinor: bigint; giftCount: number; myRole: "HOST" | "COHOST"; wasCoHosted: boolean }>();
    let totalAmountMinor = 0n;
    let soloAmountMinor = 0n;
    let coHostedAmountMinor = 0n;
    let soloGiftCount = 0;
    let coHostedGiftCount = 0;
    for (const share of shares) {
      const wasCoHosted = share.distribution.coHostIds.length > 0;
      totalAmountMinor += share.amountMinor;
      if (wasCoHosted) {
        coHostedAmountMinor += share.amountMinor;
        coHostedGiftCount += 1;
      } else {
        soloAmountMinor += share.amountMinor;
        soloGiftCount += 1;
      }
      const liveRoomId = share.distribution.liveRoomId;
      const existing = bySession.get(liveRoomId) ?? { amountMinor: 0n, giftCount: 0, myRole: share.role, wasCoHosted };
      bySession.set(liveRoomId, {
        amountMinor: existing.amountMinor + share.amountMinor,
        giftCount: existing.giftCount + 1,
        myRole: existing.myRole,
        wasCoHosted: existing.wasCoHosted || wasCoHosted,
      });
    }
    return {
      totalAmountMinor,
      soloAmountMinor,
      coHostedAmountMinor,
      giftCount: shares.length,
      soloGiftCount,
      coHostedGiftCount,
      bySession: [...bySession.entries()].map(([liveRoomId, v]) => ({ liveRoomId, ...v })),
      history: shares.slice(0, 100).map((share) => ({
        distributionId: share.distributionId,
        liveRoomId: share.distribution.liveRoomId,
        role: share.role,
        amountMinor: share.amountMinor,
        createdAt: share.createdAt,
      })),
    };
  }

  async roomRevenueSummary(liveRoomId: string): Promise<RoomRevenueRecord> {
    const distributions = await this.db.liveGiftDistribution.findMany({
      where: { liveRoomId },
      include: { shares: true },
    });
    let totalAmountMinor = 0n;
    let platformShareMinor = 0n;
    const byParticipant = new Map<string, { role: "HOST" | "COHOST"; amountMinor: bigint }>();
    for (const distribution of distributions) {
      totalAmountMinor += distribution.totalAmountMinor;
      platformShareMinor += distribution.platformShareMinor;
      for (const share of distribution.shares) {
        const existing = byParticipant.get(share.userId) ?? { role: share.role, amountMinor: 0n };
        byParticipant.set(share.userId, { role: share.role, amountMinor: existing.amountMinor + share.amountMinor });
      }
    }
    return {
      liveRoomId,
      totalAmountMinor,
      platformShareMinor,
      giftCount: distributions.length,
      participants: [...byParticipant.entries()].map(([userId, v]) => ({ userId, ...v })),
    };
  }

  async recordPaypackWebhookEvent(data: {
    providerEventId: string;
    liveCoinPurchaseIntentId: string | null;
    eventType: string;
    payload: Record<string, unknown>;
  }): Promise<{ id: string; processedAt: Date | null; isNew: boolean }> {
    try {
      const created = await this.db.providerWebhookEvent.create({
        data: {
          provider: "paypack",
          providerEventId: data.providerEventId,
          liveCoinPurchaseIntentId: data.liveCoinPurchaseIntentId,
          eventType: data.eventType,
          payload: data.payload as Prisma.InputJsonValue,
          signatureValid: true,
        },
      });
      return { id: created.id, processedAt: created.processedAt, isNew: true };
    } catch (error) {
      if (
        !(
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          (error as { code?: unknown }).code === "P2002"
        )
      ) {
        throw error;
      }
      const existing = await this.db.providerWebhookEvent.findUniqueOrThrow({
        where: {
          provider_providerEventId: { provider: "paypack", providerEventId: data.providerEventId },
        },
      });
      return { id: existing.id, processedAt: existing.processedAt, isNew: false };
    }
  }

  async markPaypackWebhookEventProcessed(
    id: string,
    data: { processedAt: Date | null; error?: string },
  ): Promise<void> {
    await this.db.providerWebhookEvent.update({
      where: { id },
      data: { processedAt: data.processedAt, processingError: data.error ?? null },
    });
  }
}
