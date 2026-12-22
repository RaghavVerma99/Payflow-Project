# Load-Test Baseline

Measured locally with the isolated runner (`npm run load:test`) against the
Phase 4 implementation. The machine-readable summary is committed at
[`docs/load-baseline.json`](./load-baseline.json); raw k6 and evidence JSON files
from future runs are written to the git-ignored `reports/` directory.

## Run metadata

| Field                  | Value                                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Date (UTC)             | 2026-12-22                                                                                                            |
| Commit measured        | `ab6836d543d655e11e4e3792f2844e806074662d`                                                                            |
| Command                | `npm run load:test` (defaults: 200 req/s, 60s)                                                                        |
| Tool                   | k6 v2.4.0, constant-arrival-rate executor, 50 pre-allocated VUs / 200 max                                             |
| Runner                 | Node v22.23.4, Linux x64, 8 CPUs, 13,861 MB RAM                                                                       |
| Isolation              | Fresh temporary SQLite DB, test pepper, raised rate limit, API with `PAYFLOW_WORKER_ENABLED=false`, standalone worker |
| Load phase             | `POST /v1/payments`, fixed ₹199 amount, deterministic `approve`, unique idempotency keys                              |
| Post-run drain timeout | 300,000 ms (runner default is now 600,000 ms)                                                                         |

The runner measures ingress latency while the worker is disabled, then starts the
standalone worker and waits for all queued jobs and outbox events to drain before
running reconciliation and ledger checks. This isolates API/SQLite write latency
from background job contention and makes the drain phase explicit.

## Results

| Metric                          | Result                                             | Threshold / requirement  |
| ------------------------------- | -------------------------------------------------- | ------------------------ |
| Target rate                     | 200 req/s                                          | Blueprint target         |
| Achieved rate                   | 200.00 req/s                                       | ≥ 190 req/s (95%)        |
| HTTP requests                   | 12,001                                             | —                        |
| Error rate                      | 0.00%                                              | < 1%                     |
| Dropped iterations              | 0                                                  | < 1%                     |
| p50 latency                     | 3.13 ms                                            | < 500 ms                 |
| p95 latency                     | 6.51 ms                                            | < 1,500 ms               |
| p99 latency                     | 58.11 ms                                           | < 3,000 ms               |
| Max latency                     | 137.79 ms                                          | —                        |
| Drain duration                  | 257.98 s                                           | Completes within timeout |
| Jobs succeeded / dead           | 36,003 / 0                                         | No dead letters          |
| Outbox pending / failed / dead  | 0 / 0 / 0                                          | Drained, none dead       |
| Trial balance                   | Balanced (238,819,900 = 238,819,900 minor)         | Must balance             |
| Duplicate / unbalanced journals | 0 / 0                                              | Must be zero             |
| Reconciliation                  | Completed, 12,001 checked, 0 unresolved mismatches | Clean                    |

All runner checks passed (`ok: true` in `docs/load-baseline.json`).

## Interpretation and caveats

- This is an honest single-instance SQLite baseline on local hardware/tmpfs, not
  a horizontal-scale claim. Production Render disks and smaller instances will
  differ; re-run and record a new baseline before changing thresholds.
- `POST /v1/payments` latency is low, while post-run drain is the dominant cost
  (~140–260 jobs/sec depending on run) because the durable worker performs
  multiple `synchronous = FULL` SQLite transactions per job. The default drain
  timeout is 10 minutes; increase `DRAIN_TIMEOUT_MS` or `--drain-timeout-ms` if a
  slower host needs more time.
- Starting the worker only after the load phase is intentional: it separates
  measured API latency from the queue-drain acceptance check. The failure harness
  separately exercises worker crash/restart behavior.
- Re-run with `npm run load:test` (requires local `k6`); use `npm run load:smoke`
  for a short 20 req/s × 5s sanity check. The runner refuses external
  `--base-url` targets and never touches the shared demo or production database.
