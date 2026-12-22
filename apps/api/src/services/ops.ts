import { sql } from "drizzle-orm";
import type { Db } from "../db";
import { merchantJobSummary } from "./jobs";
import { trialBalance } from "./ledger";
import { latestReconciliationSummary } from "./reconciliation";

export interface OutboxLag {
  pending_count: number;
  failed_count: number;
  dead_count: number;
  oldest_pending_at: string | null;
  oldest_pending_age_seconds: number | null;
}

export interface WorkerHeartbeat {
  worker_id: string;
  last_seen_at: string;
  last_poll_at: string;
  age_seconds: number;
}

export interface OpsStatus {
  outbox: OutboxLag;
  jobs: ReturnType<typeof merchantJobSummary>;
  worker: {
    /** Whether this API process has the in-process worker enabled. */
    enabled: boolean;
    /** Alias for enabled (split deployments may run a separate worker process). */
    enabled_in_process: boolean;
    heartbeats: WorkerHeartbeat[];
    stale: boolean;
  };
  ledger: {
    balanced: boolean;
    debits_minor: number;
    credits_minor: number;
  };
  reconciliation: {
    last_run_at: string | null;
    unresolved_mismatches: number | null;
    status: string;
  };
}

function secondsSince(iso: string, nowMs: number): number {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return 0;
  return Math.max(0, Math.floor((nowMs - ms) / 1000));
}

export function recordWorkerHeartbeat(
  db: Db,
  workerId: string,
  at = new Date().toISOString(),
): void {
  db.run(sql`
    INSERT INTO worker_heartbeats (worker_id, last_seen_at, last_poll_at, updated_at)
    VALUES (${workerId}, ${at}, ${at}, ${at})
    ON CONFLICT(worker_id) DO UPDATE SET
      last_seen_at = excluded.last_seen_at,
      last_poll_at = excluded.last_poll_at,
      updated_at = excluded.updated_at
  `);
}

export function listWorkerHeartbeats(
  db: Db,
  nowMs = Date.now(),
): WorkerHeartbeat[] {
  const rows = db.all<{
    worker_id: string;
    last_seen_at: string;
    last_poll_at: string;
  }>(sql`
    SELECT worker_id, last_seen_at, last_poll_at
    FROM worker_heartbeats
    ORDER BY last_seen_at DESC
  `);
  return rows.map((row) => ({
    ...row,
    age_seconds: secondsSince(row.last_seen_at, nowMs),
  }));
}

export function outboxLag(
  db: Db,
  merchantId: string,
  nowMs = Date.now(),
): OutboxLag {
  const counts = db.all<{ status: string; count: number }>(sql`
    SELECT status, COUNT(*) as count
    FROM webhook_events
    WHERE merchant_id = ${merchantId}
      AND status IN ('pending', 'failed', 'partially_delivered', 'dead')
    GROUP BY status
  `);

  let pending = 0;
  let failed = 0;
  let dead = 0;
  for (const row of counts) {
    const value = Number(row.count);
    if (row.status === "pending" || row.status === "partially_delivered")
      pending += value;
    else if (row.status === "failed") failed += value;
    else if (row.status === "dead") dead += value;
  }

  const oldest = db.get<{ created_at: string }>(sql`
    SELECT created_at
    FROM webhook_events
    WHERE merchant_id = ${merchantId}
      AND status IN ('pending', 'failed', 'partially_delivered')
    ORDER BY created_at ASC
    LIMIT 1
  `);

  return {
    pending_count: pending,
    failed_count: failed,
    dead_count: dead,
    oldest_pending_at: oldest?.created_at ?? null,
    oldest_pending_age_seconds: oldest
      ? secondsSince(oldest.created_at, nowMs)
      : null,
  };
}

