# PayFlow Reliability Proof Blueprint

**Status:** Implemented. Phases 0–5 are complete: operations API/dashboard,
gateway-to-ledger reconciliation, failure harness, isolated k6 load runner, and
console runbook. Historical design wording below is retained for context; the
current operational procedures and measured baseline are in
[`RUNBOOK.md`](../RUNBOOK.md) and [`LOAD_TEST_BASELINE.md`](./LOAD_TEST_BASELINE.md).

**Goal:** Turn PayFlow's existing double-entry ledger and transactional outbox
from “I built a ledger” into **“I can prove it survives failure.”** The evidence
package is aimed at conversations with teams such as Juspay and Oracle: a load
profile at 200 requests/second, deterministic failure injection for the worker,
webhooks, and database, a gateway-to-ledger reconciliation report, an outbox lag
dashboard, and an on-call runbook.

Companion documents:

- [`README.md`](../README.md) — reference and quick start
- [`DEEP_DIVE.md`](../DEEP_DIVE.md) — concepts and traces
- [`DEPLOYMENT.md`](../DEPLOYMENT.md) — Render deployment
- [`RUNBOOK.md`](../RUNBOOK.md) — operational procedures

---

## 1. Audit of the current project

### 1.1 What already exists and should be preserved

| Capability             | Current implementation                                                                              | Why it is a strong base                                                                               |
| ---------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Double-entry ledger    | `apps/api/src/services/ledger.ts`, `ledger_transactions`, `ledger_entries`                          | Journals are validated balanced on write; entries are immutable through SQLite update/delete triggers |
| Derived balances       | `trialBalance`, `accountBalance`, `accountSummaries`                                                | Balances are computed from entries, not mutable counters                                              |
| Transactional outbox   | `webhook_events` written in the same transaction as payment/refund/payout/dispute changes           | No event exists without its business change, and no change exists without its event                   |
| Durable jobs           | `jobs` table with claims, leases, retries, dead letters (`services/jobs.ts`, `worker.ts`)           | Worker crashes are already recoverable through lease expiry                                           |
| At-least-once delivery | Per-endpoint `webhook_deliveries` log; already-delivered endpoints skipped on retry                 | Duplicate delivery is expected and recoverable; receiver idempotency key is the event id              |
| Signed webhooks        | HMAC-SHA256 over `timestamp.body`, `x-payflow-event-id`, `x-payflow-delivery`                       | Receivers can verify authenticity and deduplicate by event id                                         |
| Idempotency            | `idempotency_records` unique per `(merchant_id, operation, idempotency_key)` with body fingerprint  | Safe retries for clients and a useful primitive for load tests                                        |
| Operational visibility | `GET /health` with database check and `queue_depth`; merchant job summary via `GET /v1/jobs`        | Extended by the implemented outbox lag and operations endpoints                                       |
| Tests                  | `app.test.ts` covers ledger balance, timeout reconciliation, leases, webhooks, disputes, payouts    | New reliability scenarios can reuse the in-memory app and SQLite helpers                              |
| Timeout reconciliation | `reconcile_payment`, `reconcile_refund`, `reconcile_payout` call `lookupSimulation` after a timeout | Distinct from the implemented gateway-vs-ledger reconciliation job; both are kept                     |

### 1.2 Gaps blocking a credible reliability claim

| Gap                                 | Current state                                                                                                                                                      | Required outcome                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| No throughput evidence              | No k6 (or other) load test; default IP rate limit is 600 requests/minute                                                                                           | A repeatable 200 req/s run that records p50, p95, p99 and post-run ledger/reconciliation checks                |
| No failure injection harness        | Worker kill, duplicate webhook, and database restart are described in prose only                                                                                   | Automated scenarios that inject each failure and emit machine-readable evidence                                |
| No gateway-vs-ledger reconciliation | Existing “reconciliation” only resolves processor timeouts via `lookupSimulation`                                                                                  | A job that compares gateway settlement events with posted ledger journals and reports mismatches               |
| No outbox lag metric or dashboard   | `/health` exposes only total `queue_depth`; webhook status is queryable but has no lag definition or visual surface                                                | A defined outbox lag metric, a small authenticated dashboard, and alert thresholds                             |
| No runbook page                     | `DEPLOYMENT.md` has an operations checklist and `DEEP_DIVE.md` has a debugging table, but no incident procedures                                                   | A standalone runbook covering backlog, crash recovery, duplicate webhooks, DB restart, and mismatches          |
| No independent gateway record       | Simulator outcomes write directly to the ledger; there is no separate event log to compare against                                                                 | Append-only `gateway_events` (or equivalent fixture source) for reconciliation                                 |
| Worker observability is coarse      | Worker is in-process by default (`server.ts`); no heartbeat or last-successful-poll timestamp                                                                      | A worker heartbeat or equivalent so a stopped worker is visible separately from queue depth                    |
| Webhook status edge case            | `worker.ts` can set `webhook_events.status = 'partially_delivered'`, but the `schema-sql.ts` CHECK constraint only allows `pending`, `delivered`, `failed`, `dead` | Add a migration/fix before multi-endpoint failure tests; otherwise the status update throws on partial failure |
| Documentation drift                 | `DEEP_DIVE.md` said `synchronous = NORMAL` while `db.ts` sets `FULL`; “sixteen concepts” listed eighteen; README had a missing backtick                            | Corrected in this documentation pass; keep docs and code aligned                                               |

