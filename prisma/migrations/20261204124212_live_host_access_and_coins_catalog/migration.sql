-- CreateEnum
CREATE TYPE "public"."live_host_request_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'REVOKED');

-- CreateEnum
CREATE TYPE "public"."live_coin_ledger_reason" AS ENUM ('TOPUP', 'GIFT_SENT', 'GIFT_RECEIVED', 'ADMIN_ADJUSTMENT');

-- CreateTable
CREATE TABLE "public"."live_host_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "public"."live_host_request_status" NOT NULL DEFAULT 'PENDING',
    "admin_note" TEXT,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "live_host_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."live_coin_packages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(60) NOT NULL,
    "coins" INTEGER NOT NULL,
    "price_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'RWF',
    "badge" VARCHAR(24),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "live_coin_packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."live_gifts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(60) NOT NULL,
    "emoji" VARCHAR(16),
    "icon_url" VARCHAR(500),
    "coin_cost" INTEGER NOT NULL,
    "animation_key" VARCHAR(60),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "live_gifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."live_coin_wallets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "balance" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "live_coin_wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."live_coin_ledger_entries" (
    "id" BIGSERIAL NOT NULL,
    "user_id" UUID NOT NULL,
    "delta" BIGINT NOT NULL,
    "reason" "public"."live_coin_ledger_reason" NOT NULL,
    "payment_intent_id" UUID,
    "live_room_id" VARCHAR(80),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_coin_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "live_host_requests_user_status_idx" ON "public"."live_host_requests"("user_id", "status");

-- CreateIndex
CREATE INDEX "live_coin_packages_active_sort_idx" ON "public"."live_coin_packages"("is_active", "sort_order");

-- CreateIndex
CREATE INDEX "live_gifts_active_sort_idx" ON "public"."live_gifts"("is_active", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "live_coin_wallets_user_id_key" ON "public"."live_coin_wallets"("user_id");

-- CreateIndex
CREATE INDEX "live_coin_ledger_user_created_idx" ON "public"."live_coin_ledger_entries"("user_id", "created_at");

-- AddForeignKey
ALTER TABLE "public"."live_host_requests" ADD CONSTRAINT "live_host_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."live_coin_wallets" ADD CONSTRAINT "live_coin_wallets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."live_coin_ledger_entries" ADD CONSTRAINT "live_coin_ledger_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CheckConstraint: wallet balance may never go negative
ALTER TABLE "public"."live_coin_wallets" ADD CONSTRAINT "live_coin_wallets_balance_nonneg" CHECK ("balance" >= 0);

-- Partial unique index: at most one PENDING host request per user
CREATE UNIQUE INDEX "live_host_requests_one_pending_per_user" ON "public"."live_host_requests"("user_id") WHERE "status" = 'PENDING';
