-- Add optional MoMo / merchant pay code and allow phone_number to be nullable
-- so an admin can configure a MoMo code, a phone number, or both per manual payment method.
ALTER TABLE "manual_payment_methods"
  ADD COLUMN IF NOT EXISTS "momo_code" VARCHAR(40),
  ALTER COLUMN "phone_number" DROP NOT NULL;
