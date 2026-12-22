import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { createDb } from "../../apps/api/src/db.ts";
import { createMerchant } from "../../apps/api/src/services/auth.ts";
import { runReconciliation } from "../../apps/api/src/services/reconciliation.ts";

type Json = Record<string, unknown>;
const ROOT = resolve(import.meta.dirname, "../..");
const TSX = resolve(ROOT, "node_modules/.bin/tsx");
const PEPPER = "failure-pepper";
const RATE_LIMIT = "100000";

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

async function waitFor(
  fn: () => Promise<boolean> | boolean,
  timeoutMs = 20000,
  label = "condition",
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await delay(200);
  }
  throw new Error(`timed out waiting for ${label}`);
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

async function startApi(dbPath: string, port: number) {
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
    PAYFLOW_RATE_LIMIT_MAX: RATE_LIMIT,
    PAYFLOW_LOG_LEVEL: "error",
    PAYFLOW_RECONCILIATION_INTERVAL_SECONDS: "0",
  };
  const child = spawnLogged("api", ["apps/api/src/server.ts"], env);
  await waitForHealth(`http://127.0.0.1:${port}`);
  return child;
}

async function startWorker(dbPath: string, extra: Record<string, string> = {}) {
  const env = {
    ...process.env,
    NODE_ENV: "test",
    PAYFLOW_ENV: "test",
    PAYFLOW_DB_PATH: dbPath,
    PAYFLOW_API_KEY_PEPPER: PEPPER,
    PAYFLOW_WORKER_ENABLED: "true",
    PAYFLOW_WORKER_POLL_MS: "100",
    PAYFLOW_WORKER_LEASE_SECONDS: "5",
    PAYFLOW_MAX_JOB_ATTEMPTS: "5",
    PAYFLOW_LOG_LEVEL: "error",
    PAYFLOW_RECONCILIATION_INTERVAL_SECONDS: "0",
    ...extra,
  };
  return spawnLogged("worker", ["apps/api/src/worker-cli.ts"], env);
}

async function apiRequest(
  baseUrl: string,
  key: string,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(extraHeaders ?? {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, text };
}

function openDb(dbPath: string) {
  return createDb(dbPath);
}
function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function collectEvidence(dbPath: string, merchantId: string) {
  const handle = openDb(dbPath);
  try {
    const db = handle.db;
    const sqlite = handle.sqlite;
    const trial = sqlite
      .prepare(
        `
      SELECT
        SUM(CASE WHEN le.direction='debit' THEN le.amount_minor ELSE 0 END) as debits,
        SUM(CASE WHEN le.direction='credit' THEN le.amount_minor ELSE 0 END) as credits
      FROM ledger_entries le JOIN accounts a ON a.id = le.account_id
      WHERE a.merchant_id = ?
    `,
      )
      .get(merchantId) as { debits: number | null; credits: number | null };
    const debits = Number(trial.debits ?? 0);
    const credits = Number(trial.credits ?? 0);
    const unbalanced = sqlite
      .prepare(
        `
      SELECT COUNT(*) as count FROM (
        SELECT lt.id,
          SUM(CASE WHEN le.direction='debit' THEN le.amount_minor ELSE 0 END) as debits,
          SUM(CASE WHEN le.direction='credit' THEN le.amount_minor ELSE 0 END) as credits
        FROM ledger_transactions lt JOIN ledger_entries le ON le.transaction_id = lt.id
        GROUP BY lt.id HAVING debits <> credits
      )`,
      )
      .get() as { count: number };
    const duplicateJournals = sqlite
      .prepare(
        `
      SELECT source_type, source_id, COUNT(*) as n
      FROM ledger_transactions GROUP BY source_type, source_id HAVING n > 1
    `,
      )
      .all();
    const webhookCounts = sqlite
      .prepare(
        `SELECT status, COUNT(*) as count FROM webhook_events WHERE merchant_id=? GROUP BY status`,
      )
      .all(merchantId);
    const jobCounts = sqlite
      .prepare(`SELECT status, COUNT(*) as count FROM jobs GROUP BY status`)
      .all();
    const paymentCounts = sqlite
      .prepare(
        `SELECT status, COUNT(*) as count FROM payments WHERE merchant_id=? GROUP BY status`,
      )
      .all(merchantId);
    const recon = runReconciliation(db, {
      merchantId,
      windowFrom: "2000-01-01T00:00:00.000Z",
      windowTo: "2100-01-01T00:00:00.000Z",
      graceSeconds: 0,
    });
    return {
      trial_balance: { debits, credits, balanced: debits === credits },
      unbalanced_journals: Number(unbalanced.count),
      duplicate_journals: duplicateJournals,
      webhook_events: webhookCounts,
      jobs: jobCounts,
      payments: paymentCounts,
      reconciliation: {
        status: recon.run.status,
        mismatch_count: recon.run.mismatchCount,
        summary: recon.run.summary ? JSON.parse(recon.run.summary) : null,
        unresolved: recon.mismatches
          .filter((m) => m.category !== "unmatched_pending")
          .map((m) => ({
            category: m.category,
            source_type: m.sourceType,
            source_id: m.sourceId,
          })),
      },
    };
  } finally {
    handle.close();
  }
}

async function freePort(): Promise<number> {
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const port = (srv.address() as any).port as number;
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

async function setupScenario(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `payflow-${name}-`));
  const dbPath = join(dir, "payflow.db");
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const handle = openDb(dbPath);
  const merchant = createMerchant(
    handle.db,
    "Failure Harness Merchant",
    PEPPER,
  );
  handle.close();
  return {
    dir,
    dbPath,
    port,
    baseUrl,
    key: merchant.rawKey,
    merchantId: merchant.merchantId,
  };
}

