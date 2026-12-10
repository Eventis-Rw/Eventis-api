import { describe, expect, it } from "bun:test";

import type { PaypackSubscriptionsPaymentProvider } from "../../../infrastructure/payment-gateways/paypack-subscriptions/index.js";
import type { PaypackSubscriptionsWebhookDto } from "../api/dto/paypack-webhook.dto.js";

import type { PaymentWebhookInput, PaymentWebhookService } from "./payment-webhook.service.js";
import { PaypackSubscriptionsWebhookService } from "./paypack-subscriptions-webhook.service.js";

function payload(
  overrides: Partial<PaypackSubscriptionsWebhookDto["data"]> = {},
): PaypackSubscriptionsWebhookDto {
  return {
    event_id: "evt_1",
    kind: "transaction:processed",
    created_at: "2026-12-09T10:00:00.000Z",
    data: {
      ref: "ppk-ref-1",
      kind: "CASHIN",
      fee: 0,
      merchant: "merchant",
      client: "client",
      amount: 15000,
      status: "pending",
      created_at: "2026-12-09T10:00:00.000Z",
      processed_at: "2026-12-09T10:00:00.000Z",
      ...overrides,
    },
  } as unknown as PaypackSubscriptionsWebhookDto;
}

function setup() {
  const calls: Array<{ provider: unknown; input: PaymentWebhookInput }> = [];
  const webhooks = {
    processForProvider: (provider: unknown, input: PaymentWebhookInput) => {
      calls.push({ provider, input });
      return Promise.resolve({ received: true, duplicate: false });
    },
  } as unknown as PaymentWebhookService;
  const provider = { name: "paypack_subscriptions" } as unknown as PaypackSubscriptionsPaymentProvider;
  const service = new PaypackSubscriptionsWebhookService(webhooks, provider);
  return { service, calls, provider };
}

describe("PaypackSubscriptionsWebhookService", () => {
  it("ignores CASHOUT events without touching PaymentWebhookService", async () => {
    const { service, calls } = setup();

    const result = await service.process({
      rawBody: Buffer.from("{}"),
      signature: "sig",
      payload: payload({ kind: "CASHOUT" }),
    });

    expect(result).toEqual({ received: true, duplicate: false });
    expect(calls).toEqual([]);
  });

  it("maps a CASHIN event onto the shared provider-agnostic webhook input", async () => {
    const { service, calls, provider } = setup();

    await service.process({
      rawBody: Buffer.from("{}"),
      signature: "sig",
      payload: payload({ status: "successful", amount: 15000 }),
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.provider).toBe(provider);
    expect(calls[0]?.input).toMatchObject({
      providerEventId: "evt_1",
      paymentReference: "ppk-ref-1",
      status: "succeeded",
      amountMinor: 15000n,
      currency: "RWF",
      providerTransactionId: "ppk-ref-1",
    });
  });

  it("maps 'success' the same as 'successful'", async () => {
    const { service, calls } = setup();
    await service.process({
      rawBody: Buffer.from("{}"),
      signature: "sig",
      payload: payload({ status: "success" }),
    });
    expect(calls[0]?.input.status).toBe("succeeded");
  });

  it("maps a failed status", async () => {
    const { service, calls } = setup();
    await service.process({
      rawBody: Buffer.from("{}"),
      signature: "sig",
      payload: payload({ status: "failed" }),
    });
    expect(calls[0]?.input.status).toBe("failed");
  });

  it("maps a pending status", async () => {
    const { service, calls } = setup();
    await service.process({
      rawBody: Buffer.from("{}"),
      signature: "sig",
      payload: payload({ status: "pending" }),
    });
    expect(calls[0]?.input.status).toBe("pending");
  });
});
