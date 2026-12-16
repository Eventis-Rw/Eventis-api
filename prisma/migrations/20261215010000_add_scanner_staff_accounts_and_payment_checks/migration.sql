-- Email-Based Ticket Scanning Staff Accounts (TICKET_SCANNER role),
-- Event-Level RBAC Assignments, Revocable Scanner Sessions, and
-- Authoritative Payment/Refund Verification Audit Columns.

ALTER TYPE "ticket_order_status" ADD VALUE IF NOT EXISTS 'REFUNDED';

ALTER TYPE "gate_check_in_action" ADD VALUE IF NOT EXISTS 'REJECTED_REFUNDED';
ALTER TYPE "gate_check_in_action" ADD VALUE IF NOT EXISTS 'REJECTED_PENDING_PAYMENT';
ALTER TYPE "gate_check_in_action" ADD VALUE IF NOT EXISTS 'REJECTED_FAILED_PAYMENT';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'scanner_staff_status') THEN
    CREATE TYPE "scanner_staff_status" AS ENUM ('INVITED', 'ACTIVE', 'INACTIVE');
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS "event_scanner_staff" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organiser_id" UUID NOT NULL,
  "user_id" UUID,
  "email" VARCHAR(255) NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "role" VARCHAR(32) NOT NULL DEFAULT 'TICKET_SCANNER',
  "password_hash" VARCHAR(255),
  "status" "scanner_staff_status" NOT NULL DEFAULT 'INVITED',
  "invite_token_hash" CHAR(64),
  "invite_expires_at" TIMESTAMPTZ(6),
  "last_login_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "event_scanner_staff_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "event_scanner_staff_invite_token_hash_key"
  ON "event_scanner_staff"("invite_token_hash");
CREATE UNIQUE INDEX IF NOT EXISTS "event_scanner_staff_organiser_email_key"
  ON "event_scanner_staff"("organiser_id", "email");
CREATE INDEX IF NOT EXISTS "event_scanner_staff_email_idx"
  ON "event_scanner_staff"("email");
CREATE INDEX IF NOT EXISTS "event_scanner_staff_user_idx"
  ON "event_scanner_staff"("user_id");

CREATE TABLE IF NOT EXISTS "event_scanner_assignments" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "staff_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "gate_id" UUID,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "event_scanner_assignments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_scanner_assignments_staff_id_fkey"
    FOREIGN KEY ("staff_id") REFERENCES "event_scanner_staff"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "event_scanner_assignments_event_id_fkey"
    FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "event_scanner_assignments_gate_id_fkey"
    FOREIGN KEY ("gate_id") REFERENCES "event_gates"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "event_scanner_assignments_staff_event_key"
  ON "event_scanner_assignments"("staff_id", "event_id");
CREATE INDEX IF NOT EXISTS "event_scanner_assignments_event_active_idx"
  ON "event_scanner_assignments"("event_id", "is_active");

CREATE TABLE IF NOT EXISTS "event_scanner_auth_sessions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "staff_id" UUID NOT NULL,
  "token_hash" CHAR(64) NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "revoked_at" TIMESTAMPTZ(6),
  "last_seen_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "event_scanner_auth_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_scanner_auth_sessions_staff_id_fkey"
    FOREIGN KEY ("staff_id") REFERENCES "event_scanner_staff"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "event_scanner_auth_sessions_token_hash_key"
  ON "event_scanner_auth_sessions"("token_hash");
CREATE INDEX IF NOT EXISTS "event_scanner_auth_sessions_staff_revoked_idx"
  ON "event_scanner_auth_sessions"("staff_id", "revoked_at");

ALTER TABLE "ticket_check_in_logs"
  ADD COLUMN IF NOT EXISTS "scanner_staff_id" UUID,
  ADD COLUMN IF NOT EXISTS "staff_email" VARCHAR(255);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ticket_check_in_logs_scanner_staff_id_fkey'
  ) THEN
    ALTER TABLE "ticket_check_in_logs"
      ADD CONSTRAINT "ticket_check_in_logs_scanner_staff_id_fkey"
      FOREIGN KEY ("scanner_staff_id") REFERENCES "event_scanner_staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS "ticket_check_in_logs_event_staff_action_idx"
  ON "ticket_check_in_logs"("event_id", "scanner_staff_id", "action");