async function createSink(
  mode: "ok" | "hang" | "flaky" | "hang-once",
  opts?: { hangMs?: number },
) {
  const received: any[] = [];
  let hangMs = opts?.hangMs ?? 15000;
  let hangEnabled = mode === "hang" || mode === "hang-once";
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      received.push({
        method: req.method,
        url: req.url,
        body,
        at: new Date().toISOString(),
      });
      if (hangEnabled) {
        if (mode === "hang-once") hangEnabled = false; // only first request hangs
        await delay(hangMs);
      }
      if (mode === "flaky" && received.length === 1) {
        res.writeHead(500).end("fail once");
        return;
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ok: true }));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as any;
  return {
    url: `http://127.0.0.1:${address.port}/hook`,
    received,
    setHang(v: boolean) {
      hangEnabled = v;
    },
    setHangMs(ms: number) {
      hangMs = ms;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

function assertInvariants(
  evidence: ReturnType<typeof collectEvidence>,
  label: string,
) {
  assert(
    evidence.trial_balance.balanced,
    `${label}: trial balance not balanced (${JSON.stringify(evidence.trial_balance)})`,
  );
  assert(evidence.unbalanced_journals === 0, `${label}: unbalanced journals`);
  assert(
    evidence.duplicate_journals.length === 0,
    `${label}: duplicate journals ${JSON.stringify(evidence.duplicate_journals)}`,
  );
  assert(
    evidence.reconciliation.unresolved.length === 0,
    `${label}: reconciliation mismatches ${JSON.stringify(evidence.reconciliation.unresolved)}`,
  );
}

async function scenarioKillWorkerMidOutbox(): Promise<Json> {
  const s = await setupScenario("kill-mid-outbox");
  let api: ChildProcess | null = null;
  let worker: ChildProcess | null = null;
  const sink = await createSink("hang-once", { hangMs: 5000 });
  try {
    api = await startApi(s.dbPath, s.port);
    const ep = await apiRequest(
      s.baseUrl,
      s.key,
      "POST",
      "/v1/webhook_endpoints",
      { url: sink.url, description: "hang" },
    );
    assert(ep.status === 201, `endpoint create failed: ${ep.status}`);
    worker = await startWorker(s.dbPath);
    const pay = await apiRequest(
      s.baseUrl,
      s.key,
      "POST",
      "/v1/payments",
      { amount_minor: 24900, simulator_scenario: "approve" },
      { "idempotency-key": "kill-1" },
    );
    assert(
      pay.status === 202,
      `payment create failed: ${pay.status} ${pay.text}`,
    );

    await waitFor(
      () => sink.received.length >= 1,
      20000,
      "sink delivery started",
    );
    await stopChild(worker, "SIGKILL");
    worker = null;
    await delay(500);

    worker = await startWorker(s.dbPath);
    await waitFor(
      async () => {
        const events = await apiRequest(
          s.baseUrl,
          s.key,
          "GET",
          "/v1/webhook_events",
        );
        const data = events.json?.data ?? [];
        return (
          data.length > 0 &&
          data.every(
            (e: any) => e.status === "delivered" || e.status === "dead",
          )
        );
      },
      30000,
      "webhook events settle",
    );
    await waitFor(
      async () => {
        const p = await apiRequest(
          s.baseUrl,
          s.key,
          "GET",
          `/v1/payments/${pay.json.id}`,
        );
        return ["succeeded", "failed"].includes(p.json?.status);
      },
      30000,
      "payment settle",
    );

    const evidence = collectEvidence(s.dbPath, s.merchantId);
    assertInvariants(evidence, "kill_worker_mid_outbox");
    // no lost committed work: payment exists and is terminal
    assert(
      (evidence.payments as any[]).some((p: any) =>
        ["succeeded", "failed"].includes(p.status),
      ),
      "payment not terminal",
    );
    return { scenario: "kill_worker_mid_outbox", ok: true, evidence };
  } finally {
    await stopChild(worker, "SIGKILL");
    await stopChild(api, "SIGTERM");
    await sink.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
}

async function scenarioDuplicateWebhooks(): Promise<Json> {
  const s = await setupScenario("duplicate-webhooks");
  let api: ChildProcess | null = null;
  let worker: ChildProcess | null = null;
  const sink = await createSink("ok");
  try {
    api = await startApi(s.dbPath, s.port);
    const ep = await apiRequest(
      s.baseUrl,
      s.key,
      "POST",
      "/v1/webhook_endpoints",
      { url: sink.url, description: "ok" },
    );
    assert(ep.status === 201, `endpoint create failed: ${ep.status}`);
    worker = await startWorker(s.dbPath);

    const pay1 = await apiRequest(
      s.baseUrl,
      s.key,
      "POST",
      "/v1/payments",
      { amount_minor: 10000, simulator_scenario: "approve" },
      { "idempotency-key": "dup-pay-1" },
    );
    assert(pay1.status === 202, `payment create failed: ${pay1.status}`);
    // duplicate API request (same idempotency key)
    const pay2 = await apiRequest(
      s.baseUrl,
      s.key,
      "POST",
      "/v1/payments",
      { amount_minor: 10000, simulator_scenario: "approve" },
      { "idempotency-key": "dup-pay-1" },
    );
    assert(
      pay2.status === 200 || pay2.status === 202,
      `duplicate payment unexpected status: ${pay2.status}`,
    );
    assert(
      pay2.json?.id === pay1.json?.id,
      "idempotent payment returned different id",
    );

    await waitFor(
      async () => {
        const p = await apiRequest(
          s.baseUrl,
          s.key,
          "GET",
          `/v1/payments/${pay1.json.id}`,
        );
        return ["succeeded", "failed"].includes(p.json?.status);
      },
      20000,
      "payment settle",
    );
    await waitFor(
      async () => {
        const events = await apiRequest(
          s.baseUrl,
          s.key,
          "GET",
          "/v1/webhook_events",
        );
        const data = events.json?.data ?? [];
        return (
          data.length > 0 &&
          data.every((e: any) => ["delivered", "dead"].includes(e.status))
        );
      },
      20000,
      "webhook delivered",
    );

    const sinkBefore = sink.received.length;

    // Simulate duplicate webhook dispatch: reset event to pending and enqueue duplicate delivery job.
    const handle = openDb(s.dbPath);
    try {
      const now = new Date().toISOString();
      const events = handle.sqlite
        .prepare(
          `SELECT id, merchant_id FROM webhook_events WHERE merchant_id=?`,
        )
        .all(s.merchantId) as any[];
      for (const ev of events) {
        // Simulate duplicate dispatch/replay: clear delivery record and requeue.
        handle.sqlite
          .prepare(`DELETE FROM webhook_deliveries WHERE event_id=?`)
          .run(ev.id);
        handle.sqlite
          .prepare(
            `UPDATE webhook_events SET status='pending', next_attempt_at=?, last_error=NULL, attempts=0 WHERE id=?`,
          )
          .run(now, ev.id);
        handle.sqlite
          .prepare(
            `INSERT INTO jobs (id, kind, status, next_run_at, attempts, max_attempts, last_error, claimed_by, lease_expires_at, payload, aggregate_id, created_at, updated_at) VALUES (?, 'deliver_webhooks', 'pending', ?, 0, 5, NULL, NULL, NULL, ?, ?, ?, ?)`,
          )
          .run(
            `job_dup_${ev.id}_${Date.now()}`,
            now,
            JSON.stringify({ event_id: ev.id }),
            ev.merchant_id,
            now,
            now,
          );
      }
    } finally {
      handle.close();
    }

    // worker is still running; wait for re-delivery
    await waitFor(
      () => sink.received.length > sinkBefore,
      20000,
      "duplicate webhook redelivery",
    );

    // give it a moment to settle
    await delay(1000);
    const evidence = collectEvidence(s.dbPath, s.merchantId);
    assertInvariants(evidence, "duplicate_webhooks");
    // same payment should not create duplicate journal
    assert(
      evidence.duplicate_journals.length === 0,
      "duplicate journals found",
    );
    return {
      scenario: "duplicate_webhooks",
      ok: true,
      sink_deliveries: sink.received.length,
      evidence,
    };
  } finally {
    await stopChild(worker, "SIGTERM");
    await stopChild(api, "SIGTERM");
    await sink.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
}

async function scenarioDbRestartRecovery(): Promise<Json> {
  const s = await setupScenario("db-restart");
  let api: ChildProcess | null = null;
  let worker: ChildProcess | null = null;
  const sink = await createSink("ok");
  try {
    api = await startApi(s.dbPath, s.port);
    const ep = await apiRequest(
      s.baseUrl,
      s.key,
      "POST",
      "/v1/webhook_endpoints",
      { url: sink.url, description: "ok" },
    );
    assert(ep.status === 201, `endpoint create failed: ${ep.status}`);

    // Create payment while no worker is running (job queued durably in DB)
    const pay = await apiRequest(
      s.baseUrl,
      s.key,
      "POST",
      "/v1/payments",
      { amount_minor: 33300, simulator_scenario: "approve" },
      { "idempotency-key": "restart-1" },
    );
    assert(
      pay.status === 202,
      `payment create failed: ${pay.status} ${pay.text}`,
    );

    // Simulate abrupt DB/process restart: SIGKILL API
    await stopChild(api, "SIGKILL");
    api = null;
    await delay(300);

    // Restart API and start worker against same DB file
    api = await startApi(s.dbPath, s.port);
    worker = await startWorker(s.dbPath);

    await waitFor(
      async () => {
        const p = await apiRequest(
          s.baseUrl,
          s.key,
          "GET",
          `/v1/payments/${pay.json.id}`,
        );
        return ["succeeded", "failed"].includes(p.json?.status);
      },
      30000,
      "payment settle after restart",
    );
    await waitFor(
      async () => {
        const events = await apiRequest(
          s.baseUrl,
          s.key,
          "GET",
          "/v1/webhook_events",
        );
        const data = events.json?.data ?? [];
        return (
          data.length > 0 &&
          data.every((e: any) => ["delivered", "dead"].includes(e.status))
        );
      },
      30000,
      "webhooks settle after restart",
    );

    const evidence = collectEvidence(s.dbPath, s.merchantId);
    assertInvariants(evidence, "db_restart_recovery");
    const payStatus = (evidence.payments as any[]).find((p: any) =>
      ["succeeded", "failed"].includes(p.status),
    );
    assert(payStatus, "payment lost after restart");
    return { scenario: "db_restart_recovery", ok: true, evidence };
  } finally {
    await stopChild(worker, "SIGKILL");
    await stopChild(api, "SIGTERM");
    await sink.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
}

async function scenarioPartialEndpointFailure(): Promise<Json> {
  const s = await setupScenario("partial-endpoint");
  let api: ChildProcess | null = null;
  let worker: ChildProcess | null = null;
  const okSink = await createSink("ok");
  // bad endpoint: closed port fails fast
  const badUrl = "http://127.0.0.1:1/hook";
  try {
    api = await startApi(s.dbPath, s.port);
    const epOk = await apiRequest(
      s.baseUrl,
      s.key,
      "POST",
      "/v1/webhook_endpoints",
      { url: okSink.url, description: "ok" },
    );
    assert(epOk.status === 201, `ok endpoint create failed: ${epOk.status}`);
    const epBad = await apiRequest(
      s.baseUrl,
      s.key,
      "POST",
      "/v1/webhook_endpoints",
      { url: badUrl, description: "bad" },
    );
    assert(epBad.status === 201, `bad endpoint create failed: ${epBad.status}`);

    worker = await startWorker(s.dbPath, { PAYFLOW_MAX_JOB_ATTEMPTS: "2" });
    const pay = await apiRequest(
      s.baseUrl,
      s.key,
      "POST",
      "/v1/payments",
      { amount_minor: 7700, simulator_scenario: "approve" },
      { "idempotency-key": "partial-1" },
    );
    assert(pay.status === 202, `payment create failed: ${pay.status}`);

    await waitFor(
      async () => {
        const p = await apiRequest(
          s.baseUrl,
          s.key,
          "GET",
          `/v1/payments/${pay.json.id}`,
        );
        return ["succeeded", "failed"].includes(p.json?.status);
      },
      20000,
      "payment settle",
    );

    // wait for at least one delivery attempt (event exists)
    await waitFor(
      async () => {
        const events = await apiRequest(
          s.baseUrl,
          s.key,
          "GET",
          "/v1/webhook_events",
        );
        const data = events.json?.data ?? [];
        return data.some(
          (e: any) =>
            ["partially_delivered", "failed", "delivered", "dead"].includes(
              e.status,
            ) && e.attempts > 0,
        );
      },
      20000,
      "webhook attempt",
    );

    // confirm partial state was recorded (ok endpoint got it, bad didn't)
    const mid = await apiRequest(s.baseUrl, s.key, "GET", "/v1/webhook_events");
    const midEvent = (mid.json?.data ?? [])[0];
    assert(midEvent, "no webhook event");
    // should be partially_delivered or failed (if only bad considered) - but we have 2 endpoints so partially_delivered
    assert(
      ["partially_delivered", "failed", "dead"].includes(midEvent.status),
      `unexpected mid status: ${midEvent.status}`,
    );

    // Recover: disable bad endpoint, reset event for retry now
    await apiRequest(
      s.baseUrl,
      s.key,
      "POST",
      `/v1/webhook_endpoints/${epBad.json.id}/disable`,
    );
    const handle = openDb(s.dbPath);
    try {
      const now = new Date().toISOString();
      handle.sqlite
        .prepare(
          `UPDATE webhook_events SET status='pending', next_attempt_at=?, last_error=NULL WHERE merchant_id=?`,
        )
        .run(now, s.merchantId);
      // enqueue a fresh delivery job
      const events = handle.sqlite
        .prepare(
          `SELECT id, merchant_id FROM webhook_events WHERE merchant_id=?`,
        )
        .all(s.merchantId) as any[];
      for (const ev of events) {
        handle.sqlite
          .prepare(
            `INSERT INTO jobs (id, kind, status, next_run_at, attempts, max_attempts, last_error, claimed_by, lease_expires_at, payload, aggregate_id, created_at, updated_at) VALUES (?, 'deliver_webhooks', 'pending', ?, 0, 5, NULL, NULL, NULL, ?, ?, ?, ?)`,
          )
          .run(
            `job_recover_${ev.id}_${Date.now()}`,
            now,
            JSON.stringify({ event_id: ev.id }),
            ev.merchant_id,
            now,
            now,
          );
      }
    } finally {
      handle.close();
    }

    await waitFor(
      async () => {
        const events = await apiRequest(
          s.baseUrl,
          s.key,
          "GET",
          "/v1/webhook_events",
        );
        const data = events.json?.data ?? [];
        return (
          data.length > 0 && data.every((e: any) => e.status === "delivered")
        );
      },
      20000,
      "webhook recovered to delivered",
    );

    const evidence = collectEvidence(s.dbPath, s.merchantId);
    assertInvariants(evidence, "partial_endpoint_failure");
    return {
      scenario: "partial_endpoint_failure",
      ok: true,
      observed_mid_status: midEvent.status,
      evidence,
    };
  } finally {
    await stopChild(worker, "SIGKILL");
    await stopChild(api, "SIGTERM");
    await okSink.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
}

async function main() {
  const scenarios: Array<{ name: string; fn: () => Promise<Json> }> = [
    { name: "kill_worker_mid_outbox", fn: scenarioKillWorkerMidOutbox },
    { name: "duplicate_webhooks", fn: scenarioDuplicateWebhooks },
    { name: "db_restart_recovery", fn: scenarioDbRestartRecovery },
    { name: "partial_endpoint_failure", fn: scenarioPartialEndpointFailure },
  ];

  const results: Json[] = [];
  let failed = 0;
  for (const s of scenarios) {
    console.log(`\n=== scenario: ${s.name} ===`);
    try {
      const r = await s.fn();
      console.log(
        JSON.stringify({
          ok: true,
          scenario: s.name,
          summary: {
            balanced: (r as any).evidence?.trial_balance?.balanced,
            reconciliation_mismatches: (r as any).evidence?.reconciliation
              ?.mismatch_count,
            unresolved: (r as any).evidence?.reconciliation?.unresolved?.length,
          },
        }),
      );
      results.push(r);
    } catch (err) {
      failed += 1;
      const message =
        err instanceof Error ? (err.stack ?? err.message) : String(err);
      console.error(
        JSON.stringify({ ok: false, scenario: s.name, error: message }),
      );
      results.push({ scenario: s.name, ok: false, error: message });
    }
  }

  const report = { ok: failed === 0, failed, total: scenarios.length, results };
  const outDir = resolve(ROOT, "reports");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(
    outDir,
    `failure-harness-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
  );
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nEvidence report: ${outPath}`);
  console.log(
    JSON.stringify({ ok: report.ok, failed, total: scenarios.length }),
  );
  if (failed > 0) process.exit(1);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
