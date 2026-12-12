-- Eventis 2D/3D Ticketing & Venue Layout Integration
-- Adds EVENT_TICKET payment purpose, event ticketing configs, tiers,
-- 2D/3D venue layouts, reusable organizer venue templates, atomic ticket holds,
-- orders linked to PaymentIntent, and Ed25519-signed ticket passes.

ALTER TYPE "payment_purpose" ADD VALUE IF NOT EXISTS 'EVENT_TICKET';

CREATE TYPE "ticketing_mode" AS ENUM ('IN_APP', 'EXTERNAL');
CREATE TYPE "venue_book_mode" AS ENUM ('TABLE', 'SEAT');
CREATE TYPE "ticket_order_status" AS ENUM ('PENDING_PAYMENT', 'CONFIRMED', 'EXPIRED', 'CANCELLED', 'FAILED');
CREATE TYPE "ticket_pass_status" AS ENUM ('ISSUED', 'CHECKED_IN', 'CANCELLED');

CREATE TABLE "event_ticketing_configs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "mode" "ticketing_mode" NOT NULL DEFAULT 'IN_APP',
  "rsvp_enabled" BOOLEAN NOT NULL DEFAULT true,
  "currency" CHAR(3) NOT NULL DEFAULT 'RWF',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "event_ticketing_configs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_ticketing_configs_event_id_key" UNIQUE ("event_id"),
  CONSTRAINT "event_ticketing_configs_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "event_ticket_tiers" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "name" VARCHAR(80) NOT NULL,
  "description" VARCHAR(300),
  "price_minor" BIGINT NOT NULL,
  "currency" CHAR(3) NOT NULL DEFAULT 'RWF',
  "capacity" INTEGER,
  "sold_count" INTEGER NOT NULL DEFAULT 0,
  "per_order_max" SMALLINT NOT NULL DEFAULT 10,
  "position" SMALLINT NOT NULL DEFAULT 0,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "sales_end_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "event_ticket_tiers_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "event_ticket_tiers_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "event_ticket_tiers_price_non_neg" CHECK ("price_minor" >= 0),
  CONSTRAINT "event_ticket_tiers_sold_non_neg" CHECK ("sold_count" >= 0),
  CONSTRAINT "event_ticket_tiers_capacity_check" CHECK ("capacity" IS NULL OR ("capacity" > 0 AND "sold_count" <= "capacity")),
  CONSTRAINT "event_ticket_tiers_per_order_max_check" CHECK ("per_order_max" >= 1 AND "per_order_max" <= 50)
);

CREATE INDEX "event_ticket_tiers_event_pos_idx" ON "event_ticket_tiers"("event_id", "position");

CREATE TABLE "venue_layouts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "template_id" VARCHAR(40) NOT NULL DEFAULT 'blank',
  "aspect_ratio" DECIMAL(5, 2) NOT NULL DEFAULT 1.05,
  "version" INTEGER NOT NULL DEFAULT 1,
  "layout_meta" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "venue_layouts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "venue_layouts_event_id_key" UNIQUE ("event_id"),
  CONSTRAINT "venue_layouts_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "venue_layouts_aspect_ratio_check" CHECK ("aspect_ratio" >= 0.40 AND "aspect_ratio" <= 3.00)
);

CREATE TABLE "venue_layout_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "layout_id" UUID NOT NULL,
  "client_key" VARCHAR(80),
  "kind" VARCHAR(32) NOT NULL,
  "label" VARCHAR(80) NOT NULL,
  "x" DECIMAL(6, 2) NOT NULL,
  "y" DECIMAL(6, 2) NOT NULL,
  "width" DECIMAL(6, 2) NOT NULL,
  "height" DECIMAL(6, 2) NOT NULL,
  "rotation" DECIMAL(6, 2) NOT NULL DEFAULT 0,
  "elevation" SMALLINT NOT NULL DEFAULT 0,
  "bookable" BOOLEAN NOT NULL DEFAULT false,
  "book_mode" "venue_book_mode" NOT NULL DEFAULT 'TABLE',
  "seats" INTEGER NOT NULL DEFAULT 0,
  "sold_seats" INTEGER NOT NULL DEFAULT 0,
  "price_minor" BIGINT NOT NULL DEFAULT 0,
  "currency" CHAR(3) NOT NULL DEFAULT 'RWF',
  "tier_id" UUID,
  "perk" VARCHAR(200),
  "meta" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "venue_layout_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "venue_layout_items_layout_id_fkey" FOREIGN KEY ("layout_id") REFERENCES "venue_layouts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "venue_layout_items_tier_id_fkey" FOREIGN KEY ("tier_id") REFERENCES "event_ticket_tiers"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "venue_layout_items_coords_check" CHECK ("x" >= 0 AND "x" <= 100 AND "y" >= 0 AND "y" <= 100 AND "width" > 0 AND "width" <= 100 AND "height" > 0 AND "height" <= 100),
  CONSTRAINT "venue_layout_items_elevation_check" CHECK ("elevation" >= 0 AND "elevation" <= 2),
  CONSTRAINT "venue_layout_items_price_non_neg" CHECK ("price_minor" >= 0),
  CONSTRAINT "venue_layout_items_seats_check" CHECK ("seats" >= 0 AND "sold_seats" >= 0 AND "sold_seats" <= "seats")
);

CREATE INDEX "venue_layout_items_layout_idx" ON "venue_layout_items"("layout_id");
CREATE INDEX "venue_layout_items_bookable_idx" ON "venue_layout_items"("layout_id", "bookable");

