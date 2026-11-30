-- Speed up the "search users" endpoint's ILIKE/contains matching on name
-- fields (UserRepository.searchDiscoverableByUsername). username/email/phone
-- already have implicit unique B-tree indexes, which don't help substring
-- search; display_name/first_name/last_name had no index at all.
CREATE INDEX IF NOT EXISTS "users_username_trgm_idx"
  ON "users" USING gin ("username" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "users_display_name_trgm_idx"
  ON "users" USING gin ("display_name" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "users_first_name_trgm_idx"
  ON "users" USING gin ("first_name" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "users_last_name_trgm_idx"
  ON "users" USING gin ("last_name" gin_trgm_ops);
