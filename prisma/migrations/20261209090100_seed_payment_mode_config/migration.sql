INSERT INTO "public"."payment_mode_configs" ("platform", "mode", "updated_at") VALUES
  ('FINDLOVE', 'MANUAL', now()),
  ('ORGANISER', 'MANUAL', now())
ON CONFLICT ("platform") DO NOTHING;
