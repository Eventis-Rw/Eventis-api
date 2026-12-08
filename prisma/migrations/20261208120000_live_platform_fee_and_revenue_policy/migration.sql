-- Admin-configurable platform fee (whole percent, 0-100) on LiveWithdrawalSettings.
-- The host/co-host pool is always the derived complement (100 - platform_fee_percent).
ALTER TABLE "public"."live_withdrawal_settings" ADD COLUMN "platform_fee_percent" INTEGER NOT NULL DEFAULT 20;

-- Per-room, host-chosen "share gift revenue with co-hosts" policy. No row = false
-- (host keeps 100% of their pool until they explicitly opt in).
CREATE TABLE "public"."live_room_revenue_policies" (
    "live_room_id" VARCHAR(80) NOT NULL,
    "host_id" UUID NOT NULL,
    "share_with_co_hosts" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "live_room_revenue_policies_pkey" PRIMARY KEY ("live_room_id")
);
