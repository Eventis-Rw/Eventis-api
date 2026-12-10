-- CreateEnum
CREATE TYPE "public"."payment_platform" AS ENUM ('FINDLOVE', 'ORGANISER');

-- CreateEnum
CREATE TYPE "public"."payment_mode_setting" AS ENUM ('MANUAL', 'AUTOMATIC');

-- CreateTable
CREATE TABLE "public"."payment_mode_configs" (
    "platform" "public"."payment_platform" NOT NULL,
    "mode" "public"."payment_mode_setting" NOT NULL DEFAULT 'MANUAL',
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_by_id" UUID,

    CONSTRAINT "payment_mode_configs_pkey" PRIMARY KEY ("platform")
);
