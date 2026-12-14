import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { Clock } from "../../../../common/clock.js";
import { PrismaService } from "../../../../infrastructure/database/prisma.service.js";
import type {
  AdminWithdrawalRequestRecord,
  LiveCoinWalletRecord,
  LiveWithdrawalRequestRecord,
  LiveWithdrawalSettingsRecord,
} from "../domain/records.js";

export interface WithdrawalListFilters {
  readonly status?: LiveWithdrawalRequestRecord["status"] | undefined;
  readonly q?: string | undefined;
  readonly page: number;
  readonly pageSize: number;
}

const userSelect = {
  displayName: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
} as const;

const SETTINGS_ID = "global";

@Injectable()
export class WithdrawalsRepository {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: Clock,
  ) {}

  async getCoinWallet(userId: string): Promise<LiveCoinWalletRecord | null> {
    return this.db.liveCoinWallet.findUnique({ where: { userId } });
  }

  getSettings(): Promise<LiveWithdrawalSettingsRecord> {
    return this.db.liveWithdrawalSettings.findUniqueOrThrow({ where: { id: SETTINGS_ID } });
  }

  async updateMinWithdrawal(minWithdrawalMinor: bigint, adminId: string): Promise<LiveWithdrawalSettingsRecord> {
    return this.db.liveWithdrawalSettings.update({
      where: { id: SETTINGS_ID },
      data: { minWithdrawalMinor, updatedById: adminId },
    });
  }

  /**
   * Changing this instantly re-prices every coin every user currently holds —
   * unlike the minimum (which only gates future requests), so every change is
   * logged with the before/after rate, not just who/when touched the settings row.
   */
  async updatePayoutRate(payoutRateMinor: number, adminId: string): Promise<LiveWithdrawalSettingsRecord> {
    return this.db.$transaction(async (tx) => {
      const before = await tx.liveWithdrawalSettings.findUniqueOrThrow({ where: { id: SETTINGS_ID } });
      const updated = await tx.liveWithdrawalSettings.update({
        where: { id: SETTINGS_ID },
        data: { payoutRateMinor, updatedById: adminId },
      });
      await tx.auditLog.create({
        data: {
          actorId: adminId,
          actorRole: "admin",
          action: "live.withdrawals.payout_rate_changed",
          subjectType: "LiveWithdrawalSettings",
          changes: { from: before.payoutRateMinor, to: payoutRateMinor },
        },
      });
      return updated;
    });
  }

  /**
   * The platform's cut of every gift's FRW value — the host pool is always the
   * derived complement (100 - this), never stored independently. Mirrors
   * updatePayoutRate's audit-logged read-before/update pattern exactly.
   */
  async updatePlatformFeePercent(platformFeePercent: number, adminId: string): Promise<LiveWithdrawalSettingsRecord> {
    return this.db.$transaction(async (tx) => {
      const before = await tx.liveWithdrawalSettings.findUniqueOrThrow({ where: { id: SETTINGS_ID } });
      const updated = await tx.liveWithdrawalSettings.update({
        where: { id: SETTINGS_ID },
        data: { platformFeePercent, updatedById: adminId },
      });
      await tx.auditLog.create({
        data: {
          actorId: adminId,
          actorRole: "admin",
          action: "live.withdrawals.platform_fee_changed",
          subjectType: "LiveWithdrawalSettings",
          changes: { from: before.platformFeePercent, to: platformFeePercent },
        },
      });
      return updated;
    });
  }

  findByIdempotencyKey(userId: string, idempotencyKey: string): Promise<LiveWithdrawalRequestRecord | null> {
    return this.db.liveWithdrawalRequest.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
    });
  }

  findById(id: string): Promise<LiveWithdrawalRequestRecord | null> {
    return this.db.liveWithdrawalRequest.findUnique({ where: { id } });
  }

  /** Same row as findById, but with the requester's user summary — what every
   * admin-facing response (list, approve/reject) must return, consistently. */
  findAdminById(id: string): Promise<AdminWithdrawalRequestRecord | null> {
    return this.db.liveWithdrawalRequest.findUnique({
      where: { id },
      include: { user: { select: userSelect } },
    });
  }

  async listMine(
    userId: string,
    filters: { page: number; pageSize: number },
  ): Promise<{ items: LiveWithdrawalRequestRecord[]; total: number }> {
    const where: Prisma.LiveWithdrawalRequestWhereInput = { userId };
    const [items, total] = await Promise.all([
      this.db.liveWithdrawalRequest.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (filters.page - 1) * filters.pageSize,
        take: filters.pageSize,
      }),
      this.db.liveWithdrawalRequest.count({ where }),
    ]);
    return { items, total };
  }

  async adminList(
    filters: WithdrawalListFilters,
  ): Promise<{ items: AdminWithdrawalRequestRecord[]; total: number }> {
    const where: Prisma.LiveWithdrawalRequestWhereInput = {
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.q
        ? {
            OR: [
              { phoneNumber: { contains: filters.q } },
              { paypackRef: { contains: filters.q } },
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
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.db.liveWithdrawalRequest.findMany({
        where,
        include: { user: { select: userSelect } },
        orderBy: { createdAt: "desc" },
        skip: (filters.page - 1) * filters.pageSize,
        take: filters.pageSize,
      }),
      this.db.liveWithdrawalRequest.count({ where }),
    ]);
    return { items, total };
  }

  /**
   * Holds the requested FRW amount (earningsMinor -> pendingEarningsMinor) and creates
   * the request row, atomically — a concurrent request can never hold more than is
   * actually available. Only gift-revenue earnings are eligible here, never purchased
   * coins. `displayCoins` is a derived, display-only value (the admin dashboard still
   * renders a coin-equivalent column); it plays no part in what's held or paid. Throws
   * `INSUFFICIENT_BALANCE` if earnings can't cover the requested amount.
   */
  async createWithdrawalRequest(input: {
    userId: string;
    amountMinor: bigint;
    displayCoins: bigint;
    phoneNumber: string;
    idempotencyKey: string;
  }): Promise<LiveWithdrawalRequestRecord> {
    return this.db.$transaction(async (tx) => {
      const held = await tx.liveCoinWallet.updateMany({
        where: { userId: input.userId, earningsMinor: { gte: input.amountMinor } },
        data: {
          earningsMinor: { decrement: input.amountMinor },
          pendingEarningsMinor: { increment: input.amountMinor },
        },
      });
      if (held.count === 0) {
        throw new Error("INSUFFICIENT_BALANCE");
      }
      return tx.liveWithdrawalRequest.create({
        data: {
          userId: input.userId,
          coins: input.displayCoins,
          amountMinor: input.amountMinor,
          feeMinor: 0n,
          netAmountMinor: input.amountMinor,
          phoneNumber: input.phoneNumber,
          status: "PENDING",
          idempotencyKey: input.idempotencyKey,
        },
      });
    });
  }

  /**
   * Admin approves: transitions PENDING -> PROCESSING and records the review, without
   * touching the coin hold (it stays pending until Paypack confirms or fails). The actual
   * Paypack cashout call happens in the service, after this commits, so the audit trail
   * reflects the decision even if the provider call then fails.
   */
  async markApproved(
    id: string,
    adminId: string,
    adminNote: string | undefined,
  ): Promise<LiveWithdrawalRequestRecord> {
    return this.db.$transaction(async (tx) => {
      const result = await tx.liveWithdrawalRequest.updateMany({
        where: { id, status: "PENDING" },
        data: { status: "PROCESSING", reviewedById: adminId, reviewedAt: this.clock.now(), adminNote: adminNote ?? null },
      });
      if (result.count === 0) throw new Error("WITHDRAWAL_NOT_PENDING");
      const updated = await tx.liveWithdrawalRequest.findUniqueOrThrow({ where: { id } });
      await tx.auditLog.create({
        data: {
          actorId: adminId,
          actorRole: "admin",
          action: "live.withdrawal.approved",
          subjectType: "LiveWithdrawalRequest",
          subjectId: id,
          changes: { adminNote: adminNote ?? null },
        },
      });
      return updated;
    });
  }

  /**
   * Admin rejects: transitions PENDING -> REJECTED and releases the hold (pending
   * earnings back to available earnings) in the same transaction.
   */
  async markRejected(
    id: string,
    adminId: string,
    adminNote: string,
  ): Promise<LiveWithdrawalRequestRecord> {
    return this.db.$transaction(async (tx) => {
      const current = await tx.liveWithdrawalRequest.findUnique({ where: { id } });
      if (!current) throw new Error("WITHDRAWAL_NOT_FOUND");
      if (current.status !== "PENDING") throw new Error("WITHDRAWAL_NOT_PENDING");
      const updated = await tx.liveWithdrawalRequest.update({
        where: { id },
        data: { status: "REJECTED", reviewedById: adminId, reviewedAt: this.clock.now(), adminNote },
      });
      await tx.liveCoinWallet.update({
        where: { userId: current.userId },
        data: {
          earningsMinor: { increment: current.amountMinor },
          pendingEarningsMinor: { decrement: current.amountMinor },
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: adminId,
          actorRole: "admin",
          action: "live.withdrawal.rejected",
          subjectType: "LiveWithdrawalRequest",
          subjectId: id,
          changes: { adminNote },
        },
      });
      return updated;
    });
  }

  /** Records the Paypack ref right after a successful cashout call (still PROCESSING). */
  async attachPaypackRef(id: string, paypackRef: string): Promise<void> {
    await this.db.liveWithdrawalRequest.update({ where: { id }, data: { paypackRef } });
  }

  /**
   * The cashout call itself failed (never reached Paypack, or Paypack rejected it
   * synchronously) — release the hold so the earnings aren't stuck unwithdrawable.
   */
  async markFailed(id: string, failureReason: string): Promise<LiveWithdrawalRequestRecord> {
    return this.db.$transaction(async (tx) => {
      const result = await tx.liveWithdrawalRequest.updateMany({
        where: { id, status: { in: ["PROCESSING", "PENDING"] } },
        data: { status: "FAILED", failureReason },
      });
      const current = await tx.liveWithdrawalRequest.findUniqueOrThrow({ where: { id } });
      if (result.count > 0) {
        await tx.liveCoinWallet.update({
          where: { userId: current.userId },
          data: {
            earningsMinor: { increment: current.amountMinor },
            pendingEarningsMinor: { decrement: current.amountMinor },
          },
        });
      }
      return current;
    });
  }

  /** Paypack confirmed success — remove the hold entirely (paid out, earnings are gone). */
  async markPaid(id: string, paidAt: Date): Promise<{ paid: boolean; request: LiveWithdrawalRequestRecord }> {
    return this.db.$transaction(async (tx) => {
      const result = await tx.liveWithdrawalRequest.updateMany({
        where: { id, status: { not: "PAID" } },
        data: { status: "PAID" },
      });
      const current = await tx.liveWithdrawalRequest.findUniqueOrThrow({ where: { id } });
      if (result.count === 0) {
        return { paid: false, request: current };
      }
      await tx.liveCoinWallet.update({
        where: { userId: current.userId },
        data: { pendingEarningsMinor: { decrement: current.amountMinor } },
      });
      void paidAt;
      return { paid: true, request: current };
    });
  }

  /** Sum of this user's completed payouts (net of fees), for the earnings dashboard. */
  async completedPayoutsTotal(userId: string): Promise<bigint> {
    const result = await this.db.liveWithdrawalRequest.aggregate({
      where: { userId, status: "PAID" },
      _sum: { netAmountMinor: true },
    });
    return result._sum.netAmountMinor ?? 0n;
  }

  async recordPaypackWebhookEvent(data: {
    providerEventId: string;
    liveWithdrawalRequestId: string | null;
    eventType: string;
    payload: Record<string, unknown>;
  }): Promise<{ id: string; processedAt: Date | null; isNew: boolean }> {
    try {
      const created = await this.db.providerWebhookEvent.create({
        data: {
          provider: "paypack",
          providerEventId: data.providerEventId,
          liveWithdrawalRequestId: data.liveWithdrawalRequestId,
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

  findByPaypackRef(ref: string): Promise<LiveWithdrawalRequestRecord | null> {
    return this.db.liveWithdrawalRequest.findUnique({ where: { paypackRef: ref } });
  }
}
