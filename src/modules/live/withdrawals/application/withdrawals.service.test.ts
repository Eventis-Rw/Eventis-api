import assert from "node:assert/strict";

import { describe, it } from "bun:test";

import type { Env } from "../../../../config/env.js";
import type { PaypackClientService } from "../../../../infrastructure/payment-gateways/paypack/paypack-client.service.js";
import type { AdminWithdrawalRequestRecord, LiveWithdrawalRequestRecord } from "../domain/records.js";
import type { WithdrawalsRepository } from "../infrastructure/withdrawals.repository.js";

import { WithdrawalsService } from "./withdrawals.service.js";

const userId = "11111111-1111-4111-8111-111111111111";

function service(availableEarningsMinor: bigint, minWithdrawalMinor = 100n, payoutRateMinor = 100) {
  const repo = {
    findByIdempotencyKey: () => Promise.resolve(null),
    getSettings: () =>
      Promise.resolve({ minWithdrawalMinor, payoutRateMinor, platformFeePercent: 20, updatedAt: new Date() }),
    createWithdrawalRequest: (input: { amountMinor: bigint; displayCoins: bigint }) => {
      if (input.amountMinor > availableEarningsMinor) throw new Error("INSUFFICIENT_BALANCE");
      return Promise.resolve({
        id: "w-1",
        userId,
        coins: input.displayCoins,
        amountMinor: input.amountMinor,
        feeMinor: 0n,
        netAmountMinor: input.amountMinor,
        currency: "RWF",
        phoneNumber: "+250789922141",
        status: "PENDING",
        paypackRef: null,
        idempotencyKey: "key-12345678",
        reviewedById: null,
        reviewedAt: null,
        adminNote: null,
        failureReason: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } satisfies LiveWithdrawalRequestRecord);
    },
  } as unknown as WithdrawalsRepository;
  const env = { LIVE_WITHDRAWALS_ENABLED: true } as Env;
  return new WithdrawalsService(repo, {} as never, {} as never, env);
}

// Earnings are FRW-native: a withdrawal request is held directly against earningsMinor,
// with no coin-count conversion or "exact multiple of the rate" requirement any more.
describe("WithdrawalsService.requestWithdrawal — FRW-native earnings balance", () => {
  it("500 FRW available, withdraw 100 FRW -> approved", async () => {
    const result = await service(500n).requestWithdrawal(
      userId,
      { amountMinor: 100n, phoneNumber: "+250789922141" },
      "idem-0000001",
    );
    assert.equal(result.amountMinor, 100n);
  });

  it("500 FRW available, withdraw the full 500 FRW -> approved", async () => {
    const result = await service(500n).requestWithdrawal(
      userId,
      { amountMinor: 500n, phoneNumber: "+250789922141" },
      "idem-0000003",
    );
    assert.equal(result.amountMinor, 500n);
  });

  it("500 FRW available, withdraw 600 FRW -> insufficient balance", async () => {
    await assert.rejects(
      service(500n).requestWithdrawal(
        userId,
        { amountMinor: 600n, phoneNumber: "+250789922141" },
        "idem-0000004",
      ),
      { status: 422 },
    );
  });

  it("0 FRW available, withdraw 100 FRW -> insufficient balance", async () => {
    await assert.rejects(
      service(0n).requestWithdrawal(
        userId,
        { amountMinor: 100n, phoneNumber: "+250789922141" },
        "idem-0000006",
      ),
      { status: 422 },
    );
  });

  it("rejects an amount below the configured minimum withdrawal, even with enough earnings", async () => {
    await assert.rejects(
      service(500n, 200n).requestWithdrawal(
        userId,
        { amountMinor: 100n, phoneNumber: "+250789922141" },
        "idem-0000007",
      ),
      { status: 422 },
    );
  });

  it("an amount that isn't an exact multiple of the payout rate is still approved — the rate only affects the display-only coin count", async () => {
    const result = await service(500n).requestWithdrawal(
      userId,
      { amountMinor: 150n, phoneNumber: "+250789922141" },
      "idem-0000008",
    );
    assert.equal(result.amountMinor, 150n);
    assert.equal(result.coins, 1n); // floor(150 / 100), display only
  });

  it("derives the display-only coin count from whatever rate is configured, never hardcoding 100", async () => {
    const result = await service(500n, 10n, 10).requestWithdrawal(
      userId,
      { amountMinor: 30n, phoneNumber: "+250789922141" },
      "idem-0000009",
    );
    assert.equal(result.coins, 3n);
    assert.equal(result.amountMinor, 30n);
  });
});

