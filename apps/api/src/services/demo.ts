import { existsSync, readFileSync } from "node:fs";
import { eq, inArray, sql } from "drizzle-orm";
import { demoKeyPath } from "../config";
import type { Db } from "../db";
import { AppError } from "../domain";
import {
  accounts,
  disputes,
  gatewayEvents,
  idempotencyRecords,
  jobs,
  ledgerEntries,
  ledgerTransactions,
  paymentAttempts,
  paymentEvents,
  paymentMethods,
  payments,
  payouts,
  reconciliationMismatches,
  reconciliationRuns,
  refunds,
  webhookDeliveries,
  webhookEndpoints,
  webhookEvents,
} from "../schema";
import { seedDemo, seedPlatform } from "../seed";
import { resolveApiKey, type MerchantContextRow } from "./auth";

export interface DemoSession {
  apiKey: string;
  merchant: MerchantContextRow;
}

export interface DemoResetSummary {
  payments: number;
  refunds: number;
  methods: number;
  endpoints: number;
  disputes: number;
  payouts: number;
}

const LEDGER_DELETE_TRIGGERS = [
  "trg_ledger_entries_no_delete",
  "trg_ledger_tx_no_delete",
];

const LEDGER_TRIGGER_SQL = [
  `CREATE TRIGGER IF NOT EXISTS trg_ledger_entries_no_delete
   BEFORE DELETE ON ledger_entries
   BEGIN
     SELECT RAISE(ABORT, 'ledger entries are immutable');
   END`,
  `CREATE TRIGGER IF NOT EXISTS trg_ledger_tx_no_delete
   BEFORE DELETE ON ledger_transactions
   WHEN OLD.status = 'posted'
   BEGIN
     SELECT RAISE(ABORT, 'posted journals are immutable');
   END`,
];

export function loadDemoSession(
  db: Db,
  dbPath: string,
  pepper: string,
): DemoSession {
  const keyFile = demoKeyPath(dbPath);
  if (!existsSync(keyFile)) {
    throw new AppError(
      "demo_not_seeded",
      404,
      "No demo workspace found. Run `npm run seed` first.",
    );
  }

  let apiKey: string | undefined;
  try {
    apiKey = (JSON.parse(readFileSync(keyFile, "utf8")) as { api_key?: string })
      .api_key;
  } catch {
    apiKey = undefined;
  }

  if (!apiKey) {
    throw new AppError(
      "demo_not_seeded",
      404,
      "Demo key file is invalid. Re-run `npm run seed`.",
    );
  }

  const merchant = resolveApiKey(db, apiKey, pepper);
  if (!merchant) {
    throw new AppError(
      "demo_not_seeded",
      404,
      "The seeded demo key is no longer valid. Re-run `npm run seed`.",
    );
  }

  return { apiKey, merchant };
}

export function resetDemoWorkspace(
  db: Db,
  merchantId: string,
  options: { maxJobAttempts: number; port: number },
): DemoResetSummary {
  db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const paymentIds = t
        .select({ id: payments.id })
        .from(payments)
        .where(eq(payments.merchantId, merchantId))
        .all()
        .map((row) => row.id);
      const refundIds = t
        .select({ id: refunds.id })
        .from(refunds)
        .where(eq(refunds.merchantId, merchantId))
        .all()
        .map((row) => row.id);
      const payoutIds = t
        .select({ id: payouts.id })
        .from(payouts)
        .where(eq(payouts.merchantId, merchantId))
        .all()
        .map((row) => row.id);
      const disputeIds = t
        .select({ id: disputes.id })
        .from(disputes)
        .where(eq(disputes.merchantId, merchantId))
        .all()
        .map((row) => row.id);
      const accountIds = t
        .select({ id: accounts.id })
        .from(accounts)
        .where(eq(accounts.merchantId, merchantId))
        .all()
        .map((row) => row.id);
      const runIds = t
        .select({ id: reconciliationRuns.id })
        .from(reconciliationRuns)
        .where(eq(reconciliationRuns.merchantId, merchantId))
        .all()
        .map((row) => row.id);
      const eventIds = t
        .select({ id: webhookEvents.id })
        .from(webhookEvents)
        .where(eq(webhookEvents.merchantId, merchantId))
        .all()
        .map((row) => row.id);

      for (const trigger of LEDGER_DELETE_TRIGGERS) {
        t.run(sql.raw(`drop trigger if exists ${trigger}`));
      }

      // Dev sink is local/demo-only; clear it to avoid leaking stale payloads.
      t.run(sql.raw("delete from dev_sink"));

      t.delete(webhookDeliveries)
        .where(eq(webhookDeliveries.merchantId, merchantId))
        .run();
      t.delete(webhookEvents)
        .where(eq(webhookEvents.merchantId, merchantId))
        .run();
      t.delete(webhookEndpoints)
        .where(eq(webhookEndpoints.merchantId, merchantId))
        .run();

      if (accountIds.length > 0) {
        const entryTxIds = t
          .select({ id: ledgerEntries.transactionId })
          .from(ledgerEntries)
          .where(inArray(ledgerEntries.accountId, accountIds))
          .all()
          .map((row) => row.id);
        t.delete(ledgerEntries)
          .where(inArray(ledgerEntries.accountId, accountIds))
          .run();
        if (entryTxIds.length > 0) {
          t.delete(ledgerTransactions)
            .where(inArray(ledgerTransactions.id, entryTxIds))
            .run();
        }
      }

      t.delete(disputes).where(eq(disputes.merchantId, merchantId)).run();
      t.delete(refunds).where(eq(refunds.merchantId, merchantId)).run();
      t.delete(payouts).where(eq(payouts.merchantId, merchantId)).run();

      if (paymentIds.length > 0) {
        t.delete(paymentEvents)
          .where(inArray(paymentEvents.paymentId, paymentIds))
          .run();
        t.delete(paymentAttempts)
          .where(inArray(paymentAttempts.paymentId, paymentIds))
          .run();
      }
      t.delete(payments).where(eq(payments.merchantId, merchantId)).run();
      t.delete(paymentMethods)
        .where(eq(paymentMethods.merchantId, merchantId))
        .run();
      t.delete(idempotencyRecords)
        .where(eq(idempotencyRecords.merchantId, merchantId))
        .run();
      t.delete(gatewayEvents)
        .where(eq(gatewayEvents.merchantId, merchantId))
        .run();
      if (runIds.length > 0) {
        t.delete(reconciliationMismatches)
          .where(inArray(reconciliationMismatches.runId, runIds))
          .run();
      }
      t.delete(reconciliationRuns)
        .where(eq(reconciliationRuns.merchantId, merchantId))
        .run();

      // Jobs have no merchant_id; remove jobs tied to this merchant's aggregates.
      const aggregateIds = [
        merchantId,
        ...paymentIds,
        ...refundIds,
        ...payoutIds,
        ...disputeIds,
        ...eventIds,
      ];
      if (aggregateIds.length > 0) {
        t.delete(jobs).where(inArray(jobs.aggregateId, aggregateIds)).run();
      }

      t.delete(accounts).where(eq(accounts.merchantId, merchantId)).run();

      for (const statement of LEDGER_TRIGGER_SQL) {
        t.run(sql.raw(statement));
      }
    },
    { behavior: "immediate" },
  );

  return {
    ...seedDemo(db, merchantId, options.maxJobAttempts),
    ...seedPlatform(db, merchantId, options.port),
  };
}
