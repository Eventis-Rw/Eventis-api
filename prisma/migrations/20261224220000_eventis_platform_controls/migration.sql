-- Add admin-controlled platform feature flags to eventis_global_settings.
-- Defaults disable Coins and Virtual Gifting until explicitly enabled by an admin,
-- so Live runs as a free live-streaming platform out of the box.

ALTER TABLE "eventis_global_settings"
  ADD COLUMN IF NOT EXISTS "coins_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "gifts_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "live_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "stories_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "maintenance_mode" BOOLEAN NOT NULL DEFAULT false;
