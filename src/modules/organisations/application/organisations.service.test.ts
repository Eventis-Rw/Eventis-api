import { describe, expect, it } from "bun:test";

import type { Clock } from "../../../common/clock.js";
import type { EmailService } from "../../../infrastructure/email/email.service.js";
import type { PaypackSubscriptionsPaymentProvider } from "../../../infrastructure/payment-gateways/paypack-subscriptions/index.js";
import type { PaymentModeCode } from "../../payment-mode/domain/payment-mode.js";
import type { PaymentModeService } from "../../payment-mode/index.js";
import type { OrganisationRepository } from "../infrastructure/organisation.repository.js";
import type { SensitiveDataCipher } from "../infrastructure/sensitive-data.cipher.js";

import { OrganisationsService } from "./organisations.service.js";

const now = new Date("2026-12-09T10:00:00.000Z");

const plan = {
  id: "plan-1",
  code: "organiser_monthly",
  name: "Monthly",
  interval: "MONTHLY",
  priceMinor: 15000n,
  currency: "RWF",
  vatRatePercent: 0,
  durationDays: 30,
  postQuota: 10,
  features: {},
  recommended: false,
  badge: null,
  active: true,
  createdAt: now,
  updatedAt: now,
};

const subscription = {
  id: "sub-1",
  userId: "user-1",
  planId: plan.id,
  status: "PENDING",
  planSnapshot: { durationDays: 30, postQuota: 10 },
  startsAt: null,
  expiresAt: null,
  postsRemaining: null,
  paymentId: "payment-1",
  createdAt: now,
  updatedAt: now,
};

function setup(
  options: {
    mode?: PaymentModeCode;
    requestPaymentResult?: {
      status: "SUCCEEDED" | "PENDING" | "FAILED" | "UNKNOWN";
      providerTransactionId: string | null;
      message?: string;
    };
    requestPaymentError?: Error;
    activateSubscriptionResult?: { subscription: typeof subscription; applied: boolean } | null;
    plan?: typeof plan;
    catalogVat?: { enabled: boolean; ratePercent: number };
    reusableResult?: { subscription: typeof subscription; paymentId: string; paymentReference: string } | null;
  } = {},
) {
  const calls = {
    createSubscription: [] as unknown[],
    requestPayment: [] as unknown[],
    updatePaymentIntentStatus: [] as unknown[],
    activateSubscription: [] as unknown[],
    sendBestEffort: [] as unknown[],
    findUserContact: 0,
    findReusablePendingSubscription: 0,
  };

  const organisations = {
    findPlan: () => Promise.resolve(options.plan ?? plan),
    getCatalogVat: () =>
      Promise.resolve(options.catalogVat ?? { enabled: false, ratePercent: 18 }),
    findReusablePendingSubscription: () => {
      calls.findReusablePendingSubscription += 1;
      return Promise.resolve(options.reusableResult ?? null);
    },
    createSubscription: (input: unknown) => {
      calls.createSubscription.push(input);
      return Promise.resolve({
        subscription,
        paymentId: "payment-1",
        paymentReference: "ORG-REF-1",
      });
    },
    updatePaymentIntentStatus: (id: string, input: unknown) => {
      calls.updatePaymentIntentStatus.push({ id, input });
      return Promise.resolve();
    },
    findSubscription: () => Promise.resolve({ ...subscription, plan, payment: null }),
    activateSubscription: (input: unknown) => {
      calls.activateSubscription.push(input);
      return Promise.resolve(
        options.activateSubscriptionResult !== undefined
          ? options.activateSubscriptionResult
          : { subscription: { ...subscription, status: "ACTIVE" }, applied: true },
      );
    },
    findUserContact: () => {
      calls.findUserContact += 1;
      return Promise.resolve({ email: "organiser@example.com", displayName: "Organiser" });
    },
  } as unknown as OrganisationRepository;

  const paymentModes = {
    getMode: () => Promise.resolve(options.mode ?? "MANUAL"),
  } as unknown as PaymentModeService;

  const paypackProvider = {
    requestPayment: (input: unknown) => {
      calls.requestPayment.push(input);
      if (options.requestPaymentError) return Promise.reject(options.requestPaymentError);
      return Promise.resolve(
        options.requestPaymentResult ?? { status: "PENDING", providerTransactionId: "ppk-ref-1" },
      );
    },
  } as unknown as PaypackSubscriptionsPaymentProvider;

  const emails = {
    sendBestEffort: (input: unknown, jobId: unknown) => {
      calls.sendBestEffort.push({ input, jobId });
      return Promise.resolve();
    },
  } as unknown as EmailService;

  const clock = { now: () => now } as unknown as Clock;
  const cipher = {} as unknown as SensitiveDataCipher;

  const service = new OrganisationsService(
    organisations,
    cipher,
    clock,
    paymentModes,
    paypackProvider,
    emails,
  );
  return { service, calls };
}

