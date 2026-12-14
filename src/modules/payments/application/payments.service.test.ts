import { describe, expect, it } from "bun:test";

import type { Clock } from "../../../common/clock.js";
import type { PaypackSubscriptionsPaymentProvider } from "../../../infrastructure/payment-gateways/paypack-subscriptions/index.js";
import type { PaymentModeCode } from "../../payment-mode/domain/payment-mode.js";
import type { PaymentModeService } from "../../payment-mode/index.js";
import type { InstallmentPlan } from "../domain/payment.js";
import type { PaymentRepository } from "../infrastructure/payment.repository.js";

import type { PaymentCompletionRegistry } from "./payment-completion.registry.js";
import type { PaymentReconciliationService } from "./payment-reconciliation.service.js";
import { PaymentsService } from "./payments.service.js";

const now = new Date("2026-12-09T10:00:00.000Z");

const plan: InstallmentPlan = {
  id: "550e8400-e29b-41d4-a716-446655440010",
  accountType: "PRIVATE",
  interval: "MONTHLY",
  durationDays: 30,
  priceMinor: 15000n,
  currency: "RWF",
  isActive: true,
  createdAt: now,
  updatedAt: now,
};

function setup(
  options: {
    mode?: PaymentModeCode;
    providerResult?: {
      status: "SUCCEEDED" | "PENDING" | "FAILED" | "UNKNOWN";
      providerTransactionId: string | null;
      message?: string;
    };
    pendingPayment?: unknown;
    /** For `status()` tests: what findPaymentByIdentifier/findPaymentById return. */
    current?: unknown;
    /** For `status()` tests: a second, different value findPaymentById returns on its
     * next call — simulates a webhook committing success while the live provider call
     * (a real network round trip) was in flight. */
    currentAfterRace?: unknown;
    getStatusResult?: {
      status: "SUCCEEDED" | "PENDING" | "FAILED" | "UNKNOWN";
      providerTransactionId: string | null;
      message?: string;
    };
  } = {},
) {
  const calls = {
    findInstallmentPlanById: 0,
    createPaymentIntent: [] as unknown[],
    requestPayment: [] as unknown[],
    updatePaymentIntent: [] as Array<{ id: string; input: unknown }>,
    dispatchSucceeded: [] as unknown[],
  };

  const created = {
    id: "payment-1",
    reference: "PAY-1",
    userId: "user-1",
    purpose: "FINDLOVE",
    referenceId: null,
    installmentPlanId: plan.id,
    accountType: "PRIVATE",
    amountMinor: plan.priceMinor,
    currency: plan.currency,
    paymentMethod: "MTN_MOMO",
    phoneNumber: "+250788123456",
    status: "CREATED",
    provider: "paypack_subscriptions",
    providerTransactionId: null,
    failureReason: null,
    idempotencyKey: null,
    expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
    providerRequestedAt: null,
    paidAt: null,
    createdAt: now,
    updatedAt: now,
    plan,
  };

  const payments = {
    findInstallmentPlanById: () => {
      calls.findInstallmentPlanById += 1;
      return Promise.resolve(plan);
    },
    findPaymentByIdempotencyKey: () => Promise.resolve(null),
    findReusablePendingPayment: () => Promise.resolve(null),
    findActiveSubscription: () => Promise.resolve(null),
    nextPaymentReference: () => Promise.resolve("PAY-1"),
    createPaymentIntent: (input: unknown) => {
      calls.createPaymentIntent.push(input);
      return Promise.resolve(created);
    },
    updatePaymentIntent: (id: string, update: unknown) => {
      calls.updatePaymentIntent.push({ id, input: update });
      return Promise.resolve({ ...created, ...(update as object) });
    },
    findPaymentByIdentifier: () => Promise.resolve(options.current ?? created),
    findPaymentById: () => Promise.resolve(options.currentAfterRace ?? options.current ?? created),
    findPendingPaymentForUser: () => Promise.resolve(options.pendingPayment ?? null),
  } as unknown as PaymentRepository;

  const completions = {
    dispatchSucceeded: (payment: unknown, at: unknown) => {
      calls.dispatchSucceeded.push({ payment, now: at });
      return Promise.resolve();
    },
  } as unknown as PaymentCompletionRegistry;

  const clock = { now: () => now } as unknown as Clock;

  const paymentModes = {
    getMode: () => Promise.resolve(options.mode ?? "AUTOMATIC"),
  } as unknown as PaymentModeService;

  const provider = {
    name: "paypack_subscriptions",
    requestPayment: (input: unknown) => {
      calls.requestPayment.push(input);
      return Promise.resolve(
        options.providerResult ?? { status: "PENDING", providerTransactionId: "ppk-ref-1" },
      );
    },
    getStatus: () =>
      Promise.resolve(
        options.getStatusResult ?? { status: "PENDING", providerTransactionId: "ppk-ref-1" },
      ),
  } as unknown as PaypackSubscriptionsPaymentProvider;

  const reconciliation = {} as unknown as PaymentReconciliationService;

  const service = new PaymentsService(
    payments,
    completions,
    clock,
    paymentModes,
    provider,
    reconciliation,
  );
  return { service, calls };
}

