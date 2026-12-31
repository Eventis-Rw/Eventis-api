import { describe, expect, it } from "bun:test";

import { AssistantModelError } from "../domain/assistant-model.js";

import { OpenRouterModel, type Fetcher } from "./openrouter.model.js";

const request = {
  cacheKey: "evie-eventis",
  system: "facts",
  history: [{ question: "Hi", answer: "Hello" }],
  question: "How do I book?",
  linkKeys: ["help"],
};
const good = {
  model: "anthropic/claude-sonnet-5.6",
  choices: [
    {
      finish_reason: "stop",
      message: {
        content: JSON.stringify({
          answer: "Open the event.",
          status: "answered",
          links: ["help"],
        }),
        refusal: null,
      },
    },
  ],
  usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0012 },
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

function modelWith(...responses: Array<Response | Error>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetcher: Fetcher = (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error("Unexpected extra call");
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  const model = new OpenRouterModel(
    { apiKey: "test-key", model: "main", fallbackModel: "backup" },
    fetcher,
  );
  return { model, calls };
}

async function failureOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AssistantModelError);
  return (error as AssistantModelError).failure;
}

describe("OpenRouterModel", () => {
  it("sends a private, cached, structured request and reads the reply", async () => {
    const { model, calls } = modelWith(json(good));
    expect(await model.reply(request)).toEqual({
      answer: "Open the event.",
      status: "answered",
      links: ["help"],
      model: "anthropic/claude-sonnet-5.6",
      promptTokens: 100,
      completionTokens: 20,
      costMicros: 1200,
    });
    const body = JSON.parse(calls[0]!.init.body as string) as {
      models: string[];
      provider: unknown;
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(body.models).toEqual(["main", "backup"]);
    expect(body.provider).toEqual({
      zdr: true,
      data_collection: "deny",
      require_parameters: true,
    });
    expect(body.messages.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(body.messages[0]?.content).toEqual([
      { type: "text", text: "facts", cache_control: { type: "ephemeral" } },
    ]);
  });

  it("retries once after a temporary failure", async () => {
    const { model, calls } = modelWith(
      json({ error: { code: 429, message: "slow down" } }, 429),
      json(good),
    );
    expect((await model.reply(request)).answer).toBe("Open the event.");
    expect(calls).toHaveLength(2);
  });

  it("notices a provider error hidden inside a 200", async () => {
    const hidden = { error: { code: 502, message: "down" } };
    const { model } = modelWith(json(hidden), json(hidden));
    expect(await failureOf(model.reply(request))).toBe("provider_error");
  });

  it("does not retry a rejected key or an empty balance", async () => {
    for (const status of [401, 402]) {
      const { model, calls } = modelWith(
        json({ error: { code: status, message: "no" } }, status),
      );
      expect(await failureOf(model.reply(request))).toBe("provider_error");
      expect(calls).toHaveLength(1);
    }
  });

  it("gives up after two unusable replies", async () => {
    const broken = {
      choices: [{ finish_reason: "length", message: { content: '{"answer":' } }],
    };
    const { model } = modelWith(json(broken), json(broken));
    expect(await failureOf(model.reply(request))).toBe("invalid_reply");
  });

  it("reports a filtered reply as refused", async () => {
    const { model } = modelWith(
      json({ choices: [{ finish_reason: "content_filter", message: {} }] }),
    );
    expect(await failureOf(model.reply(request))).toBe("refused");
  });

  it("survives a network drop", async () => {
    const { model } = modelWith(new Error("ECONNRESET"), json(good));
    expect((await model.reply(request)).status).toBe("answered");
  });

  it("makes no request without a key", async () => {
    const model = new OpenRouterModel(
      { apiKey: undefined, model: "main", fallbackModel: undefined },
      () => {
        throw new Error("must not be called");
      },
    );
    expect(model.configured).toBe(false);
    expect(await failureOf(model.reply(request))).toBe("not_configured");
  });
});
