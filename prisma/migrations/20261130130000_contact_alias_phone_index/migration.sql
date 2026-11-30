-- Supports the new "notify contacts when a saved phone number joins Eventis"
-- reverse lookup (all owners who have a given phone saved), which previously
-- had no index to query contact_aliases by phone across owners.
CREATE INDEX IF NOT EXISTS "contact_aliases_phone_idx"
  ON "contact_aliases" ("phone");
