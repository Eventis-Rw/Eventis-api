import { Injectable, Logger } from "@nestjs/common";

import { Clock } from "../../../common/clock.js";
import { AppError } from "../../../common/errors/app-error.js";
import {
  AssistantModel,
  AssistantModelError,
  type ModelReply,
} from "../domain/assistant-model.js";
import {
  buildSystemPrompt,
  GUEST_MAX_PER_WINDOW,
  HISTORY_LIMIT,
  RATE_WINDOW_MS,
  redactSensitive,
  REFUSED_REPLY,
  RETENTION_MS,
  toActions,
  UNAVAILABLE_REPLY,
  USER_MAX_PER_WINDOW,
  WELCOME_MESSAGE,
  type AssistantAction,
  type AssistantOutcome,
  type AssistantPlatform,
} from "../domain/assistant.js";
import { KNOWLEDGE, otherPlatformName } from "../domain/knowledge/index.js";
import { AssistantRepository } from "../infrastructure/assistant.repository.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TRACKED_CALLERS = 5000;

const OUTCOMES: Record<ModelReply["status"], AssistantOutcome> = {
  answered: "ANSWERED",
  unanswered: "UNANSWERED",
  needs_support: "NEEDS_SUPPORT",
};

export abstract class AssistantLimits {
  abstract readonly dailyMessages: number;
}

export interface AssistantReply {
  conversationId: string;
  messageId: string;
  reply: string;
  outcome: AssistantOutcome;
  actions: AssistantAction[];
}

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly repository: AssistantRepository,
    private readonly model: AssistantModel,
    private readonly limits: AssistantLimits,
    private readonly clock: Clock,
  ) {}

  config(platform: AssistantPlatform) {
    return {
      platform,
      available: this.model.configured,
      welcome: WELCOME_MESSAGE,
      suggestions: [...KNOWLEDGE[platform].suggestions],
    };
  }

  async ask(input: {
    platform: AssistantPlatform;
    message: string;
    conversationId?: string | undefined;
    userId: string | null;
    ip: string;
  }): Promise<AssistantReply> {
    const startedAt = this.clock.now();
    this.limitCaller(input.userId, input.ip, startedAt.getTime());

    const question = redactSensitive(input.message.trim());
    const conversationId = await this.openConversation(input, startedAt);
    const knowledge = KNOWLEDGE[input.platform];

    let result: ModelReply | null = null;
    let outcome: AssistantOutcome = "UNAVAILABLE";
    let reply = UNAVAILABLE_REPLY;
    if (await this.withinDailyLimit(startedAt)) {
      try {
        result = await this.model.reply({
          cacheKey: `evie-${input.platform.toLowerCase()}`,
          system: buildSystemPrompt(
            knowledge,
            otherPlatformName(input.platform),
          ),
          history: await this.repository.recentExchanges(
            conversationId,
            HISTORY_LIMIT,
          ),
          question,
          linkKeys: Object.keys(knowledge.links),
        });
        outcome = OUTCOMES[result.status];
        reply = result.answer;
      } catch (error) {
        if (!(error instanceof AssistantModelError)) throw error;
        if (error.failure === "refused") {
          outcome = "UNANSWERED";
          reply = REFUSED_REPLY;
        }
        this.logger.warn(error.message);
      }
    }

    const messageId = await this.repository.saveExchange({
      conversationId,
      question,
      answer: redactSensitive(reply),
      outcome,
      model: result?.model.slice(0, 120) ?? null,
      latencyMs: this.clock.nowMs() - startedAt.getTime(),
      promptTokens: result?.promptTokens ?? 0,
      completionTokens: result?.completionTokens ?? 0,
      costMicros: result?.costMicros ?? 0,
      createdAt: startedAt,
    });
    return {
      conversationId,
      messageId,
      reply,
      outcome,
      actions: toActions(knowledge, result?.links ?? [], outcome),
    };
  }

  async summary(days: number) {
    const since = new Date(this.clock.nowMs() - days * DAY_MS);
    return {
      since: since.toISOString(),
      items: await this.repository.summary(since),
    };
  }

  async listUnresolved(input: {
    platform?: AssistantPlatform | undefined;
    page: number;
    limit: number;
  }) {
    const { rows, total } = await this.repository.listUnresolved({
      platform: input.platform,
      skip: (input.page - 1) * input.limit,
      take: input.limit,
    });
    return {
      items: rows.map((row) => ({
        id: row.id,
        platform: row.conversation.platform,
        question: row.question,
        answer: row.answer,
        outcome: row.outcome,
        createdAt: row.createdAt.toISOString(),
      })),
      page: input.page,
      limit: input.limit,
      total,
    };
  }

  async purgeExpired(): Promise<number> {
    return this.repository.deleteBefore(
      new Date(this.clock.nowMs() - RETENTION_MS),
    );
  }

  /** An unknown, expired or someone else's id quietly starts a new conversation. */
  private async openConversation(
    input: {
      platform: AssistantPlatform;
      conversationId?: string | undefined;
      userId: string | null;
    },
    now: Date,
  ): Promise<string> {
    const { platform, userId } = input;
    const existing = input.conversationId
      ? await this.repository.findConversation({
          id: input.conversationId,
          userId,
          platform,
          since: new Date(now.getTime() - RETENTION_MS),
        })
      : null;
    return (
      existing ??
      this.repository.createConversation({ userId, platform, createdAt: now })
    );
  }

  /** Per-caller limits can be dodged by changing IP address; this caps the bill regardless. */
  private async withinDailyLimit(now: Date): Promise<boolean> {
    if (!this.model.configured) return false;
    const used = await this.repository.countBilledSince(
      new Date(now.getTime() - DAY_MS),
    );
    if (used < this.limits.dailyMessages) return true;
    this.logger.warn("Assistant daily message limit reached");
    return false;
  }

  private limitCaller(userId: string | null, ip: string, now: number): void {
    const key = userId ? `user:${userId}` : `ip:${ip}`;
    const max = userId ? USER_MAX_PER_WINDOW : GUEST_MAX_PER_WINDOW;
    const recent = (this.hits.get(key) ?? []).filter(
      (at) => now - at < RATE_WINDOW_MS,
    );
    const oldest = recent[0];
    if (oldest !== undefined && recent.length >= max) {
      throw AppError.rateLimited(
        Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - oldest)) / 1000)),
      );
    }
    recent.push(now);
    // Re-inserting keeps the map ordered by last use, so the first key is the stalest.
    this.hits.delete(key);
    this.hits.set(key, recent);
    if (this.hits.size > MAX_TRACKED_CALLERS) {
      const stalest = this.hits.keys().next().value;
      if (stalest !== undefined) this.hits.delete(stalest);
    }
  }
}
