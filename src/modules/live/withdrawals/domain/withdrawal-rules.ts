export function assertMinWithdrawal(amountMinor: bigint, minMinor: bigint): string | null {
  if (amountMinor < minMinor) {
    return `Minimum withdrawal is ${minMinor} RWF.`;
  }
  return null;
}

/**
 * Earnings are FRW-native end to end, so a withdrawal never needs to convert
 * back to coins to be held or paid out. `LiveWithdrawalRequest.coins` is kept
 * populated purely as a display value for the admin dashboard (which still
 * renders a coin-equivalent column) — floor division, never used to decide
 * how much is actually held or paid.
 */
export function minorToDisplayCoins(amountMinor: bigint, payoutRateMinor: number): bigint {
  const rate = BigInt(payoutRateMinor);
  if (rate <= 0n) return 0n;
  return amountMinor / rate;
}
