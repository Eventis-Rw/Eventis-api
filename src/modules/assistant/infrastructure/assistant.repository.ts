import { Injectable } from "@nestjs/common";

import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import type {
  AssistantOutcome,
  AssistantPlatform,
  PastExchange,
} from "../domain/assistant.js";

export interface NewExchange {
  conversationId: string;
  question: string;
  answer: string;
  outcome: AssistantOutcome;
  model: string | null;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  costMicros: number;
  createdAt: Date;
}

@Injectable()
export class AssistantRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Matches the owner exactly: a guest can never continue a signed-in conversation. */
  async findConversation(input: {
    id: string;
    userId: string | null;
    platform: AssistantPlatform;
    since: Date;
  }): Promise<string | null> {
    const row = await this.prisma.assistantConversation.findFirst({
      where: {
        id: input.id,
        userId: input.userId,
        platform: input.platform,
        createdAt: { gte: input.since },
      },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  async createConversation(input: {
    userId: string | null;
    platform: AssistantPlatform;
    createdAt: Date;
  }): Promise<string> {
    const row = await this.prisma.assistantConversation.create({
      data: input,
      select: { id: true },
    });
    return row.id;
  }

  /** Oldest first. Failed turns are left out: they hold no real answer. */
  async recentExchanges(
    conversationId: string,
    take: number,
  ): Promise<PastExchange[]> {
    const rows = await this.prisma.assistantExchange.findMany({
      where: { conversationId, outcome: { not: "UNAVAILABLE" } },
      orderBy: { createdAt: "desc" },
      take,
      select: { question: true, answer: true },
    });
    return rows.reverse();
  }

  async saveExchange(input: NewExchange): Promise<string> {
    const row = await this.prisma.assistantExchange.create({
      data: input,
      select: { id: true },
    });
    return row.id;
  }

  async countBilledSince(since: Date): Promise<number> {
    return this.prisma.assistantExchange.count({
      where: { createdAt: { gte: since }, model: { not: null } },
    });
  }

  async summary(since: Date) {
    const rows = await this.prisma.$queryRaw<
      Array<{
        platform: AssistantPlatform;
        outcome: AssistantOutcome;
        messages: number;
        averageLatencyMs: number;
        costMicros: number;
      }>
    >`
      SELECT c.platform::text AS platform,
             e.outcome::text AS outcome,
             COUNT(*)::int AS messages,
             ROUND(AVG(e.latency_ms))::int AS "averageLatencyMs",
             SUM(e.cost_micros)::float8 AS "costMicros"
      FROM assistant_exchanges e
      JOIN assistant_conversations c ON c.id = e.conversation_id
      WHERE e.created_at >= ${since}
      GROUP BY c.platform, e.outcome
      ORDER BY c.platform, e.outcome`;
    return rows;
  }

  async listUnresolved(input: {
    platform?: AssistantPlatform | undefined;
    skip: number;
    take: number;
  }) {
    const where = {
      outcome: { in: ["UNANSWERED" as const, "NEEDS_SUPPORT" as const] },
      ...(input.platform ? { conversation: { platform: input.platform } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.assistantExchange.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: input.skip,
        take: input.take,
        select: {
          id: true,
          question: true,
          answer: true,
          outcome: true,
          createdAt: true,
          conversation: { select: { platform: true } },
        },
      }),
      this.prisma.assistantExchange.count({ where }),
    ]);
    return { rows, total };
  }

  async deleteBefore(cutoff: Date): Promise<number> {
    const [exchanges] = await this.prisma.$transaction([
      this.prisma.assistantExchange.deleteMany({
        where: { createdAt: { lt: cutoff } },
      }),
      this.prisma.assistantConversation.deleteMany({
        where: { createdAt: { lt: cutoff }, exchanges: { none: {} } },
      }),
    ]);
    return exchanges.count;
  }
}
