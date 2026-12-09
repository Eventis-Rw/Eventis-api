import { describe, expect, it } from "bun:test";

import type { Clock } from "../../../../common/clock.js";
import { PaypackApiError, type PaypackClientService } from "../../../../infrastructure/payment-gateways/paypack/paypack-client.service.js";
import type { PaypackFindTransactionResponse } from "../../../../infrastructure/payment-gateways/paypack/paypack.types.js";
import type { LiveCoinPurchaseIntentRecord } from "../domain/records.js";
import type { LiveCoinsRepository } from "../infrastructure/live-coins.repository.js";

import { LiveCoinsReconciliationService } from "./live-coins-reconciliation.service.js";

const now = new Date("2026-12-09T08:00:00.000Z");
const adminId = "99999999-9999-4999-8999-999999999999";

function baseIntent(overrides: Partial<LiveCoinPurchaseIntentRecord> = {}): LiveCoinPurchaseIntentRecord {
  return {
    id: "intent-1",
    userId: "user-1",
    packageId: "pkg-1",
    coins: 2,
    amountMinor: 220n,
    currency: "RWF",
    phoneNumber: "+250789922141",
    status: "PENDING",
    paypackRef: "paypack-ref-1",
    idempotencyKey: "idem-1",
    failureReason: null,
    expiresAt: new Date("2026-12-09T08:10:00.000Z"),
    paidAt: null,
    reconciledAt: null,
    reconciledByAdminId: null,
    createdAt: new Date("2026-12-09T07:25:00.000Z"),
    updatedAt: new Date("2026-12-09T07:25:00.000Z"),
    ...overrides,
  };
}

function paypackTx(overrides: Partial<PaypackFindTransactionResponse> = {}): PaypackFindTransactionResponse {
  return {
    amount: 220,
    client: "+250789922141",
    fee: 0,
    kind: "CASHIN",
    merchant: "merchant-1",
    ref: "paypack-ref-1",
    status: "successful",
    timestamp: "2026-12-09T07:26:00.000Z",
    ...overrides,
  };
}

const fixedClock = {
  now: () => now,
  nowMs: () => now.getTime(),
} as unknown as Clock;

function harness(intent: LiveCoinPurchaseIntentRecord, findTransaction: () => Promise<PaypackFindTransactionResponse>) {
  let current = intent;
  const auditLogs: { action: string; actorId: string | null; changes: unknown }[] = [];
  const creditCalls: { intentId: string; reconciliation: { reconciledByAdminId: string | null } | undefined }[] = [];
  const updateCalls: { id: string; data: Partial<LiveCoinPurchaseIntentRecord> }[] = [];
  const repo = {
    findPurchaseIntentById: (id: string) => Promise.resolve(id === current.id ? current : null),
    creditWalletForPurchase: (
      intentId: string,
      paidAt: Date,
      reconciliation?: { reconciledByAdminId: string | null },
    ) => {
      creditCalls.push({ intentId, reconciliation });
      if (current.status === "SUCCEEDED") {
        return Promise.resolve({ credited: false, intent: current });
      }
      current = {
        ...current,
        status: "SUCCEEDED",
        paidAt,
        ...(reconciliation
          ? { reconciledAt: paidAt, reconciledByAdminId: reconciliation.reconciledByAdminId }
          : {}),
      };
      return Promise.resolve({ credited: true, intent: current });
    },
    updatePurchaseIntent: (id: string, data: Partial<LiveCoinPurchaseIntentRecord>) => {
      updateCalls.push({ id, data });
      current = { ...current, ...data };
      return Promise.resolve(current);
    },
    auditLog: (data: { actorId: string | null; action: string; changes: unknown }) => {
      auditLogs.push(data);
      return Promise.resolve(undefined);
    },
    findStalePendingIntents: () => Promise.resolve([current]),
  } as unknown as LiveCoinsRepository;
  const paypack = { findTransaction } as unknown as PaypackClientService;
  const svc = new LiveCoinsReconciliationService(repo, paypack, fixedClock);
  return { svc, auditLogs, creditCalls, updateCalls, current: () => current };
}

