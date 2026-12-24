import { ERROR_CODES } from "@eventis/contracts";
import { Inject, Injectable } from "@nestjs/common";

import { Clock } from "../../../../common/clock.js";
import { AppError } from "../../../../common/errors/app-error.js";
import { ENV, type Env } from "../../../../config/env.js";
import { PaypackClientService } from "../../../../infrastructure/payment-gateways/paypack/paypack-client.service.js";
import { paypackStatusIsFailed, paypackStatusIsSuccess } from "../../../../infrastructure/payment-gateways/paypack/paypack.types.js";
import { normalizeRwandaPhone, PhoneNormalizationError } from "../../../identity/domain/phone.js";
import { LiveDirectoryService } from "../../live-directory/live-directory.service.js";
import { WithdrawalsService } from "../../withdrawals/application/withdrawals.service.js";
import {
  isTerminalPurchaseStatus,
  paypackStatusToPurchaseStatus,
  PURCHASE_EXPIRY_MINUTES,
  toPublicPurchaseStatus,
} from "../domain/purchase.js";
import type { LiveCoinPurchaseIntentRecord, MyRevenueSummaryRecord, RoomRevenueRecord } from "../domain/records.js";
import { splitGiftRevenue } from "../domain/revenue-split.js";
import { LiveCoinsRepository } from "../infrastructure/live-coins.repository.js";
import { toPurchaseResponse, type PurchaseResponse } from "../mappers/live-coins.mapper.js";

export interface CheckoutInput {
  readonly packageId: string;
  readonly phoneNumber: string;
}

