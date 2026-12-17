import { timingSafeEqual } from "node:crypto";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  globalOpsMetrics,
  opsStatus,
  renderPrometheusMetrics,
} from "../services/ops";
import { errors } from "../domain";
import { ERROR_RESPONSES } from "../schemas";

const OpsStatusSchema = z.object({
  outbox: z.object({
    pending_count: z.number().int(),
    failed_count: z.number().int(),
    dead_count: z.number().int(),
    oldest_pending_at: z.string().nullable(),
    oldest_pending_age_seconds: z.number().int().nullable(),
  }),
  jobs: z.object({
    by_status: z.record(z.string(), z.number().int()),
    oldest_active_at: z.string().nullable(),
    oldest_active_age_seconds: z.number().int().nullable(),
  }),
  worker: z.object({
    enabled: z.boolean(),
    stale: z.boolean(),
    heartbeats: z.array(
      z.object({
        worker_id: z.string(),
        last_seen_at: z.string(),
        last_poll_at: z.string(),
        age_seconds: z.number().int(),
      }),
    ),
  }),
  ledger: z.object({
    balanced: z.boolean(),
    debits_minor: z.number().int(),
    credits_minor: z.number().int(),
  }),
  reconciliation: z.object({
    last_run_at: z.string().nullable(),
    unresolved_mismatches: z.number().int().nullable(),
    status: z.literal("not_implemented"),
  }),
});

export const opsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    "/v1/ops/status",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "getOpsStatus",
        tags: ["Operations"],
        summary: "Operational status for outbox, jobs, worker, and ledger",
        description:
          "Merchant-scoped outbox and job metrics plus worker heartbeat and ledger balance. Reconciliation is a planned surface and currently reports not_implemented.",
        response: {
          200: OpsStatusSchema,
          ...ERROR_RESPONSES,
        },
      },
    },
    async (request) =>
      opsStatus(app.db, request.merchant.id, {
        workerEnabled: app.config.workerEnabled,
      }),
  );

  app.get(
    "/metrics",
    {
      schema: {
        operationId: "getMetrics",
        tags: ["System"],
        summary: "Prometheus metrics (guarded)",
        description:
          "Returns Prometheus-style metrics when PAYFLOW_METRICS_TOKEN is configured. Supply the token as `Authorization: Bearer <token>`.",
        security: [],
      },
    },
    async (request, reply) => {
      const token = app.config.metricsToken;
      if (!token) {
        throw errors.notFound("Route");
      }

      const header = request.headers.authorization;
      const provided = header?.startsWith("Bearer ")
        ? header.slice("Bearer ".length).trim()
        : "";
      const providedBuf = Buffer.from(provided);
      const tokenBuf = Buffer.from(token);
      if (
        providedBuf.length !== tokenBuf.length ||
        !timingSafeEqual(providedBuf, tokenBuf)
      ) {
        throw errors.unauthorized();
      }

      return reply
        .type("text/plain; version=0.0.4; charset=utf-8")
        .send(renderPrometheusMetrics(globalOpsMetrics(app.db)));
    },
  );
};
