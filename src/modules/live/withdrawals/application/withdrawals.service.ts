import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable } from "@nestjs/common";

import { Clock } from "../../../../common/clock.js";
import { AppError } from "../../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../../config/env.js";
import { PaypackClientService } from "../../../../infrastructure/payment-gateways/paypack/paypack-client.service.js";
import { paypackStatusIsFailed, paypackStatusIsSuccess } from "../../../../infrastructure/payment-gateways/paypack/paypack.types.js";
import { normalizeRwandaPhone, PhoneNormalizationError } from "../../../identity/domain/phone.js";
import type { AdminWithdrawalRequestRecord, LiveWithdrawalRequestRecord } from "../domain/records.js";
import { assertMinWithdrawal, minorToDisplayCoins } from "../domain/withdrawal-rules.js";
import type { WithdrawalListFilters } from "../infrastructure/withdrawals.repository.js";
import { WithdrawalsRepository } from "../infrastructure/withdrawals.repository.js";

export interface RequestWithdrawalInput {
  /** The FRW amount the user asked to withdraw, in minor units — never a coin count. */
  readonly amountMinor: bigint;
  readonly phoneNumber: string;
}

@Injectable()
export class WithdrawalsService {
  constructor(
    private readonly repo: WithdrawalsRepository,
    private readonly clock: Clock,
    private readonly paypack: PaypackClientService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  get withdrawalsEnabled(): boolean {
    return this.env.LIVE_WITHDRAWALS_ENABLED;
  }

  /**
   * A host's withdrawable gift-revenue earnings — entirely separate from, and never
   * derived from, their purchased/spendable coin balance. `amountMinor`/
   * `pendingAmountMinor` are read directly off `earningsMinor`/`pendingEarningsMinor`;
   * no coin-to-FRW conversion happens here any more, because earnings are FRW-native
   * from the moment a gift lands.
   */
  async earnings(userId: string) {
    const [wallet, settings] = await Promise.all([this.repo.getCoinWallet(userId), this.repo.getSettings()]);
    return {
      amountMinor: wallet?.earningsMinor ?? 0n,
      pendingAmountMinor: wallet?.pendingEarningsMinor ?? 0n,
      payoutRateMinor: settings.payoutRateMinor,
      minWithdrawalMinor: settings.minWithdrawalMinor,
    };
  }

  /** The current coin-to-FRW exchange rate, for anything outside this module that needs
   * it (e.g. gift revenue-share splitting) — always the live admin-configured value. */
  async getPayoutRateMinor(): Promise<number> {
    return (await this.repo.getSettings()).payoutRateMinor;
  }

  /** The platform's cut (whole percent, 0-100) of every gift's FRW value — the host
   * pool is always the derived complement, never stored independently. */
  async getPlatformFeePercent(): Promise<number> {
    return (await this.repo.getSettings()).platformFeePercent;
  }

  async setPlatformFeePercent(platformFeePercent: number, adminId: string) {
    if (!Number.isInteger(platformFeePercent) || platformFeePercent < 0 || platformFeePercent > 100) {
      throw AppError.validation({ platformFeePercent: ["Must be a whole number between 0 and 100"] });
    }
    return this.repo.updatePlatformFeePercent(platformFeePercent, adminId);
  }

  completedPayoutsTotal(userId: string): Promise<bigint> {
    return this.repo.completedPayoutsTotal(userId);
  }

  async requestWithdrawal(
    userId: string,
    input: RequestWithdrawalInput,
    idempotencyKeyHeader: string | undefined,
  ): Promise<LiveWithdrawalRequestRecord> {
    if (!this.withdrawalsEnabled) {
      throw new AppError(
        ERROR_CODES.LIVE_PURCHASES_UNAVAILABLE,
        "Withdrawals aren't available yet.",
        503,
      );
    }
    if (input.amountMinor <= 0n) {
      throw AppError.validation({ amount_minor: ["Enter a positive amount to withdraw"] });
    }
    const key = normalizeIdempotencyKey(idempotencyKeyHeader);
    const phoneNumber = normalizePhone(input.phoneNumber);

    const existing = await this.repo.findByIdempotencyKey(userId, key);
    if (existing) return existing;

    const settings = await this.repo.getSettings();

    const minError = assertMinWithdrawal(input.amountMinor, settings.minWithdrawalMinor);
    if (minError) {
      throw AppError.validation({ amount_minor: [minError] });
    }

    try {
      return await this.repo.createWithdrawalRequest({
        userId,
        amountMinor: input.amountMinor,
        displayCoins: minorToDisplayCoins(input.amountMinor, settings.payoutRateMinor),
        phoneNumber,
        idempotencyKey: key,
      });
    } catch (error) {
      if (error instanceof Error && error.message === "INSUFFICIENT_BALANCE") {
        throw new AppError(
          ERROR_CODES.PAYMENT_INSUFFICIENT_FUNDS,
          "Your available balance doesn't cover this withdrawal.",
          422,
        );
      }
      if (isUniqueConstraintError(error)) {
        const raced = await this.repo.findByIdempotencyKey(userId, key);
        if (raced) return raced;
      }
      throw error;
    }
  }

  listMine(userId: string, params: { page: number; pageSize: number }) {
    return this.repo.listMine(userId, params);
  }

  async status(userId: string, id: string): Promise<LiveWithdrawalRequestRecord> {
    const request = await this.repo.findById(id);
    if (!request || request.userId !== userId) {
      throw AppError.notFound("Withdrawal request");
    }
    if (request.status !== "PROCESSING" || !request.paypackRef) {
      return request;
    }
    let result;
    try {
      result = await this.paypack.findTransaction(request.paypackRef);
    } catch {
      return request;
    }
    if (paypackStatusIsSuccess(result.status)) {
      const { request: updated } = await this.repo.markPaid(request.id, this.clock.now());
      return updated;
    }
    if (paypackStatusIsFailed(result.status)) {
      return this.repo.markFailed(request.id, "Paypack reported this withdrawal as failed.");
    }
    return request;
  }

  adminList(filters: WithdrawalListFilters) {
    return this.repo.adminList(filters);
  }

  async getMinWithdrawal() {
    return this.repo.getSettings();
  }

  async setMinWithdrawal(minWithdrawalMinor: bigint, adminId: string) {
    if (minWithdrawalMinor < 0n) {
      throw AppError.validation({ minWithdrawalMinor: ["Must be zero or a positive amount"] });
    }
    return this.repo.updateMinWithdrawal(minWithdrawalMinor, adminId);
  }

  async setPayoutRate(payoutRateMinor: number, adminId: string) {
    if (!Number.isInteger(payoutRateMinor) || payoutRateMinor <= 0) {
      throw AppError.validation({ payoutRateMinor: ["Must be a positive whole number of minor units per coin"] });
    }
    return this.repo.updatePayoutRate(payoutRateMinor, adminId);
  }

  /**
   * Always returns the admin-shaped record (with the requester's user summary) — the
   * same shape the list endpoint returns — so the admin UI never gets a differently
   * shaped response depending on which action it just took.
   */
  async review(
    adminId: string,
    id: string,
    action: "approve" | "reject",
    adminNote: string | undefined,
  ): Promise<AdminWithdrawalRequestRecord> {
    if (action === "reject") {
      if (!adminNote?.trim()) {
        throw AppError.validation({ adminNote: ["A note is required when rejecting a withdrawal"] });
      }
      const rejected = await this.rejectMapped(id, adminId, adminNote);
      return this.requireAdminRecord(rejected.id);
    }

    const approved = await this.approveMapped(id, adminId, adminNote);
    try {
      const result = await this.paypack.cashout({
        amountMinor: approved.netAmountMinor,
        phoneE164: approved.phoneNumber,
        idempotencyKey: approved.id.replace(/-/g, ""),
      });
      await this.repo.attachPaypackRef(approved.id, result.ref);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.repo.markFailed(approved.id, message.slice(0, 500));
    }
    return this.requireAdminRecord(approved.id);
  }

  private async requireAdminRecord(id: string): Promise<AdminWithdrawalRequestRecord> {
    const record = await this.repo.findAdminById(id);
    if (!record) throw AppError.notFound("Withdrawal request");
    return record;
  }

  private async approveMapped(id: string, adminId: string, adminNote: string | undefined) {
    try {
      return await this.repo.markApproved(id, adminId, adminNote);
    } catch (error) {
      if (error instanceof Error && error.message === "WITHDRAWAL_NOT_PENDING") {
        throw AppError.conflict(
          ERROR_CODES.VALIDATION_FAILED,
          "This withdrawal request is no longer pending review.",
        );
      }
      throw error;
    }
  }

  private async rejectMapped(id: string, adminId: string, adminNote: string) {
    try {
      return await this.repo.markRejected(id, adminId, adminNote);
    } catch (error) {
      if (error instanceof Error && (error.message === "WITHDRAWAL_NOT_PENDING" || error.message === "WITHDRAWAL_NOT_FOUND")) {
        throw AppError.conflict(
          ERROR_CODES.VALIDATION_FAILED,
          "This withdrawal request is no longer pending review.",
        );
      }
      throw error;
    }
  }

  /**
   * Processes a verified Paypack webhook payload for a CASHOUT event — mirrors
   * LiveCoinsService.processWebhook. CASHIN events are ignored here (handled by live-coins).
   */
  async processWebhook(body: {
    event_id: string;
    kind: string;
    data: { ref: string; kind: "CASHIN" | "CASHOUT"; status: string; amount: number };
  }): Promise<{ received: true; duplicate: boolean }> {
    if (body.data.kind !== "CASHOUT") {
      return { received: true, duplicate: false };
    }

    const request = await this.repo.findByPaypackRef(body.data.ref);
    const { id: eventId, processedAt, isNew } = await this.repo.recordPaypackWebhookEvent({
      providerEventId: body.event_id,
      liveWithdrawalRequestId: request?.id ?? null,
      eventType: body.kind,
      payload: body,
    });
    if (!isNew && processedAt !== null) {
      return { received: true, duplicate: true };
    }

    try {
      if (!request) {
        await this.repo.markPaypackWebhookEventProcessed(eventId, {
          processedAt: null,
          error: `No matching withdrawal request for Paypack ref ${body.data.ref}`,
        });
        return { received: true, duplicate: false };
      }
      const status = body.data.status as "pending" | "successful" | "success" | "failed";
      if (status === "successful" || status === "success") {
        await this.repo.markPaid(request.id, this.clock.now());
      } else if (status === "failed") {
        await this.repo.markFailed(request.id, "Paypack reported this withdrawal as failed.");
      }
      await this.repo.markPaypackWebhookEventProcessed(eventId, { processedAt: this.clock.now() });
      return { received: true, duplicate: false };
    } catch (error) {
      await this.repo.markPaypackWebhookEventProcessed(eventId, {
        processedAt: null,
        error: error instanceof Error ? error.message.slice(0, 500) : "Webhook processing failed",
      });
      throw error;
    }
  }
}

function normalizeIdempotencyKey(value: string | undefined): string {
  if (value === undefined) {
    throw AppError.validation({
      idempotency_key: ["Idempotency-Key header is required to request a withdrawal"],
    });
  }
  const key = value.trim();
  if (key.length < 8 || key.length > 64) {
    throw AppError.validation({
      idempotency_key: ["Idempotency-Key header must be between 8 and 64 characters"],
    });
  }
  return key;
}

function normalizePhone(value: string): string {
  try {
    return normalizeRwandaPhone(value);
  } catch (error) {
    if (error instanceof PhoneNormalizationError) {
      throw AppError.validation({ phone_number: ["Enter a valid Rwanda mobile number"] });
    }
    throw error;
  }
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}
