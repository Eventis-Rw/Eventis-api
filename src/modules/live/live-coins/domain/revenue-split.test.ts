import { describe, expect, it } from "bun:test";

import { splitGiftRevenue } from "./revenue-split.js";

const host = "11111111-1111-4111-8111-111111111111";
const coHostA = "22222222-2222-4222-8222-222222222222";
const coHostB = "33333333-3333-4333-8333-333333333333";

describe("splitGiftRevenue", () => {
  it("a solo host (no co-hosts) gets the whole fee-adjusted pool — never requires a co-host to earn money", () => {
    const result = splitGiftRevenue({
      hostId: host,
      coHostIds: [],
      coinCost: 100,
      payoutRateMinor: 1,
      platformFeePercent: 20,
      shareWithCoHosts: true, // irrelevant with no co-hosts present
    });
    expect(result.totalAmountMinor).toBe(100n);
    expect(result.hostPoolMinor).toBe(80n);
    expect(result.platformShareMinor).toBe(20n);
    expect(result.participantCount).toBe(1);
    expect(result.shares).toEqual([{ userId: host, role: "HOST", amountMinor: 80n }]);
    expect(result.coHostIdsConsidered).toEqual([]);
  });

  it("co-hosts present but the host has NOT opted in to sharing — host keeps the full pool, co-hosts earn 0 (no zero-amount share rows)", () => {
    const result = splitGiftRevenue({
      hostId: host,
      coHostIds: [coHostA, coHostB],
      coinCost: 100,
      payoutRateMinor: 1,
      platformFeePercent: 20,
      shareWithCoHosts: false,
    });
    expect(result.hostPoolMinor).toBe(80n);
    expect(result.platformShareMinor).toBe(20n);
    expect(result.participantCount).toBe(1);
    expect(result.shares).toEqual([{ userId: host, role: "HOST", amountMinor: 80n }]);
    // Still recorded for audit even though they earned nothing this time.
    expect(result.coHostIdsConsidered).toEqual([coHostA, coHostB]);
  });

  it("co-hosts present and the host has opted in — the pool splits evenly across host + co-hosts", () => {
    const result = splitGiftRevenue({
      hostId: host,
      coHostIds: [coHostA, coHostB],
      coinCost: 100,
      payoutRateMinor: 1,
      platformFeePercent: 20,
      shareWithCoHosts: true,
    });
    expect(result.hostPoolMinor).toBe(80n);
    expect(result.platformShareMinor).toBe(20n);
    expect(result.participantCount).toBe(3);
    // 80 / 3 = 26 remainder 2 -> host and coHostA get +1, in fixed order.
    expect(result.shares).toEqual([
      { userId: host, role: "HOST", amountMinor: 27n },
      { userId: coHostA, role: "COHOST", amountMinor: 27n },
      { userId: coHostB, role: "COHOST", amountMinor: 26n },
    ]);
    const sum = result.shares.reduce((n, s) => n + s.amountMinor, 0n) + result.platformShareMinor;
    expect(sum).toBe(result.totalAmountMinor);
  });

  it("deduplicates co-host ids and never double-counts the host if it appears among them", () => {
    const result = splitGiftRevenue({
      hostId: host,
      coHostIds: [coHostA, coHostA, host],
      coinCost: 100,
      payoutRateMinor: 1,
      platformFeePercent: 0,
      shareWithCoHosts: true,
    });
    expect(result.participantCount).toBe(2);
    expect(result.shares).toEqual([
      { userId: host, role: "HOST", amountMinor: 50n },
      { userId: coHostA, role: "COHOST", amountMinor: 50n },
    ]);
    expect(result.platformShareMinor).toBe(0n);
  });

  it("platformFeePercent = 0 — the platform takes nothing, the host pool is the entire gift value", () => {
    const result = splitGiftRevenue({
      hostId: host,
      coHostIds: [],
      coinCost: 10,
      payoutRateMinor: 10,
      platformFeePercent: 0,
      shareWithCoHosts: false,
    });
    expect(result.hostPoolMinor).toBe(100n);
    expect(result.platformShareMinor).toBe(0n);
  });

  it("platformFeePercent = 100 — the platform takes everything, the host pool is zero", () => {
    const result = splitGiftRevenue({
      hostId: host,
      coHostIds: [],
      coinCost: 10,
      payoutRateMinor: 10,
      platformFeePercent: 100,
      shareWithCoHosts: false,
    });
    expect(result.hostPoolMinor).toBe(0n);
    expect(result.platformShareMinor).toBe(100n);
    expect(result.shares).toEqual([{ userId: host, role: "HOST", amountMinor: 0n }]);
  });

  it("the remainder is handed out one minor unit at a time in a fixed order, so the split always sums exactly to the total", () => {
    const uneven = splitGiftRevenue({
      hostId: host,
      coHostIds: [coHostA, coHostB],
      coinCost: 1,
      payoutRateMinor: 10,
      platformFeePercent: 20,
      shareWithCoHosts: true,
    });
    // total=10, hostPool=8, 8/3=2 remainder 2 -> host and coHostA get 3, coHostB gets 2.
    expect(uneven.shares).toEqual([
      { userId: host, role: "HOST", amountMinor: 3n },
      { userId: coHostA, role: "COHOST", amountMinor: 3n },
      { userId: coHostB, role: "COHOST", amountMinor: 2n },
    ]);
    expect(uneven.platformShareMinor).toBe(2n);
    const sum = uneven.shares.reduce((n, s) => n + s.amountMinor, 0n) + uneven.platformShareMinor;
    expect(sum).toBe(10n);
  });
});
