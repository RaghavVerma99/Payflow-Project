import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { createDb } from "../../apps/api/src/db.ts";
import { createMerchant } from "../../apps/api/src/services/auth.ts";
import { runReconciliation } from "../../apps/api/src/services/reconciliation.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const TSX = resolve(ROOT, "node_modules/.bin/tsx");
const PEPPER = "loadtest-pepper";
const MAX_ERROR_RATE = 0.01;
const DEFAULT_DRAIN_TIMEOUT_MS = 600_000;
const THRESHOLDS_MS = { p50: 500, p95: 1500, p99: 3000 };
const MIN_ACHIEVED_RATE_RATIO = 0.95;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

function validateDuration(value: string): string {
  if (!/^(\d+(ms|s|m|h))+$/.test(value)) {
    throw new Error(
      `Invalid duration "${value}". Use a k6 duration such as 5s, 60s, or 3m.`,
    );
  }
  return value;
}

function gitCommit(): string | null {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

async function waitForHealth(baseUrl: string, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return;
    } catch {}
    await delay(200);
  }
  throw new Error(`health check timed out for ${baseUrl}`);
}

function spawnLogged(
  name: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): ChildProcess {
  const child = spawn(TSX, args, {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    // tsx spawns the actual Node process as a child. Put each service in its
    // own process group so stop/SIGKILL cannot orphan a server or worker.
    detached: process.platform !== "win32",
  });
  child.stdout?.on("data", (d) => process.stdout.write(`[${name}] ${d}`));
  child.stderr?.on("data", (d) => process.stderr.write(`[${name}] ${d}`));
  return child;
}

function signalChild(child: ChildProcess, signal: NodeJS.Signals) {
  if (process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to signaling the direct child if the group is gone.
    }
  }
  try {
    child.kill(signal);
  } catch {}
}

async function stopChild(
  child: ChildProcess | null,
  signal: NodeJS.Signals = "SIGTERM",
) {
  if (!child || !child.pid) return;
  signalChild(child, signal);
  if (child.exitCode === null) {
    await Promise.race([once(child, "exit"), delay(3000)]);
  }
  // Ensure any descendants (for example the tsx-spawned Node process) are gone
  // even if the wrapper exited first.
  signalChild(child, "SIGKILL");
  if (child.exitCode === null) {
    await Promise.race([once(child, "exit"), delay(3000)]);
  }
}

