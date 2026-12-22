import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../db";
import {
  gatewayEvents,
  reconciliationMismatches,
  reconciliationRuns,
  type ReconciliationMismatchRow,
  type ReconciliationRunRow,
} from "../schema";
import { newId, nowIso } from "../domain";

export type ReconciliationCategory =
  | "missing_journal"
  | "orphan_journal"
  | "amount_mismatch"
  | "currency_mismatch"
  | "duplicate_gateway_event"
  | "unmatched_pending";

interface JournalSummary {
  sourceType: string;
  sourceId: string;
  currency: string;
  amountMinor: number;
  createdAt: string;
}

interface GatewayFact {
  id: string;
  gatewayEventId: string;
  sourceType: string;
  sourceId: string;
  type: string;
  amountMinor: number;
  currency: string;
  occurredAt: string;
}

export interface ReconciliationReport {
  run: ReconciliationRunRow;
  mismatches: ReconciliationMismatchRow[];
}

function parseIso(value: string, label: string): string {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new Error(`Invalid ${label}: ${value}`);
  return new Date(ms).toISOString();
}

function loadJournalSummaries(
  db: Db,
  merchantId: string,
  windowFrom: string,
  windowTo: string,
): JournalSummary[] {
  const rows = db.all<{
    source_type: string;
    source_id: string;
    currency: string;
    amount_minor: number;
    created_at: string;
  }>(sql`
    SELECT
      lt.source_type as source_type,
      lt.source_id as source_id,
      lt.currency as currency,
      CAST(SUM(CASE WHEN le.direction = 'debit' THEN le.amount_minor ELSE 0 END) AS INTEGER) as amount_minor,
      lt.created_at as created_at
    FROM ledger_transactions lt
    INNER JOIN ledger_entries le ON le.transaction_id = lt.id
    INNER JOIN accounts a ON a.id = le.account_id
    WHERE a.merchant_id = ${merchantId}
      AND lt.source_type IN ('payment', 'refund', 'payout', 'dispute')
      AND lt.created_at >= ${windowFrom}
      AND lt.created_at <= ${windowTo}
    GROUP BY lt.id, lt.source_type, lt.source_id, lt.currency, lt.created_at
  `);

  return rows.map((row) => ({
    sourceType: row.source_type,
    sourceId: row.source_id,
    currency: row.currency,
    amountMinor: Number(row.amount_minor),
    createdAt: row.created_at,
  }));
}

function loadGatewayFacts(
  db: Db,
  merchantId: string,
  windowFrom: string,
  windowTo: string,
): GatewayFact[] {
  const rows = db
    .select()
    .from(gatewayEvents)
    .where(
      and(
        eq(gatewayEvents.merchantId, merchantId),
        sql`${gatewayEvents.occurredAt} >= ${windowFrom}`,
        sql`${gatewayEvents.occurredAt} <= ${windowTo}`,
      ),
    )
    .all();

  return rows.map((row) => ({
    id: row.id,
    gatewayEventId: row.gatewayEventId,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    type: row.type,
    amountMinor: row.amountMinor,
    currency: row.currency,
    occurredAt: row.occurredAt,
  }));
}

function mismatchRow(
  runId: string,
  merchantId: string,
  input: {
    category: ReconciliationCategory;
    sourceType?: string | null;
    sourceId?: string | null;
    gatewayEventId?: string | null;
    expectedMinor?: number | null;
    actualMinor?: number | null;
    details: string;
  },
): ReconciliationMismatchRow {
  return {
    id: newId("rcm"),
    runId,
    merchantId,
    category: input.category,
    sourceType: input.sourceType ?? null,
    sourceId: input.sourceId ?? null,
    gatewayEventId: input.gatewayEventId ?? null,
    expectedMinor: input.expectedMinor ?? null,
    actualMinor: input.actualMinor ?? null,
    details: input.details,
    createdAt: nowIso(),
  };
}

