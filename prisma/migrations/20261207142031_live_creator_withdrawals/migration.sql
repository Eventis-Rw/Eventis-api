-- CreateEnum
CREATE TYPE "public"."live_creator_ledger_reason" AS ENUM ('GIFT_EARNING', 'WITHDRAWAL_HOLD', 'WITHDRAWAL_RELEASE', 'WITHDRAWAL_PAID', 'ADMIN_ADJUSTMENT');

-- CreateEnum
CREATE TYPE "public"."live_withdrawal_status" AS ENUM ('PENDING', 'PROCESSING', 'PAID', 'REJECTED', 'FAILED');

-- AlterTable
ALTER TABLE "public"."provider_webhook_events" ADD COLUMN     "live_withdrawal_request_id" UUID;

-- CreateTable
CREATE TABLE "public"."live_creator_wallets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "available_minor" BIGINT NOT NULL DEFAULT 0,
    "pending_minor" BIGINT NOT NULL DEFAULT 0,
    "lifetime_earned_minor" BIGINT NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL DEFAULT 'RWF',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "live_creator_wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."live_creator_ledger_entries" (
    "id" BIGSERIAL NOT NULL,
    "user_id" UUID NOT NULL,
    "reason" "public"."live_creator_ledger_reason" NOT NULL,
    "delta_available_minor" BIGINT NOT NULL,
    "delta_pending_minor" BIGINT NOT NULL,
    "gift_ledger_entry_id" BIGINT,
    "withdrawal_request_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_creator_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."live_withdrawal_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "fee_minor" BIGINT NOT NULL DEFAULT 0,
    "net_amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'RWF',
    "phone_number" VARCHAR(20) NOT NULL,
    "status" "public"."live_withdrawal_status" NOT NULL DEFAULT 'PENDING',
    "paypack_ref" VARCHAR(64),
    "idempotency_key" VARCHAR(64) NOT NULL,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(6),
    "admin_note" TEXT,
    "failure_reason" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "live_withdrawal_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "live_creator_wallets_user_id_key" ON "public"."live_creator_wallets"("user_id");

-- CreateIndex
CREATE INDEX "live_creator_ledger_user_created_idx" ON "public"."live_creator_ledger_entries"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "live_withdrawal_requests_paypack_ref_key" ON "public"."live_withdrawal_requests"("paypack_ref");

-- CreateIndex
CREATE INDEX "live_withdrawal_requests_status_idx" ON "public"."live_withdrawal_requests"("status");

-- CreateIndex
CREATE UNIQUE INDEX "live_withdrawal_requests_user_idempotency_unique" ON "public"."live_withdrawal_requests"("user_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "provider_webhook_events_live_withdrawal_idx" ON "public"."provider_webhook_events"("live_withdrawal_request_id", "received_at");

-- AddForeignKey
ALTER TABLE "public"."provider_webhook_events" ADD CONSTRAINT "provider_webhook_events_live_withdrawal_request_id_fkey" FOREIGN KEY ("live_withdrawal_request_id") REFERENCES "public"."live_withdrawal_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."live_creator_wallets" ADD CONSTRAINT "live_creator_wallets_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."live_creator_ledger_entries" ADD CONSTRAINT "live_creator_ledger_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."live_creator_ledger_entries" ADD CONSTRAINT "live_creator_ledger_entries_withdrawal_request_id_fkey" FOREIGN KEY ("withdrawal_request_id") REFERENCES "public"."live_withdrawal_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."live_withdrawal_requests" ADD CONSTRAINT "live_withdrawal_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."live_withdrawal_requests" ADD CONSTRAINT "live_withdrawal_requests_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
