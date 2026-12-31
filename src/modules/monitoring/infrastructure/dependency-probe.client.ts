import { Inject, Injectable } from "@nestjs/common";
import { Redis } from "ioredis";

import { Clock } from "../../../common/clock.js";
import { ENV, type Env } from "../../../config/env.js";
import { PrismaService } from "../../../infrastructure/database/prisma.service.js";
import { getSyntheticProbeEndpoints } from "../domain/endpoint-registry.js";
import type {
  DependencyCheckResult,
  EndpointCheckRecord,
} from "../domain/monitoring.types.js";

const PROBE_TIMEOUT_MS = 5_000;
const DB_DEGRADED_LATENCY_MS = 500;
const REDIS_DEGRADED_LATENCY_MS = 300;
const HTTP_DEGRADED_LATENCY_MS = 2_500;

@Injectable()
export class DependencyProbeClient {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly clock: Clock,
  ) {}

  async checkDatabase(): Promise<
    DependencyCheckResult & { readonly activeConnections?: number }
  > {
    const started = this.clock.nowMs();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      const latencyMs = Math.max(0, this.clock.nowMs() - started);
      let activeConnections: number | undefined;
      try {
        const rows = await this.prisma.$queryRaw<
          Array<{ count: bigint | number }>
        >`SELECT count(*) AS count FROM pg_stat_activity WHERE datname = current_database()`;
        if (rows[0]?.count !== undefined) {
          activeConnections = Number(rows[0].count);
        }
      } catch {
        // Non-fatal if DB role lacks pg_stat_activity visibility.
      }
      return {
        name: "PostgreSQL",
        category: "database",
        status: latencyMs >= DB_DEGRADED_LATENCY_MS ? "degraded" : "up",
        latencyMs,
        ...(activeConnections !== undefined ? { activeConnections } : {}),
        checkedAt: this.clock.now().toISOString(),
      };
    } catch (error) {
      return {
        name: "PostgreSQL",
        category: "database",
        status: "down",
        latencyMs: Math.max(0, this.clock.nowMs() - started),
        detail: error instanceof Error ? error.message.slice(0, 180) : "Connection failed",
        checkedAt: this.clock.now().toISOString(),
      };
    }
  }

  async checkRedis(): Promise<DependencyCheckResult> {
    const started = this.clock.nowMs();
    const client = new Redis(this.env.REDIS_URL, {
      connectTimeout: PROBE_TIMEOUT_MS,
      maxRetriesPerRequest: 0,
      enableReadyCheck: false,
      lazyConnect: true,
    });
    // Suppress unhandled error events while probing.
    client.on("error", () => undefined);

    try {
      await client.connect();
      const pong = await Promise.race([
        client.ping(),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error("Redis PING timeout")), PROBE_TIMEOUT_MS);
        }),
      ]);
      const latencyMs = Math.max(0, this.clock.nowMs() - started);
      return {
        name: "Redis",
        category: "redis",
        status:
          pong === "PONG"
            ? latencyMs >= REDIS_DEGRADED_LATENCY_MS
              ? "degraded"
              : "up"
            : "degraded",
        latencyMs,
        checkedAt: this.clock.now().toISOString(),
      };
    } catch (error) {
      return {
        name: "Redis",
        category: "redis",
        status: "down",
        latencyMs: Math.max(0, this.clock.nowMs() - started),
        detail: error instanceof Error ? error.message.slice(0, 180) : "Redis unreachable",
        checkedAt: this.clock.now().toISOString(),
      };
    } finally {
      try {
        client.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    }
  }

  async checkFrontends(): Promise<DependencyCheckResult[]> {
    const urls = new Map<string, string>();
    if (this.env.WEB_APP_URL) {
      urls.set("Eventis Web App", this.env.WEB_APP_URL);
    }
    if (this.env.ADMIN_CONSOLE_URL) {
      urls.set("Eventis Admin Console", this.env.ADMIN_CONSOLE_URL);
    }
    if (this.env.MONITORING_FRONTEND_URLS) {
      for (const raw of this.env.MONITORING_FRONTEND_URLS.split(",")) {
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const alreadyListed = [...urls.values()].some(
          (u) => u.replace(/\/$/, "") === trimmed.replace(/\/$/, ""),
        );
        if (!alreadyListed) {
          try {
            const parsed = new URL(trimmed);
            urls.set(`Frontend (${parsed.host})`, trimmed);
          } catch {
            // Skip malformed URL entries safely.
          }
        }
      }
    }

    const checks = [...urls.entries()].map(([name, url]) =>
      this.probeHttpUrl(name, url, "frontend", (status) => status >= 200 && status < 400),
    );
    return Promise.all(checks);
  }

  async checkSyntheticApiEndpoints(): Promise<EndpointCheckRecord[]> {
    const baseUrl = (
      this.env.PUBLIC_API_URL ?? `http://127.0.0.1:${this.env.PORT}`
    ).replace(/\/$/, "");

    const probes = getSyntheticProbeEndpoints();
    const results = await Promise.all(
      probes.map(async (ep): Promise<EndpointCheckRecord> => {
        const target = `${baseUrl}${ep.syntheticProbePath ?? ep.path}`;
        const started = this.clock.nowMs();
        try {
          const res = await fetch(target, {
            method: ep.method,
            headers: { "User-Agent": "Eventis-Monitor/1.0" },
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
          });
          const latencyMs = Math.max(0, this.clock.nowMs() - started);
          const ok = res.status >= 200 && res.status < 400;
          return {
            endpointKey: ep.key,
            method: ep.method,
            path: ep.path,
            category: ep.category,
            source: "SYNTHETIC",
            statusCode: res.status,
            latencyMs,
            ok,
            errorMessage: ok ? null : `HTTP ${res.status}`,
            checkedAt: this.clock.now(),
          };
        } catch (error) {
          return {
            endpointKey: ep.key,
            method: ep.method,
            path: ep.path,
            category: ep.category,
            source: "SYNTHETIC",
            statusCode: 503,
            latencyMs: Math.max(0, this.clock.nowMs() - started),
            ok: false,
            errorMessage:
              error instanceof Error ? error.message.slice(0, 300) : "Probe failed",
            checkedAt: this.clock.now(),
          };
        }
      }),
    );

    return results;
  }

  async checkPaymentGateways(): Promise<DependencyCheckResult[]> {
    const checks: Promise<DependencyCheckResult>[] = [];

    if (
      this.env.LIVE_COINS_PURCHASE_ENABLED ||
      this.env.LIVE_WITHDRAWALS_ENABLED ||
      this.env.SUBSCRIPTION_PAYPACK_ENABLED
    ) {
      const base = this.env.PAYPACK_BASE_URL.replace(/\/$/, "");
      // Any HTTP response (< 500) proves Paypack edge reachability without executing a payment.
      checks.push(
        this.probeHttpUrl("Paypack Gateway", base, "payment", (s) => s > 0 && s < 500),
      );
    }

    if (
      this.env.PAYMENT_PROVIDER === "aggregator" &&
      this.env.PAYMENT_PROVIDER_BASE_URL
    ) {
      checks.push(
        this.probeHttpUrl(
          "Payment Aggregator",
          this.env.PAYMENT_PROVIDER_BASE_URL,
          "payment",
          (s) => s > 0 && s < 500,
        ),
      );
    }

    if (checks.length === 0) {
      return [
        {
          name: `Payment Provider (${this.env.PAYMENT_PROVIDER})`,
          category: "payment",
          status: "not_configured",
          latencyMs: 0,
          detail: "No external payment gateway active",
          checkedAt: this.clock.now().toISOString(),
        },
      ];
    }

    return Promise.all(checks);
  }

  async checkThirdPartyServices(): Promise<DependencyCheckResult[]> {
    const tasks: Promise<DependencyCheckResult>[] = [];

    tasks.push(
      this.probeHttpUrl(
        "Object Storage",
        this.env.STORAGE_ENDPOINT,
        "third_party",
        (s) => s > 0 && s < 500,
      ),
    );

    if (this.env.EMAIL_PROVIDER === "brevo" && this.env.BREVO_API_KEY) {
      tasks.push(
        this.probeHttpUrl(
          "Brevo Email API",
          "https://api.brevo.com/v3/account",
          "third_party",
          (s) => s >= 200 && s < 500,
          { "api-key": this.env.BREVO_API_KEY },
        ),
      );
    }

    if (this.env.LIVEKIT_URL) {
      const httpUrl = this.env.LIVEKIT_URL.replace(/^wss:\/\//i, "https://");
      tasks.push(
        this.probeHttpUrl("LiveKit Media", httpUrl, "third_party", (s) => s > 0 && s < 500),
      );
    }

    if (this.env.OPENROUTER_API_KEY) {
      tasks.push(
        this.probeHttpUrl(
          "OpenRouter (Evie AI)",
          "https://openrouter.ai/api/v1/models",
          "third_party",
          (s) => s >= 200 && s < 500,
        ),
      );
    }

    if (this.env.SMS_PROVIDER === "africas_talking" && this.env.AT_API_KEY) {
      const atUrl =
        this.env.AT_USERNAME === "sandbox"
          ? "https://api.sandbox.africastalking.com"
          : "https://api.africastalking.com";
      tasks.push(
        this.probeHttpUrl("Africa's Talking SMS", atUrl, "third_party", (s) => s > 0 && s < 500),
      );
    }

    if (process.env.META_WHATSAPP_TOKEN) {
      const apiVersion = process.env.META_WHATSAPP_API_VERSION ?? "v21.0";
      tasks.push(
        this.probeHttpUrl(
          "Meta WhatsApp Cloud API",
          `https://graph.facebook.com/${apiVersion}`,
          "third_party",
          (s) => s > 0 && s < 500,
        ),
      );
    }

    const [payments, others] = await Promise.all([
      this.checkPaymentGateways(),
      Promise.all(tasks),
    ]);

    return [...payments, ...others];
  }

  private async probeHttpUrl(
    name: string,
    url: string,
    category: DependencyCheckResult["category"],
    isOkStatus: (status: number) => boolean,
    headers?: Record<string, string>,
  ): Promise<DependencyCheckResult> {
    const started = this.clock.nowMs();
    try {
      const res = await fetch(url, {
        method: "GET",
        headers: {
          "User-Agent": "Eventis-Monitor/1.0",
          ...(headers ?? {}),
        },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      const latencyMs = Math.max(0, this.clock.nowMs() - started);
      const ok = isOkStatus(res.status);
      return {
        name,
        category,
        status: !ok
          ? "down"
          : latencyMs >= HTTP_DEGRADED_LATENCY_MS
            ? "degraded"
            : "up",
        latencyMs,
        statusCode: res.status,
        ...(ok ? {} : { detail: `HTTP ${res.status}` }),
        checkedAt: this.clock.now().toISOString(),
      };
    } catch (error) {
      return {
        name,
        category,
        status: "down",
        latencyMs: Math.max(0, this.clock.nowMs() - started),
        detail: error instanceof Error ? error.message.slice(0, 180) : "Request failed",
        checkedAt: this.clock.now().toISOString(),
      };
    }
  }
}
