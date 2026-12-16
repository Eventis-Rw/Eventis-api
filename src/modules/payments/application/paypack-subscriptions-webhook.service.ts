import { BadRequestException, Injectable } from "@nestjs/common";

import { PaypackSubscriptionsPaymentProvider } from "../../../infrastructure/payment-gateways/paypack-subscriptions/index.js";
import type { PaypackSubscriptionsWebhookDto } from "../api/dto/paypack-webhook.dto.js";

import {
  PaymentWebhookService,
  type PaymentWebhookResult,
} from "./payment-webhook.service.js";

/**
 * Maps the subscriptions Paypack application's webhook payload onto the
 * provider-agnostic core webhook processing in PaymentWebhookService
 * (dedupe/amount-currency-guard/terminal-state-protection), the same way
 * LiveCoinsService.processWebhook consumes the Live-coins Paypack webhook — but through
 * the shared PaymentCompletionRegistry/PaymentIntent machinery instead of a bespoke
 * purchase-intent table, since FindLove and Organiser subscriptions already use that.
 *
 * Paypack's webhook carries only its own transaction ref (`data.ref`), never our
 * internal `PaymentIntent.reference` — PaymentWebhookService.processForProvider()
 * already falls back to a providerTransactionId lookup for exactly this reason.
 */
@Injectable()
export class PaypackSubscriptionsWebhookService {
  constructor(
    private readonly webhooks: PaymentWebhookService,
    private readonly provider: PaypackSubscriptionsPaymentProvider,
  ) {}

  async process(input: {
    rawBody: Buffer;
    signature: string | undefined;
    payload: PaypackSubscriptionsWebhookDto;
  }): Promise<PaymentWebhookResult> {
    // Cash-out never applies to subscriptions (there is no "refund via Paypack" flow) —
    // acknowledge and ignore, mirroring LiveCoinsService.processWebhook's own CASHIN-only
    // filter for its sibling CASHOUT-owning module.
    if (input.payload.data.kind !== "CASHIN") {
      return { received: true, duplicate: false };
    }

    const amount = input.payload.data.amount;
    if (!Number.isSafeInteger(amount) || amount < 0) {
      throw new BadRequestException(
        "Paypack amount must be a nonnegative safe integer",
      );
    }

    const status = statusFor(input.payload.data.status);
    return this.webhooks.processForProvider(this.provider, {
      providerEventId: input.payload.event_id,
      eventType: input.payload.kind,
      paymentReference: input.payload.data.ref,
      status,
      amountMinor: BigInt(amount),
      currency: "RWF",
      providerTransactionId: input.payload.data.ref,
      rawBody: input.rawBody,
      signature: input.signature,
      payload: input.payload,
    });
  }
}

function statusFor(
  status: PaypackSubscriptionsWebhookDto["data"]["status"],
): "pending" | "succeeded" | "failed" {
  if (status === "successful" || status === "success") return "succeeded";
  if (status === "failed") return "failed";
  return "pending";
}
