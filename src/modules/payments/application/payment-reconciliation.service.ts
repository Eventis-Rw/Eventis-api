import { Injectable, Logger } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import { PaypackSubscriptionsPaymentProvider } from "../../../infrastructure/payment-gateways/paypack-subscriptions/index.js";
import {
  isRecoveryFromTerminal,
  providerStatusToPaymentStatus,
  type PaymentIntentWithPlan,
} from "../domain/payment.js";
import { PaymentRepository } from "../infrastructure/payment.repository.js";

import { PaymentCompletionRegistry } from "./payment-completion.registry.js";

const SWEEP_BATCH_SIZE = 50;
const SUBSCRIPTIONS_PROVIDER = "paypack_subscriptions";

export type ReconciliationVerdict =
  | "recovered"
  | "failed"
  | "expired"
  | "unchanged"
  | "resynced"
  | "resync_failed"
  | "check_failed";

/**
 * Backs the subscriptions Paypack app's background reconciliation, mirroring
 * LiveCoinsReconciliationService's sweep: the only thing here that ever
 * recovers a payment is a fresh, positive status check against the provider
 * itself — never a timeout. Recovery always goes through the same
 * PaymentCompletionRegistry.dispatchSucceeded() every webhook and status-poll
 * path already uses, so there is exactly one subscription activation
 * implementation in the system, not a second one for the background sweep —
 * `verifyAndRecover` below is that one shared per-payment recovery step, used
 * both by the sweep and by the admin "recheck now" action.
 *
 * Scoped to the `paypack_subscriptions` provider only — the generic
 * aggregator/Live-coins Paypack payments are owned by their own existing
 * reconciliation paths and are not touched here.
 */
@Injectable()
export class PaymentReconciliationService {
  private readonly logger = new Logger(PaymentReconciliationService.name);

  constructor(
    private readonly payments: PaymentRepository,
    private readonly provider: PaypackSubscriptionsPaymentProvider,
    private readonly completions: PaymentCompletionRegistry,
    private readonly clock: Clock,
  ) {}

  async sweepStalePendingPayments(
    cutoff: Date,
  ): Promise<{ processed: number; recovered: number; failed: number; expired: number; flagged: number }> {
    const stale = await this.payments.findStalePendingPayments(
      SUBSCRIPTIONS_PROVIDER,
      cutoff,
      SWEEP_BATCH_SIZE,
    );
    let recovered = 0;
    let failed = 0;
    let expired = 0;
    let flagged = 0;

    for (const intent of stale) {
      try {
        const verdict = await this.verifyAndRecover(intent, { actorId: null, actorRole: "system" });
        if (verdict === "recovered") recovered += 1;
        else if (verdict === "failed") failed += 1;
        else if (verdict === "expired") expired += 1;
        else if (verdict === "check_failed") flagged += 1;
      } catch {
        // Paypack confirmed the money moved, but our own activation path rejected it for
        // a business reason (e.g. an Organiser application not yet approved) — this is
        // not a crash, it's one payment stuck pending a human decision; verifyAndRecover
        // has already logged and audited it below. Flag it and move on so one bad payment
        // can never block the rest of this batch from reconciling.
        flagged += 1;
      }
    }

    if (stale.length) {
      this.logger.log(
        `Payments reconciliation sweep processed ${stale.length}: ${recovered} recovered, ${failed} failed, ${expired} expired, ${flagged} flagged`,
      );
    }
    return { processed: stale.length, recovered, failed, expired, flagged };
  }

  /** Admin-triggered single-payment recheck — the same verification/recovery
   * step the background sweep runs, available on demand for one payment. */
  async recheckPayment(
    paymentId: string,
    actorId: string,
  ): Promise<{ payment: PaymentIntentWithPlan; verdict: ReconciliationVerdict }> {
    const intent = await this.payments.findPaymentById(paymentId);
    if (!intent) throw AppError.notFound("Payment");
    if (intent.provider !== SUBSCRIPTIONS_PROVIDER) {
      throw AppError.validation({
        payment: ["This payment was not made through the subscriptions Paypack application."],
      });
    }
    // Only a payment already SUCCEEDED is truly done — FAILED/CANCELLED/EXPIRED can
    // still be recovered here on demand if Paypack now reports success (the same
    // tolerance the webhook path already applies via canApplyWebhookSuccess/
    // isRecoveryFromTerminal), so an admin's "Recheck now" is never a permanent dead
    // end for a payment the system itself previously (and possibly wrongly) closed out.
    if (intent.status === "SUCCEEDED") {
      // The payment itself needs no re-verification against Paypack, but its downstream
      // activation can still be stuck even though the money is confirmed in — e.g. a
      // subscription that activated under an older code path before it synced a linked
      // record, or one a prior activation attempt rejected for a business reason that no
      // longer applies. Re-dispatch the same idempotent completion handler every webhook
      // and status-poll path already uses, so any such straggler resolves, without
      // touching the payment's own status or querying the provider again.
      const verdict = await this.resyncActivation(intent, { actorId, actorRole: "admin" });
      return { payment: intent, verdict };
    }
    const verdict = await this.verifyAndRecover(intent, { actorId, actorRole: "admin" });
    const refreshed = (await this.payments.findPaymentById(paymentId)) ?? intent;
    return { payment: refreshed, verdict };
  }

