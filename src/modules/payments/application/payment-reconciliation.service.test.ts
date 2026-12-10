import { describe, expect, it } from "bun:test";

import type { Clock } from "../../../common/clock.js";
import type { PaypackSubscriptionsPaymentProvider } from "../../../infrastructure/payment-gateways/paypack-subscriptions/index.js";
import type { PaymentIntentWithPlan } from "../domain/payment.js";
import type { PaymentRepository } from "../infrastructure/payment.repository.js";

import type { PaymentCompletionRegistry } from "./payment-completion.registry.js";
import { PaymentReconciliationService } from "./payment-reconciliation.service.js";

const now = new Date("2026-12-09T08:00:00.000Z");

function baseIntent(overrides: Partial<PaymentIntentWithPlan> = {}): PaymentIntentWithPlan {
  return {
    id: "payment-1",
    reference: "PAY-1",
    userId: "user-1",
    purpose: "ORGANISER_PLAN",
    referenceId: "sub-1",
    installmentPlanId: null,
    accountType: null,
    amountMinor: 15000n,
    currency: "RWF",
    paymentMethod: "MTN_MOMO",
    phoneNumber: "+250788123456",
    status: "PROVIDER_REQUESTED",
    provider: "paypack_subscriptions",
    providerTransactionId: "ppk-ref-1",
    failureReason: null,
    idempotencyKey: null,
    expiresAt: new Date("2026-12-09T07:10:00.000Z"),
    providerRequestedAt: new Date("2026-12-09T06:55:00.000Z"),
    paidAt: null,
    createdAt: new Date("2026-12-09T06:55:00.000Z"),
    updatedAt: new Date("2026-12-09T06:55:00.000Z"),
    plan: null,
    ...overrides,
  };
}

function harness(
  intents: PaymentIntentWithPlan[],
  getStatus: () => Promise<{
    status: "PENDING" | "SUCCEEDED" | "FAILED" | "CANCELLED" | "UNKNOWN";
    providerTransactionId: string | null;
    message?: string;
  }>,
  dispatchSucceeded?: (payment: unknown) => Promise<void>,
  options: { hasSuccessfulWebhookEvent?: boolean } = {},
) {
  const calls = {
    updates: [] as Array<{ id: string; input: unknown }>,
    dispatches: [] as unknown[],
    failedDispatches: [] as unknown[],
    audits: [] as unknown[],
  };
  const stored = new Map(intents.map((i) => [i.id, i]));

  const repository = {
    findStalePendingPayments: () => Promise.resolve([...stored.values()]),
    findPaymentById: (id: string) => Promise.resolve(stored.get(id) ?? null),
    hasSuccessfulWebhookEvent: () => Promise.resolve(options.hasSuccessfulWebhookEvent ?? false),
    updatePaymentIntent: (id: string, input: Record<string, unknown>) => {
      calls.updates.push({ id, input });
      const current = stored.get(id)!;
      const updated = { ...current, ...input };
      stored.set(id, updated);
      return Promise.resolve(updated);
    },
    auditLog: (entry: unknown) => {
      calls.audits.push(entry);
      return Promise.resolve();
    },
  } as unknown as PaymentRepository;

  const provider = {
    name: "paypack_subscriptions",
    getStatus: getStatus,
  } as unknown as PaypackSubscriptionsPaymentProvider;

  const completions = {
    dispatchSucceeded: (payment: unknown) => {
      calls.dispatches.push(payment);
      return dispatchSucceeded ? dispatchSucceeded(payment) : Promise.resolve();
    },
    dispatchFailed: (payment: unknown) => {
      calls.failedDispatches.push(payment);
      return Promise.resolve();
    },
  } as unknown as PaymentCompletionRegistry;

  const clock = { now: () => now } as unknown as Clock;

  const service = new PaymentReconciliationService(repository, provider, completions, clock);
  return { service, calls };
}

