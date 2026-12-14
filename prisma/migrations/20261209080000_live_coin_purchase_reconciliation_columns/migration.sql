-- Additive only: both columns are nullable and default to NULL for every existing
-- row, so no existing data changes. They record whether/by whom a purchase was
-- completed through the new admin payment-reconciliation flow (manual action or
-- the automatic stale-purchase sweep) rather than the normal webhook/poll path.
ALTER TABLE "public"."live_coin_purchase_intents" ADD COLUMN "reconciled_at" TIMESTAMPTZ(6);
ALTER TABLE "public"."live_coin_purchase_intents" ADD COLUMN "reconciled_by_admin_id" UUID;
