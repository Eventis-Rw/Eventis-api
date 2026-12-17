ALTER TABLE "events" ADD COLUMN "radius_meters" INTEGER;

CREATE TABLE "user_locations" (
  "user_id" UUID NOT NULL,
  "latitude" DECIMAL(9,6) NOT NULL,
  "longitude" DECIMAL(9,6) NOT NULL,
  "accuracy" DECIMAL(8,2),
  "recorded_at" TIMESTAMPTZ(6) NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "user_locations_pkey" PRIMARY KEY ("user_id")
);
CREATE INDEX "user_locations_recorded_idx" ON "user_locations"("recorded_at");
ALTER TABLE "user_locations" ADD CONSTRAINT "user_locations_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "user_location_notifications" (
  "user_id" UUID NOT NULL,
  "event_id" UUID NOT NULL,
  "notified_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "user_location_notifications_pkey" PRIMARY KEY ("user_id", "event_id")
);
CREATE INDEX "user_location_notifications_event_idx"
  ON "user_location_notifications"("event_id");
ALTER TABLE "user_location_notifications" ADD CONSTRAINT "user_location_notifications_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_location_notifications" ADD CONSTRAINT "user_location_notifications_event_id_fkey"
  FOREIGN KEY ("event_id") REFERENCES "events"("event_id") ON DELETE CASCADE ON UPDATE CASCADE;
