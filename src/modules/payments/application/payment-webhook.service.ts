import { Inject, Injectable } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import {
  canApplyWebhookSuccess,
  isRecoveryFromTerminal,
  isTerminalPaymentStatus,
} from "../domain/payment.js";
import { PaymentRepository } from "../infrastructure/payment.repository.js";
import {
  PAYMENT_GATEWAY,
  type PaymentProvider,
} from "../infrastructure/providers/payment-provider.js";

import { PaymentCompletionRegistry } from "./payment-completion.registry.js";

export interface PaymentWebhookInput {
  providerEventId: string;
  eventType: string;
  paymentReference: string;
  status: "pending" | "succeeded" | "failed" | "cancelled" | "unknown";
  amountMinor?: bigint | undefined;
  currency?: "RWF" | undefined;
  providerTransactionId?: string | undefined;
  message?: string | undefined;
  rawBody: Buffer;
  signature: string | undefined;
  payload: Record<string, unknown>;
}

export interface PaymentWebhookResult {
  received: true;
  duplicate: boolean;
}

@Injectable()
export class PaymentWebhookService {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly completions: PaymentCompletionRegistry,
    private readonly clock: Clock,
    @Inject(PAYMENT_GATEWAY) private readonly provider: PaymentProvider,
  ) {}

  async process(input: PaymentWebhookInput): Promise<PaymentWebhookResult> {
    return this.processForProvider(this.provider, input);
  }

  /**
   * The provider-agnostic core of webhook processing (dedupe, amount/currency guard,
   * terminal-state protection) — shared by the generic aggregator webhook (`process()`
   * above) and any other provider-specific webhook (e.g. the subscriptions Paypack
   * webhook), so this logic is proven once, not duplicated per gateway.
   */
  async processForProvider(
    provider: PaymentProvider,
    input: PaymentWebhookInput,
  ): Promise<PaymentWebhookResult> {
    if (
      !provider.verifyWebhook({
        rawBody: input.rawBody,
        signature: input.signature,
      })
    ) {
      throw AppError.unauthenticated("Invalid payment webhook signature");
    }

    // Our own reference (e.g. "PAY-123") first; falls back to the gateway's own
    // transaction id, since some providers' webhooks (Paypack) only carry their own ref,
    // not ours — see PaypackSubscriptionsWebhookService.
    const payment =
      (await this.payments.findPaymentByIdentifier(input.paymentReference)) ??
      (await this.payments.findPaymentByProviderTransactionId(
        input.paymentReference,
      ));
    if (!payment) throw AppError.notFound("Payment");
    if (
      payment.provider === "admin_recorded" ||
      payment.provider !== provider.name
    )
      throw AppError.validation({
        payment_reference: [
          "This payment does not belong to the webhook provider",
        ],
      });

    const { event, duplicate } = await this.payments.recordWebhookEvent({
      provider: provider.name,
      providerEventId: input.providerEventId,
      paymentIntentId: payment.id,
      eventType: input.eventType,
      payload: input.payload,
    });
    if (duplicate && event.processedAt !== null) {
      return { received: true, duplicate: true };
    }

    try {
      if (
        input.amountMinor !== undefined &&
        input.amountMinor !== payment.amountMinor
      ) {
        throw AppError.validation({
          amount_minor: ["Webhook amount does not match the payment amount"],
        });
      }
      if (input.currency !== undefined && input.currency !== payment.currency) {
        throw AppError.validation({
          currency: ["Webhook currency does not match the payment currency"],
        });
      }

      const now = this.clock.now();
      if (input.status === "succeeded" && canApplyWebhookSuccess(payment.status)) {
        if (isRecoveryFromTerminal(payment.status)) {
          await this.payments.auditLog({
            actorId: null,
            actorRole: "system",
            action: "payment.webhook.recovered_from_terminal",
            subjectType: "PaymentIntent",
            subjectId: payment.id,
            changes: { from: payment.status, providerEventId: input.providerEventId },
          });
        }
        const updated = await this.payments.updatePaymentIntent(payment.id, {
          status: "PROVIDER_REQUESTED",
          providerTransactionId:
            input.providerTransactionId ?? payment.providerTransactionId,
        });
        await this.completions.dispatchSucceeded(updated, now);
      } else if (
        input.status !== "succeeded" &&
        payment.status !== "SUCCEEDED" &&
        !(
          isTerminalPaymentStatus(payment.status) &&
          (input.status === "pending" || input.status === "unknown")
        )
      ) {
        const status =
          input.status === "pending"
            ? "AWAITING_USER"
            : input.status === "failed"
              ? "FAILED"
              : input.status === "cancelled"
                ? "CANCELLED"
                : "UNKNOWN";
        const updated = await this.payments.updatePaymentIntent(payment.id, {
          status,
          providerTransactionId:
            input.providerTransactionId ?? payment.providerTransactionId,
          failureReason:
            status === "FAILED" || status === "CANCELLED"
              ? (input.message ?? "The payment provider rejected the payment.")
              : null,
        });
        if (status === "FAILED" || status === "CANCELLED") {
          await this.completions.dispatchFailed(updated, now);
        }
      }

      await this.payments.markWebhookEventProcessed(event.id, {
        paymentIntentId: payment.id,
        processedAt: now,
      });
      return { received: true, duplicate: false };
    } catch (error) {
      await this.payments.markWebhookEventProcessed(event.id, {
        paymentIntentId: payment.id,
        processedAt: null,
        error: safeErrorMessage(error),
      });
      throw error;
    }
  }
}

function safeErrorMessage(error: unknown): string {
  const message =
    error instanceof Error
      ? error.message
      : "Payment webhook processing failed";
  return message.slice(0, 500);
}
