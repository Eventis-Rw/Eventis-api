-- Add VAT configuration to organiser catalog settings and per-plan VAT rate
ALTER TABLE "organiser_catalog_settings"
  ADD COLUMN IF NOT EXISTS "vat_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "vat_rate_percent" DOUBLE PRECISION NOT NULL DEFAULT 18;

ALTER TABLE "organiser_plans"
  ADD COLUMN IF NOT EXISTS "vat_rate_percent" DOUBLE PRECISION NOT NULL DEFAULT 0;
