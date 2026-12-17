import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { createDb } from "../../apps/api/src/db.ts";
import { createMerchant } from "../../apps/api/src/services/auth.ts";
import { runReconciliation } from "../../apps/api/src/services/reconciliation.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const TSX = resolve(ROOT, "node_modules/.bin/tsx");
const PEPPER = "loadtest-pepper";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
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
  });
  child.stdout?.on("data", (d) => process.stdout.write(`[${name}] ${d}`));
  child.stderr?.on("data", (d) => process.stderr.write(`[${name}] ${d}`));
  return child;
}

async function stopChild(
  child: ChildProcess | null,
  signal: NodeJS.Signals = "SIGTERM",
) {
  if (!child || child.exitCode !== null) return;
  child.kill(signal);
  await Promise.race([once(child, "exit"), delay(3000)]);
  if (child.exitCode === null) {
    child.kill("SIGKILL");
    await Promise.race([once(child, "exit"), delay(3000)]);
  }
}

async function freePort(): Promise<number> {
  const { createServer } = await import("node:http");
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const port = (srv.address() as any).port as number;
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

async function main() {
  const rate = Number(arg("rate") ?? process.env.RATE ?? 200);
  const duration = arg("duration") ?? process.env.DURATION ?? "60s";
  const baseUrlArg = arg("base-url");
  if (
    baseUrlArg &&
    !/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(baseUrlArg)
  ) {
    throw new Error(
      "Refusing to run load test against non-local URL. Use an isolated local DB.",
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
  const baseUrl = baseUrlArg ?? `http://127.0.0.1:${port}`;
  const reportsDir = resolve(ROOT, "reports");
  mkdirSync(reportsDir, { recursive: true });
  const summaryPath = join(
    reportsDir,
    `load-summary-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
  );

  const handle = createDb(dbPath);
  const merchant = createMerchant(handle.db, "Load Test Merchant", PEPPER);
  handle.close();

  let api: ChildProcess | null = null;
  let worker: ChildProcess | null = null;
  try {
    if (!baseUrlArg) {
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
      worker = spawnLogged("worker", ["apps/api/src/worker-cli.ts"], {
        ...env,
        PAYFLOW_WORKER_ENABLED: "true",
        PAYFLOW_WORKER_POLL_MS: "100",
        PAYFLOW_WORKER_LEASE_SECONDS: "5",
        PAYFLOW_MAX_JOB_ATTEMPTS: "5",
      });
      await delay(1000);
    }

    console.log(
      `Running k6: rate=${rate}/s duration=${duration} baseUrl=${baseUrl}`,
    );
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
    const [code] = (await once(k6, "exit")) as [number | null];
    if (code !== 0) throw new Error(`k6 exited with code ${code}`);

    // let worker drain
    await delay(5000);

    // collect evidence
    const opsRes = await fetch(`${baseUrl}/v1/ops/status`, {
      headers: { authorization: `Bearer ${merchant.rawKey}` },
    });
    const ops = await opsRes.json().catch(() => null);
    const dbHandle = createDb(dbPath);
    const recon = runReconciliation(dbHandle.db, {
      merchantId: merchant.merchantId,
      windowFrom: "2000-01-01T00:00:00.000Z",
      windowTo: "2100-01-01T00:00:00.000Z",
      graceSeconds: 0,
    });
    dbHandle.close();

    const summary = JSON.parse(readFileSync(summaryPath, "utf8"));
    const evidence = {
      ok: true,
      config: { rate, duration, baseUrl, dbPath },
      k6: {
        http_reqs: summary.metrics?.http_reqs?.values?.count ?? null,
        http_req_failed_rate:
          summary.metrics?.http_req_failed?.values?.rate ?? null,
        p50_ms: summary.metrics?.http_req_duration?.values?.["p(50)"] ?? null,
        p95_ms: summary.metrics?.http_req_duration?.values?.["p(95)"] ?? null,
        p99_ms: summary.metrics?.http_req_duration?.values?.["p(99)"] ?? null,
      },
      ops,
      reconciliation: {
        status: recon.run.status,
        mismatch_count: recon.run.mismatchCount,
        unresolved:
          JSON.parse(recon.run.summary ?? "{}").unresolved_mismatches ?? null,
      },
      summary_path: summaryPath,
    };
    const evidencePath = join(
      reportsDir,
      `load-evidence-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
    );
    writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify(evidence, null, 2));
    console.log(`Evidence: ${evidencePath}`);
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
