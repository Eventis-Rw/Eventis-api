-- Public website Contact Us inbox messages managed by Eventis Admin staff.
CREATE TABLE IF NOT EXISTS "contact_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(120) NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "message" TEXT NOT NULL,
    "status" "support_status" NOT NULL DEFAULT 'OPEN',
    "admin_note" TEXT,
    "ip_address" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contact_messages_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "contact_messages_status_idx"
    ON "contact_messages"("status", "created_at");

CREATE INDEX IF NOT EXISTS "contact_messages_created_idx"
    ON "contact_messages"("created_at");
