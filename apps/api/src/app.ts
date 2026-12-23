import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { existsSync } from "node:fs";
import path from "node:path";
import { loadConfig, type AppConfig } from "./config";
import { createDb } from "./db";
import { AppError, errors, newId } from "./domain";
import type { MerchantContext } from "./types";
import { demoRoutes } from "./routes/demo";
import { healthRoutes } from "./routes/health";
import { metaRoutes } from "./routes/meta";
import { methodRoutes } from "./routes/methods";
import { opsRoutes } from "./routes/ops";
import { paymentRoutes } from "./routes/payments";
import { reconciliationRoutes } from "./routes/reconciliation";
import { platformRoutes } from "./routes/platform";
import { readRoutes } from "./routes/read";
import { refundRoutes } from "./routes/refunds";
import { treasuryRoutes } from "./routes/treasury";
import { webhookRoutes } from "./routes/webhooks";
import { applyOpenApiExamples } from "./openapi-examples";
import { resolveApiKey } from "./services/auth";
import { API_DESCRIPTION, API_TAGS, API_TITLE, API_VERSION } from "./version";
import { touchApiKey } from "./services/api-keys";
import "./types";

export interface CreateAppOptions {
  config?: Partial<AppConfig>;
  dbPath?: string;
  serveStatic?: boolean;
}

export function createApp(options: CreateAppOptions = {}): FastifyInstance {
  const config = loadConfig(options.config);
  const handle = createDb(options.dbPath ?? config.dbPath);

  const app = Fastify({
    logger:
      config.logLevel === "silent"
        ? false
        : {
            level: config.logLevel,
            name: "payflow",
            redact: {
              paths: [
                "req.headers.authorization",
                "req.headers.x-demo-reset-token",
                "req.headers.cookie",
                "headers.authorization",
                "headers.x-demo-reset-token",
                "headers.cookie",
                "body.secret",
                "body.api_key",
              ],
              censor: "[REDACTED]",
            },
          },
    genReqId: (request) =>
      (request.headers["x-request-id"] as string | undefined) ?? newId("req"),
    requestIdHeader: "x-request-id",
    logController: new LogController({
      requestIdLogLabel: "request_id",
      disableRequestLogging: config.env === "test",
    }),
    trustProxy: config.env === "production",
    bodyLimit: 1024 * 1024,
  });

  app.decorate("db", handle.db);
  app.decorate("sqlite", handle.sqlite);
  app.decorate("config", config);
  app.decorateRequest("merchant", null as unknown as MerchantContext);

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.decorate(
    "authenticate",
    async (request: FastifyRequest, _reply: FastifyReply) => {
      const header = request.headers.authorization;
      if (!header || !header.startsWith("Bearer ")) {
        throw errors.unauthorized();
      }
      const raw = header.slice("Bearer ".length).trim();
      const merchant = resolveApiKey(handle.db, raw, config.apiKeyPepper);
      if (!merchant) throw errors.unauthorized();
      request.merchant = merchant;
      touchApiKey(handle.db, merchant.keyId);
    },
  );

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("x-request-id", request.id);
    reply.header("x-payflow-api-version", API_VERSION);
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    const fastifyError = error as {
      statusCode?: number;
      code?: string;
      message: string;
    };

    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.code(400).send({
        error: {
          code: "validation_error",
          message: "Request validation failed.",
          details: error.validation,
          request_id: request.id,
        },
      });
    }

    if (isResponseSerializationError(error)) {
      request.log.error({ err: error }, "response.serialization_failed");
      return reply.code(500).send({
        error: {
          code: "response_serialization_error",
          message: "The response did not match its schema.",
          request_id: request.id,
        },
      });
    }

    if (error instanceof AppError) {
      return reply.code(error.status).send({
        error: {
          code: error.code,
          message: error.message,
          request_id: request.id,
        },
      });
    }

    const status = fastifyError.statusCode ?? 500;
    if (status >= 500) {
      request.log.error({ err: error }, "request.failed");
    }

    return reply.code(status).send({
      error: {
        code:
          status >= 500
            ? "internal_error"
            : (fastifyError.code ?? "request_error"),
        message:
          status >= 500
            ? "An unexpected error occurred."
            : fastifyError.message,
        request_id: request.id,
      },
    });
  });

  void app.register(cors, { origin: config.corsOrigin });
  void app.register(helmet, { contentSecurityPolicy: false });
  void app.register(rateLimit, {
    max: config.rateLimitMax,
    timeWindow: "1 minute",
    allowList: [],
    keyGenerator: (request) => {
      const forwarded = request.headers["x-forwarded-for"];
      if (config.env === "production" && Array.isArray(forwarded)) {
        return forwarded[0].split(",")[0].trim();
      }
      if (config.env === "production" && typeof forwarded === "string") {
        return forwarded.split(",")[0].trim();
      }
      return request.ip;
    },
  });
  void app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: API_TITLE,
        version: API_VERSION,
        description: API_DESCRIPTION,
        contact: {
          name: "PayFlow simulator",
          url: "https://example.invalid/payflow",
        },
        license: { name: "UNLICENSED" },
      },
      servers: [
        { url: "/", description: "Current host" },
        { url: "http://localhost:4000", description: "Local development" },
      ],
      tags: API_TAGS,
      components: {
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            description: "Merchant API key, for example `sk_test_...`",
          },
        },
      },
      security: [{ bearerAuth: [] }],
    },
    transform: (input) => {
      const transformed = jsonSchemaTransform(input);
      const schema = transformed?.schema ?? input.schema;
      return { ...transformed, schema: applyOpenApiExamples(schema) };
    },
  });
  void app.register(swaggerUi, {
    routePrefix: "/docs",
    uiConfig: {
      docExpansion: "list",
      deepLinking: true,
      persistAuthorization: true,
    },
    staticCSP: false,
  });

  void app.register(healthRoutes);
  void app.register(demoRoutes);
  void app.register(metaRoutes);
  void app.register(paymentRoutes);
  void app.register(refundRoutes);
  void app.register(methodRoutes);
  void app.register(treasuryRoutes);
  void app.register(webhookRoutes);
  void app.register(platformRoutes);
  void app.register(opsRoutes);
  void app.register(reconciliationRoutes);
  void app.register(readRoutes);

  const serveStatic = options.serveStatic ?? config.env !== "test";

  const webDist = path.resolve(import.meta.dirname, "../../web/dist");
  const hasWebBuild = serveStatic && existsSync(webDist);

  if (hasWebBuild) {
    void app.register(fastifyStatic, {
      root: webDist,
      prefix: "/",
      wildcard: false,
    });
  }

  app.setNotFoundHandler((request, reply) => {
    const url = request.raw.url ?? "";
    const isApi =
      url.startsWith("/v1") ||
      url.startsWith("/health") ||
      url.startsWith("/metrics") ||
      url.startsWith("/docs") ||
      url.startsWith("/openapi") ||
      url.startsWith("/_sink");

    if (!isApi && hasWebBuild) {
      return reply.sendFile("index.html");
    }

    return reply.code(404).send({
      error: {
        code: "not_found",
        message: `Route ${request.method} ${url} not found.`,
        request_id: request.id,
      },
    });
  });

  app.addHook("onClose", async () => {
    handle.close();
  });

  return app;
}