async function freePort(): Promise<number> {
  const { createServer } = await import("node:http");
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const port = (srv.address() as { port: number }).port;
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

async function getOps(baseUrl: string, apiKey: string) {
  const res = await fetch(`${baseUrl}/v1/ops/status`, {
    headers: { authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) {
    throw new Error(`GET /v1/ops/status failed with ${res.status}`);
  }
  return (await res.json()) as any;
}

async function waitForDrain(
  baseUrl: string,
  apiKey: string,
  timeoutMs: number,
) {
  const startedAt = Date.now();
  let last: any = null;
  while (Date.now() - startedAt < timeoutMs) {
    last = await getOps(baseUrl, apiKey);
    const byStatus: Record<string, number> = last.jobs?.by_status ?? {};
    const activeJobs =
      (byStatus.pending ?? 0) +
      (byStatus.retrying ?? 0) +
      (byStatus.running ?? 0);
    const pendingOutbox =
      (last.outbox?.pending_count ?? 0) + (last.outbox?.failed_count ?? 0);
    if (activeJobs === 0 && pendingOutbox === 0) {
      return {
        completed: true,
        waited_ms: Date.now() - startedAt,
        active_jobs: activeJobs,
        pending_outbox: pendingOutbox,
      };
    }
    await delay(500);
  }
  const byStatus: Record<string, number> = last?.jobs?.by_status ?? {};
  const activeJobs =
    (byStatus.pending ?? 0) +
    (byStatus.retrying ?? 0) +
    (byStatus.running ?? 0);
  const pendingOutbox =
    (last?.outbox?.pending_count ?? 0) + (last?.outbox?.failed_count ?? 0);
  return {
    completed: false,
    waited_ms: Date.now() - startedAt,
    active_jobs: activeJobs,
    pending_outbox: pendingOutbox,
  };
}

function collectLedgerChecks(
  sqlite: ReturnType<typeof createDb>["sqlite"],
  merchantId: string,
) {
  const duplicateJournals = sqlite
    .prepare(
      `SELECT source_type, source_id, COUNT(*) as n
       FROM ledger_transactions
       GROUP BY source_type, source_id
       HAVING n > 1`,
    )
    .all();
  const unbalancedJournals = sqlite
    .prepare(
      `SELECT lt.id
       FROM ledger_transactions lt
       JOIN ledger_entries le ON le.transaction_id = lt.id
       GROUP BY lt.id
       HAVING SUM(CASE WHEN le.direction = 'debit' THEN le.amount_minor ELSE 0 END)
           <> SUM(CASE WHEN le.direction = 'credit' THEN le.amount_minor ELSE 0 END)`,
    )
    .all();
  const paymentRows = sqlite
    .prepare(
      `SELECT status, COUNT(*) as count
       FROM payments
       WHERE merchant_id = ?
       GROUP BY status`,
    )
    .all(merchantId) as Array<{ status: string; count: number }>;
  const paymentsByStatus = Object.fromEntries(
    paymentRows.map((row) => [row.status, Number(row.count)]),
  );
  const paymentsTotal = paymentRows.reduce(
    (sum, row) => sum + Number(row.count),
    0,
  );
  return {
    duplicate_journals: duplicateJournals,
    unbalanced_journals: unbalancedJournals,
    payments: {
      total: paymentsTotal,
      by_status: paymentsByStatus,
    },
  };
}

async function main() {
  const rate = Number(arg("rate") ?? process.env.RATE ?? 200);
  const duration = validateDuration(
    arg("duration") ?? process.env.DURATION ?? "60s",
  );
  const drainTimeoutMs = Number(
    arg("drain-timeout-ms") ??
      process.env.DRAIN_TIMEOUT_MS ??
      DEFAULT_DRAIN_TIMEOUT_MS,
  );
  if (!Number.isInteger(rate) || rate < 1 || rate > 10_000) {
    throw new Error("--rate must be an integer between 1 and 10000.");
  }
  if (
    !Number.isFinite(drainTimeoutMs) ||
    drainTimeoutMs < 5_000 ||
    drainTimeoutMs > 3_600_000
  ) {
    throw new Error(
      "--drain-timeout-ms must be between 5000 and 3600000 milliseconds.",
    );
  }
  const baseUrlArg = arg("base-url");
  if (baseUrlArg) {
    throw new Error(
      "External --base-url mode is disabled. This runner uses an isolated local temp DB only.",
    );
  }

  // k6 check
  const k6Check = spawn("k6", ["version"], { stdio: "ignore" });
  const k6Ok = await new Promise<boolean>((resolve) => {
    k6Check.on("error", () => resolve(false));
    k6Check.on("exit", (code) => resolve(code === 0));
  });
  if (!k6Ok) {
    console.error(
      "k6 is not installed. Install k6 and re-run (see docs/RELIABILITY_BLUEPRINT.md Phase 4).",
    );
    process.exit(2);
  }

  const dir = mkdtempSync(join(tmpdir(), "payflow-load-"));
  const dbPath = join(dir, "payflow.db");
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const reportsDir = resolve(ROOT, "reports");
  mkdirSync(reportsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const summaryPath = join(reportsDir, `load-summary-${stamp}.json`);
  const evidencePath = join(reportsDir, `load-evidence-${stamp}.json`);

  const handle = createDb(dbPath);
  const merchant = createMerchant(handle.db, "Load Test Merchant", PEPPER);
  handle.close();

  let api: ChildProcess | null = null;
  let worker: ChildProcess | null = null;
  try {
    const env = {
      ...process.env,
      NODE_ENV: "test",
      PAYFLOW_ENV: "test",
      PAYFLOW_HOST: "127.0.0.1",
      PAYFLOW_PORT: String(port),
      PAYFLOW_DB_PATH: dbPath,
      PAYFLOW_API_KEY_PEPPER: PEPPER,
      PAYFLOW_WORKER_ENABLED: "false",
      PAYFLOW_ALLOW_SIMULATOR_CONTROLS: "true",
      PAYFLOW_RATE_LIMIT_MAX: "100000",
      PAYFLOW_LOG_LEVEL: "error",
      PAYFLOW_RECONCILIATION_INTERVAL_SECONDS: "0",
    };
    api = spawnLogged("api", ["apps/api/src/server.ts"], env);
    await waitForHealth(baseUrl);

    console.log(
      `Running k6: rate=${rate}/s duration=${duration} baseUrl=${baseUrl}`,
    );
    const k6StartedAt = Date.now();
    const k6 = spawn(
      "k6",
      ["run", "--summary-export", summaryPath, "scripts/load/payments.js"],
      {
        cwd: ROOT,
        stdio: "inherit",
        env: {
          ...process.env,
          BASE_URL: baseUrl,
          API_KEY: merchant.rawKey,
          RATE: String(rate),
          DURATION: duration,
        },
      },
    );
    const k6Code = await new Promise<number | null>((resolve) => {
      k6.on("error", () => resolve(null));
      k6.on("exit", (code) => resolve(code));
    });
    const k6ElapsedSeconds = (Date.now() - k6StartedAt) / 1000;

    // Start the worker only after the API load phase so the measured p50/p95/p99
    // reflect isolated ingress/SQLite latency rather than write contention with
    // background job draining. The next phase drains the queued work.
    worker = spawnLogged("worker", ["apps/api/src/worker-cli.ts"], {
      ...env,
      PAYFLOW_WORKER_ENABLED: "true",
      PAYFLOW_WORKER_POLL_MS: "10",
      PAYFLOW_WORKER_MAX_JOBS_PER_TICK: "500",
      PAYFLOW_WORKER_LEASE_SECONDS: "5",
      PAYFLOW_MAX_JOB_ATTEMPTS: "5",
    });
    const drain = await waitForDrain(baseUrl, merchant.rawKey, drainTimeoutMs);
    // Stop the worker before opening the database on another connection for
    // post-run reconciliation; active polling/heartbeat writes can cause
    // SQLITE_BUSY_SNAPSHOT during a read-to-write upgrade.
    await stopChild(worker, "SIGTERM");
    worker = null;

    // Collect evidence. Run the report-only reconciliation before reading ops
    // status so the dashboard snapshot includes the latest run.
    const dbHandle = createDb(dbPath);
    let recon: ReturnType<typeof runReconciliation>;
    let ledgerChecks: ReturnType<typeof collectLedgerChecks>;
    try {
      recon = runReconciliation(dbHandle.db, {
        merchantId: merchant.merchantId,
        windowFrom: "2000-01-01T00:00:00.000Z",
        windowTo: "2100-01-01T00:00:00.000Z",
        graceSeconds: 0,
      });
      ledgerChecks = collectLedgerChecks(dbHandle.sqlite, merchant.merchantId);
    } finally {
      dbHandle.close();
    }
    const ops = await getOps(baseUrl, merchant.rawKey);

    let summary: any = null;
    try {
      summary = JSON.parse(readFileSync(summaryPath, "utf8"));
    } catch {
      summary = null;
    }
    // k6's --summary-export shape changed across versions: older exports wrap
    // metric values in `.values`, newer exports flatten them directly.
    const metricValues = (name: string): Record<string, any> => {
      const metric = summary?.metrics?.[name];
      if (!metric || typeof metric !== "object") return {};
      return metric.values && typeof metric.values === "object"
        ? metric.values
        : metric;
    };
    const durationMetric = metricValues("http_req_duration");
    const reqMetric = metricValues("http_reqs");
    const failedMetric = metricValues("http_req_failed");
    const droppedMetric = metricValues("dropped_iterations");
    const httpReqs = Number(reqMetric.count ?? 0);
    const errorRateValue = failedMetric.rate ?? failedMetric.value;
    const errorRate =
      errorRateValue === undefined ? null : Number(errorRateValue);
    const droppedIterations = Number(
      droppedMetric.count ?? droppedMetric.rate ?? 0,
    );
    const droppedRate =
      droppedIterations / Math.max(1, httpReqs + droppedIterations);
    const achievedRate = Number(
      reqMetric.rate ??
        (k6ElapsedSeconds > 0 ? httpReqs / k6ElapsedSeconds : 0),
    );
    const p50 = durationMetric["p(50)"] ?? null;
    const p95 = durationMetric["p(95)"] ?? null;
    const p99 = durationMetric["p(99)"] ?? null;
    const reconSummary = recon.run.summary
      ? JSON.parse(recon.run.summary)
      : null;
    const unresolved = reconSummary?.unresolved_mismatches ?? null;

    const checks = {
      k6_exit_zero: k6Code === 0,
      requests_recorded: httpReqs > 0,
      error_rate_below_1_percent:
        errorRate !== null && errorRate < MAX_ERROR_RATE,
      p50_below_threshold: p50 !== null && p50 < THRESHOLDS_MS.p50,
      p95_below_threshold: p95 !== null && p95 < THRESHOLDS_MS.p95,
      p99_below_threshold: p99 !== null && p99 < THRESHOLDS_MS.p99,
      achieved_rate_within_5_percent:
        achievedRate >= rate * MIN_ACHIEVED_RATE_RATIO,
      dropped_iterations_below_1_percent: droppedRate < 0.01,
      queue_drained:
        drain.completed &&
        drain.active_jobs === 0 &&
        drain.pending_outbox === 0,
      no_dead_jobs_or_events:
        (ops.jobs?.by_status?.dead ?? 0) === 0 &&
        (ops.outbox?.dead_count ?? 0) === 0,
      trial_balance_balanced: Boolean(ops.ledger?.balanced),
      no_duplicate_journals: ledgerChecks.duplicate_journals.length === 0,
      no_unbalanced_journals: ledgerChecks.unbalanced_journals.length === 0,
      reconciliation_clean:
        recon.run.status === "completed" && unresolved === 0,
    };
    const ok = Object.values(checks).every(Boolean);

    const evidence = {
      generated_at: new Date().toISOString(),
      ok,
      checks,
      config: {
        target_rate_per_second: rate,
        duration,
        base_url: baseUrl,
        db_path: dbPath,
        drain_timeout_ms: drainTimeoutMs,
      },
      environment: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        cpu_count: cpus().length,
        total_memory_mb: Math.round(totalmem() / 1024 / 1024),
        git_commit: gitCommit(),
      },
      k6: {
        exit_code: k6Code,
        elapsed_seconds: Number(k6ElapsedSeconds.toFixed(3)),
        target_rate_per_second: rate,
        achieved_rate_per_second: Number(achievedRate.toFixed(2)),
        http_reqs: httpReqs,
        http_req_failed_rate: errorRate,
        dropped_iterations: droppedIterations,
        dropped_iterations_rate: Number(droppedRate.toFixed(4)),
        duration_ms: {
          p50,
          p95,
          p99,
          avg: durationMetric.avg ?? null,
          max: durationMetric.max ?? null,
        },
      },
      drain,
      ops,
      ledger_checks: {
        balanced: Boolean(ops.ledger?.balanced),
        debits_minor: ops.ledger?.debits_minor ?? null,
        credits_minor: ops.ledger?.credits_minor ?? null,
        duplicate_journals: ledgerChecks.duplicate_journals,
        unbalanced_journals: ledgerChecks.unbalanced_journals,
        payments: ledgerChecks.payments,
      },
      reconciliation: {
        run_id: recon.run.id,
        status: recon.run.status,
        checked: recon.run.checkedCount,
        mismatch_count: recon.run.mismatchCount,
        unresolved_mismatches: unresolved,
        summary: reconSummary,
      },
      summary_path: summaryPath,
      evidence_path: evidencePath,
    };

    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify(evidence, null, 2));
    console.log(`Evidence: ${evidencePath}`);
    if (!ok) {
      const failedChecks = Object.entries(checks)
        .filter(([, passed]) => !passed)
        .map(([name]) => name);
      console.error(`Load test failed checks: ${failedChecks.join(", ")}`);
      process.exitCode = 1;
    }
  } finally {
    await stopChild(worker, "SIGTERM");
    await stopChild(api, "SIGTERM");
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
