-- Evie, the support assistant. Text is redacted before it is written, and rows are
-- deleted after 30 days by the worker.
CREATE TYPE "assistant_platform" AS ENUM ('EVENTIS', 'FINDLOVE');
CREATE TYPE "assistant_outcome" AS ENUM ('ANSWERED', 'UNANSWERED', 'NEEDS_SUPPORT', 'UNAVAILABLE');

CREATE TABLE "assistant_conversations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "platform" "assistant_platform" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_conversations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "assistant_conversations_user_id_fkey" FOREIGN KEY ("user_id")
        REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "assistant_exchanges" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "conversation_id" UUID NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL,
    "outcome" "assistant_outcome" NOT NULL,
    "model" VARCHAR(120),
    "latency_ms" INTEGER NOT NULL,
    "prompt_tokens" INTEGER NOT NULL DEFAULT 0,
    "completion_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_micros" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_exchanges_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "assistant_exchanges_conversation_id_fkey" FOREIGN KEY ("conversation_id")
        REFERENCES "assistant_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "assistant_conversations_user_idx" ON "assistant_conversations"("user_id");
CREATE INDEX "assistant_conversations_created_idx" ON "assistant_conversations"("created_at");
CREATE INDEX "assistant_exchanges_conversation_idx" ON "assistant_exchanges"("conversation_id", "created_at");
CREATE INDEX "assistant_exchanges_created_idx" ON "assistant_exchanges"("created_at");
