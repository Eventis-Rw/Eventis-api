-- Multi-Gate Door Check-In & Scoped Door Staff Management
-- Supports 1 to 100+ simultaneous entrances with tier-to-gate routing,
-- zero-friction scoped staff invites, re-entry tracking, and full audit logs.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'event_gate_status') THEN
    CREATE TYPE "event_gate_status" AS ENUM ('OPEN', 'PAUSED', 'CLOSED');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'gate_check_in_action') THEN
    CREATE TYPE "gate_check_in_action" AS ENUM (
      'CHECK_IN',
      'CHECK_OUT',
      'REJECTED_DUPLICATE',
      'REJECTED_WRONG_GATE',
      'REJECTED_PAUSED_GATE',
      'REJECTED_CANCELLED',
      'REJECTED_INVALID'
    );
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS "event_gates" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "code" VARCHAR(24) NOT NULL,
  "zone_label" VARCHAR(60),
  "allowed_tier_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "allow_reentry" BOOLEAN NOT NULL DEFAULT false,
  "status" "event_gate_status" NOT NULL DEFAULT 'OPEN',
  "position" SMALLINT NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "event_gates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_gates_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "event_gates_event_code_key" ON "event_gates"("event_id", "code");
CREATE INDEX IF NOT EXISTS "event_gates_event_pos_idx" ON "event_gates"("event_id", "position");

ALTER TABLE "ticket_passes"
  ADD COLUMN IF NOT EXISTS "last_gate_id" UUID,
  ADD COLUMN IF NOT EXISTS "is_inside" BOOLEAN NOT NULL DEFAULT false;

-- Backfill existing checked-in passes as currently inside
UPDATE "ticket_passes"
SET "is_inside" = true
WHERE "status" = 'CHECKED_IN' AND "is_inside" = false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ticket_passes_last_gate_id_fkey'
  ) THEN
    ALTER TABLE "ticket_passes"
      ADD CONSTRAINT "ticket_passes_last_gate_id_fkey"
      FOREIGN KEY ("last_gate_id") REFERENCES "event_gates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS "ticket_passes_last_gate_idx" ON "ticket_passes"("last_gate_id");

CREATE TABLE IF NOT EXISTS "event_gate_invites" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "gate_id" UUID,
  "allowed_gate_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "label" VARCHAR(100) NOT NULL,
  "invite_code" VARCHAR(20) NOT NULL,
  "max_devices" INTEGER NOT NULL DEFAULT 50,
  "claimed_count" INTEGER NOT NULL DEFAULT 0,
  "created_by" UUID NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "revoked_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "event_gate_invites_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_gate_invites_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "event_gate_invites_gate_id_fkey" FOREIGN KEY ("gate_id") REFERENCES "event_gates"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "event_gate_invites_invite_code_key" ON "event_gate_invites"("invite_code");
CREATE INDEX IF NOT EXISTS "event_gate_invites_event_revoked_idx" ON "event_gate_invites"("event_id", "revoked_at");

CREATE TABLE IF NOT EXISTS "event_gate_scanner_sessions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "invite_id" UUID NOT NULL,
  "gate_id" UUID,
  "staff_name" VARCHAR(80) NOT NULL,
  "device_label" VARCHAR(120),
  "user_id" UUID,
  "token_hash" CHAR(64) NOT NULL,
  "scans_count" INTEGER NOT NULL DEFAULT 0,
  "last_seen_at" TIMESTAMPTZ(6),
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "revoked_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "event_gate_scanner_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_gate_scanner_sessions_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "event_gate_scanner_sessions_invite_id_fkey" FOREIGN KEY ("invite_id") REFERENCES "event_gate_invites"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "event_gate_scanner_sessions_gate_id_fkey" FOREIGN KEY ("gate_id") REFERENCES "event_gates"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "event_gate_scanner_sessions_token_hash_key" ON "event_gate_scanner_sessions"("token_hash");
CREATE INDEX IF NOT EXISTS "event_gate_scanner_sessions_event_revoked_idx" ON "event_gate_scanner_sessions"("event_id", "revoked_at");
CREATE INDEX IF NOT EXISTS "event_gate_scanner_sessions_invite_idx" ON "event_gate_scanner_sessions"("invite_id");
CREATE INDEX IF NOT EXISTS "event_gate_scanner_sessions_gate_idx" ON "event_gate_scanner_sessions"("gate_id");

CREATE TABLE IF NOT EXISTS "ticket_check_in_logs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "pass_id" UUID,
  "gate_id" UUID,
  "scanner_session_id" UUID,
  "actor_user_id" UUID,
  "staff_name" VARCHAR(80),
  "action" "gate_check_in_action" NOT NULL,
  "ticket_code" VARCHAR(40),
  "client_scan_id" VARCHAR(80),
  "synced_from_offline" BOOLEAN NOT NULL DEFAULT false,
  "scanned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ticket_check_in_logs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ticket_check_in_logs_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ticket_check_in_logs_pass_id_fkey" FOREIGN KEY ("pass_id") REFERENCES "ticket_passes"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ticket_check_in_logs_gate_id_fkey" FOREIGN KEY ("gate_id") REFERENCES "event_gates"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ticket_check_in_logs_scanner_session_id_fkey" FOREIGN KEY ("scanner_session_id") REFERENCES "event_gate_scanner_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "ticket_check_in_logs_event_scanned_idx" ON "ticket_check_in_logs"("event_id", "scanned_at");
CREATE INDEX IF NOT EXISTS "ticket_check_in_logs_event_gate_action_idx" ON "ticket_check_in_logs"("event_id", "gate_id", "action");
CREATE INDEX IF NOT EXISTS "ticket_check_in_logs_pass_scanned_idx" ON "ticket_check_in_logs"("pass_id", "scanned_at");
