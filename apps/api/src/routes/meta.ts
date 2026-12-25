import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  OUTCOME_DISTRIBUTIONS,
  SCENARIOS,
  WEBHOOK_EVENT_TYPES,
} from "../domain";
import { API_VERSION } from "../version";
import { ERROR_RESPONSES } from "../schemas";

const CapabilitiesSchema = z.object({
  object: z.literal("capabilities"),
  api_version: z.string(),
  environment: z.string(),
  merchant: z.object({ id: z.string(), name: z.string() }),
  resources: z.array(
    z.object({
      name: z.string(),
      summary: z.string(),
      endpoints: z.array(z.string()),
    }),
  ),
  simulator: z.object({
    scenarios: z.array(z.string()),
    outcome_distributions: z.record(z.string(), z.unknown()),
  }),
  webhooks: z.object({
    event_types: z.array(z.string()),
    signature_header: z.string(),
    signature_scheme: z.string(),
  }),
  limits: z.object({
    max_amount_minor: z.number().int(),
    default_page_size: z.number().int(),
    max_page_size: z.number().int(),
    rate_limit_per_minute: z.number().int(),
    idempotency_ttl_hours: z.number().int(),
    max_job_attempts: z.number().int(),
  }),
  error_codes: z.array(z.string()),
});

export const metaRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    "/v1",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "getCapabilities",
        tags: ["System"],
        summary: "Deployment capabilities",
        response: { 200: CapabilitiesSchema, ...ERROR_RESPONSES },
      },
    },
    async (request) => ({
      object: "capabilities" as const,
      api_version: API_VERSION,
      environment: app.config.env,
      merchant: { id: request.merchant.id, name: request.merchant.name },
      resources: [
        {
          name: "payments",
          summary: "Create and track simulated payments.",
          endpoints: [
            "POST /v1/payments",
            "GET /v1/payments",
            "GET /v1/payments/{id}",
            "POST /v1/payments/{id}/cancel",
          ],
        },
        {
          name: "refunds",
          summary: "Create and track refunds for succeeded payments.",
          endpoints: [
            "POST /v1/refunds",
            "GET /v1/refunds",
            "GET /v1/refunds/{id}",
            "POST /v1/refunds/{id}/cancel",
          ],
        },
        {
          name: "ledger",
          summary: "Accounts and posted journals.",
          endpoints: ["GET /v1/accounts", "GET /v1/ledger/journals"],
        },
        {
          name: "webhooks",
          summary: "Endpoints, events, and deliveries.",
          endpoints: [
            "POST /v1/webhook_endpoints",
            "GET /v1/webhook_endpoints",
            "POST /v1/webhook_endpoints/{id}/disable",
            "POST /v1/webhook_endpoints/{id}/enable",
            "GET /v1/webhook_events",
            "POST /v1/webhook_events/{id}/redeliver",
            "GET /v1/webhook_deliveries",
          ],
        },
        {
          name: "api_keys",
          summary: "Manage merchant API keys.",
          endpoints: [
            "POST /v1/api_keys",
            "GET /v1/api_keys",
            "POST /v1/api_keys/{id}/revoke",
          ],
        },
      ],
      simulator: {
        scenarios: [...SCENARIOS],
        outcome_distributions: OUTCOME_DISTRIBUTIONS,
      },
      webhooks: {
        event_types: [...WEBHOOK_EVENT_TYPES],
        signature_header: "x-payflow-signature",
        signature_scheme:
          "t=<unix-seconds>,v1=hmac_sha256(secret, `<timestamp>.<body>`)",
      },
      limits: {
        max_amount_minor: 1_000_000_000,
        default_page_size: app.config.defaultPageSize,
        max_page_size: app.config.maxPageSize,
        rate_limit_per_minute: app.config.rateLimitMax,
        idempotency_ttl_hours: app.config.idempotencyTtlHours,
        max_job_attempts: app.config.maxJobAttempts,
      },
      error_codes: [
        "unauthorized",
        "not_found",
        "validation_error",
        "invalid_request",
        "invalid_cursor",
        "invalid_scenario",
        "unsupported_currency",
        "idempotency_key_reused",
        "idempotency_in_progress",
        "payment_not_refundable",
        "payment_not_cancelable",
        "refund_not_cancelable",
        "refund_exceeds_remaining",
        "invalid_state_transition",
        "simulator_controls_disabled",
        "internal_error",
      ],
    }),
  );
};
