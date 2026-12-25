import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { decodeCursor } from "../domain";
import {
  AccountsResponseSchema,
  JournalListSchema,
  ListJournalsQuery,
  MerchantSchema,
  OverviewSchema,
} from "../schemas";
import { ERROR_RESPONSES } from "../schemas";
import {
  accountSummaries,
  listJournals,
  trialBalance,
} from "../services/ledger";
import { payments, refunds } from "../schema";
import { serializePayment } from "../services/serializers";

export const readRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    "/v1/merchants/me",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "getMerchant",
        tags: ["Merchants"],
        summary: "Current merchant",
        response: {
          200: MerchantSchema,
          ...ERROR_RESPONSES,
        },
      },
    },
    async (request) => {
      return {
        object: "merchant" as const,
        id: request.merchant.id,
        name: request.merchant.name,
        environment: app.config.env,
      };
    },
  );

  app.get(
    "/v1/accounts",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "listAccounts",
        tags: ["Ledger"],
        summary: "Accounts and trial balance",
        response: {
          200: AccountsResponseSchema,
          ...ERROR_RESPONSES,
        },
      },
    },
    async (request) => {
      const data = accountSummaries(app.db, request.merchant.id);
      const trial = trialBalance(app.db, request.merchant.id);
      return {
        data,
        trial_balance: {
          ...trial,
          accounts: data,
        },
      };
    },
  );

  app.get(
    "/v1/ledger/journals",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "listJournals",
        tags: ["Ledger"],
        summary: "List posted journals",
        querystring: ListJournalsQuery(
          app.config.defaultPageSize,
          app.config.maxPageSize,
        ),
        response: {
          200: JournalListSchema,
          ...ERROR_RESPONSES,
        },
      },
    },
    async (request) => {
      const before = request.query.cursor
        ? decodeCursor(request.query.cursor)
        : undefined;
      const page = listJournals(app.db, request.merchant.id, {
        limit: request.query.limit,
        before,
      });
      return {
        ...page,
        data: page.data.map((j) => ({
          id: j.id,
          source_type: j.source_type,
          source_id: j.source_id,
          currency: j.currency,
          created_at: j.created_at,
          posted_at: j.created_at,
          entries: j.entries.map((e) => ({
            account_code: e.account_code,
            account_name: e.account_name,
            direction: e.direction,
            amount_minor: e.amount_minor,
            amount: (e.amount_minor / 100).toFixed(2),
            currency: j.currency,
          })),
        })),
      };
    },
  );

  app.get(
    "/v1/stats/overview",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "getOverview",
        tags: ["Analytics"],
        summary: "Dashboard overview",
        response: {
          200: OverviewSchema,
          ...ERROR_RESPONSES,
        },
      },
    },
    async (request) => {
      const merchantId = request.merchant.id;
      const byStatus = app.db
        .select({ status: payments.status, count: sql<number>`count(*)` })
        .from(payments)
        .where(eq(payments.merchantId, merchantId))
        .groupBy(payments.status)
        .all();

      const statusCounts = Object.fromEntries(
        byStatus.map((row) => [row.status, Number(row.count)]),
      );
      const total = Object.values(statusCounts).reduce((a, b) => a + b, 0);
      const succeeded = statusCounts.succeeded ?? 0;
      const failed = statusCounts.failed ?? 0;
      const processing =
        (statusCounts.created ?? 0) +
        (statusCounts.processing ?? 0) +
        (statusCounts.unknown ?? 0);

      const grossRow = app.db
        .select({
          gross: sql<number>`COALESCE(SUM(${payments.amountMinor}), 0)`,
          refunded: sql<number>`COALESCE(SUM(${payments.refundedMinor}), 0)`,
        })
        .from(payments)
        .where(
          and(
            eq(payments.merchantId, merchantId),
            sql`${payments.status} IN ('succeeded','partially_refunded','refunded')`,
          ),
        )
        .get();

      const refundRows = app.db
        .select({ status: refunds.status, count: sql<number>`count(*)` })
        .from(refunds)
        .where(eq(refunds.merchantId, merchantId))
        .groupBy(refunds.status)
        .all();
      const refundCounts = Object.fromEntries(
        refundRows.map((row) => [row.status, Number(row.count)]),
      );

      const recent = app.db
        .select()
        .from(payments)
        .where(eq(payments.merchantId, merchantId))
        .orderBy(desc(payments.createdAt), desc(payments.id))
        .limit(8)
        .all();

      const balance = trialBalance(app.db, merchantId);
      const accounts = accountSummaries(app.db, merchantId);

      return {
        merchant: { id: request.merchant.id, name: request.merchant.name },
        payments: {
          total,
          succeeded,
          failed,
          processing,
          by_status: statusCounts,
          success_rate: total > 0 ? Math.round((succeeded / total) * 100) : 0,
        },
        volume: {
          gross_minor: Number(grossRow?.gross ?? 0),
          refunded_minor: Number(grossRow?.refunded ?? 0),
          net_minor:
            Number(grossRow?.gross ?? 0) - Number(grossRow?.refunded ?? 0),
        },
        refunds: {
          total: Object.values(refundCounts).reduce((a, b) => a + b, 0),
          succeeded: refundCounts.succeeded ?? 0,
          by_status: refundCounts,
        },
        ledger: {
          balanced: balance.balanced,
          debits_minor: balance.debits_minor,
          credits_minor: balance.credits_minor,
          accounts,
        },
        recent_payments: recent.map((p) => serializePayment(p)),
      };
    },
  );
};
