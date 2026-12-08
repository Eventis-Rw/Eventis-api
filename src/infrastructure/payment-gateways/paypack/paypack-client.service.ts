import { Inject, Injectable, Logger } from "@nestjs/common";

import { ENV, type Env } from "../../../config/env.js";

import { toPaypackPhone } from "./paypack-phone.js";
import type {
  PaypackAuthorizeResponse,
  PaypackCashinRequest,
  PaypackFindTransactionResponse,
  PaypackTransactionCreatedResponse,
} from "./paypack.types.js";

/**
 * Low-level Paypack HTTP client: auth, cash-in, cash-out, find-by-ref. No business logic
 * (no wallet/withdrawal awareness) — that lives in each consuming module's own adapter.
 * See docs/guides/paypack-integration.md §7.1 for why this is shared instead of
 * duplicated per module.
 *
 * Paypack's docs show two different paths for refreshing a token (an inconsistency in
 * their own docs — see §5.1) and only say an access token "typically" lasts ~15 minutes.
 * Rather than rely on either, this client re-runs the full `authorize` call whenever the
 * cached token is older than a conservative 10 minutes. Slightly wasteful, never wrong.
 */
const TOKEN_CACHE_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;

export class PaypackApiError extends Error {
  constructor(
    message: string,
    readonly status: number | undefined,
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = "PaypackApiError";
  }
}

@Injectable()
export class PaypackClientService {
  private readonly logger = new Logger(PaypackClientService.name);
  private cachedToken: { access: string; cachedAtMs: number } | null = null;

  constructor(@Inject(ENV) private readonly env: Env) {}

  async cashin(input: {
    amountMinor: bigint;
    phoneE164: string;
    idempotencyKey: string;
  }): Promise<PaypackTransactionCreatedResponse> {
    return this.request<PaypackTransactionCreatedResponse>("/transactions/cashin", {
      method: "POST",
      idempotencyKey: input.idempotencyKey,
      body: this.toCashBody(input),
    });
  }

  async cashout(input: {
    amountMinor: bigint;
    phoneE164: string;
    idempotencyKey: string;
  }): Promise<PaypackTransactionCreatedResponse> {
    return this.request<PaypackTransactionCreatedResponse>("/transactions/cashout", {
      method: "POST",
      idempotencyKey: input.idempotencyKey,
      body: this.toCashBody(input),
    });
  }

  async findTransaction(ref: string): Promise<PaypackFindTransactionResponse> {
    return this.request<PaypackFindTransactionResponse>(
      `/transactions/find/${encodeURIComponent(ref)}`,
      { method: "GET" },
    );
  }

  private toCashBody(input: { amountMinor: bigint; phoneE164: string }): PaypackCashinRequest {
    if (input.amountMinor > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error("Amount is too large to send to Paypack safely");
    }
    return {
      amount: Number(input.amountMinor),
      number: toPaypackPhone(input.phoneE164),
    };
  }

  private async getAccessToken(forceRefresh = false): Promise<string> {
    const now = Date.now();
    if (
      !forceRefresh &&
      this.cachedToken &&
      now - this.cachedToken.cachedAtMs < TOKEN_CACHE_MS
    ) {
      return this.cachedToken.access;
    }

    const clientId = this.env.PAYPACK_CLIENT_ID;
    const clientSecret = this.env.PAYPACK_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new Error("PAYPACK_CLIENT_ID and PAYPACK_CLIENT_SECRET are required");
    }

    const response = await fetch(`${this.baseUrl()}/auth/agents/authorize`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new PaypackApiError(
        `Paypack authorize returned HTTP ${response.status}`,
        response.status,
      );
    }
    let parsed: PaypackAuthorizeResponse;
    try {
      parsed = JSON.parse(text) as PaypackAuthorizeResponse;
    } catch {
      throw new PaypackApiError("Paypack authorize returned invalid JSON", response.status);
    }
    this.cachedToken = { access: parsed.access, cachedAtMs: now };
    return parsed.access;
  }

  private baseUrl(): string {
    return this.env.PAYPACK_BASE_URL.replace(/\/+$/, "");
  }

  private async request<T>(
    path: string,
    init: {
      method: "GET" | "POST";
      body?: unknown;
      idempotencyKey?: string;
    },
  ): Promise<T> {
    const attempt = async (token: string): Promise<Response> =>
      fetch(`${this.baseUrl()}${path}`, {
        method: init.method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json",
          "x-webhook-mode": this.env.PAYPACK_WEBHOOK_MODE,
          ...(init.idempotencyKey ? { "idempotency-key": init.idempotencyKey } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

    let token = await this.getAccessToken();
    let response = await attempt(token);

    if (response.status === 401) {
      this.logger.warn("Paypack returned 401 — refreshing token and retrying once");
      token = await this.getAccessToken(true);
      response = await attempt(token);
    }

    const text = await response.text();
    if (!response.ok) {
      throw new PaypackApiError(
        `Paypack ${init.method} ${path} returned HTTP ${response.status}: ${text.slice(0, 300)}`,
        response.status,
      );
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new PaypackApiError(`Paypack ${init.method} ${path} returned invalid JSON`, response.status);
    }
  }
}
