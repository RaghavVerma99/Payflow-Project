# PayFlow Runbook

**Audience:** on-call operator or engineer running PayFlow.
**Status:** document covers the current single-instance SQLite service including
the operations dashboard (`/ops`), console runbook (`/runbook`), failure harness,
and isolated load runner. Commands and endpoints below are implemented; see
[`docs/RELIABILITY_BLUEPRINT.md`](./docs/RELIABILITY_BLUEPRINT.md) for design and
[`docs/LOAD_TEST_BASELINE.md`](./docs/LOAD_TEST_BASELINE.md) for measured
load-test evidence.

Companion documents:

- [`README.md`](./README.md) — setup and commands
- [`DEEP_DIVE.md`](./DEEP_DIVE.md) — concepts and traces
- [`DEPLOYMENT.md`](./DEPLOYMENT.md) — Render deployment and security
- [`docs/RELIABILITY_BLUEPRINT.md`](./docs/RELIABILITY_BLUEPRINT.md) — design and acceptance criteria
- [`docs/LOAD_TEST_BASELINE.md`](./docs/LOAD_TEST_BASELINE.md) — measured 200 req/s baseline

---

## 1. First five minutes

1. Check liveness and queue depth:

   ```bash
   curl -fsS http://localhost:4000/health | jq .
   ```

   `/health` returns database status, worker enabled/disabled, and total
   `queue_depth`.

   For outbox lag, job counts, worker heartbeat, ledger balance, and latest
   reconciliation, call the merchant-scoped ops endpoint (or open the `/ops`
   page in the console):

   ```bash
   curl -fsS http://localhost:4000/v1/ops/status \
     -H "Authorization: Bearer $PAYFLOW_API_KEY" | jq .
   ```

   `worker.enabled_in_process` reports the API's embedded worker setting;
   `worker.stale` is true when a heartbeat is required but missing/older than
   30 seconds. A fresh standalone worker heartbeat keeps `stale` false even when
   the API has `PAYFLOW_WORKER_ENABLED=false`.

