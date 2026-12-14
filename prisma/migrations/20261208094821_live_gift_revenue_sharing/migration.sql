-- CreateEnum
CREATE TYPE "public"."live_gift_revenue_role" AS ENUM ('HOST', 'COHOST');

-- CreateTable
CREATE TABLE "public"."live_gift_distributions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "live_room_id" VARCHAR(80) NOT NULL,
    "gift_id" UUID NOT NULL,
    "sender_id" UUID NOT NULL,
    "host_id" UUID NOT NULL,
    "coin_cost" INTEGER NOT NULL,
    "payout_rate_minor" INTEGER NOT NULL,
    "total_amount_minor" BIGINT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'RWF',
    "participant_count" INTEGER NOT NULL,
    "platform_share_minor" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_gift_distributions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."live_gift_revenue_shares" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "distribution_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "public"."live_gift_revenue_role" NOT NULL,
    "amount_minor" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "live_gift_revenue_shares_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "live_gift_distributions_room_created_idx" ON "public"."live_gift_distributions"("live_room_id", "created_at");

-- CreateIndex
CREATE INDEX "live_gift_distributions_host_created_idx" ON "public"."live_gift_distributions"("host_id", "created_at");

-- CreateIndex
CREATE INDEX "live_gift_revenue_shares_user_created_idx" ON "public"."live_gift_revenue_shares"("user_id", "created_at");

-- AddForeignKey
ALTER TABLE "public"."live_gift_revenue_shares" ADD CONSTRAINT "live_gift_revenue_shares_distribution_id_fkey" FOREIGN KEY ("distribution_id") REFERENCES "public"."live_gift_distributions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."live_gift_revenue_shares" ADD CONSTRAINT "live_gift_revenue_shares_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
