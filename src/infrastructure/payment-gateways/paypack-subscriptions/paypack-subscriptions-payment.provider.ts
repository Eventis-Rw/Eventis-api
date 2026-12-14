import { createHash } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";

import { ENV, type Env } from "../../../config/env.js";
import type {
  PaymentProvider,
  ProviderPaymentResult,
  ProviderRequestInput,
} from "../../../modules/payments/infrastructure/providers/payment-provider.js";
import { PaypackApiError, type PaypackClientService } from "../paypack/paypack-client.service.js";
import { verifyPaypackWebhookSignature } from "../paypack/paypack-webhook-verifier.js";
import {
  paypackStatusIsFailed,
  paypackStatusIsSuccess,
} from "../paypack/paypack.types.js";

import { SUBSCRIPTIONS_PAYPACK_CLIENT } from "./subscriptions-paypack-client.provider.js";

/** Paypack requires a 32-character idempotency key; derive one deterministically from
 * our own payment reference so retries of the same payment reuse the same key. */
export function toPaypackIdempotencyKey(reference: string): string {
  return createHash("sha256").update(reference).digest("hex").slice(0, 32);
}

/**
 * `PaymentProvider` adapter over the dedicated subscriptions Paypack application —
 * wraps `cashin`/`findTransaction` the same way `LiveCoinsService` does for Live coins,
 * but as a `PaymentProvider` so it plugs into the existing FindLove/Organiser
 * `PaymentIntent` flow without new orchestration logic.
 */
@Injectable()
export class PaypackSubscriptionsPaymentProvider implements PaymentProvider {
  readonly name = "paypack_subscriptions";

  constructor(
    @Inject(SUBSCRIPTIONS_PAYPACK_CLIENT) private readonly client: PaypackClientService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async requestPayment(input: ProviderRequestInput): Promise<ProviderPaymentResult> {
    try {
      const result = await this.client.cashin({
        amountMinor: input.amountMinor,
        phoneE164: input.phoneNumber,
        idempotencyKey: toPaypackIdempotencyKey(input.reference),
      });
      if (paypackStatusIsSuccess(result.status)) {
        return { status: "SUCCEEDED", providerTransactionId: result.ref };
      }
      if (paypackStatusIsFailed(result.status)) {
        return {
          status: "FAILED",
          providerTransactionId: result.ref,
          message: "Paypack rejected this payment.",
        };
      }
      return {
        status: "PENDING",
        providerTransactionId: result.ref,
        message: "Approve the Mobile Money prompt on your phone to complete this payment.",
      };
    } catch (error) {
      if (error instanceof PaypackApiError) {
        return {
          status: "UNKNOWN",
          providerTransactionId: null,
          message: "The payment provider is unavailable. Check the payment status before trying again.",
        };
      }
      throw error;
    }
  }

  async getStatus(input: {
    reference: string;
    providerTransactionId: string | null;
  }): Promise<ProviderPaymentResult> {
    if (!input.providerTransactionId) {
      return { status: "UNKNOWN", providerTransactionId: null };
    }
    const result = await this.client.findTransaction(input.providerTransactionId);
    if (paypackStatusIsSuccess(result.status)) {
      return { status: "SUCCEEDED", providerTransactionId: result.ref };
    }
    if (paypackStatusIsFailed(result.status)) {
      return {
        status: "FAILED",
        providerTransactionId: result.ref,
        message: "Paypack reported this payment as failed.",
      };
    }
    return { status: "PENDING", providerTransactionId: result.ref };
  }

  verifyWebhook(input: { rawBody: Buffer; signature: string | undefined }): boolean {
    const secret = this.env.PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET;
    if (!secret) return false;
    return verifyPaypackWebhookSignature({
      rawBody: input.rawBody,
      signature: input.signature,
      secret,
    });
  }
}