### 1.3 Constraints to respect in the plan

- **Single SQLite writer, single instance.** 200 req/s is an honest stress test of
  this design, not a promise that SQLite scales horizontally. The load test must
  report real numbers and surface `SQLITE_BUSY` or queue growth rather than hide them.
- **Rate limiting.** The default `PAYFLOW_RATE_LIMIT_MAX=600` per minute per IP
  will reject a 200 req/s run. Load tests must use an isolated test/demo instance
  with an explicitly raised limit for that run only; production defaults stay unchanged.
- **No production fault-injection backdoors.** Kill/restart scenarios use real
  process signals or test-gated failpoints that refuse to start in production.
- **Ledger immutability.** Reconciliation reports mismatches; it never edits or
  deletes ledger entries. Corrections, if any, require reviewed compensating journals.
- **At-least-once is the contract.** The proof is not “no duplicate webhooks”; it is
  “duplicates are possible, attributable by `x-payflow-event-id`, harmless to the
  ledger, and handled idempotently by the receiver.”

---

## 2. Target architecture

```mermaid
flowchart LR
    C["Client / k6 @ 200 rps"] -->|"POST /v1/payments"| A["Fastify API"]
    A -->|"BEGIN IMMEDIATE"| DB[("SQLite WAL")]
    DB --> P["payments + jobs + idempotency"]
    DB --> L["ledger_transactions / ledger_entries"]
    DB --> O["webhook_events outbox"]
    DB --> G["gateway_events (append-only)"]
    W["Worker process"] -->|"claim + lease"| DB
    W -->|"deliver signed webhook"| S["Merchant sink"]
    W -->|"settles outcome"| L
    W -->|"writes gateway fact"| G
    R["Reconciliation job"] -->|"compare facts vs journals"| DB
    R --> REP["reconciliation_runs + mismatches"]
    M["GET /metrics + GET /v1/ops/status"] --> DB
    D["Console: /ops dashboard + /runbook page"] --> M
    F["Failure harness + k6 runner"] --> A
    F --> W
    F --> DB
```

### 2.1 Invariants the proof must demonstrate

1. **Journals balance:** for every merchant, total debits equal total credits; for
   every journal, its debits equal its credits.
2. **One journal per source:** no duplicate `ledger_transactions` for the same
   `(source_type, source_id)` after retries, worker crashes, or duplicate webhooks.
3. **No lost committed work:** a committed payment/refund/payout/dispute has a
   durable job or terminal state; after a restart, leases recover unfinished work.
4. **No orphan outbox event:** every unsettled `webhook_events` row has a
   corresponding active/retired delivery job, or is visibly `dead` for an operator.
5. **Reconciliation is explainable:** every mismatch category has a deterministic
   cause and a documented operator action; no silent automatic ledger mutation.
6. **Load evidence is reproducible:** command, environment, dataset, duration,
   rate, p50/p95/p99, error counts, and post-run reconciliation output are captured.

---

## 3. Workstreams

### 3.1 Outbox lag metric and small dashboard

**Definition.** For each merchant (and optionally globally for the ops view):

- `payflow_outbox_pending_events`: count of `webhook_events` with status
  `pending` or `failed` (exclude `delivered` and `dead`).
- `payflow_outbox_oldest_age_seconds`: `max(0, now - min(created_at))` over those
  events; this is **outbox lag**.
- `payflow_outbox_failed_events`, `payflow_outbox_dead_events`: counts by status.
- `payflow_jobs_active`, `payflow_jobs_dead`: job queue depth and dead letters
  (reusing and extending the existing queue-depth query).
