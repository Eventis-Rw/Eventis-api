import { Injectable, Logger } from "@nestjs/common";

import { EmailService } from "../../../infrastructure/email/email.service.js";
import { AccountTypeService } from "../../identity/index.js";
import type {
  InstallmentPlan,
  PaymentIntent,
  ServiceSubscription,
} from "../domain/payment.js";
import { buildAutomaticPaymentFailedEmail, buildPaymentApprovedEmail } from "../emails/payment-emails.js";
import { PaymentRepository } from "../infrastructure/payment.repository.js";

/** Whole RWF amount (priceMinor is not cents here), matching manual-payments.service.ts's
 * own money() helper. No float math on money either way. */
function money(amountMinor: bigint, currency: string): string {
  return `${currency} ${amountMinor.toLocaleString("en-US")}`;
}

@Injectable()
export class PaymentActivationService {
  private readonly logger = new Logger(PaymentActivationService.name);

  constructor(
    private readonly payments: PaymentRepository,
    private readonly accountTypes: AccountTypeService,
    private readonly emails: EmailService,
  ) {}

  async activate(
    payment: PaymentIntent,
    plan: InstallmentPlan,
    now: Date,
  ): Promise<ServiceSubscription> {
    const { subscription, created } = await this.payments.activateSubscription({
      userId: payment.userId,
      payment,
      plan,
      now,
    });
    await this.accountTypes.setFindLoveProfileType(
      payment.userId,
      plan.accountType,
    );

    // Only a real transition sends an email — a duplicate webhook delivery or a
    // status-poll race that finds the subscription already activated must not send a
    // second notification.
    if (created) {
      await this.notifySuccess(payment, plan, now);
    }
    return subscription;
  }

  private async notifySuccess(
    payment: PaymentIntent,
    plan: InstallmentPlan,
    now: Date,
  ): Promise<void> {
    const planName = `FindLove ${plan.accountType.toLowerCase()} (${plan.interval.toLowerCase()})`;
    const amountLabel = money(payment.amountMinor, payment.currency);
    try {
      // In-app notification first — this must not depend on the member having an email
      // on file, unlike the email below. createNotification's dedupeKey keeps a
      // duplicate webhook delivery or a retried activation from ever double-posting it.
      await this.payments.createNotification({
        userId: payment.userId,
        category: "FINDLOVE",
        type: "findlove_payment_succeeded",
        title: "Payment successful",
        body: `Your payment of ${amountLabel} was confirmed and your ${planName} membership is now active.`,
        dedupeKey: `payment-activated:${payment.id}`,
      });
    } catch (err) {
      this.logger.error({ err, paymentId: payment.id }, "Failed to create payment success notification");
    }
    try {
      const user = await this.payments.findUserContact(payment.userId);
      if (!user?.email) return;
      const email = buildPaymentApprovedEmail({
        displayName: user.displayName,
        planName,
        amountLabel,
        reference: payment.reference,
        verifiedAtIso: now.toISOString(),
        isOrganiser: false,
      });
      // Durable, retried delivery (BullMQ, 3 attempts + backoff) with a deterministic
      // jobId: a retried activation (e.g. from the reconciliation sweep) can never
      // double-send, and an enqueue failure here can never roll back the activation
      // that already committed.
      await this.emails.sendBestEffort(
        { to: user.email, subject: email.subject, html: email.htmlContent, text: email.textContent },
        `payment-activated:${payment.id}`,
      );
    } catch (err) {
      this.logger.error({ err, paymentId: payment.id }, "Failed to send payment success email");
    }
  }

  /** Dispatched by PaymentCompletionRegistry.dispatchFailed when a FindLove payment
   * is confirmed FAILED/CANCELLED/EXPIRED — mirrors notifySuccess's in-app-then-email
   * structure, so the in-app notification never depends on the member having an email
   * on file, and each channel's failure is logged without affecting the other. */
  async notifyFailed(payment: PaymentIntent): Promise<void> {
    const amountLabel = money(payment.amountMinor, payment.currency);
    try {
      await this.payments.createNotification({
        userId: payment.userId,
        category: "FINDLOVE",
        type: "findlove_payment_failed",
        title: "Payment failed",
        body: payment.failureReason
          ? `Your payment of ${amountLabel} did not go through: ${payment.failureReason}`
          : `Your payment of ${amountLabel} did not go through.`,
        dedupeKey: `payment-failed:${payment.id}:${payment.status}`,
      });
    } catch (err) {
      this.logger.error({ err, paymentId: payment.id }, "Failed to create payment failed notification");
    }
    try {
      const user = await this.payments.findUserContact(payment.userId);
      if (!user?.email) return;
      const email = buildAutomaticPaymentFailedEmail({
        displayName: user.displayName,
        planLabel: "FindLove membership",
        reference: payment.reference,
        reason: payment.failureReason,
      });
      await this.emails.sendBestEffort(
        { to: user.email, subject: email.subject, html: email.htmlContent, text: email.textContent },
        `payment-failed:${payment.id}:${payment.status}`,
      );
    } catch (err) {
      this.logger.error({ err, paymentId: payment.id }, "Failed to send payment failed email");
    }
  }
}
