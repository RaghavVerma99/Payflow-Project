# PayFlow

A payment operations **simulator** built with Fastify, SQLite, React, and TypeScript. Explore payment lifecycles, retries, refunds, payouts, disputes, signed webhooks, and double-entry accounting through an API and web console.

> **Simulation only.** PayFlow does not accept card numbers, connect to a processor, or move real money. Amounts are integer paise in a SQLite database. It is not a payment service.

A public demo runs on [Render](./DEPLOYMENT.md) as a single Docker service with a persistent disk. The same origin serves the console, API, OpenAPI docs, and background worker.

## Quick start

Requirements: Node.js 22 or newer.

```bash
npm ci
npm run seed
npm run dev
```

Open the console at [http://localhost:5173](http://localhost:5173). The API runs at [http://localhost:4000](http://localhost:4000), with OpenAPI docs at `/docs` and health at `/health`.

The seed creates sample merchants, activity, and a demo API key at `data/demo-key.json`. Seeding is idempotent.

## What’s included

- Merchant-scoped API keys, idempotent payments/refunds/payouts, deterministic processor outcomes, retries, dead letters, timeout reconciliation
- Immutable double-entry journals, balance-bounded payouts, dispute accounting
- Tokenized payment methods; card numbers are never accepted or stored
- Transactional webhook outbox, HMAC signatures, delivery history, retry
- Operations console: overview, payments, refunds, ledger, reports, treasury, methods, webhooks, playground, API keys, guide, operations, reconciliation, runbook

### Reliability proof

PayFlow ships evidence that the ledger and outbox survive load and failure; see
[`docs/RELIABILITY_BLUEPRINT.md`](./docs/RELIABILITY_BLUEPRINT.md) for the design
and [`RUNBOOK.md`](./RUNBOOK.md) for operational procedures.

- k6 load test at 200 requests/second recording p50, p95, and p99, plus drain,
  dead-letter, ledger-integrity, and reconciliation checks (`npm run load:test`;
  measured baseline in [`docs/LOAD_TEST_BASELINE.md`](./docs/LOAD_TEST_BASELINE.md))
- Failure injection harness (`npm run test:failure`): kill the worker mid-outbox,
  duplicate webhooks, database restart, and partial endpoint failure, asserting
  the ledger still balances
- Gateway-to-ledger reconciliation job (`POST /v1/reconciliation/runs`,
  `npm run reconcile`, scheduled worker job) that reports mismatches without
  mutating journals
- Operations dashboard (`/ops`) backed by `GET /v1/ops/status` for outbox lag,
  job counts, worker heartbeat, trial balance, and latest reconciliation, plus
  optional token-guarded `GET /metrics` Prometheus text
- Console runbook (`/runbook`) covering backlog, crash recovery, duplicate
  webhooks, database restart, reconciliation mismatches, ledger imbalance, and
  load-test regressions

Existing timeout reconciliation (`reconcile_payment`, `reconcile_refund`,
`reconcile_payout`) resolves `unknown` outcomes via `lookupSimulation`. The
gateway-to-ledger reconciliation is a separate, report-only comparison.

## Useful commands

```bash
npm run dev        # Start API and console
npm run seed       # Create demo data if the database is empty
npm run seed:reset # Delete the database and rebuild demo data
npm run typecheck  # Check API and console TypeScript
npm test           # Run API and console tests
npm run build      # Build both applications
npm run verify     # Typecheck, tests, and production build
npm run worker     # Start the standalone worker against PAYFLOW_DB_PATH
npm run reconcile -- --from <iso> --to <iso> [--merchant <id>] [--grace <seconds>]
npm run test:failure # Failure-injection harness (isolated temp DB, ~40s)
npm run load:smoke # Short k6 sanity check (20 req/s × 5s, isolated temp DB)
npm run load:test  # Full k6 profile (200 req/s × 60s, isolated temp DB)
```

`load:test` and `load:smoke` require local `k6`. They create a temporary local
SQLite database, start API and worker as separate processes, refuse external
targets, and write JSON evidence to the git-ignored `reports/` directory.

## Configuration and demo mode

Copy `.env.example` to `.env` to override defaults. The API reads environment variables directly; npm scripts do not load `.env` automatically.

Local development binds to `127.0.0.1:4000`. In production, set an absolute `PAYFLOW_DB_PATH`, a unique `PAYFLOW_API_KEY_PEPPER`, and `PAYFLOW_ALLOW_SIMULATOR_CONTROLS=false` unless you are running the public demo.

Set `PAYFLOW_DEMO_MODE=true` to run a public showcase while keeping production guards: the demo session, simulator scenarios, webhook sink, and reset endpoint become available.

Demo mode never permits wildcard CORS and still requires a non-default API key pepper. See [DEPLOYMENT.md](./DEPLOYMENT.md) for the Render walkthrough, reset command, and security notes.

## Deploying to Render

The repository includes a [`render.yaml`](./render.yaml) Blueprint, a production [`Dockerfile`](./Dockerfile), and a first-boot entrypoint that seeds an empty disk. The service runs a single instance because SQLite and the in-process worker are not horizontally scalable.

1. Push the repository to GitHub or GitLab.
2. In Render, choose **New → Blueprint** and select the repository.
3. Apply the Blueprint. It provisions one Docker web service and a 1 GB disk at `/data`.
4. Open the service URL and click **Open the demo workspace**.

Full instructions, the environment matrix, reset workflow, and troubleshooting are in [DEPLOYMENT.md](./DEPLOYMENT.md).

## Project layout

```text
apps/api/  Fastify API, SQLite schema and migrations, worker, simulator
apps/web/  React operations console
docs/      Reliability blueprint and measured load baseline
scripts/   Failure-injection harness and k6 load runner/profiles
```

See [DEEP_DIVE.md](./DEEP_DIVE.md) for state machines, accounting rules, storage
details, and walkthroughs. For incidents, see [`RUNBOOK.md`](./RUNBOOK.md). For
the reliability roadmap, see
[`docs/RELIABILITY_BLUEPRINT.md`](./docs/RELIABILITY_BLUEPRINT.md).

Operations commands are listed under [Useful commands](#useful-commands) and
[`RUNBOOK.md`](./RUNBOOK.md). Failure and load scripts only touch isolated local
databases and never the shared Render demo or production.

## Scope

PayFlow is a learning and demonstration project, not a payment service. It intentionally has no real processor integration, card data, multi-currency support, fees, subscriptions, user accounts, or external message broker. SQLite keeps setup simple; a deployment must run a single instance and mount persistent storage.
