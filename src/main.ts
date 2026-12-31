import "reflect-metadata";

import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { REQUEST_ID_HEADER } from "@eventis/contracts";
import { Logger, VersioningType } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from "@nestjs/platform-fastify";
import { Logger as PinoLogger } from "nestjs-pino";

import { AppModule } from "./app.module.js";
import { AllExceptionsFilter } from "./common/filters/all-exceptions.filter.js";
import { ENV, type Env } from "./config/env.js";
import {
  assertSupportedRuntime,
  preferIpv4Dns,
  runtimeName,
  runtimeVersion,
} from "./infrastructure/runtime/runtime.js";
import { ChatRealtimeGateway } from "./modules/chat/index.js";
import {
  MonitoringAlertService,
  MonitoringTelemetryService,
  TelegramBotService,
} from "./modules/monitoring/index.js";
import { VenueRealtimeGateway } from "./modules/ticketing/index.js";
import { openApiDocument } from "./openapi.js";

async function bootstrap(): Promise<void> {
  assertSupportedRuntime();
  preferIpv4Dns();

  const adapter = new FastifyAdapter({
    trustProxy: true,
    genReqId: (req: IncomingMessage) =>
      (req.headers[REQUEST_ID_HEADER] as string | undefined) ?? randomUUID(),
    bodyLimit: 12 * 1024 * 1024,
  });

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    adapter,
    {
      bufferLogs: true,
      rawBody: true,
    },
  );

  app.useLogger(app.get(PinoLogger));
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: "1" });
  app.setGlobalPrefix("api", { exclude: ["healthz", "readyz"] });

  const fastify = app.getHttpAdapter().getInstance();

  const monitoringTelemetry = app.get(MonitoringTelemetryService);
  const monitoringAlerts = app.get(MonitoringAlertService);
  const telegramBot = app.get(TelegramBotService);

  type MonitoredRequest = {
    _monStartMs?: number;
    _monErrorMessage?: string;
    method: string;
    url: string;
    id?: string;
    ip?: string;
    headers: Record<string, string | string[] | undefined>;
  };

  fastify.addHook("onRequest", (request, _reply, done) => {
    (request as unknown as MonitoredRequest)._monStartMs = Date.now();
    done();
  });

  fastify.addHook("onError", (request, _reply, error, done) => {
    (request as unknown as MonitoredRequest)._monErrorMessage =
      error instanceof Error ? error.message.slice(0, 300) : "Unhandled error";
    done();
  });

  fastify.addHook("onResponse", (request, reply, done) => {
    try {
      const req = request as unknown as MonitoredRequest;
      const started = req._monStartMs ?? Date.now();
      const durationMs = Math.max(0, Date.now() - started);
      monitoringTelemetry.recordHttpExchange({
        method: req.method,
        url: req.url,
        statusCode: reply.statusCode,
        latencyMs: durationMs,
        ...(req.id ? { requestId: String(req.id) } : {}),
        ...(req._monErrorMessage ? { errorMessage: req._monErrorMessage } : {}),
      });
    } catch {
      // Monitoring must never impact HTTP request handling.
    }
    done();
  });

  fastify.get("/openapi.json", (_request, reply) =>
    reply.send(openApiDocument),
  );
  fastify.get("/docs", (_request, reply) =>
    reply.type("text/html; charset=utf-8").send(swaggerUiHtml()),
  );

  // @nestjs/platform-fastify ships a nested fastify type copy that does not
  // include @fastify/multipart's module augmentation on the hoisted fastify
  // package, so cast plugin callbacks to NestFastifyApplication["register"].
  type FastifyPlugin = Parameters<NestFastifyApplication["register"]>[0];
  const [{ default: helmet }, { default: cors }, { default: multipart }] =
    await Promise.all([
      import("@fastify/helmet"),
      import("@fastify/cors"),
      import("@fastify/multipart"),
    ]);

  await app.register(helmet as unknown as FastifyPlugin, {
    contentSecurityPolicy: false,
  });
  const corsOrigins = (process.env.CORS_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  await app.register(cors as unknown as FastifyPlugin, {
    origin: corsOrigins.length > 0 ? corsOrigins : process.env.NODE_ENV !== "production",
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", REQUEST_ID_HEADER, "Idempotency-Key"],
  });
  await app.register(multipart as unknown as FastifyPlugin, {
    limits: {
      fileSize: 15 * 1024 * 1024,
      files: 1,
    },
  });

  const chatGateway = app.get(ChatRealtimeGateway);
  chatGateway.attach(app.getHttpServer());
  const sharedIo = chatGateway.getServer();
  if (sharedIo) {
    app.get(VenueRealtimeGateway).attach(sharedIo);
  }
  app.enableShutdownHooks();

  const env = app.get<Env>(ENV);
  await app.listen({ port: env.PORT, host: "0.0.0.0" });

  new Logger("bootstrap").log(
    `Eventis API listening on :${env.PORT} — ${runtimeName()} ${runtimeVersion()}, env ${env.NODE_ENV}`,
  );
  new Logger("bootstrap").log(
    `Swagger UI: http://localhost:${env.PORT}/docs | OpenAPI: http://localhost:${env.PORT}/openapi.json`,
  );

  if (env.MONITORING_ENABLED) {
    void telegramBot.registerBotCommands().catch(() => undefined);
    void monitoringAlerts
      .recordEvent({
        severity: "INFO",
        category: "SYSTEM",
        service: "Eventis API",
        title: "API Server Started",
        description: `Eventis API listening on :${env.PORT} (${env.NODE_ENV})`,
        notify: false,
      })
      .catch(() => undefined);
  }
}

void bootstrap();

function swaggerUiHtml(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Eventis API — Swagger UI</title><link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css"></head>
<body><div id="swagger-ui"></div><script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script><script>(async()=>{
  const spec=await(await fetch('/openapi.json')).json();
  window.ui=SwaggerUIBundle({
    spec,
    dom_id:'#swagger-ui',
    deepLinking:true,
    displayRequestDuration:true,
    persistAuthorization:true,
    filter:true
  });
})();</script></body></html>`;
}
