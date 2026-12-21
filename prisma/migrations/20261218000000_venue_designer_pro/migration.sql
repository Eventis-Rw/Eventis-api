-- Phase 1: 2D & 3D Venue Designer, Individual Seats, Variable Occupancy,
-- Ticket Categories, Seating Modes, Reusable Templates CRUD, and Audit History.

-- 1. Extend venue_book_mode enum with VARIABLE
DO $$ BEGIN
  ALTER TYPE "venue_book_mode" ADD VALUE IF NOT EXISTS 'VARIABLE';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 2. New enums
DO $$ BEGIN
  CREATE TYPE "event_seating_mode" AS ENUM ('STANDARD', 'RESERVED', 'MIXED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "ticket_tier_category" AS ENUM (
    'EARLY_BIRD',
    'REGULAR',
    'VIP',
    'VVIP',
    'STUDENT',
    'CORPORATE',
    'GROUP',
    'CUSTOM'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "venue_seat_status" AS ENUM ('AVAILABLE', 'BLOCKED', 'SOLD');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 3. Extend event_ticketing_configs
ALTER TABLE "event_ticketing_configs"
  ADD COLUMN IF NOT EXISTS "seating_mode" "event_seating_mode" NOT NULL DEFAULT 'STANDARD';

-- 4. Extend event_ticket_tiers
ALTER TABLE "event_ticket_tiers"
  ADD COLUMN IF NOT EXISTS "category" "ticket_tier_category" NOT NULL DEFAULT 'REGULAR',
  ADD COLUMN IF NOT EXISTS "sales_start_at" TIMESTAMPTZ(6);

-- 5. Extend venue_layout_items
ALTER TABLE "venue_layout_items"
  ALTER COLUMN "kind" TYPE VARCHAR(40),
  ADD COLUMN IF NOT EXISTS "object_code" VARCHAR(40),
  ADD COLUMN IF NOT EXISTS "section_name" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "shape" VARCHAR(24) NOT NULL DEFAULT 'round',
  ADD COLUMN IF NOT EXISTS "min_seats" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "description" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "is_blocked" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "is_locked" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "layer_index" SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "group_id" VARCHAR(80);

CREATE INDEX IF NOT EXISTS "venue_layout_items_section_idx"
  ON "venue_layout_items" ("layout_id", "section_name");

-- 6. Create venue_seats (individual numbered seats for tables, rows, and arenas)
CREATE TABLE IF NOT EXISTS "venue_seats" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "layout_id" UUID NOT NULL,
  "venue_item_id" UUID NOT NULL,
  "seat_code" VARCHAR(48) NOT NULL,
  "seat_number" INTEGER NOT NULL,
  "label" VARCHAR(60) NOT NULL,
  "row_label" VARCHAR(40),
  "section_name" VARCHAR(80),
  "x" DECIMAL(6, 2) NOT NULL DEFAULT 0,
  "y" DECIMAL(6, 2) NOT NULL DEFAULT 0,
  "tier_id" UUID,
  "price_minor" BIGINT,
  "status" "venue_seat_status" NOT NULL DEFAULT 'AVAILABLE',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "venue_seats_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "venue_seats_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "venue_seats_layout_id_fkey" FOREIGN KEY ("layout_id") REFERENCES "venue_layouts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "venue_seats_venue_item_id_fkey" FOREIGN KEY ("venue_item_id") REFERENCES "venue_layout_items"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "venue_seats_tier_id_fkey" FOREIGN KEY ("tier_id") REFERENCES "event_ticket_tiers"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "venue_seats_item_number_key"
  ON "venue_seats" ("venue_item_id", "seat_number");
CREATE UNIQUE INDEX IF NOT EXISTS "venue_seats_event_code_key"
  ON "venue_seats" ("event_id", "seat_code");
CREATE INDEX IF NOT EXISTS "venue_seats_event_status_idx"
  ON "venue_seats" ("event_id", "status");
CREATE INDEX IF NOT EXISTS "venue_seats_item_status_idx"
  ON "venue_seats" ("venue_item_id", "status");

-- 7. Extend saved_venue_templates
ALTER TABLE "saved_venue_templates"
  ADD COLUMN IF NOT EXISTS "category" VARCHAR(40) NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS "description" VARCHAR(400),
  ADD COLUMN IF NOT EXISTS "total_capacity" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "saved_venue_templates_category_idx"
  ON "saved_venue_templates" ("owner_id", "category");

-- 8. Extend ticket_holds, ticket_orders, and ticket_passes
ALTER TABLE "ticket_holds"
  ADD COLUMN IF NOT EXISTS "seat_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "ticket_orders"
  ADD COLUMN IF NOT EXISTS "section_name" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "seat_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "seat_labels" JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN IF NOT EXISTS "refunded_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "refund_reason" VARCHAR(300);

ALTER TABLE "ticket_passes"
  ADD COLUMN IF NOT EXISTS "section_name" VARCHAR(80),
  ADD COLUMN IF NOT EXISTS "table_number" VARCHAR(40),
  ADD COLUMN IF NOT EXISTS "seat_id" UUID,
  ADD COLUMN IF NOT EXISTS "seat_label" VARCHAR(60);

DO $$ BEGIN
  ALTER TABLE "ticket_passes"
    ADD CONSTRAINT "ticket_passes_seat_id_fkey"
    FOREIGN KEY ("seat_id") REFERENCES "venue_seats"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "ticket_passes_seat_idx"
  ON "ticket_passes" ("seat_id");

-- 9. Create venue_booking_audit_logs
CREATE TABLE IF NOT EXISTS "venue_booking_audit_logs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "order_id" UUID,
  "pass_id" UUID,
  "venue_item_id" UUID,
  "seat_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "actor_user_id" UUID,
  "action" VARCHAR(48) NOT NULL,
  "details" JSONB NOT NULL DEFAULT '{}'::JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "venue_booking_audit_logs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "venue_booking_audit_logs_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "venue_booking_audit_logs_event_created_idx"
  ON "venue_booking_audit_logs" ("event_id", "created_at");
CREATE INDEX IF NOT EXISTS "venue_booking_audit_logs_order_idx"
  ON "venue_booking_audit_logs" ("order_id");