  private async verifyAndRecover(
    intent: PaymentIntentWithPlan,
    actor: { actorId: string | null; actorRole: string },
  ): Promise<ReconciliationVerdict> {
    if (intent.status === "SUCCEEDED") return "unchanged";

    // PROVIDER_REQUESTED plus a stored failureReason means Paypack already
    // confirmed this one succeeded on an earlier pass, but local activation was
    // rejected for a business reason (see the catch below) — that fact doesn't
    // change by asking Paypack again, and re-querying an old, already-settled
    // transaction can come back with an inconsistent verdict that would
    // otherwise incorrectly re-expire money that's already in. Retry activation
    // directly against the already-confirmed transaction instead.
    if (intent.status === "PROVIDER_REQUESTED" && intent.failureReason) {
      return this.retryActivation(intent, actor);
    }

    // Our own webhook history is ground truth, already on file — check it before ever
    // asking Paypack again. A live find-by-ref call can come back with no usable status
    // for an older/already-settled transaction (observed directly: the response simply
    // omits the `status` field once Paypack considers it archived), which would
    // otherwise misread a payment the webhook already confirmed succeeded as "still
    // pending" and even expire it. This is the one case recovery never needs a live
    // provider call at all.
    if (await this.payments.hasSuccessfulWebhookEvent(intent.id)) {
      if (isRecoveryFromTerminal(intent.status)) {
        await this.payments.auditLog({
          ...actor,
          action: "payment.reconciliation.recovered_from_terminal",
          subjectType: "PaymentIntent",
          subjectId: intent.id,
          changes: { from: intent.status, reference: intent.reference, source: "webhook_history" },
        });
      }
      const updated = await this.payments.updatePaymentIntent(intent.id, {
        status: "PROVIDER_REQUESTED",
      });
      return this.retryActivation(updated, actor);
    }

    let result;
    try {
      result = await this.provider.getStatus({
        reference: intent.reference,
        providerTransactionId: intent.providerTransactionId,
      });
    } catch (error) {
      // Distinct from a genuine "Paypack says still pending" — this is "we couldn't even
      // ask Paypack" (auth failure, timeout, the transaction ref not found at their
      // endpoint, ...). Folding this into "unchanged" would tell an admin clicking
      // "Recheck now" that the payment is confirmed still pending, when the truth is the
      // check itself never completed — audited and surfaced distinctly so that
      // difference is never silently lost.
      this.logger.warn(
        { err: error, paymentId: intent.id },
        "Reconciliation status check failed; left for the next sweep",
      );
      await this.payments.auditLog({
        ...actor,
        action: "payment.reconciliation.check_failed",
        subjectType: "PaymentIntent",
        subjectId: intent.id,
        changes: {
          reference: intent.reference,
          error: error instanceof Error ? error.message.slice(0, 500) : String(error),
        },
      });
      return "check_failed";
    }

    const now = this.clock.now();
    const status = providerStatusToPaymentStatus(result.status);
    if (status === "SUCCEEDED") {
      if (isRecoveryFromTerminal(intent.status)) {
        // An earlier pass (sweep or webhook) closed this out as FAILED/CANCELLED/EXPIRED,
        // but Paypack is confirming success now — same unusual-but-valid recovery the
        // webhook path already allows, surfaced here too so an admin can see it happened.
        await this.payments.auditLog({
          ...actor,
          action: "payment.reconciliation.recovered_from_terminal",
          subjectType: "PaymentIntent",
          subjectId: intent.id,
          changes: { from: intent.status, reference: intent.reference },
        });
      }
      const updated = await this.payments.updatePaymentIntent(intent.id, {
        status: "PROVIDER_REQUESTED",
        providerTransactionId: result.providerTransactionId ?? intent.providerTransactionId,
      });
      return this.retryActivation(updated, actor);
    }
    if (status === "FAILED" || status === "CANCELLED") {
      const updated = await this.payments.updatePaymentIntent(intent.id, {
        status,
        providerTransactionId: result.providerTransactionId ?? intent.providerTransactionId,
        failureReason: result.message ?? "Paypack reported this payment as failed.",
      });
      await this.payments.auditLog({
        ...actor,
        action: "payment.reconciliation.auto_failed",
        subjectType: "PaymentIntent",
        subjectId: intent.id,
        changes: { reference: intent.reference, paypackStatus: result.status },
      });
      await this.completions.dispatchFailed(updated, now);
      return "failed";
    }
    if (now.getTime() >= intent.expiresAt.getTime()) {
      const updated = await this.payments.updatePaymentIntent(intent.id, { status: "EXPIRED" });
      await this.completions.dispatchFailed(updated, now);
      return "expired";
    }
    // Still PENDING/UNKNOWN and not yet expired: genuinely still in flight, or
    // Paypack couldn't give a determinate answer — left untouched for the next sweep.
    return "unchanged";
  }

