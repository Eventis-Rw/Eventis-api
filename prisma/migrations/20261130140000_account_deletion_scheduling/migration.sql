-- Account deletion now has a 30-day recovery window instead of purging
-- immediately: a new user_status value marks the grace period, and two new
-- timestamps record when it was requested and when the worker should purge it.
ALTER TYPE "public"."user_status" ADD VALUE 'PENDING_DELETION';

-- AlterTable
ALTER TABLE "users"
  ADD COLUMN "deletion_requested_at" TIMESTAMPTZ(6),
  ADD COLUMN "scheduled_purge_at" TIMESTAMPTZ(6);

CREATE INDEX IF NOT EXISTS "users_pending_deletion_idx"
  ON "users" ("status", "scheduled_purge_at");
