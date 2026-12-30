import { z } from "zod";

import {
  AssistantModel,
  AssistantModelError,
  type ModelReply,
  type ModelRequest,
} from "../domain/assistant-model.js";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
const TOTAL_TIMEOUT_MS = 25_000;
const RETRY_DELAY_MS = 400;
/** Includes the model's reasoning, so it is well above the length of a reply. */
const MAX_TOKENS = 2000;

const completionSchema = z.object({
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z
          .object({ content: z.string().nullish(), refusal: z.unknown() })
          .partial()
          .optional(),
        error: z.unknown().optional(),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
      cost: z.number().nullish(),
    })
    .nullish(),
});

const answerSchema = z.object({
  answer: z.string().trim().min(1).max(4000),
  status: z.enum(["answered", "unanswered", "needs_support"]),
  links: z.array(z.string()),
});

const errorSchema = z.object({
  error: z.object({ code: z.number().optional() }),
});

export interface OpenRouterOptions {
  readonly apiKey: string | undefined;
  readonly model: string;
  readonly fallbackModel: string | undefined;
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export class OpenRouterModel extends AssistantModel {
  constructor(
    private readonly options: OpenRouterOptions,
    private readonly fetcher: Fetcher = fetch,
  ) {
    super();
  }

  get configured(): boolean {
    return Boolean(this.options.apiKey);
  }

  async reply(request: ModelRequest): Promise<ModelReply> {
    if (!this.options.apiKey) throw new AssistantModelError("not_configured");
    const signal = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
    try {
      return await this.attempt(request, signal);
    } catch (error) {
      if (!isRetryable(error) || signal.aborted) throw error;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      return this.attempt(request, signal);
    }
  }

  private async attempt(
    request: ModelRequest,
    signal: AbortSignal,
  ): Promise<ModelReply> {
    let response: Response;
    let payload: unknown;
    try {
      response = await this.fetcher(ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.options.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(this.body(request)),
        signal,
      });
      payload = await response.json().catch(() => {
        if (signal.aborted) throw new AssistantModelError("timeout");
        return null;
      });
    } catch (error) {
      if (error instanceof AssistantModelError) throw error;
      throw new AssistantModelError(
        signal.aborted ? "timeout" : "provider_error",
      );
    }

    // OpenRouter also reports provider failures inside a 200 response.
    const failure = errorSchema.safeParse(payload);
    if (!response.ok || failure.success) {
      const code = failure.data?.error.code;
      throw new AssistantModelError(
        "provider_error",
        response.ok ? (code ?? 502) : response.status,
      );
    }

    const completion = completionSchema.safeParse(payload);
    const choice = completion.data?.choices[0];
    if (!completion.success || !choice) {
      throw new AssistantModelError("invalid_reply");
    }
    if (choice.error || choice.finish_reason === "error") {
      throw new AssistantModelError("provider_error", 502);
    }
    if (choice.finish_reason === "content_filter" || choice.message?.refusal) {
      throw new AssistantModelError("refused");
    }

    const answer = answerSchema.safeParse(parseJson(choice.message?.content));
    if (!answer.success) throw new AssistantModelError("invalid_reply");

    const usage = completion.data.usage;
    return {
      ...answer.data,
      model: completion.data.model ?? this.options.model,
      promptTokens: usage?.prompt_tokens ?? 0,
      completionTokens: usage?.completion_tokens ?? 0,
      costMicros: Math.round((usage?.cost ?? 0) * 1_000_000),
    };
  }

  private body(request: ModelRequest) {
    const { model, fallbackModel } = this.options;
    return {
      model,
      ...(fallbackModel && fallbackModel !== model
        ? { models: [model, fallbackModel] }
        : {}),
      // The zero-retention endpoints accept max_tokens, not max_completion_tokens.
      max_tokens: MAX_TOKENS,
      reasoning: { effort: "low", exclude: true },
      session_id: request.cacheKey,
      provider: {
        zdr: true,
        data_collection: "deny",
        require_parameters: true,
      },
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "evie_reply",
          strict: true,
          schema: {
            type: "object",
            additionalProperties: false,
            required: ["answer", "status", "links"],
            properties: {
              answer: { type: "string" },
              status: {
                type: "string",
                enum: ["answered", "unanswered", "needs_support"],
              },
              links: {
                type: "array",
                items: { type: "string", enum: request.linkKeys },
              },
            },
          },
        },
      },
      messages: [
        {
          role: "system",
          content: [
            {
              type: "text",
              text: request.system,
              cache_control: { type: "ephemeral" },
            },
          ],
        },
        ...request.history.flatMap((past) => [
          { role: "user", content: past.question },
          { role: "assistant", content: past.answer },
        ]),
        { role: "user", content: request.question },
      ],
    };
  }
}

function isRetryable(error: unknown): boolean {
  if (!(error instanceof AssistantModelError)) return false;
  if (error.failure === "invalid_reply") return true;
  if (error.failure !== "provider_error") return false;
  return (
    error.status === undefined || error.status === 429 || error.status >= 500
  );
}

function parseJson(content: string | null | undefined): unknown {
  try {
    return JSON.parse(content ?? "");
  } catch {
    return null;
  }
}
