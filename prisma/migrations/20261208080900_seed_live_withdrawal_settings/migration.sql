INSERT INTO "public"."live_withdrawal_settings" ("id", "updated_at") VALUES ('global', now())
ON CONFLICT ("id") DO NOTHING;
