import type { PastExchange } from "./assistant.js";

export interface ModelRequest {
  /** Requests sharing a key are routed together so the cached prompt is reused. */
  readonly cacheKey: string;
  readonly system: string;
  readonly history: readonly PastExchange[];
  readonly question: string;
  readonly linkKeys: readonly string[];
}

export interface ModelReply {
  readonly answer: string;
  readonly status: "answered" | "unanswered" | "needs_support";
  readonly links: readonly string[];
  readonly model: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  /** Millionths of a US dollar. */
  readonly costMicros: number;
}

export type ModelFailure =
  | "not_configured"
  | "timeout"
  | "refused"
  | "invalid_reply"
  | "provider_error";

/** Carries no message text, so it is always safe to log. */
export class AssistantModelError extends Error {
  constructor(
    readonly failure: ModelFailure,
    readonly status?: number,
  ) {
    super(`Assistant model failed: ${failure}${status ? ` (${status})` : ""}`);
    this.name = "AssistantModelError";
  }
}

export abstract class AssistantModel {
  abstract readonly configured: boolean;
  abstract reply(request: ModelRequest): Promise<ModelReply>;
}
