-- live_gift_distributions gains the fields needed now that every gift (not just
-- co-hosted ones) always produces a distribution row, and that row doubles as the
-- gift-send idempotency anchor.
ALTER TABLE "public"."live_gift_distributions"
  ADD COLUMN "client_transaction_id" VARCHAR(80),
  ADD COLUMN "co_host_ids" TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN "share_with_co_hosts" BOOLEAN,
  ADD COLUMN "platform_fee_percent" INTEGER;

-- Backfill existing rows (all of which were, under the old model, created only when
-- co-hosts were present and always equal-split with them — the closest honest
-- historical equivalent of "share_with_co_hosts = true"). client_transaction_id has
-- no historical value to recover, so it's backfilled with the row's own id, which is
-- already unique and therefore satisfies the new (sender_id, client_transaction_id)
-- unique constraint trivially. platform_fee_percent is backfilled from the actual
-- historical platform_share_minor / total_amount_minor ratio, rounded to the nearest
-- whole percent, so the historical record stays accurate rather than defaulting to
-- today's admin-configured value.
UPDATE "public"."live_gift_distributions"
SET
  "client_transaction_id" = id::text,
  "share_with_co_hosts" = true,
  "platform_fee_percent" = CASE
    WHEN "total_amount_minor" = 0 THEN 20
    ELSE round("platform_share_minor" * 100.0 / "total_amount_minor")::int
  END
WHERE "client_transaction_id" IS NULL;

ALTER TABLE "public"."live_gift_distributions"
  ALTER COLUMN "client_transaction_id" SET NOT NULL,
  ALTER COLUMN "share_with_co_hosts" SET NOT NULL,
  ALTER COLUMN "platform_fee_percent" SET NOT NULL;

CREATE UNIQUE INDEX "live_gift_distributions_sender_transaction_unique"
  ON "public"."live_gift_distributions"("sender_id", "client_transaction_id");

-- The new, separate, FRW-minor-unit earnings balance — entirely independent of
-- `balance`/`pending_coins` (spendable coins). See LiveCoinWallet's schema comment.
ALTER TABLE "public"."live_coin_wallets"
  ADD COLUMN "earnings_minor" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "pending_earnings_minor" BIGINT NOT NULL DEFAULT 0;