- `payflow_worker_heartbeat_age_seconds`: age of the most recent worker heartbeat
  (`-1` when none exists).
- `payflow_reconciliation_unresolved_mismatches`: count from each merchant's
  latest run.
- `payflow_ledger_unbalanced_merchants`: number of merchants with an unbalanced
  trial balance (should be `0`).

**Storage/migration.**

- Optional `worker_heartbeats` table (`worker_id`, `last_seen_at`, `last_poll_at`)
  updated by the in-process worker and `worker-cli.ts` on each poll tick. Use a
  short upsert; no per-tick history to avoid write amplification.
- Add an index supporting outbox lag queries, for example
  `ix_webhook_events_outbox_lag(status, created_at)`.

**API.**

- `GET /v1/ops/status` (authenticated, merchant-scoped) returns the dashboard
  payload: outbox counts/lag, queue depth, worker heartbeat, ledger balanced,
  latest reconciliation summary. Keep response shapes in Zod schemas and OpenAPI.
- `GET /metrics` (optional Prometheus text exposition, deployment-level) guarded by
  `PAYFLOW_METRICS_TOKEN`; disabled/404 when the token is unset. Keep `/health`
  unchanged in contract except for additive fields only if needed.
- Keep the dashboard lightweight: no new external metrics stack required for the
  demo. Prometheus scraping is an optional deployment integration.

**Dashboard.**

- New console route `/ops` (“Reliability” / “Operations”) with a nav entry and title.
- Cards: **Outbox lag** (largest number, with healthy/warn/page colour),
  pending/failed/dead event counts, oldest event age, active/dead jobs, worker
  heartbeat age, trial balance status, last reconciliation time and mismatch count.
- Poll every 5 seconds with TanStack Query, matching the existing console
  patterns; avoid polling storms and show last-updated time.
- Alert thresholds (aligned across `/ops`, `/runbook`, and the runbook):
  outbox lag < 60 s healthy, 60 s–5 min warn, > 5 min page; any dead webhook event
  or dead job pages; worker heartbeat < 10 s healthy, 10–30 s warn, > 30 s page;
  unbalanced ledger or unresolved reconciliation mismatch after grace always pages.

**Acceptance criteria.**

- Metric values match direct SQL queries in tests for pending, failed, delivered,
  and dead events, including an outbox backlog that is intentionally held back.
- Dashboard shows outbox lag from the new endpoint and degrades cleanly when the
  worker is stopped.
- No production secret or raw payload is exposed by `/metrics` or `/v1/ops/status`.

### 3.2 Gateway-to-ledger reconciliation job

**Purpose.** Independently compare settlement facts recorded by the gateway
simulator with posted ledger journals, and report mismatches. This complements,
but is not the same as, the existing timeout `reconcile_payment/refund/payout`
jobs, which resolve an unknown outcome with `lookupSimulation`.

**Data model (ordered and transactional migrations).**

