-- DropForeignKey
ALTER TABLE "public"."live_creator_ledger_entries" DROP CONSTRAINT "live_creator_ledger_entries_withdrawal_request_id_fkey";

-- AlterTable
ALTER TABLE "public"."live_coin_ledger_entries" ADD COLUMN     "withdrawal_request_id" UUID;

-- AddForeignKey
ALTER TABLE "public"."live_coin_ledger_entries" ADD CONSTRAINT "live_coin_ledger_entries_withdrawal_request_id_fkey" FOREIGN KEY ("withdrawal_request_id") REFERENCES "public"."live_withdrawal_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;
