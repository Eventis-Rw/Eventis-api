-- ============================================================================
-- ONE-TIME, ADDITIVE-ONLY GRANDFATHER BACKFILL — REVIEW BEFORE RUNNING AGAINST
-- ANY DATABASE WITH REAL USER DATA. Do not include this in an automatic
-- `prisma migrate deploy` run without separately confirming it first.
-- ============================================================================
--
-- From this point on, gifts credit LiveCoinWallet.earnings_minor instead of
-- balance — so without this backfill, every existing wallet's current coin
-- balance (which users can already see as withdrawable today) would become
-- invisible to the new earnings-based withdrawal flow. This snapshots each
-- wallet's current balance/pending_coins, converted at the CURRENT payout
-- rate, into earnings_minor/pending_earnings_minor. It does NOT zero out
-- balance/pending_coins — those remain spendable on gifts going forward too.
--
-- NOT IDEMPOTENT: running this twice double-grandfathers every wallet. Run it
-- exactly once, after confirming with the user, and never as part of a
-- routine `prisma migrate deploy` against production without that separate
-- explicit go-ahead.
UPDATE "public"."live_coin_wallets" w
SET
  "earnings_minor" = w.balance * s.payout_rate_minor,
  "pending_earnings_minor" = w.pending_coins * s.payout_rate_minor
FROM "public"."live_withdrawal_settings" s
WHERE s.id = 'global';