export function opsStatus(
  db: Db,
  merchantId: string,
  options: {
    workerEnabled: boolean;
    nowMs?: number;
    staleAfterSeconds?: number;
  },
): OpsStatus {
  const nowMs = options.nowMs ?? Date.now();
  const staleAfterSeconds = options.staleAfterSeconds ?? 30;
  const heartbeats = listWorkerHeartbeats(db, nowMs);
  const hasHeartbeats = heartbeats.length > 0;
  const allHeartbeatsStale =
    hasHeartbeats &&
    heartbeats.every((heartbeat) => heartbeat.age_seconds > staleAfterSeconds);
  // In split deployments the API process may have worker disabled while a
  // separate worker process is healthy. Mark stale when this process expects a
  // worker but none has reported, or when any reported heartbeats are all old.
  const stale = options.workerEnabled
    ? !hasHeartbeats || allHeartbeatsStale
    : allHeartbeatsStale;

  return {
    outbox: outboxLag(db, merchantId, nowMs),
    jobs: merchantJobSummary(db, merchantId),
    worker: {
      enabled: options.workerEnabled,
      enabled_in_process: options.workerEnabled,
      heartbeats,
      stale,
    },
    ledger: trialBalance(db, merchantId),
    reconciliation: latestReconciliationSummary(db, merchantId),
  };
}

export interface GlobalOpsMetrics {
  outbox_pending: number;
  outbox_failed: number;
  outbox_dead: number;
  outbox_oldest_age_seconds: number | null;
  jobs_active: number;
  jobs_dead: number;
  worker_heartbeat_age_seconds: number | null;
  ledger_unbalanced_merchants: number;
  /** Sum of unresolved mismatches from latest reconciliation run per merchant. */
  reconciliation_unresolved_mismatches: number;
}

export function globalOpsMetrics(db: Db, nowMs = Date.now()): GlobalOpsMetrics {
  const outbox = db.all<{
    status: string;
    count: number;
    oldest: string | null;
  }>(sql`
    SELECT status, COUNT(*) as count, MIN(created_at) as oldest
    FROM webhook_events
    WHERE status IN ('pending', 'failed', 'partially_delivered', 'dead')
    GROUP BY status
  `);

  let pending = 0;
  let failed = 0;
  let dead = 0;
  let oldest: string | null = null;
  for (const row of outbox) {
    const value = Number(row.count);
    if (row.status === "pending" || row.status === "partially_delivered")
      pending += value;
    else if (row.status === "failed") failed += value;
    else if (row.status === "dead") dead += value;
    if (
      (row.status === "pending" ||
        row.status === "failed" ||
        row.status === "partially_delivered") &&
      row.oldest
    ) {
      if (!oldest || row.oldest < oldest) oldest = row.oldest;
    }
  }

  const jobs = db.all<{ status: string; count: number }>(sql`
    SELECT status, COUNT(*) as count
    FROM jobs
    WHERE status IN ('pending', 'retrying', 'running', 'dead')
    GROUP BY status
  `);
  let active = 0;
  let deadJobs = 0;
  for (const row of jobs) {
    const value = Number(row.count);
    if (row.status === "dead") deadJobs += value;
    else active += value;
  }

  const heartbeat = db.get<{ last_seen_at: string }>(sql`
    SELECT last_seen_at FROM worker_heartbeats ORDER BY last_seen_at DESC LIMIT 1
  `);

  // Ledger balance per merchant (cheap at PayFlow scale).
  const unbalanced = db.get<{ count: number }>(sql`
    SELECT COUNT(*) as count
    FROM (
      SELECT accounts.merchant_id as merchant_id,
             SUM(CASE WHEN ledger_entries.direction = 'debit' THEN ledger_entries.amount_minor ELSE 0 END) as debits,
             SUM(CASE WHEN ledger_entries.direction = 'credit' THEN ledger_entries.amount_minor ELSE 0 END) as credits
      FROM ledger_entries
      INNER JOIN accounts ON accounts.id = ledger_entries.account_id
      WHERE accounts.merchant_id IS NOT NULL
      GROUP BY accounts.merchant_id
      HAVING debits <> credits
    )
  `);

  // Latest reconciliation run per merchant (tie-break by id): sum unresolved
  // mismatches. A correlated lookup avoids double-counting when two runs share
  // the same millisecond timestamp.
  const reconRows = db.all<{ summary: string | null; mismatch_count: number }>(
    sql`
      SELECT rr.summary as summary, rr.mismatch_count as mismatch_count
      FROM reconciliation_runs rr
      WHERE rr.id = (
        SELECT latest.id
        FROM reconciliation_runs latest
        WHERE latest.merchant_id = rr.merchant_id
        ORDER BY latest.created_at DESC, latest.id DESC
        LIMIT 1
      )
    `,
  );
  let unresolvedMismatches = 0;
  for (const row of reconRows) {
    if (row.summary) {
      try {
        const parsed = JSON.parse(row.summary) as {
          unresolved_mismatches?: number;
        };
        unresolvedMismatches +=
          typeof parsed.unresolved_mismatches === "number"
            ? parsed.unresolved_mismatches
            : Number(row.mismatch_count ?? 0);
        continue;
      } catch {
        // fall through
      }
    }
    unresolvedMismatches += Number(row.mismatch_count ?? 0);
  }

  return {
    outbox_pending: pending,
    outbox_failed: failed,
    outbox_dead: dead,
    outbox_oldest_age_seconds: oldest ? secondsSince(oldest, nowMs) : null,
    jobs_active: active,
    jobs_dead: deadJobs,
    worker_heartbeat_age_seconds: heartbeat
      ? secondsSince(heartbeat.last_seen_at, nowMs)
      : null,
    ledger_unbalanced_merchants: Number(unbalanced?.count ?? 0),
    reconciliation_unresolved_mismatches: unresolvedMismatches,
  };
}

