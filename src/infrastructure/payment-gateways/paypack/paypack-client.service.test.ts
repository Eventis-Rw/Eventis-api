import { afterEach, describe, expect, it, mock } from "bun:test";

import {
  PaypackApiError,
  PaypackClientService,
  type PaypackClientConfig,
} from "./paypack-client.service.js";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function config(overrides: Partial<PaypackClientConfig> = {}): PaypackClientConfig {
  return {
    clientId: "client-id",
    clientSecret: "client-secret",
    baseUrl: "https://payments.example/api",
    webhookMode: "development",
    ...overrides,
  };
}

describe("PaypackClientService", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("authorizes against the injected config's own base URL and credentials, not a global one", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = mock((url: string | URL, init?: RequestInit) => {
      calls.push({ url: url.toString(), init: init ?? {} });
      if (url.toString().endsWith("/auth/agents/authorize")) {
        return Promise.resolve(
          jsonResponse(200, { access: "token-a", refresh: "r", expires: "900" }),
        );
      }
      return Promise.resolve(
        jsonResponse(200, {
          amount: 1000,
          created_at: "now",
          kind: "CASHIN",
          ref: "ref-1",
          status: "pending",
        }),
      );
    }) as unknown as typeof fetch;

    const client = new PaypackClientService(
      config({ baseUrl: "https://app-one.example/api", clientId: "id-one" }),
    );
    await client.cashin({ amountMinor: 1000n, phoneE164: "+250788123456", idempotencyKey: "a".repeat(32) });

    expect(calls[0]?.url).toBe("https://app-one.example/api/auth/agents/authorize");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      client_id: "id-one",
      client_secret: "client-secret",
    });
    expect(calls[1]?.url).toBe("https://app-one.example/api/transactions/cashin");
  });

  it("two instances with different configs never share a cached token", async () => {
    const tokensIssued: string[] = [];
    globalThis.fetch = mock((url: string | URL) => {
      if (url.toString().endsWith("/auth/agents/authorize")) {
        const token = `token-${tokensIssued.length}`;
        tokensIssued.push(token);
        return Promise.resolve(jsonResponse(200, { access: token, refresh: "r", expires: "900" }));
      }
      return Promise.resolve(
        jsonResponse(200, {
          amount: 1,
          client: "c",
          fee: 0,
          kind: "CASHIN",
          merchant: "m",
          ref: "ref-1",
          status: "pending",
          timestamp: "now",
        }),
      );
    }) as unknown as typeof fetch;

    const clientA = new PaypackClientService(config({ clientId: "id-a" }));
    const clientB = new PaypackClientService(config({ clientId: "id-b" }));
    await clientA.findTransaction("ref-1");
    await clientB.findTransaction("ref-1");

    expect(tokensIssued).toEqual(["token-0", "token-1"]);
  });

  it("sends the configured webhook mode header on every request", async () => {
    const headers: Array<Record<string, unknown>> = [];
    globalThis.fetch = mock((url: string | URL, init?: RequestInit) => {
      headers.push((init?.headers as Record<string, unknown>) ?? {});
      if (url.toString().endsWith("/auth/agents/authorize")) {
        return Promise.resolve(jsonResponse(200, { access: "token", refresh: "r", expires: "900" }));
      }
      return Promise.resolve(
        jsonResponse(200, {
          amount: 1,
          client: "c",
          fee: 0,
          kind: "CASHIN",
          merchant: "m",
          ref: "ref-1",
          status: "pending",
          timestamp: "now",
        }),
      );
    }) as unknown as typeof fetch;

    const client = new PaypackClientService(config({ webhookMode: "production" }));
    await client.findTransaction("ref-1");

    expect(headers[1]?.["x-webhook-mode"]).toBe("production");
  });

  it("retries once with a refreshed token after a 401", async () => {
    let authorizeCalls = 0;
    let findCalls = 0;
    globalThis.fetch = mock((url: string | URL) => {
      if (url.toString().endsWith("/auth/agents/authorize")) {
        authorizeCalls += 1;
        return Promise.resolve(
          jsonResponse(200, { access: `token-${authorizeCalls}`, refresh: "r", expires: "900" }),
        );
      }
      findCalls += 1;
      if (findCalls === 1) {
        return Promise.resolve(jsonResponse(401, { message: "expired" }));
      }
      return Promise.resolve(
        jsonResponse(200, {
          amount: 1,
          client: "c",
          fee: 0,
          kind: "CASHIN",
          merchant: "m",
          ref: "ref-1",
          status: "successful",
          timestamp: "now",
        }),
      );
    }) as unknown as typeof fetch;

    const client = new PaypackClientService(config());
    const result = await client.findTransaction("ref-1");

    expect(authorizeCalls).toBe(2);
    expect(findCalls).toBe(2);
    expect(result.status).toBe("successful");
  });

  it("throws PaypackApiError with the HTTP status on a non-2xx response", async () => {
    globalThis.fetch = mock((url: string | URL) => {
      if (url.toString().endsWith("/auth/agents/authorize")) {
        return Promise.resolve(jsonResponse(200, { access: "token", refresh: "r", expires: "900" }));
      }
      return Promise.resolve(jsonResponse(404, { message: "not found" }));
    }) as unknown as typeof fetch;

    const client = new PaypackClientService(config());
    let caught: unknown;
    try {
      await client.findTransaction("missing-ref");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PaypackApiError);
    expect((caught as PaypackApiError).status).toBe(404);
  });

  it("rejects amounts too large to send to Paypack safely before making any request", async () => {
    globalThis.fetch = mock(() => Promise.resolve(jsonResponse(200, {}))) as unknown as typeof fetch;
    const client = new PaypackClientService(config());
    let caught: unknown;
    try {
      await client.cashin({
        amountMinor: BigInt(Number.MAX_SAFE_INTEGER) + 1n,
        phoneE164: "+250788123456",
        idempotencyKey: "a".repeat(32),
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(globalThis.fetch as unknown as ReturnType<typeof mock>).not.toHaveBeenCalled();
  });
});