describe("LiveCoinsReconciliationService.recheckPurchase", () => {
  it("reports a clean SUCCESS verdict without crediting or mutating the purchase", async () => {
    const { svc, creditCalls, current } = harness(baseIntent(), () => Promise.resolve(paypackTx()));
    const { verdict } = await svc.recheckPurchase("intent-1", adminId);
    expect(verdict.kind).toBe("SUCCESS");
    expect(creditCalls.length).toBe(0);
    expect(current().status).toBe("PENDING");
  });

  it("reports PENDING when Paypack still shows the payment as pending", async () => {
    const { svc } = harness(baseIntent(), () => Promise.resolve(paypackTx({ status: "pending" })));
    const { verdict } = await svc.recheckPurchase("intent-1", adminId);
    expect(verdict.kind).toBe("PENDING");
  });

  it("reports FAILED without mutating the purchase (recheck never auto-fails)", async () => {
    const { svc, updateCalls } = harness(baseIntent(), () => Promise.resolve(paypackTx({ status: "failed" })));
    const { verdict } = await svc.recheckPurchase("intent-1", adminId);
    expect(verdict.kind).toBe("FAILED");
    expect(updateCalls.length).toBe(0);
  });

  it("reports MISMATCH when Paypack's amount does not match the purchase", async () => {
    const { svc } = harness(baseIntent(), () => Promise.resolve(paypackTx({ amount: 999 })));
    const { verdict } = await svc.recheckPurchase("intent-1", adminId);
    expect(verdict.kind).toBe("MISMATCH");
  });

  it("reports MISMATCH when the reference belongs to a cash-out, not a purchase", async () => {
    const { svc } = harness(baseIntent(), () => Promise.resolve(paypackTx({ kind: "CASHOUT" })));
    const { verdict } = await svc.recheckPurchase("intent-1", adminId);
    expect(verdict.kind).toBe("MISMATCH");
  });

  it("reports NOT_FOUND on a Paypack 404", async () => {
    const { svc } = harness(baseIntent(), () => Promise.reject(new PaypackApiError("not found", 404)));
    const { verdict } = await svc.recheckPurchase("intent-1", adminId);
    expect(verdict.kind).toBe("NOT_FOUND");
  });

  it("reports UNAVAILABLE on any other Paypack error", async () => {
    const { svc } = harness(baseIntent(), () => Promise.reject(new Error("timeout")));
    const { verdict } = await svc.recheckPurchase("intent-1", adminId);
    expect(verdict.kind).toBe("UNAVAILABLE");
  });

  it("skips the live call entirely once the purchase already has a final status", async () => {
    let called = false;
    const { svc } = harness(baseIntent({ status: "SUCCEEDED", paidAt: now }), () => {
      called = true;
      return Promise.resolve(paypackTx());
    });
    const { verdict } = await svc.recheckPurchase("intent-1", adminId);
    expect(verdict.kind).toBe("SUCCESS");
    expect(called).toBe(false);
  });

  it("rate-limits repeated rechecks from the same admin", async () => {
    const { svc } = harness(baseIntent(), () => Promise.resolve(paypackTx({ status: "pending" })));
    for (let i = 0; i < 20; i++) {
      await svc.recheckPurchase("intent-1", adminId);
    }
    await expect(svc.recheckPurchase("intent-1", adminId)).rejects.toMatchObject({ status: 429 });
  });
});