export function runReconciliation(
  db: Db,
  input: {
    merchantId: string;
    windowFrom: string;
    windowTo: string;
    graceSeconds?: number;
  },
): ReconciliationReport {
  const windowFrom = parseIso(input.windowFrom, "window_from");
  const windowTo = parseIso(input.windowTo, "window_to");
  if (Date.parse(windowFrom) > Date.parse(windowTo)) {
    throw new Error("window_from must not be later than window_to");
  }
  const graceSeconds = input.graceSeconds ?? 30;
  const now = nowIso();
  const nowMs = Date.parse(now);
  const runId = newId("rcr");

  db.insert(reconciliationRuns)
    .values({
      id: runId,
      merchantId: input.merchantId,
      windowFrom,
      windowTo,
      status: "running",
      checkedCount: 0,
      mismatchCount: 0,
      summary: null,
      createdAt: now,
      finishedAt: null,
    } satisfies ReconciliationRunRow)
    .run();

  try {
    return db.transaction((tx) => {
      const t = tx as unknown as Db;
      const facts = loadGatewayFacts(t, input.merchantId, windowFrom, windowTo);
      const journals = loadJournalSummaries(
        t,
        input.merchantId,
        windowFrom,
        windowTo,
      );

      const journalsBySource = new Map<string, JournalSummary[]>();
      for (const journal of journals) {
        const key = `${journal.sourceType}:${journal.sourceId}`;
        const list = journalsBySource.get(key) ?? [];
        list.push(journal);
        journalsBySource.set(key, list);
      }

      const factsBySource = new Map<string, GatewayFact[]>();
      for (const fact of facts) {
        const key = `${fact.sourceType}:${fact.sourceId}`;
        const list = factsBySource.get(key) ?? [];
        list.push(fact);
        factsBySource.set(key, list);
      }

      const mismatches: ReconciliationMismatchRow[] = [];
      let checked = 0;

      for (const [key, sourceFacts] of factsBySource.entries()) {
        checked += 1;
        const [sourceType, sourceId] = key.split(":");
        const sourceJournals = journalsBySource.get(key) ?? [];

        if (sourceFacts.length > 1) {
          mismatches.push(
            mismatchRow(runId, input.merchantId, {
              category: "duplicate_gateway_event",
              sourceType,
              sourceId,
              details: `${sourceFacts.length} gateway facts found for ${sourceType}:${sourceId}`,
            }),
          );
        }

        const fact = [...sourceFacts]
          .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))
          .at(-1)!;
        const ageSeconds = Math.max(
          0,
          Math.floor((nowMs - Date.parse(fact.occurredAt)) / 1000),
        );

        if (sourceJournals.length === 0) {
          if (ageSeconds <= graceSeconds) {
            mismatches.push(
              mismatchRow(runId, input.merchantId, {
                category: "unmatched_pending",
                sourceType,
                sourceId,
                gatewayEventId: fact.gatewayEventId,
                expectedMinor: fact.amountMinor,
                details: `Gateway fact is within grace window (${ageSeconds}s <= ${graceSeconds}s) and has no journal yet`,
              }),
            );
          } else {
            mismatches.push(
              mismatchRow(runId, input.merchantId, {
                category: "missing_journal",
                sourceType,
                sourceId,
                gatewayEventId: fact.gatewayEventId,
                expectedMinor: fact.amountMinor,
                details: `No ledger journal found for settled gateway fact ${fact.gatewayEventId}`,
              }),
            );
          }
          continue;
        }

        const journalAmount = sourceJournals.reduce(
          (sum, j) => sum + j.amountMinor,
          0,
        );
        const journalCurrency = sourceJournals[0].currency;

        if (journalAmount !== fact.amountMinor) {
          mismatches.push(
            mismatchRow(runId, input.merchantId, {
              category: "amount_mismatch",
              sourceType,
              sourceId,
              gatewayEventId: fact.gatewayEventId,
              expectedMinor: fact.amountMinor,
              actualMinor: journalAmount,
              details: `Gateway amount ${fact.amountMinor} does not match journal amount ${journalAmount}`,
            }),
          );
        }

        if (journalCurrency !== fact.currency) {
          mismatches.push(
            mismatchRow(runId, input.merchantId, {
              category: "currency_mismatch",
              sourceType,
              sourceId,
              gatewayEventId: fact.gatewayEventId,
              details: `Gateway currency ${fact.currency} does not match journal currency ${journalCurrency}`,
            }),
          );
        }
      }

      for (const [key, sourceJournals] of journalsBySource.entries()) {
        if (factsBySource.has(key)) continue;
        checked += 1;
        const [sourceType, sourceId] = key.split(":");
        const amount = sourceJournals.reduce(
          (sum, j) => sum + j.amountMinor,
          0,
        );
        mismatches.push(
          mismatchRow(runId, input.merchantId, {
            category: "orphan_journal",
            sourceType,
            sourceId,
            actualMinor: amount,
            details: `Ledger journal exists without a matching gateway fact for ${sourceType}:${sourceId}`,
          }),
        );
      }

      if (mismatches.length > 0) {
        t.insert(reconciliationMismatches).values(mismatches).run();
      }

      const summary = {
        checked,
        mismatches: mismatches.length,
        unresolved_mismatches: mismatches.filter(
          (m) => m.category !== "unmatched_pending",
        ).length,
        categories: mismatches.reduce<Record<string, number>>((acc, row) => {
          acc[row.category] = (acc[row.category] ?? 0) + 1;
          return acc;
        }, {}),
        window_from: windowFrom,
        window_to: windowTo,
        grace_seconds: graceSeconds,
      };

      const finishedAt = nowIso();
      t.update(reconciliationRuns)
        .set({
          status: "completed",
          checkedCount: checked,
          mismatchCount: mismatches.length,
          summary: JSON.stringify(summary),
          finishedAt,
        })
        .where(eq(reconciliationRuns.id, runId))
        .run();

      const completed = t
        .select()
        .from(reconciliationRuns)
        .where(eq(reconciliationRuns.id, runId))
        .get()!;
      return { run: completed, mismatches };
    });
  } catch (error) {
    db.update(reconciliationRuns)
      .set({
        status: "failed",
        summary: JSON.stringify({ error: String(error) }),
        finishedAt: nowIso(),
      })
      .where(eq(reconciliationRuns.id, runId))
      .run();
    throw error;
  }
}