const adminId = "99999999-9999-4999-8999-999999999999";
const baseRow: LiveWithdrawalRequestRecord = {
  id: "w-1",
  userId,
  coins: 1n,
  amountMinor: 100n,
  feeMinor: 0n,
  netAmountMinor: 100n,
  currency: "RWF",
  phoneNumber: "+250789922141",
  status: "PENDING",
  paypackRef: null,
  idempotencyKey: "key-12345678",
  reviewedById: null,
  reviewedAt: null,
  adminNote: null,
  failureReason: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

/**
 * review() must always return the admin-shaped record (with `user`) regardless of
 * which branch it takes — a previous bug returned the plain end-user shape (no
 * `user`) here, which crashed the admin dashboard's render the moment an admin
 * actually approved or rejected a request.
 */
function reviewHarness(cashout: () => Promise<{ ref: string }>) {
  let row: LiveWithdrawalRequestRecord = { ...baseRow };
  const repo = {
    markApproved: (_id: string, reviewerId: string, note: string | undefined) => {
      row = { ...row, status: "PROCESSING", reviewedById: reviewerId, adminNote: note ?? null };
      return Promise.resolve(row);
    },
    markRejected: (_id: string, reviewerId: string, note: string) => {
      row = { ...row, status: "REJECTED", reviewedById: reviewerId, adminNote: note };
      return Promise.resolve(row);
    },
    markFailed: (_id: string, failureReason: string) => {
      row = { ...row, status: "FAILED", failureReason };
      return Promise.resolve(row);
    },
    attachPaypackRef: (_id: string, ref: string) => {
      row = { ...row, paypackRef: ref };
      return Promise.resolve();
    },
    findAdminById: () =>
      Promise.resolve({
        ...row,
        user: { displayName: "Jane Doe", firstName: "Jane", lastName: "Doe", email: "jane@example.com", phone: "+250789922141" },
      } satisfies AdminWithdrawalRequestRecord),
  } as unknown as WithdrawalsRepository;
  const paypack = { cashout } as unknown as PaypackClientService;
  const env = { LIVE_WITHDRAWALS_ENABLED: true } as Env;
  return new WithdrawalsService(repo, {} as never, paypack, env);
}

describe("WithdrawalsService.review — always returns the admin-shaped record", () => {
  it("rejecting returns a record with the requester's user summary", async () => {
    const svc = reviewHarness(() => Promise.resolve({ ref: "unused" }));
    const result = await svc.review(adminId, "w-1", "reject", "Suspicious phone number");
    assert.equal(result.status, "REJECTED");
    assert.equal(result.user.displayName, "Jane Doe");
  });

  it("approving, when Paypack's cashout succeeds, returns a record with the user summary and paypackRef", async () => {
    const svc = reviewHarness(() => Promise.resolve({ ref: "PP-123" }));
    const result = await svc.review(adminId, "w-1", "approve", undefined);
    assert.equal(result.status, "PROCESSING");
    assert.equal(result.paypackRef, "PP-123");
    assert.equal(result.user.displayName, "Jane Doe");
  });

  it("approving, when Paypack's cashout fails (e.g. below Paypack's own minimum), still returns the user-shaped record instead of throwing", async () => {
    const svc = reviewHarness(() =>
      Promise.reject(new Error('Paypack POST /transactions/cashout returned HTTP 400: {"message":"unable to cashout amount below 10000 RWF for rate fee"}')),
    );
    const result = await svc.review(adminId, "w-1", "approve", undefined);
    assert.equal(result.status, "FAILED");
    assert.match(result.failureReason ?? "", /below 10000 RWF/);
    assert.equal(result.user.displayName, "Jane Doe");
  });
});
