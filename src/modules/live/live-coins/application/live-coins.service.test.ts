import { describe, expect, it } from "bun:test";

import type { Env } from "../../../../config/env.js";
import type { LiveDirectoryService } from "../../live-directory/live-directory.service.js";
import type { WithdrawalsService } from "../../withdrawals/application/withdrawals.service.js";
import type { GiftRevenueDistributionInput, LiveGiftRecord } from "../domain/records.js";
import type { LiveCoinsRepository } from "../infrastructure/live-coins.repository.js";

import { LiveCoinsService } from "./live-coins.service.js";

const host = "11111111-1111-4111-8111-111111111111";
const sender = "22222222-2222-4222-8222-222222222222";
const coHostA = "33333333-3333-4333-8333-333333333333";
const roomId = "eventis-live-11111111-1111-4111-8111-111111111111";

const gift: LiveGiftRecord = {
  id: "gift-1",
  name: "Rose",
  emoji: "🌹",
  iconUrl: null,
  coinCost: 100,
  animationKey: null,
  sortOrder: 0,
  isActive: true,
};

function service(coHostIds: string[], shareWithCoHosts: boolean, platformFeePercent = 20) {
  let capturedRevenue: GiftRevenueDistributionInput | undefined;
  const repo = {
    findGift: () => Promise.resolve(gift),
    getRevenuePolicy: () => Promise.resolve(shareWithCoHosts),
    sendGift: (input: { revenue: GiftRevenueDistributionInput }) => {
      capturedRevenue = input.revenue;
      return Promise.resolve({ senderBalance: 0n, recipientBalance: 100n });
    },
  } as unknown as LiveCoinsRepository;
  const directory = {
    configured: () => true,
    room: () => Promise.resolve({ id: roomId, host: { id: host, name: "Host" } } as never),
    coHostUserIds: () => Promise.resolve(coHostIds),
  } as unknown as LiveDirectoryService;
  const withdrawals = {
    getPayoutRateMinor: () => Promise.resolve(10),
    getPlatformFeePercent: () => Promise.resolve(platformFeePercent),
  } as unknown as WithdrawalsService;
  const env = {} as Env;
  const svc = new LiveCoinsService(repo, {} as never, {} as never, directory, withdrawals, env);
  return { svc, revenue: () => capturedRevenue };
}

describe("LiveCoinsService.sendGift revenue sharing", () => {
  it("a solo-hosted gift still records a full distribution — a co-host is never required for a host to earn money", async () => {
    const { svc, revenue } = service([], false);
    await svc.sendGift(sender, {
      giftId: gift.id,
      recipientUserId: host,
      liveRoomId: roomId,
      clientTransactionId: "txn-solo-1",
    });
    const r = revenue();
    expect(r).toBeDefined();
    expect(r!.totalAmountMinor).toBe(1000n); // 100 coins * 10 minor/coin
    expect(r!.platformFeePercent).toBe(20);
    expect(r!.platformShareMinor).toBe(200n);
    expect(r!.shares).toEqual([{ userId: host, role: "HOST", amountMinor: 800n }]);
    expect(r!.coHostIds).toEqual([]);
  });

  it("co-hosts on stage but sharing turned off — host keeps the full fee-adjusted pool", async () => {
    const { svc, revenue } = service([coHostA], false);
    await svc.sendGift(sender, {
      giftId: gift.id,
      recipientUserId: host,
      liveRoomId: roomId,
      clientTransactionId: "txn-no-share-1",
    });
    const r = revenue();
    expect(r!.shareWithCoHosts).toBe(false);
    expect(r!.shares).toEqual([{ userId: host, role: "HOST", amountMinor: 800n }]);
    expect(r!.coHostIds).toEqual([coHostA]); // recorded for audit even though they earn 0
  });

  it("co-hosts on stage with sharing turned on — the host pool splits across host and co-hosts, platform keeps its fee", async () => {
    const { svc, revenue } = service([coHostA], true);
    await svc.sendGift(sender, {
      giftId: gift.id,
      recipientUserId: host,
      liveRoomId: roomId,
      clientTransactionId: "txn-shared-1",
    });
    const r = revenue();
    expect(r!.totalAmountMinor).toBe(1000n);
    expect(r!.platformShareMinor).toBe(200n);
    expect(r!.shares).toEqual([
      { userId: host, role: "HOST", amountMinor: 400n },
      { userId: coHostA, role: "COHOST", amountMinor: 400n },
    ]);
    const sum = r!.shares.reduce((n, s) => n + s.amountMinor, 0n) + r!.platformShareMinor;
    expect(sum).toBe(r!.totalAmountMinor);
  });

  it("blocks virtual gifting with 503 when admin disables giftsEnabled", async () => {
    const repo = {
      getFeatureFlags: () =>
        Promise.resolve({ coinsEnabled: true, giftsEnabled: false, liveEnabled: true }),
      findGift: () => Promise.resolve(gift),
    } as unknown as LiveCoinsRepository;
    const svc = new LiveCoinsService(
      repo,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { LIVE_COINS_PURCHASE_ENABLED: true } as Env,
    );
    await expect(
      svc.sendGift(sender, {
        giftId: gift.id,
        recipientUserId: host,
        liveRoomId: roomId,
        clientTransactionId: "txn-disabled-1",
      }),
    ).rejects.toThrow("Virtual gifting is currently disabled.");
  });

  it("blocks coin checkout and marks purchaseEnabled=false when admin disables coinsEnabled", async () => {
    const repo = {
      getFeatureFlags: () =>
        Promise.resolve({ coinsEnabled: false, giftsEnabled: false, liveEnabled: true }),
      listActivePackages: () => Promise.resolve([]),
    } as unknown as LiveCoinsRepository;
    const svc = new LiveCoinsService(
      repo,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { LIVE_COINS_PURCHASE_ENABLED: true } as Env,
    );
    const pkg = await svc.packages();
    expect(pkg.purchaseEnabled).toBe(false);
    await expect(
      svc.checkout(
        sender,
        { packageId: "pkg-1", phoneNumber: "+250788000001" },
        "idem-12345678",
      ),
    ).rejects.toThrow("Coin purchases are currently disabled.");
  });
});
