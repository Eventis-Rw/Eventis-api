import { createHmac } from "node:crypto";

import { describe, expect, it } from "bun:test";

import type { Env } from "../../../config/env.js";
import type { PaypackClientService } from "../paypack/paypack-client.service.js";
import { PaypackApiError } from "../paypack/paypack-client.service.js";
import type {
  PaypackFindTransactionResponse,
  PaypackTransactionCreatedResponse,
} from "../paypack/paypack.types.js";

import {
  PaypackSubscriptionsPaymentProvider,
  toPaypackIdempotencyKey,
} from "./paypack-subscriptions-payment.provider.js";

function env(overrides: Partial<Env> = {}): Env {
  return {
    PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET: "webhook-secret",
    ...overrides,
  } as unknown as Env;
}

function transactionResponse(
  overrides: Partial<PaypackTransactionCreatedResponse> = {},
): PaypackTransactionCreatedResponse {
  return {
    amount: 15000,
    created_at: "2026-12-09T10:00:00.000Z",
    kind: "CASHIN",
    ref: "ppk-ref-1",
    status: "pending",
    ...overrides,
  };
}

function findResponse(
  overrides: Partial<PaypackFindTransactionResponse> = {},
): PaypackFindTransactionResponse {
  return {
    amount: 15000,
    client: "client",
    fee: 0,
    kind: "CASHIN",
    merchant: "merchant",
    ref: "ppk-ref-1",
    status: "pending",
    timestamp: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}

describe("toPaypackIdempotencyKey", () => {
  it("derives a stable, exactly-32-character key from a payment reference", () => {
    const a = toPaypackIdempotencyKey("PAY-123");
    const b = toPaypackIdempotencyKey("PAY-123");
    const c = toPaypackIdempotencyKey("PAY-456");
    expect(a).toHaveLength(32);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe("PaypackSubscriptionsPaymentProvider", () => {
  describe("requestPayment", () => {
    it("maps a pending cashin to PENDING", async () => {
      const client = {
        cashin: () => Promise.resolve(transactionResponse({ status: "pending" })),
      } as unknown as PaypackClientService;
      const provider = new PaypackSubscriptionsPaymentProvider(client, env());

      const result = await provider.requestPayment({
        reference: "PAY-1",
        amountMinor: 15000n,
        phoneNumber: "+250788123456",
      } as never);

      expect(result).toEqual({
        status: "PENDING",
        providerTransactionId: "ppk-ref-1",
        message: "Approve the Mobile Money prompt on your phone to complete this payment.",
      });
    });

    it("maps an immediately successful cashin to SUCCEEDED", async () => {
      const client = {
        cashin: () => Promise.resolve(transactionResponse({ status: "successful" })),
      } as unknown as PaypackClientService;
      const provider = new PaypackSubscriptionsPaymentProvider(client, env());

      const result = await provider.requestPayment({
        reference: "PAY-1",
        amountMinor: 15000n,
        phoneNumber: "+250788123456",
      } as never);

      expect(result).toEqual({ status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" });
    });

    it("maps a failed cashin to FAILED", async () => {
      const client = {
        cashin: () => Promise.resolve(transactionResponse({ status: "failed" })),
      } as unknown as PaypackClientService;
      const provider = new PaypackSubscriptionsPaymentProvider(client, env());

      const result = await provider.requestPayment({
        reference: "PAY-1",
        amountMinor: 15000n,
        phoneNumber: "+250788123456",
      } as never);

      expect(result).toEqual({
        status: "FAILED",
        providerTransactionId: "ppk-ref-1",
        message: "Paypack rejected this payment.",
      });
    });

    it("maps a PaypackApiError to UNKNOWN rather than throwing, so the status can be checked later", async () => {
      const client = {
        cashin: () => Promise.reject(new PaypackApiError("boom", 500)),
      } as unknown as PaypackClientService;
      const provider = new PaypackSubscriptionsPaymentProvider(client, env());

      const result = await provider.requestPayment({
        reference: "PAY-1",
        amountMinor: 15000n,
        phoneNumber: "+250788123456",
      } as never);

      expect(result.status).toBe("UNKNOWN");
      expect(result.providerTransactionId).toBeNull();
    });

    it("propagates an unexpected non-Paypack error", async () => {
      const client = {
        cashin: () => Promise.reject(new Error("network down")),
      } as unknown as PaypackClientService;
      const provider = new PaypackSubscriptionsPaymentProvider(client, env());

      let caught: unknown;
      try {
        await provider.requestPayment({
          reference: "PAY-1",
          amountMinor: 15000n,
          phoneNumber: "+250788123456",
        } as never);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
    });
  });

  describe("getStatus", () => {
    it("returns UNKNOWN without calling Paypack when there is no providerTransactionId yet", async () => {
      let called = false;
      const client = {
        findTransaction: () => {
          called = true;
          return Promise.resolve(findResponse());
        },
      } as unknown as PaypackClientService;
      const provider = new PaypackSubscriptionsPaymentProvider(client, env());

      const result = await provider.getStatus({ reference: "PAY-1", providerTransactionId: null });
      expect(result).toEqual({ status: "UNKNOWN", providerTransactionId: null });
      expect(called).toBe(false);
    });

    it("maps a successful transaction lookup to SUCCEEDED", async () => {
      const client = {
        findTransaction: () => Promise.resolve(findResponse({ status: "success" })),
      } as unknown as PaypackClientService;
      const provider = new PaypackSubscriptionsPaymentProvider(client, env());

      const result = await provider.getStatus({
        reference: "PAY-1",
        providerTransactionId: "ppk-ref-1",
      });
      expect(result).toEqual({ status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" });
    });
  });

  describe("verifyWebhook", () => {
    it("accepts a signature computed with the configured webhook secret", () => {
      const client = {} as unknown as PaypackClientService;
      const provider = new PaypackSubscriptionsPaymentProvider(
        client,
        env({ PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET: "the-secret" }),
      );
      const rawBody = Buffer.from(JSON.stringify({ event_id: "evt_1" }));
      const signature = createHmac("sha256", "the-secret").update(rawBody).digest("base64");

      expect(provider.verifyWebhook({ rawBody, signature })).toBe(true);
    });

    it("rejects a signature computed with the wrong secret", () => {
      const client = {} as unknown as PaypackClientService;
      const provider = new PaypackSubscriptionsPaymentProvider(
        client,
        env({ PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET: "the-secret" }),
      );
      const rawBody = Buffer.from(JSON.stringify({ event_id: "evt_1" }));
      const signature = createHmac("sha256", "wrong-secret").update(rawBody).digest("base64");

      expect(provider.verifyWebhook({ rawBody, signature })).toBe(false);
    });

    it("rejects when no webhook secret is configured", () => {
      const client = {} as unknown as PaypackClientService;
      const provider = new PaypackSubscriptionsPaymentProvider(
        client,
        env({ PAYPACK_SUBSCRIPTIONS_WEBHOOK_SECRET: "" }),
      );
      const rawBody = Buffer.from(JSON.stringify({ event_id: "evt_1" }));

      expect(provider.verifyWebhook({ rawBody, signature: "anything" })).toBe(false);
    });
  });
});
