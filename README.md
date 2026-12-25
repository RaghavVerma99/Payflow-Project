# PayFlow

PayFlow is a local **payment-processing simulator**. It models an idempotent payments API, a simple background worker, double-entry ledger posting, refunds, and signed webhook delivery.

> **Simulation only.** No real card data, no real processor, no real money movement.

## What it includes

- Merchant-scoped API keys (Bearer auth)
- Idempotent payment creation with an explicit status lifecycle
- Simulated processor outcomes (`approve`, `decline`, `timeout`, `transient`, `auto`)
- Refunds with reserved capacity and ledger reversal
- Double-entry ledger (journal + balanced entries)
- Webhook endpoints, signed events, delivery log, and redelivery
- Basic operations console (overview, payments, refunds, ledger, webhooks, API keys)

## Quick start

Requirements: Node.js 22+

```bash
npm ci
npm run seed
npm run dev
```

- API: http://localhost:4000
- Console: http://localhost:5173
- OpenAPI docs: http://localhost:4000/docs
- Health: http://localhost:4000/health

The seed is idempotent and writes the local demo API key to `data/demo-key.json`.

## Useful commands

```bash
npm run dev        # start API and web
npm run seed       # create demo merchant/data
npm run seed:reset # reset local DB and reseed
npm run typecheck  # typecheck API and web
npm test           # run tests
npm run build      # build web + API
npm run verify     # typecheck + test + build
```

## Configuration

The API reads environment variables directly (see `.env.example`). Key settings:

- `PAYFLOW_DB_PATH` (default `data/payflow.db`)
- `PAYFLOW_API_KEY_PEPPER` (required/strong in production)
- `PAYFLOW_ALLOW_SIMULATOR_CONTROLS` (scenario controls; keep `false` in production)
- `PAYFLOW_WORKER_ENABLED` / `PAYFLOW_WORKER_POLL_MS`

## Project layout

```text
apps/api/  Fastify API, SQLite schema, worker, domain/services
apps/web/  React operations console
```

## Notes

- Amounts are integer minor units (paise) in INR.
- The worker processes payments/refunds and delivers webhooks from an outbox.
- For a clean local state, use `npm run seed:reset`.
