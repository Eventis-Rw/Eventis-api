import { Injectable, Logger } from "@nestjs/common";

import { Clock } from "../../../../common/clock.js";
import { AppError } from "../../../../common/errors/app-error.js";
import {
  PaypackApiError,
  PaypackClientService,
} from "../../../../infrastructure/payment-gateways/paypack/paypack-client.service.js";
import {
  paypackStatusIsFailed,
  paypackStatusIsPending,
} from "../../../../infrastructure/payment-gateways/paypack/paypack.types.js";
import type { PurchaseVerdict } from "../domain/purchase-verdict.js";
import { evaluateRateLimit } from "../domain/rate-limit.js";
import type { LiveCoinPurchaseIntentRecord } from "../domain/records.js";
import { LiveCoinsRepository } from "../infrastructure/live-coins.repository.js";

export type { PurchaseVerdict, PurchaseVerdictKind } from "../domain/purchase-verdict.js";

const RECHECK_MAX_REQUESTS = 20;
const RECHECK_WINDOW_MS = 60_000;
const SWEEP_BATCH_SIZE = 50;

/**
 * Backs the admin "Payment Reconciliation" page: a single shared Paypack-verification
 * core, called by a read-only admin "recheck" action, an explicit admin "reconcile"
 * action that's the only thing here allowed to commit a credit, and an automatic
 * background sweep (see `sweepStalePendingPurchases`, wired into `worker.ts`). Every
 * credit, manual or automatic, goes through `LiveCoinsRepository.creditWalletForPurchase`
 * — the same atomic, idempotent function the webhook and the mobile app's own status
 * poll already use. Nobody here reimplements wallet-crediting.
 */
@Injectable()
export class LiveCoinsReconciliationService {
  private readonly logger = new Logger(LiveCoinsReconciliationService.name);
  private readonly rateLimitBuckets = new Map<string, number[]>();

  constructor(
    private readonly repo: LiveCoinsRepository,
    private readonly paypack: PaypackClientService,
    private readonly clock: Clock,
  ) {}

  private consumeRateLimit(adminId: string): void {
    const current = this.rateLimitBuckets.get(adminId) ?? [];
    const result = evaluateRateLimit(current, this.clock.nowMs(), RECHECK_MAX_REQUESTS, RECHECK_WINDOW_MS);
    this.rateLimitBuckets.set(adminId, result.next);
    if (result.limited) throw AppError.rateLimited(result.retryAfterSeconds);
  }

  /** Never trusts anything the frontend sends — always re-reads Paypack's own API for
   * this purchase's stored reference, and amount/kind matches are computed from that
   * live result against our own stored record, never from request input. */
  private async verify(
    intent: Pick<LiveCoinPurchaseIntentRecord, "paypackRef" | "amountMinor">,
  ): Promise<PurchaseVerdict> {
    if (!intent.paypackRef) {
      return { kind: "UNAVAILABLE", detail: "No Paypack reference has been recorded for this purchase yet." };
    }
    let result;
    try {
      result = await this.paypack.findTransaction(intent.paypackRef);
    } catch (error) {
      if (error instanceof PaypackApiError && error.status === 404) {
        return { kind: "NOT_FOUND", detail: "Paypack has no record of this transaction reference." };
      }
      return {
        kind: "UNAVAILABLE",
        detail: error instanceof Error ? error.message : "Paypack is temporarily unavailable.",
      };
    }
    if (paypackStatusIsFailed(result.status)) {
      return { kind: "FAILED", paypackStatus: result.status, paypackAmount: result.amount, paypackKind: result.kind };
    }
    if (paypackStatusIsPending(result.status)) {
      return { kind: "PENDING", paypackStatus: result.status, paypackAmount: result.amount, paypackKind: result.kind };
    }
    // Paypack reports success — confirm this reference really belongs to this purchase
    // (amount) and really is a coin purchase (kind) before treating it as a clean match.
    const amountMatches = Number(intent.amountMinor) === result.amount; // money-guard: equality check against Paypack's own numeric field, not money arithmetic
    const kindMatches = result.kind === "CASHIN";
    if (!amountMatches || !kindMatches) {
      return {
        kind: "MISMATCH",
        paypackStatus: result.status,
        paypackAmount: result.amount,
        paypackKind: result.kind,
        detail: !kindMatches
          ? `Paypack reports this reference as a ${result.kind} transaction, not a coin purchase.`
          : `Paypack reports an amount of ${result.amount} for this reference, which does not match this purchase.`,
      };
    }
    return { kind: "SUCCESS", paypackStatus: result.status, paypackAmount: result.amount, paypackKind: result.kind };
  }