describe("OrganisationsService.createSubscription — Manual/Automatic gate", () => {
  it("resumes an already in-flight checkout instead of creating a second one when a reusable pending subscription exists", async () => {
    const { service, calls } = setup({
      mode: "AUTOMATIC",
      reusableResult: { subscription, paymentId: "payment-1", paymentReference: "ORG-REF-1" },
    });

    const response = await service.createSubscription("user-1", {
      planId: plan.id,
      paymentMethod: "MTN_MOMO",
      phoneNumber: "0788123456",
    });

    expect(calls.findReusablePendingSubscription).toBe(1);
    expect(calls.createSubscription).toEqual([]);
    expect(calls.requestPayment).toEqual([]);
    expect(response).toMatchObject({ paymentId: "payment-1" });
  });

  it("creates a manual-provider subscription and never calls Paypack when the platform mode is MANUAL", async () => {
    const { service, calls } = setup({ mode: "MANUAL" });

    await service.createSubscription("user-1", {
      planId: plan.id,
      paymentMethod: "MTN_MOMO",
      phoneNumber: "0788123456",
    });

    expect(calls.requestPayment).toEqual([]);
    expect(calls.createSubscription).toHaveLength(1);
    expect(calls.createSubscription[0]).toMatchObject({ provider: "manual" });
  });

  it("creates a paypack_subscriptions-provider subscription and calls Paypack when the platform mode is AUTOMATIC", async () => {
    const { service, calls } = setup({
      mode: "AUTOMATIC",
      requestPaymentResult: { status: "PENDING", providerTransactionId: "ppk-ref-1" },
    });

    await service.createSubscription("user-1", {
      planId: plan.id,
      paymentMethod: "MTN_MOMO",
      phoneNumber: "0788123456",
    });

    expect(calls.createSubscription[0]).toMatchObject({ provider: "paypack_subscriptions" });
    expect(calls.requestPayment).toHaveLength(1);
    expect(calls.updatePaymentIntentStatus).toEqual([
      {
        id: "payment-1",
        input: { providerTransactionId: "ppk-ref-1", failureReason: null },
      },
    ]);
    // Still pending — never auto-activates off the initial request alone.
    expect(calls.activateSubscription).toEqual([]);
  });

  it("activates immediately only when Paypack itself reports immediate success", async () => {
    const { service, calls } = setup({
      mode: "AUTOMATIC",
      requestPaymentResult: { status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" },
    });

    await service.createSubscription("user-1", {
      planId: plan.id,
      paymentMethod: "MTN_MOMO",
      phoneNumber: "0788123456",
    });

    expect(calls.activateSubscription).toHaveLength(1);
    expect(calls.activateSubscription[0]).toMatchObject({ id: "sub-1" });
  });

  it("marks the payment UNKNOWN rather than throwing when the Paypack request itself fails", async () => {
    const { service, calls } = setup({
      mode: "AUTOMATIC",
      requestPaymentError: new Error("network down"),
    });

    await service.createSubscription("user-1", {
      planId: plan.id,
      paymentMethod: "MTN_MOMO",
      phoneNumber: "0788123456",
    });

    expect(calls.updatePaymentIntentStatus).toEqual([
      {
        id: "payment-1",
        input: {
          status: "UNKNOWN",
          failureReason:
            "The payment provider did not return a confirmed status. Check status before retrying.",
        },
      },
    ]);
    expect(calls.activateSubscription).toEqual([]);
  });

  it.each([
    ["no VAT while it is switched off", 0, false, 15000n],
    ["the catalogue rate when it is switched on", 0, true, 17700n],
    ["the plan's own rate ahead of the catalogue's", 10, true, 16500n],
  ])("charges %s", async (_name, vatRatePercent, enabled, total) => {
    const { service, calls } = setup({
      mode: "AUTOMATIC",
      plan: { ...plan, vatRatePercent },
      catalogVat: { enabled, ratePercent: 18 },
    });

    await service.createSubscription("user-1", {
      planId: plan.id,
      paymentMethod: "MTN_MOMO",
      phoneNumber: "0788123456",
    });

    expect(calls.createSubscription[0]).toMatchObject({ amountMinor: total });
    expect(calls.requestPayment[0]).toMatchObject({ amountMinor: total });
  });

  it("rejects a free plan before ever checking the payment mode", async () => {
    const { service, calls } = setup({ plan: { ...plan, priceMinor: 0n } });
    let caught: unknown;
    try {
      await service.createSubscription("user-1", {
        planId: plan.id,
        paymentMethod: "MTN_MOMO",
        phoneNumber: "0788123456",
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: "VALIDATION_FAILED" });
    expect(calls.createSubscription).toEqual([]);
  });
});

describe("OrganisationsService.activateSubscriptionForPayment — idempotent email", () => {
  it("sends exactly one activation email when the activation is newly applied", async () => {
    const { service, calls } = setup({
      activateSubscriptionResult: { subscription: { ...subscription, status: "ACTIVE" }, applied: true },
    });

    await service.activateSubscriptionForPayment("sub-1", now);

    expect(calls.sendBestEffort).toHaveLength(1);
  });

  it("sends no email on a duplicate/idempotent replay that found the subscription already active", async () => {
    const { service, calls } = setup({
      activateSubscriptionResult: { subscription: { ...subscription, status: "ACTIVE" }, applied: false },
    });

    await service.activateSubscriptionForPayment("sub-1", now);

    expect(calls.sendBestEffort).toEqual([]);
  });

  it("does nothing (and does not throw) when the subscription no longer exists", async () => {
    const { service, calls } = setup({ activateSubscriptionResult: null });

    await service.activateSubscriptionForPayment("missing-sub", now);

    expect(calls.sendBestEffort).toEqual([]);
  });
});