describe("LiveCoinsReconciliationService.reconcilePurchase", () => {
  it("credits exactly once on a clean SUCCESS verdict and stamps the reconciling admin", async () => {
    const { svc, creditCalls, auditLogs, current } = harness(baseIntent(), () => Promise.resolve(paypackTx()));
    const { credited, verdict } = await svc.reconcilePurchase("intent-1", adminId);
    expect(verdict.kind).toBe("SUCCESS");
    expect(credited).toBe(true);
    expect(creditCalls.length).toBe(1);
    expect(creditCalls[0]?.reconciliation).toEqual({ reconciledByAdminId: adminId });
    expect(current().status).toBe("SUCCEEDED");
    expect(current().reconciledByAdminId).toBe(adminId);
    expect(auditLogs.some((a) => a.action === "live.coins.purchase.reconciled")).toBe(true);
  });

  it("is a safe no-op when the purchase was already reconciled — never credits twice", async () => {
    const { svc, creditCalls } = harness(
      baseIntent({ status: "SUCCEEDED", paidAt: now }),
      () => Promise.resolve(paypackTx()),
    );
    const { credited } = await svc.reconcilePurchase("intent-1", adminId);
    expect(credited).toBe(false);
    expect(creditCalls.length).toBe(0);
  });

  it("rejects without crediting when Paypack does not confirm a clean success", async () => {
    const { svc, creditCalls } = harness(baseIntent(), () => Promise.resolve(paypackTx({ status: "pending" })));
    await expect(svc.reconcilePurchase("intent-1", adminId)).rejects.toMatchObject({ status: 422 });
    expect(creditCalls.length).toBe(0);
  });

  it("rejects an amount mismatch without crediting", async () => {
    const { svc, creditCalls } = harness(baseIntent(), () => Promise.resolve(paypackTx({ amount: 999 })));
    await expect(svc.reconcilePurchase("intent-1", adminId)).rejects.toMatchObject({ status: 422 });
    expect(creditCalls.length).toBe(0);
  });
});

describe("LiveCoinsReconciliationService.sweepStalePendingPurchases", () => {
  it("auto-credits a clean success and logs it as system-reconciled", async () => {
    const { svc, creditCalls, auditLogs } = harness(baseIntent(), () => Promise.resolve(paypackTx()));
    const result = await svc.sweepStalePendingPurchases(new Date("2026-12-09T07:00:00.000Z"));
    expect(result.credited).toBe(1);
    expect(creditCalls[0]?.reconciliation).toEqual({ reconciledByAdminId: null });
    expect(auditLogs.some((a) => a.action === "live.coins.purchase.auto_reconciled")).toBe(true);
  });

  it("auto-marks a confirmed failure", async () => {
    const { svc, updateCalls } = harness(baseIntent(), () => Promise.resolve(paypackTx({ status: "failed" })));
    const result = await svc.sweepStalePendingPurchases(new Date("2026-12-09T07:00:00.000Z"));
    expect(result.failed).toBe(1);
    expect(updateCalls[0]?.data.status).toBe("FAILED");
  });

  it("flags a mismatch via failureReason without crediting or changing status", async () => {
    const { svc, creditCalls, updateCalls, auditLogs } = harness(
      baseIntent(),
      () => Promise.resolve(paypackTx({ amount: 999 })),
    );
    const result = await svc.sweepStalePendingPurchases(new Date("2026-12-09T07:00:00.000Z"));
    expect(result.flagged).toBe(1);
    expect(creditCalls.length).toBe(0);
    expect(updateCalls[0]?.data.status).toBeUndefined();
    expect(updateCalls[0]?.data.failureReason).toBeTruthy();
    expect(auditLogs.some((a) => a.action === "live.coins.purchase.auto_flagged")).toBe(true);
  });

  it("leaves a genuinely still-pending purchase untouched", async () => {
    const { svc, creditCalls, updateCalls } = harness(
      baseIntent(),
      () => Promise.resolve(paypackTx({ status: "pending" })),
    );
    const result = await svc.sweepStalePendingPurchases(new Date("2026-12-09T07:00:00.000Z"));
    expect(result.credited).toBe(0);
    expect(result.failed).toBe(0);
    expect(result.flagged).toBe(0);
    expect(creditCalls.length).toBe(0);
    expect(updateCalls.length).toBe(0);
  });

  it("expires a still-pending purchase once past its own expiry", async () => {
    const { svc, updateCalls } = harness(
      baseIntent({ expiresAt: new Date("2026-12-09T07:35:00.000Z") }),
      () => Promise.resolve(paypackTx({ status: "pending" })),
    );
    const result = await svc.sweepStalePendingPurchases(new Date("2026-12-09T07:00:00.000Z"));
    expect(result.credited).toBe(0);
    expect(updateCalls[0]?.data.status).toBe("EXPIRED");
  });
});
