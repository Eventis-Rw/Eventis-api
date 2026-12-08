-- CreateEnum
CREATE TYPE "public"."live_coin_purchase_status" AS ENUM ('CREATED', 'PENDING', 'UNKNOWN', 'SUCCEEDED', 'FAILED', 'EXPIRED', 'CANCELLED');

-- AlterTable
ALTER TABLE "public"."provider_webhook_events" ADD COLUMN     "live_coin_purchase_intent_id" UUID;

-- CreateTable
CREATE TABLE "public"."live_coin_purchase_intents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "package_id" UUID NOT NULL,
    "coins" INTEGER NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'RWF',
    "phone_number" VARCHAR(20) NOT NULL,
    "status" "public"."live_coin_purchase_status" NOT NULL DEFAULT 'CREATED',
    "paypack_ref" VARCHAR(64),
    "idempotency_key" VARCHAR(64) NOT NULL,
    "failure_reason" VARCHAR(500),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "paid_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "live_coin_purchase_intents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "live_coin_purchase_intents_paypack_ref_key" ON "public"."live_coin_purchase_intents"("paypack_ref");

-- CreateIndex
CREATE INDEX "live_coin_purchase_intents_status_idx" ON "public"."live_coin_purchase_intents"("status");

-- CreateIndex
CREATE UNIQUE INDEX "live_coin_purchase_intents_user_idempotency_unique" ON "public"."live_coin_purchase_intents"("user_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "provider_webhook_events_live_coin_purchase_idx" ON "public"."provider_webhook_events"("live_coin_purchase_intent_id", "received_at");

-- AddForeignKey
ALTER TABLE "public"."provider_webhook_events" ADD CONSTRAINT "provider_webhook_events_live_coin_purchase_intent_id_fkey" FOREIGN KEY ("live_coin_purchase_intent_id") REFERENCES "public"."live_coin_purchase_intents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."live_coin_purchase_intents" ADD CONSTRAINT "live_coin_purchase_intents_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."live_coin_purchase_intents" ADD CONSTRAINT "live_coin_purchase_intents_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "public"."live_coin_packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