export function listReconciliationRuns(
  db: Db,
  merchantId: string,
  limit = 20,
): ReconciliationRunRow[] {
  return db
    .select()
    .from(reconciliationRuns)
    .where(eq(reconciliationRuns.merchantId, merchantId))
    .orderBy(sql`${reconciliationRuns.createdAt} desc`)
    .limit(limit)
    .all();
}

export function getReconciliationRun(
  db: Db,
  merchantId: string,
  runId: string,
): ReconciliationReport | null {
  const run = db
    .select()
    .from(reconciliationRuns)
    .where(
      and(
        eq(reconciliationRuns.id, runId),
        eq(reconciliationRuns.merchantId, merchantId),
      ),
    )
    .get();
  if (!run) return null;
  const mismatches = db
    .select()
    .from(reconciliationMismatches)
    .where(eq(reconciliationMismatches.runId, runId))
    .orderBy(sql`${reconciliationMismatches.createdAt} asc`)
    .all();
  return { run, mismatches };
}

export function latestReconciliationSummary(db: Db, merchantId: string) {
  const run = db
    .select()
    .from(reconciliationRuns)
    .where(eq(reconciliationRuns.merchantId, merchantId))
    .orderBy(
      sql`${reconciliationRuns.createdAt} desc, ${reconciliationRuns.id} desc`,
    )
    .limit(1)
    .get();
  if (!run) {
    return {
      last_run_at: null,
      unresolved_mismatches: null,
      status: "not_run" as const,
    };
  }
  let unresolved: number | null = null;
  if (run.summary) {
    try {
      const parsed = JSON.parse(run.summary) as {
        unresolved_mismatches?: number;
      };
      unresolved =
        typeof parsed.unresolved_mismatches === "number"
          ? parsed.unresolved_mismatches
          : run.mismatchCount;
    } catch {
      unresolved = run.mismatchCount;
    }
  } else {
    unresolved = run.mismatchCount;
  }
  return {
    last_run_at: run.finishedAt ?? run.createdAt,
    unresolved_mismatches: unresolved,
    status: run.status,
  };
}