describe("PaymentsService.initiate — Manual/Automatic gate (FindLove)", () => {
  it("rejects before touching the database when the FindLove platform mode is MANUAL", async () => {
    const { service, calls } = setup({ mode: "MANUAL" });

    let caught: unknown;
    try {
      await service.initiate(
        "user-1",
        {
          accountType: "private",
          installmentId: plan.id,
          paymentMethod: "mtn_momo",
          phoneNumber: "0788123456",
        },
        undefined,
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({ code: "VALIDATION_FAILED" });
    expect(calls.findInstallmentPlanById).toBe(0);
    expect(calls.requestPayment).toEqual([]);
  });

  it("proceeds through the subscriptions Paypack provider when the mode is AUTOMATIC", async () => {
    const { service, calls } = setup({
      mode: "AUTOMATIC",
      providerResult: { status: "PENDING", providerTransactionId: "ppk-ref-1" },
    });

    await service.initiate(
      "user-1",
      {
        accountType: "private",
        installmentId: plan.id,
        paymentMethod: "mtn_momo",
        phoneNumber: "0788123456",
      },
      undefined,
    );

    expect(calls.createPaymentIntent).toHaveLength(1);
    expect(calls.createPaymentIntent[0]).toMatchObject({ provider: "paypack_subscriptions" });
    expect(calls.requestPayment).toHaveLength(1);
    expect(calls.dispatchSucceeded).toEqual([]);
  });

  it("dispatches completion immediately when Paypack itself reports immediate success", async () => {
    const { service, calls } = setup({
      mode: "AUTOMATIC",
      providerResult: { status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" },
    });

    await service.initiate(
      "user-1",
      {
        accountType: "private",
        installmentId: plan.id,
        paymentMethod: "mtn_momo",
        phoneNumber: "0788123456",
      },
      undefined,
    );

    expect(calls.dispatchSucceeded).toHaveLength(1);
  });
});

describe("PaymentsService.myPendingPayment", () => {
  it("returns null when the user has no in-flight payment", async () => {
    const { service } = setup({ pendingPayment: null });
    expect(await service.myPendingPayment("user-1")).toBeNull();
  });

  it("surfaces the user's existing in-flight payment instead of letting the client guess it exists", async () => {
    const { service } = setup({
      pendingPayment: {
        id: "payment-2",
        reference: "PAY-2",
        userId: "user-1",
        purpose: "FINDLOVE",
        referenceId: null,
        installmentPlanId: plan.id,
        accountType: "PRIVATE",
        amountMinor: plan.priceMinor,
        currency: plan.currency,
        paymentMethod: "MTN_MOMO",
        phoneNumber: "+250788123456",
        status: "AWAITING_USER",
        provider: "paypack_subscriptions",
        providerTransactionId: "ppk-ref-9",
        failureReason: null,
        idempotencyKey: null,
        expiresAt: new Date(now.getTime() + 5 * 60 * 1000),
        providerRequestedAt: now,
        paidAt: null,
        createdAt: now,
        updatedAt: now,
        plan,
      },
    });

    const result = await service.myPendingPayment("user-1");
    expect(result).toMatchObject({ payment_id: "PAY-2", payment_status: "pending" });
  });
});

describe("PaymentsService.status — race with a concurrently-committed webhook", () => {
  const pendingNearExpiry = {
    id: "payment-1",
    reference: "PAY-1",
    userId: "user-1",
    purpose: "FINDLOVE",
    referenceId: null,
    installmentPlanId: plan.id,
    accountType: "PRIVATE",
    amountMinor: plan.priceMinor,
    currency: plan.currency,
    paymentMethod: "MTN_MOMO",
    phoneNumber: "+250788123456",
    status: "AWAITING_USER",
    provider: "paypack_subscriptions",
    providerTransactionId: "ppk-ref-1",
    failureReason: null,
    idempotencyKey: null,
    expiresAt: new Date(now.getTime() - 60_000),
    providerRequestedAt: now,
    paidAt: null,
    createdAt: now,
    updatedAt: now,
    plan,
  };

  it("never downgrades a payment a webhook already settled to SUCCEEDED while the live provider check was in flight", async () => {
    const succeededByWebhook = { ...pendingNearExpiry, status: "SUCCEEDED", paidAt: now };
    const { service, calls } = setup({
      current: pendingNearExpiry,
      currentAfterRace: succeededByWebhook,
      getStatusResult: { status: "PENDING", providerTransactionId: "ppk-ref-1" },
    });

    const result = await service.status("user-1", "PAY-1");
    expect(result).toMatchObject({ payment_status: "succeeded" });
    expect(calls.updatePaymentIntent).toEqual([]);
  });

  it("still marks a genuinely still-pending, expired payment EXPIRED when nothing raced it", async () => {
    const { service, calls } = setup({
      current: pendingNearExpiry,
      currentAfterRace: pendingNearExpiry,
      getStatusResult: { status: "PENDING", providerTransactionId: "ppk-ref-1" },
    });

    const result = await service.status("user-1", "PAY-1");
    expect(result).toMatchObject({ payment_status: "expired" });
    expect(calls.updatePaymentIntent).toHaveLength(1);
    expect(calls.updatePaymentIntent[0]?.input).toMatchObject({ status: "EXPIRED" });
  });
});