| Table                       | Purpose                      | Key fields / constraints                                                                                                                                |
| --------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gateway_events`            | Append-only settlement facts | `id`, `gateway_event_id UNIQUE`, `merchant_id`, `source_type`, `source_id`, `type`, `amount_minor`, `currency`, `occurred_at`, `ingested_at`, `payload` |
| `reconciliation_runs`       | Each comparison execution    | `id`, `started_at`, `finished_at`, `window_from`, `window_to`, `status`, `checked`, `mismatch_count`, `summary` (JSON)                                  |
| `reconciliation_mismatches` | Reported differences per run | `id`, `run_id`, `category`, `source_type`, `source_id`, `gateway_event_id`, `expected_minor`, `actual_minor`, `details`, `resolved_at`                  |

- The simulator adapter writes `gateway_events` for final settlement facts
  (`payment.succeeded`, `refund.succeeded`, `payout.paid`, `dispute.lost`) using a
  unique `gateway_event_id` so replay/retry cannot duplicate the fact.
- Do **not** make `gateway_events` a unique-per-source constraint if duplicate
  gateway events are one of the conditions being detected; deduplicate by
  `gateway_event_id` and flag duplicate source settlements as mismatches.
- Because the simulator writes both sides in one local system, add a test/dev
  fixture path that can insert gateway events independently (or simulate a gateway
  export) so reconciliation detection is genuinely exercised rather than assumed.

**Comparison rules.**

| Category                  | Meaning                                                                                    | Operator action                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `missing_journal`         | Gateway reports a settled fact, no posted journal for `(source_type, source_id)` in window | Investigate job/outbox state; post a reviewed compensating journal if confirmed |
| `orphan_journal`          | Posted journal exists with no matching gateway settlement fact                             | Investigate source aggregate and gateway export; review correction              |
| `amount_mismatch`         | Gateway amount differs from journal total for the source                                   | Hold settlement review; do not edit entries                                     |
| `currency_mismatch`       | Gateway currency differs from journal currency                                             | Same as amount mismatch                                                         |
| `duplicate_gateway_event` | More than one settlement fact for the same source                                          | Identify ingestion duplication; deduplicate gateway export                      |
| `unmatched_pending`       | Gateway fact not yet matched but inside the grace window (informational, not a failure)    | Recheck on next run                                                             |

- Apply a grace window (default 30 seconds, configurable) so in-flight transactions
  are not reported as missing. A run reports `checked`, `mismatches`, and
  duration; it is read-only with respect to the ledger.
- The worker's scheduled `reconcile_gateway` loop runs every
  `PAYFLOW_RECONCILIATION_INTERVAL_SECONDS` (default 300; disabled with `0` or in
  tests unless triggered). A CLI (`npm run reconcile -- --from ... --to ...`) must
  produce the same report without the HTTP server.
- Merchant-facing API: `POST /v1/reconciliation/runs` to trigger a run
  for the caller's merchant, `GET /v1/reconciliation/runs` to list runs, and
  `GET /v1/reconciliation/runs/:id` to inspect mismatches. Add OpenAPI operations
  and Zod schemas consistent with existing routes; another merchant's run is `404`.

**Acceptance criteria.**

- A clean run after normal flows, worker kill/restart, duplicate webhook delivery,
  and database restart reports zero unresolved mismatches and `balanced: true`.
- Deliberately injected fixtures produce each mismatch category with stable
  deduplication and a readable report; rerunning the same window is idempotent.
- Existing timeout reconciliation tests keep passing; glossary and docs clearly
  distinguish **outcome reconciliation** from **gateway-to-ledger reconciliation**.

### 3.3 Failure injection and evidence harness

**Shape of the harness.**

- New `scripts/failure/` directory with a small TypeScript/Node orchestrator
  (run through `tsx`) and shared assertion helpers; invoked by
  `npm run test:failure`.
- Use an isolated temporary SQLite database per scenario (never the demo or
  developer database), a random local port, a local test HTTP sink, and explicit
  startup/teardown in `finally` blocks.
- Run the API with `PAYFLOW_WORKER_ENABLED=false` and start the worker separately
  (`apps/api/src/worker-cli.ts` / built `worker-cli.js`) so the harness can kill
  the worker without killing the API process. This is also a more realistic
  process boundary than the in-process default.
- Test-only failpoints (if needed for deterministic timing) are opt-in via
  `PAYFLOW_FAILPOINT`, fail closed in production, and are documented as dev/test
  only. Prefer real signals and a blocking test sink over adding production hooks.

**Scenario matrix.**

| Scenario                       | Injection                                                                                                                                   | Expected behaviour                                                                                                                                   | Evidence to assert/output                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Kill worker mid-outbox         | Sink accepts a webhook request and blocks after receipt; harness `SIGKILL`s the worker process; restart worker with a short test lease      | Job remains `running` until lease expires, then is recovered; event eventually delivers; duplicate delivery is possible and attributable by event id | `webhook_events` terminal state, delivery attempts, job recovery log, ledger trial balance                                 |
| Duplicate webhooks             | Replay an already-delivered event/job or re-enable retry of a dead delivery job; sink records `x-payflow-event-id` and `x-payflow-delivery` | Receiver sees at-least-once duplicates; sink dedupe yields one business effect; no second journal for the same source                                | Sink dedupe count vs delivery log attempts; one journal per `(source_type, source_id)`; balanced ledger                    |
| Database restart               | Run payments/outbox work against a file-backed DB; `SIGKILL` or stop the service/worker during activity; restart against the same DB        | Committed rows survive WAL recovery; no torn transaction; leases recover unfinished jobs; outbox resumes; reconciliation is clean                    | `PRAGMA integrity_check = ok`, schema version, counts of payments/jobs/journals, trial balance, reconciliation run summary |
| Partial multi-endpoint failure | Two endpoints, one succeeds and one fails (with the `partially_delivered` schema fix)                                                       | Successful endpoint is not re-sent; failed endpoint retries; event state is explicit (`failed` or supported partial state)                           | Delivery rows per endpoint, retry count, event status                                                                      |
| Worker down at rest            | Stop worker, create payment, observe queue depth/outbox lag, start worker                                                                   | Payment remains `created`/pending until worker starts, then settles; lag metric rises and falls; dashboard shows stale heartbeat                     | `/v1/ops/status` before/after, job status transitions, ledger balanced                                                     |

**Shared assertions for every scenario.**

- `trialBalance(debits = credits, balanced = true)` per merchant.
- Every posted journal's entries sum to equal debits and credits.
- No duplicate `ledger_transactions` for `(source_type, source_id)`.
- Every settled gateway fact has exactly one matching journal (or an expected
  mismatch in a negative test).
- Harness writes a JSON evidence file per scenario under a git-ignored results
  directory (implemented under git-ignored `reports/failure-harness-*.json`) with
  scenario, injection, assertions, and observed counts; exit code is non-zero on
  any failed assertion. A human-readable summary is printed and can be attached to
  interview/demo notes.

**Known prerequisite.** Fix the `partially_delivered` status mismatch between
`worker.ts` and `schema-sql.ts` in the same implementation slice, with a migration
and tests, before relying on multi-endpoint failure injection.

### 3.4 k6 load test at 200 requests/second

**Layout.**

- `scripts/load/payments.js` — k6 scenario, checks, thresholds, and custom metrics.
- `scripts/load/run.ts` — creates a temporary database, seeds a test merchant,
  starts the API with a test-only raised rate limit, runs k6, starts a standalone
  worker to drain/verify queued work, runs reconciliation/ledger checks, and
  cleans up. It refuses external `--base-url` targets.
- Raw JSON evidence is written under git-ignored `reports/` (`load-summary-*.json`,
  `load-evidence-*.json`); the committed baseline is
  [`LOAD_TEST_BASELINE.md`](./LOAD_TEST_BASELINE.md) plus
  [`load-baseline.json`](./load-baseline.json).

**Scenario definition (default).**

- Executor: `constant-arrival-rate` at **200 iterations/second**, `timeUnit: 1s`,
  duration **60 seconds** by default (override with `--duration`/`DURATION`), with
  50 pre-allocated VUs and `maxVUs` capped at 200 to avoid unbounded overload
  masking the target rate. The first measured baseline used these defaults.
- Request: `POST /v1/payments` with a unique `Idempotency-Key` per iteration,
  integer minor amount, `simulator_scenario: "approve"`, bearer key from
  `GET /v1/demo/session` or environment. Optionally add a read mix (for example
  150 rps creates + 50 rps `GET /v1/payments`) as a documented second profile so
  both write and read latency are visible; the default total remains 200 req/s.
- Preconditions: isolated test DB, local sink or seeded endpoint so the outbox is
  exercised, `PAYFLOW_RATE_LIMIT_MAX` raised for the run only, and a note that
  production rate limit/instance defaults are unchanged.

**Metrics and thresholds.**

Record at minimum:

- `http_req_duration` **p50, p95, p99** (required), plus `http_reqs` rate,
  `http_req_failed`, `dropped_iterations`, status-code counts (especially any
  `429`, `500`, `SQLITE_BUSY`), and `iteration_duration` if useful.
- Final thresholds (confirmed by the committed baseline and aligned across the
  runner, k6 profile, and runbook): error rate < 1%, dropped iterations < 1%,
  p50 < 500 ms, p95 < 1,500 ms, p99 < 3,000 ms, achieved rate >= 95% of target.
- k6 `handleSummary` writes machine-readable JSON and a Markdown summary with
  p50/p95/p99, achieved request rate, thresholds pass/fail, and run metadata
  (date, commit, Node/k6 versions, machine, DB path type, rate limit override).
- The wrapper runs post-load checks after draining jobs: wait for queues/outbox to
  drain within a bounded timeout, assert trial balance, and run reconciliation with
  zero unexplained mismatches. Report any remaining backlog honestly rather than
  hiding it.

**Acceptance criteria.**

- `npm run load:test` (implementation) produces a committed/attached summary
  showing target 200 req/s, achieved rate, p50/p95/p99, error rate, and post-run
  ledger/reconciliation verification.
- Load test does not run against the shared Render demo or production database;
  docs and wrapper refuse non-local/production targets by default.
- Default CI stays fast; the full load run is manual/nightly or an opt-in job.
  A tiny k6 smoke profile may be added to CI if k6 is available, but is not
  required for the first slice.

### 3.5 Runbook and console runbook page

- Root [`RUNBOOK.md`](../RUNBOOK.md) is the canonical operational page and is
  linked from README, DEPLOYMENT, DEEP_DIVE, the reliability blueprint, the `/ops`
  dashboard, and the console page.
- The console route `/runbook` renders the procedures with copyable commands and
  links to `/health`, `/docs`, and `/ops`; the command palette and nav expose it.
- The runbook covers the required failure modes plus load-test regression,
  mismatch triage, ledger imbalance, and security/escalation, with concrete
  SQL/curl commands and verification steps.

---

## 4. Implementation phases and order

| Phase | Deliverable                                                                                 | Key files (implemented)                                                                                                 | Exit criteria                                                                                  |
| ----- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 0     | Audit + plan + documentation alignment                                                      | `docs/RELIABILITY_BLUEPRINT.md`, `RUNBOOK.md`, README/DEEP_DIVE/DEPLOYMENT updates                                      | Docs accurately reflect implementation; prettier clean                                         |
| 1     | Metrics + worker heartbeat + `/v1/ops/status` + outbox lag dashboard                        | `services/ops.ts`, `routes/ops.ts`, `worker_heartbeats`, `apps/web/src/pages/ops.tsx`, nav/routes, tests                | Outbox lag matches SQL; dashboard works with worker stopped and running                        |
| 2     | Gateway events + reconciliation job/report/CLI/API + tests                                  | migration, `services/gateway-events.ts`, `services/reconciliation.ts`, `routes/reconciliation.ts`, worker/CLI, tests    | All mismatch categories detected on fixtures; clean run after normal flow; read-only ledger    |
| 3     | Failure harness + test-only failpoint support + fix `partially_delivered` status constraint | `scripts/failure/run.ts`, migration/status fix, job/worker tests, evidence writer                                       | Kill mid-outbox, duplicate webhooks, DB restart, partial endpoints pass and emit JSON evidence |
| 4     | k6 load profile + wrapper + committed baseline summary                                      | `scripts/load/payments.js`, `scripts/load/run.ts`, `docs/LOAD_TEST_BASELINE.md`, `docs/load-baseline.json`, npm scripts | 200 req/s run records p50/p95/p99; post-run drain/trial balance/recon clean                    |
| 5     | Console runbook page, final thresholds/alerts, CI/nightly wiring where appropriate          | `apps/web/src/pages/runbook.tsx`, `.github/workflows/ci.yml`, `.github/workflows/nightly.yml`, final docs               | Runbook linked from dashboard; docs match measured thresholds and commands                     |

Implemented npm scripts:

```bash
npm run reconcile -- --from <iso> --to <iso>   # compare gateway events with ledger
npm run test:failure                            # failure injection scenarios + evidence
npm run load:test                               # k6 200 req/s run + post-run checks
npm run load:smoke                              # short 20 req/s × 5s sanity check
npm run worker                                  # standalone worker for split-worker operation
```

---

## 5. Risks, tradeoffs, and non-goals

| Risk / tradeoff                          | Mitigation / decision                                                                                       |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| SQLite single writer at 200 rps          | Measure honestly; document p99/`SQLITE_BUSY`/queue lag; do not claim horizontal scale; keep single instance |
| Default rate limit rejects load          | Test-only env override in the isolated run; production default remains 600/min; wrapper refuses prod target |
| Failpoints leaking into production       | Gate to dev/test, refuse production start, prefer real SIGKILL/restart and blocking sink                    |
| Gateway events are self-generated        | Add fixture/independent ingestion path for negative reconciliation tests; explicitly state simulator scope  |
| Reconciliation auto-fixing data          | Report-only; operators review and post compensating journals through ledger rules; entries stay immutable   |
| Metrics query cost / write amplification | Use indexed aggregate queries, capped heartbeat upsert, small dashboard payload; no per-tick history        |
| Evidence produced in-memory/temp only    | Persist docs/results summary and JSON artifacts; add reproducibility metadata (commit, environment, date)   |
| Existing partial-delivery status bug     | Fix in phase 3 with migration and test before multi-endpoint failure injection                              |

**Non-goals:** connecting a real gateway or processor, migrating to Postgres or an
external broker, building a production-grade Prometheus/Grafana stack, automatic
ledger correction, horizontal scaling, or changing the double-entry posting rules.
