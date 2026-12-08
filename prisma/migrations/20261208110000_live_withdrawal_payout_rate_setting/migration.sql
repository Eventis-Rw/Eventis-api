-- Moves the coin-to-FRW payout rate from env (LIVE_COIN_PAYOUT_RATE_MINOR) to the
-- same admin-editable settings row the minimum withdrawal already lives on, so an
-- admin can change the exchange rate without a redeploy. Default/backfill value is
-- 100 (1 coin = 100 RWF), the confirmed real exchange rate.
ALTER TABLE "public"."live_withdrawal_settings" ADD COLUMN "payout_rate_minor" INTEGER NOT NULL DEFAULT 100;
