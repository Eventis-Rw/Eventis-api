import type { LiveGiftRevenueShareInput } from "./records.js";

export interface RevenueSplitInput {
  /** The host, always first and always a participant. */
  readonly hostId: string;
  /** Currently-approved co-host user ids, deduplicated, host already excluded. */
  readonly coHostIds: readonly string[];
  readonly coinCost: number;
  readonly payoutRateMinor: number;
  /** Whole percent (0-100) of the gift's FRW value the platform keeps. */
  readonly platformFeePercent: number;
  /** Whether this room's host has opted in to splitting their pool with co-hosts. */
  readonly shareWithCoHosts: boolean;
}

export interface RevenueSplitResult {
  readonly totalAmountMinor: bigint;
  readonly hostPoolMinor: bigint;
  readonly platformShareMinor: bigint;
  /** Host + every co-host who actually earned a nonzero share. */
  readonly participantCount: number;
  readonly shares: readonly LiveGiftRevenueShareInput[];
  /** Co-hosts present at send time, deduplicated, host excluded — recorded for
   * audit on LiveGiftDistribution even when they earned nothing (sharing off). */
  readonly coHostIdsConsidered: readonly string[];
}

/**
 * Splits a gift's FRW-equivalent value into a platform fee and a host pool,
 * then — if co-hosts are present and the room's host has opted in — splits
 * that pool evenly across the host and every co-host; otherwise the host
 * keeps the whole pool. Every gift produces a distribution now, not just
 * co-hosted ones with sharing enabled.
 *
 * Shares are computed in minor currency units (not coins), since a gift can
 * be as small as 1 coin and splitting that evenly across several coins would
 * lose almost all precision.
 *
 * `hostPoolMinor` rarely divides evenly by the number of earning participants;
 * the remainder (always smaller than the participant count) is handed out one
 * minor unit at a time, in a fixed order — host, then co-hosts in their given
 * order — so every run of this function on the same inputs produces the exact
 * same split. `platformShareMinor` is the exact complement of `hostPoolMinor`
 * within `totalAmountMinor` (a subtraction, not a remainder-bearing share), so
 * `platformShareMinor + sum(shares.amountMinor) === totalAmountMinor` always
 * holds exactly.
 */
export function splitGiftRevenue(input: RevenueSplitInput): RevenueSplitResult {
  const coHostIds = [...new Set(input.coHostIds)].filter((id) => id !== input.hostId);
  const totalAmountMinor = BigInt(input.coinCost) * BigInt(input.payoutRateMinor);
  const hostPoolMinor = (totalAmountMinor * BigInt(100 - input.platformFeePercent)) / 100n;
  const platformShareMinor = totalAmountMinor - hostPoolMinor;

  if (coHostIds.length === 0 || !input.shareWithCoHosts) {
    return {
      totalAmountMinor,
      hostPoolMinor,
      platformShareMinor,
      participantCount: 1,
      shares: [{ userId: input.hostId, role: "HOST", amountMinor: hostPoolMinor }],
      coHostIdsConsidered: coHostIds,
    };
  }

  const participantCount = 1 + coHostIds.length;
  const base = hostPoolMinor / BigInt(participantCount);
  let remainder = hostPoolMinor % BigInt(participantCount);
  const nextShare = (): bigint => {
    if (remainder > 0n) {
      remainder -= 1n;
      return base + 1n;
    }
    return base;
  };
  const shares: LiveGiftRevenueShareInput[] = [
    { userId: input.hostId, role: "HOST", amountMinor: nextShare() },
    ...coHostIds.map((userId) => ({ userId, role: "COHOST" as const, amountMinor: nextShare() })),
  ];
  return {
    totalAmountMinor,
    hostPoolMinor,
    platformShareMinor,
    participantCount,
    shares,
    coHostIdsConsidered: coHostIds,
  };
}
