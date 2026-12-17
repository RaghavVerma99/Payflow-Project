import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { errors } from "../domain";
import { ERROR_RESPONSES } from "../schemas";
import {
  getReconciliationRun,
  listReconciliationRuns,
  runReconciliation,
} from "../services/reconciliation";

const ReconciliationRunSchema = z.object({
  id: z.string(),
  merchant_id: z.string(),
  window_from: z.string(),
  window_to: z.string(),
  status: z.string(),
  checked_count: z.number().int(),
  mismatch_count: z.number().int(),
  summary: z.unknown().nullable(),
  created_at: z.string(),
  finished_at: z.string().nullable(),
});

const ReconciliationMismatchSchema = z.object({
  id: z.string(),
  run_id: z.string(),
  merchant_id: z.string(),
  category: z.string(),
  source_type: z.string().nullable(),
  source_id: z.string().nullable(),
  gateway_event_id: z.string().nullable(),
  expected_minor: z.number().int().nullable(),
  actual_minor: z.number().int().nullable(),
  details: z.string().nullable(),
  created_at: z.string(),
});

const RunBody = z.object({
  window_from: z.string().min(1),
  window_to: z.string().min(1),
  grace_seconds: z.coerce.number().int().min(0).max(3600).optional(),
});

function parseSummary(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function serializeRun(run: {
  id: string;
  merchantId: string;
  windowFrom: string;
  windowTo: string;
  status: string;
  checkedCount: number;
  mismatchCount: number;
  summary: string | null;
  createdAt: string;
  finishedAt: string | null;
}) {
  return {
    id: run.id,
    merchant_id: run.merchantId,
    window_from: run.windowFrom,
    window_to: run.windowTo,
    status: run.status,
    checked_count: run.checkedCount,
    mismatch_count: run.mismatchCount,
    summary: parseSummary(run.summary),
    created_at: run.createdAt,
    finished_at: run.finishedAt,
  };
}

export const reconciliationRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    "/v1/reconciliation/runs",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "createReconciliationRun",
        tags: ["Operations"],
        summary: "Run gateway-to-ledger reconciliation",
        description:
          "Compares gateway settlement facts to posted ledger journals for the merchant window. Report-only; never mutates ledger entries.",
        body: RunBody,
        response: {
          201: z.object({
            run: ReconciliationRunSchema,
            mismatches: z.array(ReconciliationMismatchSchema),
          }),
          ...ERROR_RESPONSES,
        },
      },
    },
    async (request, reply) => {
      try {
        const report = runReconciliation(app.db, {
          merchantId: request.merchant.id,
          windowFrom: request.body.window_from,
          windowTo: request.body.window_to,
          graceSeconds:
            request.body.grace_seconds ?? app.config.reconciliationGraceSeconds,
        });
        return reply.code(201).send({
          run: serializeRun(report.run),
          mismatches: report.mismatches.map((m) => ({
            id: m.id,
            run_id: m.runId,
            merchant_id: m.merchantId,
            category: m.category,
            source_type: m.sourceType,
            source_id: m.sourceId,
            gateway_event_id: m.gatewayEventId,
            expected_minor: m.expectedMinor,
            actual_minor: m.actualMinor,
            details: m.details,
            created_at: m.createdAt,
          })),
        });
      } catch (error) {
        if (
          error instanceof Error &&
          error.message.startsWith("Invalid window_")
        ) {
          throw errors.invalid(error.message);
        }
        if (error instanceof Error && error.message.includes("window_from")) {
          throw errors.invalid(error.message);
        }
        throw error;
      }
    },
  );

  app.get(
    "/v1/reconciliation/runs",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "listReconciliationRuns",
        tags: ["Operations"],
        summary: "List reconciliation runs",
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(20),
        }),
        response: {
          200: z.object({ data: z.array(ReconciliationRunSchema) }),
          ...ERROR_RESPONSES,
        },
      },
    },
    async (request) => ({
      data: listReconciliationRuns(
        app.db,
        request.merchant.id,
        request.query.limit,
      ).map(serializeRun),
    }),
  );

  app.get(
    "/v1/reconciliation/runs/:id",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "getReconciliationRun",
        tags: ["Operations"],
        summary: "Get a reconciliation run and mismatches",
        params: z.object({ id: z.string() }),
        response: {
          200: z.object({
            run: ReconciliationRunSchema,
            mismatches: z.array(ReconciliationMismatchSchema),
          }),
          ...ERROR_RESPONSES,
        },
      },
    },
    async (request) => {
      const report = getReconciliationRun(
        app.db,
        request.merchant.id,
        request.params.id,
      );
      if (!report) throw errors.notFound("Reconciliation run");
      return {
        run: serializeRun(report.run),
        mismatches: report.mismatches.map((m) => ({
          id: m.id,
          run_id: m.runId,
          merchant_id: m.merchantId,
          category: m.category,
          source_type: m.sourceType,
          source_id: m.sourceId,
          gateway_event_id: m.gatewayEventId,
          expected_minor: m.expectedMinor,
          actual_minor: m.actualMinor,
          details: m.details,
          created_at: m.createdAt,
        })),
      };
    },
  );
};