@Injectable()
export class LiveCoinsService {
  constructor(
    private readonly repo: LiveCoinsRepository,
    private readonly clock: Clock,
    private readonly paypack: PaypackClientService,
    private readonly directory: LiveDirectoryService,
    private readonly withdrawals: WithdrawalsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private async readFeatureFlags(): Promise<{
    coinsEnabled: boolean;
    giftsEnabled: boolean;
    liveEnabled: boolean;
  }> {
    if (typeof this.repo.getFeatureFlags !== "function") {
      return { coinsEnabled: true, giftsEnabled: true, liveEnabled: true };
    }
    return this.repo.getFeatureFlags();
  }

  async getFeatureFlags(): Promise<{ coinsEnabled: boolean; giftsEnabled: boolean; liveEnabled: boolean }> {
    return this.readFeatureFlags();
  }

  get purchaseEnabled(): boolean {
    return this.env.LIVE_COINS_PURCHASE_ENABLED;
  }

  async packages() {
    const flags = await this.readFeatureFlags();
    const purchaseEnabled = flags.coinsEnabled && this.env.LIVE_COINS_PURCHASE_ENABLED;
    return { purchaseEnabled, coinsEnabled: flags.coinsEnabled, items: await this.repo.listActivePackages() };
  }

  gifts() {
    return this.repo.listActiveGifts();
  }

  wallet(userId: string) {
    return this.repo.getOrCreateWallet(userId);
  }

  async sendGift(
    senderId: string,
    input: { giftId: string; recipientUserId: string; liveRoomId: string; clientTransactionId: string },
  ): Promise<{ senderBalance: string; recipientBalance: string }> {
    const flags = await this.readFeatureFlags();
    if (!flags.giftsEnabled) {
      throw new AppError(
        ERROR_CODES.LIVE_PURCHASES_UNAVAILABLE,
        "Virtual gifting is currently disabled.",
        503,
      );
    }
    if (input.recipientUserId === senderId) {
      throw AppError.validation({
        recipient_user_id: ["You can't send a gift to yourself"],
      });
    }
    const gift = await this.repo.findGift(input.giftId);
    if (!gift || !gift.isActive) {
      throw AppError.notFound("Gift");
    }
    await this.assertRecipientIsLive(input.recipientUserId, input.liveRoomId);
    const revenue = await this.revenueDistributionFor({
      liveRoomId: input.liveRoomId,
      hostId: input.recipientUserId,
      senderId,
      giftId: gift.id,
      coinCost: gift.coinCost,
      clientTransactionId: input.clientTransactionId,
    });
    try {
      const result = await this.repo.sendGift({
        senderId,
        recipientId: input.recipientUserId,
        giftId: gift.id,
        coinCost: gift.coinCost,
        liveRoomId: input.liveRoomId,
        revenue,
      });
      return {
        senderBalance: result.senderBalance.toString(),
        recipientBalance: result.recipientBalance.toString(),
      };
    } catch (error) {
      if (error instanceof Error && error.message === "INSUFFICIENT_BALANCE") {
        throw new AppError(
          ERROR_CODES.PAYMENT_INSUFFICIENT_FUNDS,
          "You don't have enough coins to send this gift.",
          422,
        );
      }
      if (error instanceof Error && error.message === "RECIPIENT_NOT_FOUND") {
        throw AppError.notFound("Recipient");
      }
      throw error;
    }
  }

  /**
   * Computes how a gift's FRW-equivalent value splits across the platform, the
   * host, and (when the room's policy has opted in) every co-host currently
   * approved on stage — every gift gets a distribution now, not just
   * co-hosted ones. `undefined` only when LiveKit itself isn't configured at
   * all in this environment (an infra case, not a product one) — in that
   * case there's no way to know who the co-hosts are, so the distribution
   * conservatively treats the gift as solo (no co-host lookup possible).
   */
  private async revenueDistributionFor(input: {
    liveRoomId: string;
    hostId: string;
    senderId: string;
    giftId: string;
    coinCost: number;
    clientTransactionId: string;
  }) {
    const [coHostIds, payoutRateMinor, platformFeePercent, shareWithCoHosts] = await Promise.all([
      this.directory.configured() ? this.directory.coHostUserIds(input.liveRoomId) : Promise.resolve([]),
      this.withdrawals.getPayoutRateMinor(),
      this.withdrawals.getPlatformFeePercent(),
      this.repo.getRevenuePolicy(input.liveRoomId),
    ]);
    const split = splitGiftRevenue({
      hostId: input.hostId,
      coHostIds,
      coinCost: input.coinCost,
      payoutRateMinor,
      platformFeePercent,
      shareWithCoHosts,
    });
    return {
      liveRoomId: input.liveRoomId,
      giftId: input.giftId,
      senderId: input.senderId,
      hostId: input.hostId,
      clientTransactionId: input.clientTransactionId,
      coinCost: input.coinCost,
      payoutRateMinor,
      totalAmountMinor: split.totalAmountMinor,
      platformFeePercent,
      shareWithCoHosts,
      coHostIds: split.coHostIdsConsidered,
      participantCount: split.participantCount,
      platformShareMinor: split.platformShareMinor,
      shares: split.shares,
    };
  }

  /**
   * Lets a room's current host choose whether co-hosts share in gift revenue.
   * Verifies the caller is really that room's host when LiveKit is
   * configured; not configured fails open, matching the rest of this
   * module's "not configured" behaviour.
   */
  async setRevenuePolicy(
    hostId: string,
    liveRoomId: string,
    shareWithCoHosts: boolean,
  ): Promise<{ liveRoomId: string; shareWithCoHosts: boolean }> {
    if (this.directory.configured()) {
      let listing;
      try {
        listing = await this.directory.room(liveRoomId);
      } catch {
        throw AppError.validation({ live_room_id: ["This room is not currently live."] });
      }
      if (listing.host.id !== hostId) {
        throw AppError.forbidden();
      }
    }
    await this.repo.upsertRevenuePolicy({ liveRoomId, hostId, shareWithCoHosts });
    return { liveRoomId, shareWithCoHosts };
  }

  /** Any authenticated user may read this — a prospective co-host needs to see the
   * arrangement before accepting an invitation. */
  async getRevenuePolicy(liveRoomId: string): Promise<{
    liveRoomId: string;
    shareWithCoHosts: boolean;
    platformFeePercent: number;
    hostSharePercent: number;
  }> {
    const [shareWithCoHosts, platformFeePercent] = await Promise.all([
      this.repo.getRevenuePolicy(liveRoomId),
      this.withdrawals.getPlatformFeePercent(),
    ]);
    return { liveRoomId, shareWithCoHosts, platformFeePercent, hostSharePercent: 100 - platformFeePercent };
  }

  /**
   * The caller's own gift-revenue-share earnings (never another user's), merged
   * with their current withdrawable/pending/paid-out earnings balance — the
   * revenue-share ledger alone doesn't know about withdrawal status, so the
   * dashboard needs both sources combined.
   */
  async myRevenue(userId: string): Promise<{
    summary: MyRevenueSummaryRecord;
    earnings: { amountMinor: bigint; pendingAmountMinor: bigint; completedPayoutsAmountMinor: bigint };
    platformFeePercent: number;
  }> {
    const [summary, earnings, completedPayoutsAmountMinor, platformFeePercent] = await Promise.all([
      this.repo.myRevenueSummary(userId),
      this.withdrawals.earnings(userId),
      this.withdrawals.completedPayoutsTotal(userId),
      this.withdrawals.getPlatformFeePercent(),
    ]);
    return {
      summary,
      earnings: {
        amountMinor: earnings.amountMinor,
        pendingAmountMinor: earnings.pendingAmountMinor,
        completedPayoutsAmountMinor,
      },
      platformFeePercent,
    };
  }

  /**
   * The shared, in-session revenue-distribution view for a live room: total
   * gift revenue split so far, the platform's running share, and every
   * current host/co-host's individual earnings and share percentage.
   * Authorized to the room's host and its current co-hosts only — an
   * ordinary viewer gets 403, since this exposes other participants' revenue
   * shares (not their coin wallets, which stay private either way).
   */
  async roomRevenue(liveRoomId: string, userId: string): Promise<RoomRevenueRecord> {
    const listing = await this.directory.room(liveRoomId);
    const coHostIds = await this.directory.coHostUserIds(liveRoomId);
    if (listing.host.id !== userId && !coHostIds.includes(userId)) {
      throw AppError.forbidden();
    }
    return this.repo.roomRevenueSummary(liveRoomId);
  }

  /**
   * A gift always targets a specific live broadcast, so the recipient must
   * actually be the host of that live, currently-listed room — otherwise a
   * client could gift any user id regardless of whether they're really live.
   * Not configured (e.g. local dev without LiveKit credentials) fails open,
   * matching the rest of the live module's "not configured" behaviour.
   */
  private async assertRecipientIsLive(recipientUserId: string, liveRoomId: string): Promise<void> {
    if (!this.directory.configured()) return;
    let listing;
    try {
      listing = await this.directory.room(liveRoomId);
    } catch {
      throw AppError.validation({ recipient_user_id: ["This user is not currently live."] });
    }
    if (listing.host.id !== recipientUserId) {
      throw AppError.validation({ recipient_user_id: ["This user is not currently live."] });
    }
  }

  async checkout(
    userId: string,
    input: CheckoutInput,
    idempotencyKeyHeader: string | undefined,
  ): Promise<PurchaseResponse> {
    const flags = await this.readFeatureFlags();
    if (!flags.coinsEnabled || !this.purchaseEnabled) {
      throw new AppError(
        ERROR_CODES.LIVE_PURCHASES_UNAVAILABLE,
        "Coin purchases are currently disabled.",
        503,
      );
    }

    const key = normalizeIdempotencyKey(idempotencyKeyHeader);
    const phoneNumber = normalizePhone(input.phoneNumber);

    const existing = await this.repo.findPurchaseIntentByIdempotencyKey(userId, key);
    if (existing) {
      assertSameRequest(existing, { packageId: input.packageId, phoneNumber });
      return toPurchaseResponse(existing, messageForStatus(existing));
    }

    const pkg = await this.repo.findPackage(input.packageId);
    if (!pkg || !pkg.isActive) {
      throw AppError.validation({ package_id: ["This coin package is not available"] });
    }

    const now = this.clock.now();
    let intent: LiveCoinPurchaseIntentRecord;
    try {
      intent = await this.repo.createPurchaseIntent({
        userId,
        packageId: pkg.id,
        coins: pkg.coins,
        amountMinor: pkg.priceMinor,
        currency: pkg.currency,
        phoneNumber,
        idempotencyKey: key,
        expiresAt: new Date(now.getTime() + PURCHASE_EXPIRY_MINUTES * 60 * 1000),
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const raced = await this.repo.findPurchaseIntentByIdempotencyKey(userId, key);
        if (raced) {
          assertSameRequest(raced, { packageId: input.packageId, phoneNumber });
          return toPurchaseResponse(raced, messageForStatus(raced));
        }
      }
      throw error;
    }

    try {
      // Paypack requires this to be exactly 32 characters — our intent id is a UUID
      // (36 chars with dashes), so strip the dashes to get 32 hex chars, deterministically
      // derived from the same intent on every retry.
      const result = await this.paypack.cashin({
        amountMinor: intent.amountMinor,
        phoneE164: phoneNumber,
        idempotencyKey: intent.id.replace(/-/g, ""),
      });
      const updated = await this.repo.updatePurchaseIntent(intent.id, {
        status: paypackStatusToPurchaseStatus(result.status),
        paypackRef: result.ref,
      });
      return toPurchaseResponse(
        updated,
        "Approve the Mobile Money prompt on your phone to complete this purchase.",
      );
    } catch (error) {
      // Keep the real provider error here (admin-only, via the purchases list) — the
      // public response below stays generic. This is what actually let us diagnose
      // Paypack's "number not found for testing mode" / "not allowed to use this
      // number" rejections instead of guessing blind at a bare 502.
      const providerMessage = error instanceof Error ? error.message : String(error);
      await this.repo.updatePurchaseIntent(intent.id, {
        status: "UNKNOWN",
        failureReason: providerMessage.slice(0, 500),
      });
      throw new AppError(
        ERROR_CODES.PAYMENT_PROVIDER_UNAVAILABLE,
        "The payment provider is unavailable. Check the payment status before trying again.",
        502,
        { cause: error },
      );
    }
  }

  async paymentStatus(userId: string, id: string): Promise<PurchaseResponse> {
    const intent = await this.repo.findPurchaseIntentById(id);
    if (!intent || intent.userId !== userId) {
      throw AppError.notFound("Purchase");
    }
    if (isTerminalPurchaseStatus(intent.status)) {
      return toPurchaseResponse(intent, messageForStatus(intent));
    }
    if (!intent.paypackRef) {
      return toPurchaseResponse(intent, messageForStatus(intent));
    }

    const now = this.clock.now();
    let result;
    try {
      result = await this.paypack.findTransaction(intent.paypackRef);
    } catch {
      return toPurchaseResponse(intent, messageForStatus(intent));
    }

    if (paypackStatusIsSuccess(result.status)) {
      const { intent: updated } = await this.repo.creditWalletForPurchase(intent.id, now);
      return toPurchaseResponse(updated, "Payment completed — coins added to your wallet.");
    }

    if (paypackStatusIsFailed(result.status)) {
      const updated = await this.repo.updatePurchaseIntent(intent.id, {
        status: "FAILED",
        failureReason: "Paypack reported this payment as failed.",
      });
      return toPurchaseResponse(updated, messageForStatus(updated));
    }

    if (now.getTime() >= intent.expiresAt.getTime()) {
      const updated = await this.repo.updatePurchaseIntent(intent.id, { status: "EXPIRED" });
      return toPurchaseResponse(updated, messageForStatus(updated));
    }
    return toPurchaseResponse(intent, messageForStatus(intent));
  }

  /**
   * Processes a verified Paypack webhook payload: dedupes by (provider, event_id) via
   * `ProviderWebhookEvent`, then transitions the matching purchase intent. Cash-out
   * webhooks are ignored here — they belong to the (not yet built) withdrawals module.
   * Mirrors `PaymentWebhookService.process()` in the FindLove payments module.
   */
  async processWebhook(body: {
    event_id: string;
    kind: string;
    data: {
      ref: string;
      kind: "CASHIN" | "CASHOUT";
      status: string;
      amount: number;
    };
  }): Promise<{ received: true; duplicate: boolean }> {
    if (body.data.kind !== "CASHIN") {
      return { received: true, duplicate: false };
    }

    const intent = await this.repo.findPurchaseIntentByPaypackRef(body.data.ref);
    const { id: eventId, processedAt, isNew } = await this.repo.recordPaypackWebhookEvent({
      providerEventId: body.event_id,
      liveCoinPurchaseIntentId: intent?.id ?? null,
      eventType: body.kind,
      payload: body,
    });
    if (!isNew && processedAt !== null) {
      return { received: true, duplicate: true };
    }

    try {
      if (!intent) {
        // The webhook can arrive before our own cash-in call finishes writing
        // paypackRef. Leave the event unprocessed (processedAt stays null) so the
        // status-poll fallback can still complete the purchase; never drop it silently.
        await this.repo.markPaypackWebhookEventProcessed(eventId, {
          processedAt: null,
          error: `No matching purchase intent for Paypack ref ${body.data.ref}`,
        });
        return { received: true, duplicate: false };
      }

      if (Number(intent.amountMinor) !== body.data.amount) { // money-guard: equality check against Paypack's own numeric field, not money arithmetic
        throw AppError.validation({
          amount: ["Webhook amount does not match the purchase amount"],
        });
      }

      if (!isTerminalPurchaseStatus(intent.status)) {
        const status = body.data.status as "pending" | "successful" | "success" | "failed";
        if (status === "successful" || status === "success") {
          await this.repo.creditWalletForPurchase(intent.id, this.clock.now());
        } else if (status === "failed") {
          await this.repo.updatePurchaseIntent(intent.id, {
            status: "FAILED",
            failureReason: "Paypack reported this payment as failed.",
          });
        }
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
      idempotency_key: ["Idempotency-Key header is required to start a coin purchase"],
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

function assertSameRequest(
  existing: LiveCoinPurchaseIntentRecord,
  input: { packageId: string; phoneNumber: string },
): void {
  if (existing.packageId !== input.packageId || existing.phoneNumber !== input.phoneNumber) {
    throw AppError.conflict(
      ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
      "This idempotency key was already used for a different purchase request",
    );
  }
}

function messageForStatus(intent: LiveCoinPurchaseIntentRecord): string {
  const status = toPublicPurchaseStatus(intent.status);
  if (status === "succeeded") return "This purchase has already been completed.";
  if (status === "unknown") {
    return "The payment status is unknown. Check the status before trying again.";
  }
  if (status === "pending") {
    return "Approve the Mobile Money prompt on your phone to complete this purchase.";
  }
  return intent.failureReason ?? "This purchase did not complete. Start a new purchase to try again.";
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}
