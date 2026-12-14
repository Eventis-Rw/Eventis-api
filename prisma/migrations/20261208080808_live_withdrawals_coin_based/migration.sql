/*
  Warnings:

  - Added the required column `coins` to the `live_withdrawal_requests` table without a default value. This is not possible if the table is not empty.

*/
-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "public"."live_coin_ledger_reason" ADD VALUE 'WITHDRAWAL_HOLD';
ALTER TYPE "public"."live_coin_ledger_reason" ADD VALUE 'WITHDRAWAL_RELEASE';
ALTER TYPE "public"."live_coin_ledger_reason" ADD VALUE 'WITHDRAWAL_PAID';

-- AlterTable
ALTER TABLE "public"."live_coin_wallets" ADD COLUMN     "pending_coins" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "public"."live_withdrawal_requests" ADD COLUMN     "coins" BIGINT NOT NULL;

-- CreateTable
CREATE TABLE "public"."live_withdrawal_settings" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "min_withdrawal_minor" BIGINT NOT NULL DEFAULT 5000,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_by_id" UUID,

    CONSTRAINT "live_withdrawal_settings_pkey" PRIMARY KEY ("id")
);