  /** Re-dispatches completion for a payment already SUCCEEDED, to catch up any
   * downstream state (subscription/application) that didn't sync on an earlier
   * activation attempt. Every registered completion handler is written to be a safe
   * no-op for a target already in its activated state (the same guarantee that
   * already protects against a duplicate webhook or a status-poll race), so calling
   * it again here is never a double-charge or a duplicate email — unlike
   * retryActivation, this never touches the payment's own status/failureReason or
   * writes a "recovered" audit entry, since nothing about the payment itself changed. */
  private async resyncActivation(
    intent: PaymentIntentWithPlan,
    actor: { actorId: string | null; actorRole: string },
  ): Promise<ReconciliationVerdict> {
    try {
      await this.completions.dispatchSucceeded(intent, this.clock.now());
    } catch (error) {
      this.logger.error(
        { err: error, paymentId: intent.id },
        "Resync of an already-succeeded payment's downstream activation failed",
      );
      await this.payments.auditLog({
        ...actor,
        action: "payment.reconciliation.resync_failed",
        subjectType: "PaymentIntent",
        subjectId: intent.id,
        changes: {
          reference: intent.reference,
          purpose: intent.purpose,
          error: error instanceof Error ? error.message.slice(0, 500) : String(error),
        },
      });
      return "resync_failed";
    }
    return "resynced";
  }

  /** Dispatches activation for a payment Paypack has already confirmed succeeded —
   * used both right after a fresh confirmation and when retrying one that was
   * previously blocked. Never touches the provider; the confirmed-success fact
   * is already settled. */
  private async retryActivation(
    intent: PaymentIntentWithPlan,
    actor: { actorId: string | null; actorRole: string },
  ): Promise<ReconciliationVerdict> {
    try {
      await this.completions.dispatchSucceeded(intent, this.clock.now());
    } catch (error) {
      // Paypack genuinely confirmed this payment, but local activation rejected it for
      // a business reason (e.g. an Organiser application not yet approved) — never
      // silently swallowed: logged, audited, and the real reason is still surfaced to
      // whoever asked (the sweep or an admin's "recheck now"). The reason is also saved
      // onto the payment itself so a later pass can retry activation directly instead
      // of re-querying Paypack and risking an incorrect re-expiry of confirmed money.
      this.logger.error(
        { err: error, paymentId: intent.id },
        "Paypack confirmed this payment succeeded, but local activation failed — left pending for manual resolution",
      );
      await this.payments.updatePaymentIntent(intent.id, {
        failureReason: error instanceof Error ? error.message.slice(0, 500) : String(error),
      });
      await this.payments.auditLog({
        ...actor,
        action: "payment.reconciliation.activation_failed",
        subjectType: "PaymentIntent",
        subjectId: intent.id,
        changes: {
          reference: intent.reference,
          purpose: intent.purpose,
          error: error instanceof Error ? error.message.slice(0, 500) : String(error),
        },
      });
      throw error;
    }
    if (intent.failureReason) {
      await this.payments.updatePaymentIntent(intent.id, { failureReason: null });
    }
    await this.payments.auditLog({
      ...actor,
      action: "payment.reconciliation.auto_recovered",
      subjectType: "PaymentIntent",
      subjectId: intent.id,
      changes: { reference: intent.reference, purpose: intent.purpose },
    });
    return "recovered";
  }
}