export function renderPrometheusMetrics(metrics: GlobalOpsMetrics): string {
  const lines: string[] = [
    "# HELP payflow_outbox_pending_events Pending or partially delivered webhook events.",
    "# TYPE payflow_outbox_pending_events gauge",
    `payflow_outbox_pending_events ${metrics.outbox_pending}`,
    "# HELP payflow_outbox_failed_events Failed webhook events awaiting retry.",
    "# TYPE payflow_outbox_failed_events gauge",
    `payflow_outbox_failed_events ${metrics.outbox_failed}`,
    "# HELP payflow_outbox_dead_events Dead webhook events.",
    "# TYPE payflow_outbox_dead_events gauge",
    `payflow_outbox_dead_events ${metrics.outbox_dead}`,
    "# HELP payflow_outbox_oldest_age_seconds Age of the oldest pending/failed webhook event.",
    "# TYPE payflow_outbox_oldest_age_seconds gauge",
    `payflow_outbox_oldest_age_seconds ${metrics.outbox_oldest_age_seconds ?? -1}`,
    "# HELP payflow_jobs_active Active jobs (pending/retrying/running).",
    "# TYPE payflow_jobs_active gauge",
    `payflow_jobs_active ${metrics.jobs_active}`,
    "# HELP payflow_jobs_dead Dead jobs.",
    "# TYPE payflow_jobs_dead gauge",
    `payflow_jobs_dead ${metrics.jobs_dead}`,
    "# HELP payflow_worker_heartbeat_age_seconds Age of most recent worker heartbeat.",
    "# TYPE payflow_worker_heartbeat_age_seconds gauge",
    `payflow_worker_heartbeat_age_seconds ${metrics.worker_heartbeat_age_seconds ?? -1}`,
    "# HELP payflow_ledger_unbalanced_merchants Merchants with unbalanced ledgers (should be 0).",
    "# TYPE payflow_ledger_unbalanced_merchants gauge",
    `payflow_ledger_unbalanced_merchants ${metrics.ledger_unbalanced_merchants}`,
    "# HELP payflow_reconciliation_unresolved_mismatches Unresolved mismatches from latest reconciliation run per merchant.",
    "# TYPE payflow_reconciliation_unresolved_mismatches gauge",
    `payflow_reconciliation_unresolved_mismatches ${metrics.reconciliation_unresolved_mismatches}`,
  ];
  return lines.join("\n") + "\n";
}
