-- AlterEnum
ALTER TYPE "public"."message_type" ADD VALUE 'LIST';

-- CreateEnum
CREATE TYPE "public"."chat_list_entry_status" AS ENUM ('PAID', 'PENDING');

-- CreateTable
CREATE TABLE "public"."chat_lists" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "message_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "title" VARCHAR(100) NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'RWF',
    "target_amount" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "chat_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."chat_list_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "list_id" UUID NOT NULL,
    "user_id" UUID,
    "display_name" VARCHAR(60) NOT NULL,
    "amount" INTEGER,
    "status" "public"."chat_list_entry_status" NOT NULL DEFAULT 'PENDING',
    "note" VARCHAR(60),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "chat_list_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "chat_lists_message_id_key" ON "public"."chat_lists"("message_id");

-- CreateIndex
CREATE INDEX "chat_lists_conversation_idx" ON "public"."chat_lists"("conversation_id");

-- CreateIndex
CREATE INDEX "chat_list_entries_list_idx" ON "public"."chat_list_entries"("list_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "chat_list_entries_list_user_key" ON "public"."chat_list_entries"("list_id", "user_id");

-- AddForeignKey
ALTER TABLE "public"."chat_lists" ADD CONSTRAINT "chat_lists_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."chat_lists" ADD CONSTRAINT "chat_lists_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."chat_lists" ADD CONSTRAINT "chat_lists_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."chat_list_entries" ADD CONSTRAINT "chat_list_entries_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "public"."chat_lists"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."chat_list_entries" ADD CONSTRAINT "chat_list_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
