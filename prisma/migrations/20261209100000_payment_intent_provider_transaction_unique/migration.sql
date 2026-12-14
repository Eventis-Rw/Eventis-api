-- Fail loudly instead of silently if any (provider, provider_transaction_id)
-- pair is already duplicated in existing data, since the unique constraint
-- below cannot be added over a violation.
DO $$
DECLARE
  dup_count integer;
BEGIN
  SELECT count(*) INTO dup_count FROM (
    SELECT provider, provider_transaction_id
    FROM "public"."payment_intents"
    WHERE provider_transaction_id IS NOT NULL
    GROUP BY provider, provider_transaction_id
    HAVING count(*) > 1
  ) dupes;
  IF dup_count > 0 THEN
    RAISE EXCEPTION 'payment_intents has % duplicate (provider, provider_transaction_id) pair(s); resolve before applying this migration', dup_count;
  END IF;
END $$;

-- DropIndex
DROP INDEX "public"."payment_intents_provider_transaction_idx";

-- CreateIndex
CREATE UNIQUE INDEX "payment_intents_provider_transaction_unique" ON "public"."payment_intents"("provider", "provider_transaction_id");