describe("PaymentReconciliationService.sweepStalePendingPayments", () => {
  it("recovers a payment Paypack confirms succeeded, via the shared completion registry", async () => {
    const intent = baseIntent();
    const { service, calls } = harness([intent], () =>
      Promise.resolve({ status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" }),
    );

    const result = await service.sweepStalePendingPayments(new Date("2026-12-09T08:00:00.000Z"));
    expect(result).toEqual({ processed: 1, recovered: 1, failed: 0, expired: 0, flagged: 0 });
    expect(calls.updates[0]).toEqual({
      id: intent.id,
      input: { status: "PROVIDER_REQUESTED", providerTransactionId: "ppk-ref-1" },
    });
    expect(calls.dispatches).toHaveLength(1);
    expect(calls.audits).toEqual([
      expect.objectContaining({ action: "payment.reconciliation.auto_recovered" }),
    ]);
  });

  it("marks a Paypack-confirmed failure as FAILED without touching activation", async () => {
    const intent = baseIntent();
    const { service, calls } = harness([intent], () =>
      Promise.resolve({ status: "FAILED", providerTransactionId: "ppk-ref-1", message: "Insufficient funds" }),
    );

    const result = await service.sweepStalePendingPayments(new Date("2026-12-09T08:00:00.000Z"));
    expect(result).toEqual({ processed: 1, recovered: 0, failed: 1, expired: 0, flagged: 0 });
    expect(calls.dispatches).toEqual([]);
    expect(calls.updates[0]?.input).toEqual(
      expect.objectContaining({ status: "FAILED", failureReason: "Insufficient funds" }),
    );
    expect(calls.failedDispatches).toHaveLength(1);
  });

  it("recovers from our own webhook history, past its expiry, without ever calling the provider's live find-by-ref endpoint (which can omit status for an archived transaction)", async () => {
    const intent = baseIntent({ expiresAt: new Date("2026-12-09T07:00:00.000Z") });
    let getStatusCalls = 0;
    const { service, calls } = harness(
      [intent],
      () => {
        getStatusCalls += 1;
        return Promise.resolve({ status: "PENDING", providerTransactionId: "ppk-ref-1" });
      },
      undefined,
      { hasSuccessfulWebhookEvent: true },
    );

    const result = await service.sweepStalePendingPayments(new Date("2026-12-09T08:00:00.000Z"));
    expect(result).toEqual({ processed: 1, recovered: 1, failed: 0, expired: 0, flagged: 0 });
    expect(getStatusCalls).toBe(0);
    expect(calls.dispatches).toHaveLength(1);
    expect(calls.updates[0]).toEqual({ id: intent.id, input: { status: "PROVIDER_REQUESTED" } });
  });

  it("never marks success by timeout alone — an expired, still-pending payment becomes EXPIRED, not SUCCEEDED", async () => {
    const intent = baseIntent({ expiresAt: new Date("2026-12-09T07:00:00.000Z") });
    const { service, calls } = harness([intent], () =>
      Promise.resolve({ status: "PENDING", providerTransactionId: "ppk-ref-1" }),
    );

    const result = await service.sweepStalePendingPayments(new Date("2026-12-09T08:00:00.000Z"));
    expect(result).toEqual({ processed: 1, recovered: 0, failed: 0, expired: 1, flagged: 0 });
    expect(calls.updates).toEqual([{ id: intent.id, input: { status: "EXPIRED" } }]);
    expect(calls.dispatches).toEqual([]);
    expect(calls.failedDispatches).toHaveLength(1);
  });

  it("leaves a still-pending, not-yet-expired payment untouched for the next sweep", async () => {
    const intent = baseIntent({ expiresAt: new Date("2026-12-09T09:00:00.000Z") });
    const { service, calls } = harness([intent], () =>
      Promise.resolve({ status: "PENDING", providerTransactionId: "ppk-ref-1" }),
    );

    const result = await service.sweepStalePendingPayments(new Date("2026-12-09T08:00:00.000Z"));
    expect(result).toEqual({ processed: 1, recovered: 0, failed: 0, expired: 0, flagged: 0 });
    expect(calls.updates).toEqual([]);
  });

  it("leaves a payment untouched but flags+audits it distinctly when the provider call itself fails (not a genuine 'still pending')", async () => {
    const intent = baseIntent({ expiresAt: new Date("2026-12-09T09:00:00.000Z") });
    const { service, calls } = harness([intent], () => Promise.reject(new Error("network down")));

    const result = await service.sweepStalePendingPayments(new Date("2026-12-09T08:00:00.000Z"));
    expect(result).toEqual({ processed: 1, recovered: 0, failed: 0, expired: 0, flagged: 1 });
    expect(calls.updates).toEqual([]);
    expect(calls.audits).toEqual([
      expect.objectContaining({ action: "payment.reconciliation.check_failed", subjectId: intent.id }),
    ]);
  });

  it("recheckPayment surfaces a provider check failure distinctly from a genuine 'still pending'", async () => {
    const intent = baseIntent();
    const { service, calls } = harness([intent], () => Promise.reject(new Error("timed out")));

    const { verdict } = await service.recheckPayment(intent.id, "admin-1");
    expect(verdict).toBe("check_failed");
    expect(calls.updates).toEqual([]);
  });

  it("flags, audits and moves on — without crashing the batch — when Paypack confirms success but local activation rejects it", async () => {
    const intents = [baseIntent({ id: "payment-1" }), baseIntent({ id: "payment-2" })];
    const { service, calls } = harness(
      intents,
      () => Promise.resolve({ status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" }),
      (payment) => {
        const p = payment as { id: string };
        if (p.id === "payment-1") {
          return Promise.reject(new Error("Organiser access requires an approved application."));
        }
        return Promise.resolve();
      },
    );

    const result = await service.sweepStalePendingPayments(new Date("2026-12-09T08:00:00.000Z"));
    expect(result).toEqual({ processed: 2, recovered: 1, failed: 0, expired: 0, flagged: 1 });
    expect(calls.audits).toEqual([
      expect.objectContaining({ action: "payment.reconciliation.activation_failed", subjectId: "payment-1" }),
      expect.objectContaining({ action: "payment.reconciliation.auto_recovered", subjectId: "payment-2" }),
    ]);
  });

  it("retries activation directly — without re-querying Paypack or re-expiring it — for a payment already confirmed but previously blocked", async () => {
    const intent = baseIntent({
      failureReason: "Organiser access requires an approved application.",
      expiresAt: new Date("2026-12-09T07:00:00.000Z"), // already in the past
    });
    let providerCalled = false;
    const { service, calls } = harness([intent], () => {
      providerCalled = true;
      return Promise.resolve({ status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" });
    });

    const result = await service.sweepStalePendingPayments(new Date("2026-12-09T08:00:00.000Z"));
    expect(result).toEqual({ processed: 1, recovered: 1, failed: 0, expired: 0, flagged: 0 });
    expect(providerCalled).toBe(false);
    expect(calls.updates).toEqual([{ id: intent.id, input: { failureReason: null } }]);
    expect(calls.audits).toEqual([
      expect.objectContaining({ action: "payment.reconciliation.auto_recovered" }),
    ]);
  });

  it("leaves a payment already confirmed but still blocked flagged, without touching the provider or expiring it", async () => {
    const intent = baseIntent({
      failureReason: "Organiser access requires an approved application.",
      expiresAt: new Date("2026-12-09T07:00:00.000Z"),
    });
    let providerCalled = false;
    const { service, calls } = harness(
      [intent],
      () => {
        providerCalled = true;
        return Promise.resolve({ status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" });
      },
      () => Promise.reject(new Error("Organiser access requires an approved application.")),
    );

    const result = await service.sweepStalePendingPayments(new Date("2026-12-09T08:00:00.000Z"));
    expect(result).toEqual({ processed: 1, recovered: 0, failed: 0, expired: 0, flagged: 1 });
    expect(providerCalled).toBe(false);
    expect(calls.updates).toEqual([
      { id: intent.id, input: { failureReason: "Organiser access requires an approved application." } },
    ]);
  });
});

describe("PaymentReconciliationService.recheckPayment", () => {
  it("rejects a payment that was not made through the subscriptions Paypack app", async () => {
    const intent = baseIntent({ provider: "aggregator" });
    const { service } = harness([intent], () =>
      Promise.resolve({ status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" }),
    );

    let caught: unknown;
    try {
      await service.recheckPayment(intent.id, "admin-1");
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("re-dispatches completion for an already-SUCCEEDED payment without calling the provider, to catch up any stuck downstream state", async () => {
    const intent = baseIntent({ status: "SUCCEEDED" });
    let providerCalled = false;
    const { service, calls } = harness([intent], () => {
      providerCalled = true;
      return Promise.resolve({ status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" });
    });

    const { verdict } = await service.recheckPayment(intent.id, "admin-1");
    expect(verdict).toBe("resynced");
    expect(providerCalled).toBe(false);
    expect(calls.dispatches).toHaveLength(1);
    expect(calls.updates).toHaveLength(0);
  });

  it("reports 'resync_failed' — never throwing, and never touching the payment itself — when an already-SUCCEEDED payment's downstream re-dispatch errors", async () => {
    const intent = baseIntent({ status: "SUCCEEDED" });
    const { service, calls } = harness(
      [intent],
      () => Promise.resolve({ status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" }),
      () => Promise.reject(new Error("still broken")),
    );

    const { verdict, payment } = await service.recheckPayment(intent.id, "admin-1");
    expect(verdict).toBe("resync_failed");
    expect(payment.status).toBe("SUCCEEDED");
    expect(calls.updates).toHaveLength(0);
    expect(calls.audits).toEqual([
      expect.objectContaining({ action: "payment.reconciliation.resync_failed", actorId: "admin-1" }),
    ]);
  });

  it("recovers an EXPIRED payment on demand when Paypack now reports success, auditing the recovery", async () => {
    const intent = baseIntent({ status: "EXPIRED", failureReason: null });
    const { service, calls } = harness([intent], () =>
      Promise.resolve({ status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" }),
    );

    const { verdict } = await service.recheckPayment(intent.id, "admin-1");
    expect(verdict).toBe("recovered");
    expect(calls.audits).toEqual([
      expect.objectContaining({ action: "payment.reconciliation.recovered_from_terminal", changes: expect.objectContaining({ from: "EXPIRED" }) }),
      expect.objectContaining({ action: "payment.reconciliation.auto_recovered" }),
    ]);
  });

  it("recovers on demand and audit-logs with the admin actor", async () => {
    const intent = baseIntent();
    const { service, calls } = harness([intent], () =>
      Promise.resolve({ status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" }),
    );

    const { verdict } = await service.recheckPayment(intent.id, "admin-1");
    expect(verdict).toBe("recovered");
    expect(calls.audits).toEqual([
      expect.objectContaining({ actorId: "admin-1", actorRole: "admin" }),
    ]);
  });

  it("surfaces the real reason (and still audits it) when Paypack confirms success but local activation is rejected", async () => {
    const intent = baseIntent();
    const { service, calls } = harness(
      [intent],
      () => Promise.resolve({ status: "SUCCEEDED", providerTransactionId: "ppk-ref-1" }),
      () => Promise.reject(new Error("Organiser access requires an approved application.")),
    );

    let caught: unknown;
    try {
      await service.recheckPayment(intent.id, "admin-1");
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ message: "Organiser access requires an approved application." });
    expect(calls.audits).toEqual([
      expect.objectContaining({
        action: "payment.reconciliation.activation_failed",
        actorId: "admin-1",
        actorRole: "admin",
      }),
    ]);
  });
});