2. Check the books **before** touching data:

   ```bash
   curl -fsS http://localhost:4000/v1/accounts \
     -H "Authorization: Bearer $PAYFLOW_API_KEY" | jq '.trial_balance'
   ```

   `balanced` must be `true`. If it is false, stop and follow
   [Ledger imbalance](#7-ledger-imbalance).

3. Check the job queue and recent errors (replace the DB path if not
   `/data/payflow.db`):

   ```bash
   sqlite3 "${PAYFLOW_DB_PATH:-./data/payflow.db}" "
     select status, kind, count(*) as n
       from jobs group by status, kind order by status, kind;
     select id, kind, status, attempts, max_attempts, next_run_at, last_error
       from jobs where status in ('dead','retrying','running')
       order by updated_at desc limit 20;
   "
   ```

4. Check recent webhook events and deliveries:

   ```bash
   sqlite3 "${PAYFLOW_DB_PATH:-./data/payflow.db}" "
     select status, count(*) from webhook_events group by status;
     select id, type, status, attempts, last_error, created_at, updated_at
       from webhook_events where status in ('pending','failed','dead')
       order by created_at asc limit 20;
     select event_id, endpoint_id, attempt, status, response_status, error, created_at
       from webhook_deliveries order by created_at desc limit 20;
   "
   ```

5. Look at worker logs for `worker.claimed`, `worker.completed`, `worker.failed`,
   `worker.tick_failed`, and `request.failed`.

**Golden signals and thresholds** (mirrored in the `/ops` page and `/runbook`):

| Signal                                | Healthy               | Warn                     | Page / act now                       |
| ------------------------------------- | --------------------- | ------------------------ | ------------------------------------ |
| Outbox lag (oldest pending/failed)    | < 60 s                | 60 s – 5 min             | > 5 min, or any `dead` webhook event |
| Outbox queue depth (pending + failed) | draining              | sustained growth         | never drains, or a dead event        |
| Active jobs / dead jobs               | active stable, dead 0 | active growing for 5 min | any `dead` job                       |
| Worker heartbeat age                  | < 10 s                | 10 s – 30 s              | > 30 s (worker likely stopped)       |
| Trial balance                         | `balanced: true`      | —                        | any `balanced: false`                |
| Reconciliation unresolved mismatches  | 0                     | —                        | > 0 after the grace window           |

`GET /v1/ops/status` is authenticated and merchant-scoped. If
`PAYFLOW_METRICS_TOKEN` is set, `GET /metrics` returns Prometheus text when
called with `Authorization: Bearer $PAYFLOW_METRICS_TOKEN`; when unset it returns 404. `payflow_reconciliation_unresolved_mismatches` is a global gauge derived
from each merchant's latest reconciliation run. Alert thresholds are documented
here because this project does not ship an external Prometheus/Grafana stack.

---

## 2. Recovering a stalled outbox / webhook backlog

**Symptoms:** events remain `pending` or `failed`; no new deliveries; queue depth
grows; consumer reports missing webhooks.

1. Confirm the API is alive (`GET /health`) and whether the worker is enabled
   (`checks.worker`). In-process worker is controlled by
   `PAYFLOW_WORKER_ENABLED`; if `false`, start the standalone worker:

   ```bash
   PAYFLOW_WORKER_ENABLED=true npm run worker
   ```

   The standalone CLI runs the worker against the same SQLite database with its
   own heartbeat and lease; `PAYFLOW_WORKER_POLL_MS`,
   `PAYFLOW_WORKER_MAX_JOBS_PER_TICK` (default 20), and
   `PAYFLOW_WORKER_LEASE_SECONDS` tune its loop. Ensure only the intended
   embedded or standalone worker processes are running.

2. Inspect active delivery jobs. A job in `running` with an expired
   `lease_expires_at` is reclaimed on the next poll. A job in `retrying` is
   waiting for backoff (`next_run_at`).

   ```bash
   sqlite3 "$PAYFLOW_DB_PATH" "
     select id, kind, aggregate_id, status, attempts, max_attempts,
            claimed_by, lease_expires_at, next_run_at, last_error
       from jobs where kind = 'deliver_webhooks'
       order by created_at asc limit 20;
   "
   ```

3. If the endpoint is failing, fix or disable it. `POST
/v1/webhook_endpoints/:id/disable` stops new deliveries to it. Successful
   endpoints are read from `webhook_deliveries` and skipped on retry.

4. If a delivery job is `dead`, inspect the event and delivery rows, then requeue
   it after fixing the endpoint:

   ```bash
   curl -fsS -X POST http://localhost:4000/v1/jobs/$JOB_ID/retry \
     -H "Authorization: Bearer $PAYFLOW_API_KEY" | jq .
   ```

   Ensure at least one active endpoint exists unless you intentionally want events
   marked delivered with no delivery (current behavior when zero active endpoints).

5. Verify catch-up: no old `pending`/`failed` events, delivery rows show attempts,
   and `GET /v1/accounts` still reports `balanced: true`. If the receiver does not
   deduplicate, expect duplicate deliveries during recovery — see below.

6. Confirm outbox lag trends back below 60 seconds, queue depth drains, and
   `payflow_outbox_dead_events` / dead job counts are 0 via `/v1/ops/status`
   (or `/metrics` when its token is configured).

---

## 3. Duplicate webhooks

**Expected contract:** delivery is **at-least-once**. A worker crash after the
receiver returns 2xx but before the delivery row is committed, a retry, or an
operator requeue can deliver the same event again.

**Headers to deduplicate on the receiver:** `x-payflow-event-id` is stable for the
event; `x-payflow-delivery` is `<event-id>.<attempt>`; `x-payflow-signature` covers
`timestamp.body`.

1. Confirm duplicates are the same event and inspect attempts:

   ```bash
   sqlite3 "$PAYFLOW_DB_PATH" "
     select event_id, endpoint_id, attempt, status, response_status, created_at
       from webhook_deliveries where event_id = '$EVENT_ID'
       order by attempt, created_at;
   "
   ```

2. Check the event status and job state. `dead` means retry budget exhausted;
   requeue only after fixing the endpoint.

3. Verify ledger side effects: deliveries must never create extra journals. Every
   journal is unique per `(source_type, source_id)` and entries are immutable:

   ```bash
   sqlite3 "$PAYFLOW_DB_PATH" "
     select source_type, source_id, count(*) as n
       from ledger_transactions group by source_type, source_id
       having n > 1;
   "
   ```

   Expect zero rows. If the receiver applied a duplicate business effect, fix it
   on the receiver using its event-id dedupe store; do not edit ledgers.

4. Verify no duplicate journals for a payment/refund/payout and that
   `/v1/accounts` trial balance is still balanced.

---

## 4. Worker dies mid-outbox or mid-flight

**Symptoms:** payments stuck in `created`/`processing`, jobs stuck `running`,
webhook event not delivered, worker process missing from logs/process list.

1. Do **not** manually reset rows first. `claimNextJob` reclaims expired leases
   automatically.

2. Inspect the job and payment:

   ```bash
   sqlite3 "$PAYFLOW_DB_PATH" "
     select id, kind, status, attempts, claimed_by, lease_expires_at, next_run_at, last_error
       from jobs where aggregate_id = '$AGGREGATE_ID';
     select id, status, amount_minor from payments where id = '$PAYMENT_ID';
     select attempt_number, status, processor_reference, started_at, finished_at
       from payment_attempts where payment_id = '$PAYMENT_ID' order by attempt_number;
   "
   ```

3. Restart the worker (a fresh process) and wait for lease expiry
   (`PAYFLOW_WORKER_LEASE_SECONDS`, default 60 s). The job moves to `retrying`
   and is reclaimed. The handler is idempotent: a repeat outcome does not post a
   second journal because `postJournal` is unique per source and handlers stop on
   terminal states.

4. Expect possible duplicate webhook delivery if the crash happened after the
   receiver got a 2xx and before `recordDelivery` committed. Treat it as the
   at-least-once contract; receiver dedupe by `x-payflow-event-id`.

5. Confirm settlement and ledger:

   ```bash
   curl -fsS http://localhost:4000/v1/payments/$PAYMENT_ID \
     -H "Authorization: Bearer $PAYFLOW_API_KEY" | jq '{status, attempts, events}'
   curl -fsS http://localhost:4000/v1/accounts \
     -H "Authorization: Bearer $PAYFLOW_API_KEY" | jq '.trial_balance'
   ```

   Payment should be terminal (`succeeded`/`failed`/`canceled`/settled refund
   state), and the trial balance balanced. If the job repeatedly crashes, inspect
   `last_error`, the payload, and logs before raising retry limits.

6. For the automated proof, run `npm run test:failure` (or copy the
   `kill_worker_mid_outbox` scenario) in an isolated temp DB and attach its JSON
   evidence from `reports/failure-harness-*.json`. During the outage the worker
   heartbeat ages and `/v1/ops/status` reports `worker.stale = true`; it recovers
   after restart.

---

## 5. Database restart or crash recovery

**Symptoms:** service unavailable, process killed, `/health` fails, or SQLite
errors after a host/container restart.

1. **Stop writers first** (API and standalone worker) before inspecting or copying
   files. Never delete or edit `-wal`/`-shm` files while a process has the database
   open.

2. Check the files and disk space:

   ```bash
   ls -lh "${PAYFLOW_DB_PATH:-/data/payflow.db}"*
   df -h "$(dirname "${PAYFLOW_DB_PATH:-/data/payflow.db}")"
   ```

3. Verify SQLite integrity and schema version:

   ```bash
   sqlite3 "$PAYFLOW_DB_PATH" "pragma integrity_check;"
   sqlite3 "$PAYFLOW_DB_PATH" "select max(version), max(applied_at) from schema_migrations;"
   ```

   `integrity_check` must return `ok`. The schema version must not exceed the
   running application's latest migration or the app will refuse to start.

4. Restart the API/worker normally. SQLite WAL recovers committed transactions;
   `synchronous = FULL` is set in `db.ts`. Check:

   ```bash
   curl -fsS http://localhost:4000/health | jq .
   curl -fsS http://localhost:4000/v1/accounts \
     -H "Authorization: Bearer $PAYFLOW_API_KEY" | jq '.trial_balance'
   ```

   Then inspect active/dead jobs and webhook events as in
   [First five minutes](#1-first-five-minutes). Unfinished leases recover after
   expiry; retry/deliveries resume.

5. If `integrity_check` fails or the file is missing, restore the most recent
   backup (Render disk snapshot or file copy) while the service is stopped, then
   restart. If data was lost, run gateway-to-ledger reconciliation (section 6)
   before declaring recovery complete.

6. Confirm no torn writes: no payments missing expected jobs/events for their
   state, no duplicate journals, balanced trial balance, and a clean
   reconciliation run (`POST /v1/reconciliation/runs` or `npm run reconcile`).
   Attach the database-restart failure-harness evidence from
   `reports/failure-harness-*.json` (scenario `db_restart_recovery`).

---

## 6. Reconciliation mismatches

Distinguish two mechanisms:

- **Outcome reconciliation:** `jobs` of kind `reconcile_payment`,
  `reconcile_refund`, `reconcile_payout` resolve `unknown` outcomes by calling
  `lookupSimulation` after a ~5 s delay. If stuck, inspect those jobs and their
  `next_run_at`/`last_error`; they normally resolve in ~6 s.
- **Gateway-to-ledger reconciliation:** compares append-only `gateway_events`
  with posted journals in a window, storing reports in `reconciliation_runs` /
  `reconciliation_mismatches`. A scheduled worker job runs every
  `PAYFLOW_RECONCILIATION_INTERVAL_SECONDS` (default 300, `0` disables) with
  `PAYFLOW_RECONCILIATION_GRACE_SECONDS` (default 30) for in-flight pending work.
  It is report-only and never edits the ledger.

**Triage flow:**

1. Trigger or inspect a run via `POST /v1/reconciliation/runs` (`window_from`,
   `window_to`, optional `grace_seconds`), `GET /v1/reconciliation/runs` /
   `/v1/reconciliation/runs/:id`, or the CLI
   (`npm run reconcile -- --from <iso> --to <iso> [--merchant <id>] [--grace <seconds>]`).
2. For each mismatch category:
   - `missing_journal`: check the source aggregate (payment/refund/payout/dispute)
     state, its job, and whether a gateway fact arrived before settlement;
     investigate before any correction.
   - `orphan_journal`: check the source aggregate and gateway export/ingestion;
     confirm the journal is not an expected correction from another flow.
   - `amount_mismatch` / `currency_mismatch`: stop settlement review and escalate;
     preserve the DB copy and the report.
   - `duplicate_gateway_event`: identify duplicate ingestion; deduplicate the
     source export, not the ledger.
   - `unmatched_pending`: recheck after the grace window; expected for in-flight
     work.
3. Corrections are new reviewed compensating journals through the ledger rules;
   never update/delete entries (triggers reject it anyway).
4. Rerun the same window, confirm mismatch count is zero or each remaining item
   has an owner/explanation, and attach the report as evidence.

---

## 7. Ledger imbalance

**This is a stop-the-line incident.**

1. Snapshot the database before further investigation (stop writers or use SQLite
   backup while quiescent):

   ```bash
   sqlite3 "$PAYFLOW_DB_PATH" ".backup '/tmp/payflow-incident-$(date +%s).db'"
   ```

2. Identify the scope with read-only queries:

   ```bash
   sqlite3 "$PAYFLOW_DB_PATH" "
     select direction, sum(amount_minor) as total
       from ledger_entries group by direction;
     select t.id, t.source_type, t.source_id,
            sum(case when e.direction = 'debit' then e.amount_minor else 0 end) as debits,
            sum(case when e.direction = 'credit' then e.amount_minor else 0 end) as credits
       from ledger_transactions t
       join ledger_entries e on e.transaction_id = t.id
       group by t.id having debits <> credits;
   "
   ```

3. Check for duplicate journals per source and compare business aggregates
   (successful payments/refunds/payouts/lost disputes) with journal totals; run
   gateway-to-ledger reconciliation (section 6) for a systematic comparison.
4. Do not “fix” entries directly: `trg_ledger_entries_no_update`,
   `trg_ledger_entries_no_delete`, and posted-journal delete protection enforce
   immutability. Any correction must be a new balanced compensating journal
   reviewed by an engineer.
5. Preserve the report, logs, and DB snapshot for post-incident review.

---

## 8. Load-test regression (k6)

Run only against an isolated test instance/database — never the shared Render demo
or production.

1. Install `k6` locally (the isolated runner uses the `k6` on `PATH`; CI/nightly
   installs v2.4.0). No manual temp DB setup is needed for the wrapper.

2. Run `npm run load:test`, or `npm run load:smoke` for a short 20 req/s × 5s
   sanity check. The defaults are 200 req/s for 60 seconds via
   `scripts/load/payments.js` and `scripts/load/run.ts`; override with
   `--rate`, `--duration`, and `--drain-timeout-ms` (or `RATE`, `DURATION`,
   `DRAIN_TIMEOUT_MS`, default drain timeout 600,000 ms):
   `npm run load:test -- --rate 200 --duration 60s`. The runner creates a fresh
   temporary SQLite DB, seeds a test merchant, starts the API on a free local
   port, runs k6, then starts the standalone worker to drain queued jobs and
   outbox events before checking the ledger and running reconciliation. It
   refuses external `--base-url` targets.

   To run k6 directly against your own isolated local API instead, use
   `BASE_URL=http://127.0.0.1:4000 API_KEY=... RATE=200 DURATION=60s k6 run scripts/load/payments.js`.

3. Interpret:
   - p95/p99 regression or `http_req_failed` >= 1%: inspect latency/error
     breakdown; check for `429` (rate-limit config), `500`, `SQLITE_BUSY`, disk
     pressure, or worker/queue backlog.
   - `dropped_iterations`: k6 could not sustain the target rate; check VUs/CPU/DB
     latency rather than silently lowering the target.
   - Achieved rate outside 95% of target, or any failed post-run check, exits
     non-zero and prints the failed check names.
   - Post-run queue/outbox not drained: follow
     [Stalled outbox](#2-recovering-a-stalled-outbox--webhook-backlog) and report
     the backlog; the run is not a pass if the ledger/reconciliation check fails.

4. Thresholds (aligned across `scripts/load/payments.js`, the runner, and this
   runbook): error rate < 1%, dropped iterations < 1%, p50 < 500 ms,
   p95 < 1,500 ms, p99 < 3,000 ms, achieved rate >= 95% of target. The JSON
   evidence also requires the queue/outbox drained, zero dead jobs/events, a
   balanced trial balance, no duplicate or unbalanced journals, and a clean
   reconciliation run with zero unresolved mismatches.

5. Evidence is written to `reports/load-summary-*.json` and
   `reports/load-evidence-*.json` (git-ignored) with date, commit, machine
   environment, achieved RPS, p50/p95/p99, drain time, and post-run checks. The
   committed reference baseline for 200 req/s on local hardware is
   [`docs/LOAD_TEST_BASELINE.md`](./docs/LOAD_TEST_BASELINE.md) and
   [`docs/load-baseline.json`](./docs/load-baseline.json); re-run and update both
   (with commit/date/environment) when changing the data path or thresholds.
   Nightly CI runs the same 200 req/s profile and uploads `reports/load-*.json`.

---

## 9. Quick SQL and endpoint reference

```bash
# Liveness + queue depth
curl -fsS http://localhost:4000/health

# Trial balance (auth required)
curl -fsS http://localhost:4000/v1/accounts \
  -H "Authorization: Bearer $PAYFLOW_API_KEY"

# Job queue
curl -fsS http://localhost:4000/v1/jobs \
  -H "Authorization: Bearer $PAYFLOW_API_KEY"

# Retry a dead job
curl -fsS -X POST http://localhost:4000/v1/jobs/$JOB_ID/retry \
  -H "Authorization: Bearer $PAYFLOW_API_KEY"

# Webhook events / deliveries
curl -fsS http://localhost:4000/v1/webhook_events \
  -H "Authorization: Bearer $PAYFLOW_API_KEY"
curl -fsS http://localhost:4000/v1/webhook_deliveries \
  -H "Authorization: Bearer $PAYFLOW_API_KEY"

# Ops status (outbox lag, jobs, worker heartbeat, ledger, reconciliation)
curl -fsS http://localhost:4000/v1/ops/status \
  -H "Authorization: Bearer $PAYFLOW_API_KEY"

# Run/read gateway-to-ledger reconciliation (report-only)
curl -fsS -X POST http://localhost:4000/v1/reconciliation/runs \
  -H "Authorization: Bearer $PAYFLOW_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"window_from":"2026-01-01T00:00:00.000Z","window_to":"2026-01-02T00:00:00.000Z"}'
curl -fsS http://localhost:4000/v1/reconciliation/runs \
  -H "Authorization: Bearer $PAYFLOW_API_KEY"

# Prometheus metrics (only when PAYFLOW_METRICS_TOKEN is set; 404 otherwise)
curl -fsS http://localhost:4000/metrics \
  -H "Authorization: Bearer $PAYFLOW_METRICS_TOKEN"
```

```sql
-- Pending/failed outbox backlog
select id, type, status, attempts, created_at, updated_at
  from webhook_events
 where status in ('pending','failed')
 order by created_at asc limit 20;

-- Active jobs and leases
select kind, status, count(*)
  from jobs group by kind, status order by kind, status;

-- Dead letters
select id, kind, aggregate_id, attempts, last_error
  from jobs where status = 'dead' order by updated_at desc limit 20;

-- Duplicate journals check (expect zero rows)
select source_type, source_id, count(*) as n
  from ledger_transactions group by source_type, source_id having n > 1;

-- Ledger totals (expect equal debits and credits)
select direction, sum(amount_minor) as total
  from ledger_entries group by direction;
```

---

## 10. Security and escalation notes

- Treat the API key, `PAYFLOW_API_KEY_PEPPER`, `PAYFLOW_DEMO_RESET_TOKEN`, and
  `PAYFLOW_METRICS_TOKEN` as secrets; never paste them into tickets or
  screenshots. Redact payloads from evidence artifacts if they contain customer
  data.
- Keep exactly **one** API instance with the mounted SQLite disk; do not run two
  writers or horizontal replicas.
- Escalate to the service owner for: unbalanced ledger, unexplained reconciliation
  mismatches after review, suspected data loss/corruption, or repeated dead
  webhook events after endpoint repair.
- Post-incident: attach the relevant DB snapshot reference, timeline, `/ops` or
  `/metrics` excerpt, SQL/curl outputs, and failure-harness or k6 evidence
  summary, then update this runbook with anything learned.
