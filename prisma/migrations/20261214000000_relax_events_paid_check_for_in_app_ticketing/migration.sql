-- Allow paid events to use Eventis in-app ticketing (`price_minor > 0`, `booking_url` NULL)
-- OR external ticketing (`booking_url` NOT NULL with optional positive `price_minor`).
ALTER TABLE "public"."events"
  DROP CONSTRAINT IF EXISTS "events_paid_check";

ALTER TABLE "public"."events"
  ADD CONSTRAINT "events_paid_check"
  CHECK (
    NOT "is_paid"
    OR ("price_minor" IS NOT NULL AND "price_minor" > 0)
    OR ("booking_url" IS NOT NULL AND ("price_minor" IS NULL OR "price_minor" > 0))
  );
