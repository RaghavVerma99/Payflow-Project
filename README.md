# PayFlow

PayFlow is a local **payment-processing simulator** built with Fastify, SQLite, and React. It models the core mechanics of a payment system: idempotent API requests, asynchronous processing, refunds, double-entry ledger posting, and signed webhook delivery.

> **Simulation only.** PayFlow does not process real cards, connect to a payment provider, or move money.

## Features

- **API keys** — merchant-scoped Bearer authentication.
- **Payments** — idempotent creation, explicit status lifecycle, and simulator-driven outcomes (`approve`, `decline`, `timeout`, `transient`, `auto`).
- **Refunds** — partial/full refunds with reserved capacity and ledger reversal.
- **Ledger** — double-entry journals with a balanced trial view.
- **Webhooks** — endpoint registration, signed outbox events, delivery attempts, and redelivery.
- **Console** — a small operations UI for payments, refunds, ledger, webhooks, and API keys.

## Quick start

**Requirements:** Node.js 22+

```bash
npm ci
npm run seed
npm run dev
```

- API: `http://localhost:4000`
- Console: `http://localhost:5173`
- OpenAPI docs: `http://localhost:4000/docs`
- Health: `http://localhost:4000/health`

`npm run seed` creates a local merchant and demo data (idempotent) and writes a demo API key to `data/demo-key.json`.

## Scripts

| Command              | Description                           |
| -------------------- | ------------------------------------- |
| `npm run dev`        | Start API and web in development mode |
| `npm run seed`       | Create local demo data / API key      |
| `npm run seed:reset` | Reset the local SQLite DB and reseed  |
| `npm run typecheck`  | Type-check API and web                |
| `npm test`           | Run tests                             |
| `npm run build`      | Build web and API                     |
| `npm run verify`     | Type-check, test, and build           |

## Configuration

The API reads environment variables directly (see `.env.example`).

| Variable                           | Purpose                                                        |
| ---------------------------------- | -------------------------------------------------------------- |
| `PAYFLOW_DB_PATH`                  | SQLite database path (default: `./data/payflow.db`)            |
| `PAYFLOW_API_KEY_PEPPER`           | Secret used to hash API keys (required in production)          |
| `PAYFLOW_ALLOW_SIMULATOR_CONTROLS` | Enables scenario overrides (`false` recommended in production) |
| `PAYFLOW_WORKER_ENABLED`           | Runs the in-process background worker                          |
| `PAYFLOW_WORKER_POLL_MS`           | Worker poll interval                                           |

## Project structure

```text
apps/
  api/   Fastify API, SQLite schema, domain/services, worker
  web/   React + Vite operations console
```

## Notes

- Amounts are stored as integer minor units (paise) in INR.
- The worker processes payment/refund jobs and delivers webhooks from an outbox.
- Use `npm run seed:reset` to return to a clean local state.