  /** Read-only — never mutates the purchase or credits anything, so an admin can click
   * it freely. Skips the live Paypack call once a purchase already has a final status. */
  async recheckPurchase(
    intentId: string,
    adminId: string,
  ): Promise<{ intent: LiveCoinPurchaseIntentRecord; verdict: PurchaseVerdict }> {
    this.consumeRateLimit(adminId);
    const intent = await this.repo.findPurchaseIntentById(intentId);
    if (!intent) throw AppError.notFound("Purchase");
    if (intent.status === "SUCCEEDED") {
      return { intent, verdict: { kind: "SUCCESS", detail: "This purchase has already been completed." } };
    }
    if (intent.status === "FAILED" || intent.status === "EXPIRED" || intent.status === "CANCELLED") {
      return { intent, verdict: { kind: "FAILED", detail: "This purchase already has a final status." } };
    }
    const verdict = await this.verify(intent);
    await this.repo.auditLog({
      actorId: adminId,
      action: "live.coins.purchase.rechecked",
      subjectType: "LiveCoinPurchaseIntent",
      subjectId: intentId,
      changes: { verdict: verdict.kind, paypackStatus: verdict.paypackStatus ?? null },
    });
    return { intent, verdict };
  }

  /** The only path in this feature allowed to commit a credit. Always re-verifies fresh
   * against Paypack (never trusts a prior recheck call), and only ever credits on a
   * clean SUCCESS verdict — the credited amount always comes from the purchase's own
   * `coins`/`amountMinor`, never from request input. Reuses `creditWalletForPurchase`'s
   * atomic guard, so a repeat call on an already-credited purchase is a safe no-op. */
  async reconcilePurchase(
    intentId: string,
    adminId: string,
  ): Promise<{ intent: LiveCoinPurchaseIntentRecord; credited: boolean; verdict: PurchaseVerdict }> {
    this.consumeRateLimit(adminId);
    const intent = await this.repo.findPurchaseIntentById(intentId);
    if (!intent) throw AppError.notFound("Purchase");
    if (intent.status === "SUCCEEDED") {
      return {
        intent,
        credited: false,
        verdict: { kind: "SUCCESS", detail: "This purchase was already reconciled." },
      };
    }
    const verdict = await this.verify(intent);
    if (verdict.kind !== "SUCCESS") {
      throw AppError.validation({
        payment: [verdict.detail ?? `Paypack does not confirm this payment as successful (${verdict.kind}).`],
      });
    }
    const { credited, intent: updated } = await this.repo.creditWalletForPurchase(intentId, this.clock.now(), {
      reconciledByAdminId: adminId,
    });
    await this.repo.auditLog({
      actorId: adminId,
      action: "live.coins.purchase.reconciled",
      subjectType: "LiveCoinPurchaseIntent",
      subjectId: intentId,
      changes: {
        coins: updated.coins,
        amountMinor: updated.amountMinor.toString(),
        paypackRef: updated.paypackRef,
      },
    });
    return { intent: updated, credited, verdict };
  }

  /** The only place in this feature that auto-commits without a human confirming
   * first — appropriate here because nobody is watching a background job run. Credits
   * a clean success, marks a confirmed failure/expiry, and flags (via `failureReason`,
   * without crediting) a Paypack-says-success-but-amount-mismatch case for a human to
   * look at — never leaves a genuinely still-pending purchase untouched. */
  async sweepStalePendingPurchases(
    cutoff: Date,
  ): Promise<{ processed: number; credited: number; failed: number; flagged: number }> {
    const stale = await this.repo.findStalePendingIntents(cutoff, SWEEP_BATCH_SIZE);
    let credited = 0;
    let failed = 0;
    let flagged = 0;
    const now = this.clock.now();
    for (const intent of stale) {
      const verdict = await this.verify(intent);
      if (verdict.kind === "SUCCESS") {
        const result = await this.repo.creditWalletForPurchase(intent.id, now, { reconciledByAdminId: null });
        if (result.credited) {
          credited += 1;
          await this.repo.auditLog({
            actorId: null,
            actorRole: "system",
            action: "live.coins.purchase.auto_reconciled",
            subjectType: "LiveCoinPurchaseIntent",
            subjectId: intent.id,
            changes: { coins: intent.coins, paypackRef: intent.paypackRef },
          });
        }
      } else if (verdict.kind === "FAILED") {
        await this.repo.updatePurchaseIntent(intent.id, {
          status: "FAILED",
          failureReason: "Paypack reported this payment as failed.",
        });
        failed += 1;
      } else if (verdict.kind === "MISMATCH") {
        await this.repo.updatePurchaseIntent(intent.id, {
          failureReason: (verdict.detail ?? "Paypack result does not match this purchase.").slice(0, 500),
        });
        flagged += 1;
        await this.repo.auditLog({
          actorId: null,
          actorRole: "system",
          action: "live.coins.purchase.auto_flagged",
          subjectType: "LiveCoinPurchaseIntent",
          subjectId: intent.id,
          changes: { detail: verdict.detail ?? null },
        });
      } else if (now.getTime() >= intent.expiresAt.getTime()) {
        await this.repo.updatePurchaseIntent(intent.id, { status: "EXPIRED" });
      }
      // PENDING / UNAVAILABLE / NOT_FOUND: genuinely still pending, or Paypack couldn't
      // be reached — left untouched for the next sweep rather than guessed at.
    }
    if (stale.length) {
      this.logger.log(
        `Reconciliation sweep processed ${stale.length}: ${credited} credited, ${failed} failed, ${flagged} flagged`,
      );
    }
    return { processed: stale.length, credited, failed, flagged };
  }
}