CREATE TABLE "saved_venue_templates" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "owner_id" UUID NOT NULL,
  "organisation_id" UUID,
  "name" VARCHAR(120) NOT NULL,
  "template_id" VARCHAR(40) NOT NULL DEFAULT 'blank',
  "aspect_ratio" DECIMAL(5, 2) NOT NULL DEFAULT 1.05,
  "items" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "layout_meta" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "saved_venue_templates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "saved_venue_templates_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "saved_venue_templates_org_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "saved_venue_templates_owner_idx" ON "saved_venue_templates"("owner_id", "updated_at");
CREATE INDEX "saved_venue_templates_org_idx" ON "saved_venue_templates"("organisation_id", "updated_at");

CREATE TABLE "ticket_orders" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "order_code" VARCHAR(40) NOT NULL,
  "event_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "tier_id" UUID,
  "tier_name" VARCHAR(80) NOT NULL,
  "venue_item_id" UUID,
  "table_label" VARCHAR(80),
  "quantity" INTEGER NOT NULL,
  "unit_price_minor" BIGINT NOT NULL,
  "total_price_minor" BIGINT NOT NULL,
  "currency" CHAR(3) NOT NULL DEFAULT 'RWF',
  "payment_method" VARCHAR(24) NOT NULL,
  "payment_intent_id" UUID,
  "delivery_email" VARCHAR(255),
  "attendee_phone" VARCHAR(30),
  "guest_names" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "status" "ticket_order_status" NOT NULL DEFAULT 'PENDING_PAYMENT',
  "expires_at" TIMESTAMPTZ(6),
  "paid_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ticket_orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ticket_orders_order_code_key" UNIQUE ("order_code"),
  CONSTRAINT "ticket_orders_payment_intent_id_key" UNIQUE ("payment_intent_id"),
  CONSTRAINT "ticket_orders_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ticket_orders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ticket_orders_tier_id_fkey" FOREIGN KEY ("tier_id") REFERENCES "event_ticket_tiers"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ticket_orders_venue_item_id_fkey" FOREIGN KEY ("venue_item_id") REFERENCES "venue_layout_items"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ticket_orders_payment_intent_id_fkey" FOREIGN KEY ("payment_intent_id") REFERENCES "payment_intents"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ticket_orders_qty_check" CHECK ("quantity" >= 1),
  CONSTRAINT "ticket_orders_prices_non_neg" CHECK ("unit_price_minor" >= 0 AND "total_price_minor" >= 0)
);

CREATE INDEX "ticket_orders_event_status_idx" ON "ticket_orders"("event_id", "status", "created_at");
CREATE INDEX "ticket_orders_user_created_idx" ON "ticket_orders"("user_id", "created_at");
CREATE INDEX "ticket_orders_expiry_idx" ON "ticket_orders"("status", "expires_at");

CREATE TABLE "ticket_holds" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "event_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "tier_id" UUID,
  "venue_item_id" UUID,
  "quantity" INTEGER NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "order_id" UUID,
  "released_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ticket_holds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ticket_holds_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ticket_holds_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ticket_holds_tier_id_fkey" FOREIGN KEY ("tier_id") REFERENCES "event_ticket_tiers"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ticket_holds_venue_item_id_fkey" FOREIGN KEY ("venue_item_id") REFERENCES "venue_layout_items"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ticket_holds_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "ticket_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ticket_holds_qty_check" CHECK ("quantity" >= 1)
);

CREATE INDEX "ticket_holds_event_active_idx" ON "ticket_holds"("event_id", "released_at", "expires_at");
CREATE INDEX "ticket_holds_venue_item_active_idx" ON "ticket_holds"("venue_item_id", "released_at", "expires_at");
CREATE INDEX "ticket_holds_tier_active_idx" ON "ticket_holds"("tier_id", "released_at", "expires_at");
CREATE INDEX "ticket_holds_user_idx" ON "ticket_holds"("user_id", "created_at");

CREATE TABLE "ticket_passes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "order_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "tier_id" UUID,
  "tier_name" VARCHAR(80) NOT NULL,
  "venue_item_id" UUID,
  "table_label" VARCHAR(80),
  "ticket_code" VARCHAR(40) NOT NULL,
  "qr_payload" TEXT NOT NULL,
  "key_version" SMALLINT NOT NULL DEFAULT 1,
  "attendee_name" VARCHAR(120) NOT NULL,
  "attendee_email" VARCHAR(255),
  "unit_price_minor" BIGINT NOT NULL,
  "currency" CHAR(3) NOT NULL DEFAULT 'RWF',
  "status" "ticket_pass_status" NOT NULL DEFAULT 'ISSUED',
  "checked_in_at" TIMESTAMPTZ(6),
  "checked_in_by" UUID,
  "client_scan_id" VARCHAR(80),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ticket_passes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ticket_passes_ticket_code_key" UNIQUE ("ticket_code"),
  CONSTRAINT "ticket_passes_client_scan_id_key" UNIQUE ("client_scan_id"),
  CONSTRAINT "ticket_passes_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "ticket_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ticket_passes_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ticket_passes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ticket_passes_tier_id_fkey" FOREIGN KEY ("tier_id") REFERENCES "event_ticket_tiers"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ticket_passes_venue_item_id_fkey" FOREIGN KEY ("venue_item_id") REFERENCES "venue_layout_items"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "ticket_passes_unit_price_non_neg" CHECK ("unit_price_minor" >= 0)
);

CREATE INDEX "ticket_passes_event_status_idx" ON "ticket_passes"("event_id", "status", "created_at");
CREATE INDEX "ticket_passes_user_created_idx" ON "ticket_passes"("user_id", "created_at");
CREATE INDEX "ticket_passes_order_idx" ON "ticket_passes"("order_id");
