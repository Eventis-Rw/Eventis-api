import { describe, expect, it } from "bun:test";

import { assertMinWithdrawal, minorToDisplayCoins } from "./withdrawal-rules.js";

describe("minorToDisplayCoins", () => {
  it("floors to whole coins at the current payout rate, for display only", () => {
    expect(minorToDisplayCoins(500n, 100)).toBe(5n);
    expect(minorToDisplayCoins(550n, 100)).toBe(5n);
  });

  it("returns 0 for a non-positive or misconfigured rate", () => {
    expect(minorToDisplayCoins(100n, 0)).toBe(0n);
  });
});

describe("assertMinWithdrawal", () => {
  it("accepts an amount at or above the minimum", () => {
    expect(assertMinWithdrawal(100n, 100n)).toBeNull();
    expect(assertMinWithdrawal(500n, 100n)).toBeNull();
  });

  it("rejects an amount below the minimum", () => {
    expect(assertMinWithdrawal(99n, 100n)).not.toBeNull();
  });
});
