# Phase Audit: Code Quality, Hardening, and Testing

**Audit date:** 2026-12-23
**Scope:** repository at `main` (`1921343`), static review of `apps/api`, `apps/web`, `scripts`, CI/workflows, Docker, and docs.
**Method note:** `node_modules` is not installed and the environment has no network access, so
`npm ci`, `npm test`, `npm run typecheck`, and the load/failure harnesses were not executed
during this audit. Findings are based on source/config inspection; re-run the baseline commands
below in a networked environment before starting the phase.

## Implemented in this pass

- Blocked private/loopback webhook targets in demo/production paths (SSRF hardening); dev/test still allow local sinks.
- Scoped demo reset to the demo merchant's data and cleaned related jobs/events atomically before reseed.
- Added worker job fencing (`claimed_by`/running ownership checks) to prevent stale workers from overwriting reclaimed jobs.
- Added graceful worker shutdown with bounded drain wait in API and worker CLI.
- Hardened payment report CSV against spreadsheet formula injection and capped report rows.
- Canonicalized/validated report and settlement date inputs (real calendar dates, ISO normalization).
- Added `Cache-Control: no-store` on secret-bearing responses and redacted sensitive request headers in logs.

## Current phase

The reliability workstream (blueprint phases 0–5) is **implemented**: ledger/outbox invariants,
ops status and metrics, gateway-to-ledger reconciliation, failure-injection harness, k6 load
runner with a committed baseline, console `/ops` and `/runbook`, and CI/nightly wiring. Recent
commits are post-blueprint product expansion: reports and reconciliation pages, payment-method
editing, job/webhook filters, and console polish.

The project is therefore in **Phase 6: pre-release quality, hardening, and test-depth**.
Feature breadth now exceeds test and hardening depth, especially in the web console, security
boundaries around demo mode/SSRF, and worker/shutdown concurrency.

### Scorecard

| Area                         | State            | Summary                                                                                                                                                                                  |
| ---------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Architecture & domain design | **Strong**       | Clear service boundaries, double-entry ledger, transactional outbox, durable jobs, idempotency, migrations.                                                                             |
| Reliability evidence         | **Strong**       | Failure harness, load baseline, reconciliation, runbook, metrics, ops dashboard.                                                                                                         |
| Type safety & validation     | **Partial**      | Strict TS and Zod on API routes, but weak response/date schemas, duplicated web types, many `any` in scripts, scripts not typechecked.                                                  |
| API test depth               | **Partial–Strong** | Broad happy/error-path coverage across domains, but one 2,014-line `app.test.ts`, thin unit tests, no coverage gate.                                                                  |
| Web test depth               | **Weak**         | Only 3 tiny test files (`status`, `api`, `runbook`); ~18 pages and most components are untested.                                                                                         |
| Security hardening           | **Partial**      | Good auth hashing, timing-safe compares, SSRF-aware webhook delivery, production config guards; gaps in CSP, demo-mode SSRF/loopback, reset scope, report/CSV handling, rate-limit/proxy assumptions. |
| Concurrency & lifecycle      | **Partial**      | Lease-based jobs and immediate transactions, but no job fencing, no graceful worker drain on shutdown, stale-heartbeat risk during long drains.                                          |
| Code quality & structure     | **Partial**      | Readable code, but several 600–1,000+ line files, `tx as unknown as Db` casts, duplicated route mappers, no linter.                                                                     |
| CI/CD & supply chain         | **Partial**      | Format/typecheck/test/failure/build in CI; missing lint, coverage, security/dependency scan, Docker build/smoke, action SHA pinning, k6 checksum.                                        |
| Docs                         | **Strong**       | README, DEEP_DIVE, DEPLOYMENT, RUNBOOK, reliability blueprint, load baseline are aligned and detailed.                                                                                   |

## Key findings

Priorities: **P0** = fix before treating as hardened / public demo; **P1** = next phase must-do;
**P2** = quality/maintainability follow-up.

### P0 — Security, data integrity, reliability

1. **Demo mode enables SSRF to private and loopback hosts.**
   `apps/api/src/routes/webhooks.ts` passes `allowPrivateHosts: demoMode || env !== "production"`,
   and `apps/api/src/worker.ts` passes `allowLoopbackHosts: config.demoMode` (so Render's public
   demo can target `127.0.0.1` and link-local/metadata addresses). The demo API key is public by
   design (`GET /v1/demo/session`), so any visitor can register such an endpoint.
   *Fix:* allow private/loopback only in `dev`/`test` (and optionally only for the seeded sink
   host/port); explicitly block link-local/metadata ranges in every environment.
2. **Demo reset is global, not merchant-scoped.**
   `apps/api/src/services/demo.ts` deletes every row from all business tables (including other
   merchants such as `Beta Labs`), drops/recreates ledger triggers, and reseeds only the demo
   merchant; the delete and reseed are also in separate transactions while the worker may be
   running. *Fix:* scope deletes by merchant (or document single-tenant demo DB and remove other
   seeded merchants), make reset atomic, and pause/coordinate the worker during reset.
3. **Worker job completion has no fencing/ownership check.**
   `completeJob` / `failJob` update by `job_id` only; an expired lease can be reclaimed by worker
   B while worker A still completes/fails it, overwriting state or marking a resource dead.
   *Fix:* condition updates on `status = 'running' AND claimed_by = workerId`, return changes,
   and test lease-expiry races.
4. **Shutdown does not drain in-flight work.**
   `apps/api/src/server.ts` stops the timer and immediately closes the DB/process; an active
   `runDrain` (e.g., awaiting a 4s webhook POST) can continue against a closed connection.
   *Fix:* make `worker.stop()` async/awaitable, track the active tick, wait with a bounded grace
   period, and add SIGTERM tests.
5. **CSV export is vulnerable to formula injection and unbounded size.**
   `paymentReportCsv` (`apps/api/src/services/reports.ts`) does not neutralize values beginning
   with `=`, `+`, `-`, `@`, tab, or CR; `paymentReport` loads every payment in the window with no
   pagination/row cap. *Fix:* prefix dangerous cells with `'`, cap/stream report rows, and add
   tests for both.
6. **Date handling is inconsistent and lexicographically unsafe.**
   `normalizeWindow` validates with `Date.parse` but returns the original strings; non-ISO inputs
   are accepted and compared against ISO DB timestamps. `SettlementQuery` only regex-checks shape
   (e.g., `2026-99-99` passes). *Fix:* parse and canonicalize to ISO, validate real calendar
   dates, and normalize report parameters.

### P1 — Hardening, testing, CI

7. **No security headers/CSP.** `apps/api/src/app.ts` registers Helmet with
   `contentSecurityPolicy: false` and Swagger UI with `staticCSP: false`. Console stores the API
   key in `localStorage`; add a production CSP (start report-only), `frame-ancestors 'none'`,
   referrer/ permissions policies, and consider whether `/docs` should be public in production.
8. **Proxy/rate-limit assumptions.** `trustProxy: true` and manual `x-forwarded-for` parsing are
   enabled whenever `env === production`; if not strictly behind a trusted proxy, clients can
   spoof IPs and bypass the in-memory per-IP limit. Make proxy trust configurable, use Fastify's
   `request.ip` consistently, and add stricter limits for auth/demo/report/reconciliation routes.
9. **Sensitive responses and logs.** Secret-bearing responses (API key create, webhook secret
   create/rotate, demo session) should set `Cache-Control: no-store`; configure Pino redaction for
   `authorization`, reset/metrics tokens, and signing secrets.
10. **No linting or coverage gates.** No ESLint/TypeScript-eslint config; no coverage provider or
    thresholds configured in either Vitest config despite `coverage/` being git-ignored.
    `scripts/failure/run.ts` and `scripts/load/run.ts` are excluded from `typecheck` and contain
    many `any`s.
11. **Web test coverage is minimal.** Only `status.test.tsx`, `api.test.ts`, and
    `runbook.test.tsx` exist. Add Testing Library coverage for auth/login persistence, payments
    and dialogs, refunds, webhooks filters/secrets/redelivery, methods, treasury, api keys,
    ops/reconciliation/reports states, navigation/palette, and error/empty/loading states; add
    at least one Playwright happy-path E2E.
12. **API test depth/gaps.** Split the 2,014-line `app.test.ts`; add focused tests for:
    idempotency concurrency/expiry/TTL=0, job lease reclaim/fencing, graceful shutdown, worker
    heartbeat during long drains, scheduled reconciliation dedup and retention, full migration
    chain (v0→v5 and fresh-schema parity), config production guards, rate limiting/CORS/proxy,
    auth revoked key/disabled merchant, SSRF address matrix (IPv4/IPv6/DNS/redirect), CSV/date
    edge cases, and every route's 401/404/409/400 contract.
13. **CI hardening.** Add lint, coverage, typecheck for `scripts/`, `npm audit`/OSV or dependency
    review, Docker build + container healthcheck smoke, and a short load smoke job. Pin GitHub
    Actions to commit SHAs; verify the k6 tarball checksum in `nightly.yml` (currently downloaded
    without verification). Add Dependabot/Renovate and CodeQL. Remove or parameterize the
    machine-specific Windows hook path in `.github/hooks/impeccable.json`.
14. **Rate-limit write amplification.** `touchApiKey` updates on every authenticated request;
    debounce (e.g., only when `last_used_at` is older than a minute) to reduce write contention at
    200 rps.
15. **Retention/cleanup.** Idempotency records, jobs, webhook events/deliveries, reconciliation
    runs/mismatches, and `dev_sink` grow without bound. Add retention settings and a periodic
    cleanup job plus indexes; ensure reconciliation scheduling does not create runs faster than
    retention removes them.

### P2 — Code quality and maintainability

16. **Break up monoliths.** `worker.ts` (1,082 lines) mixes orchestration, handlers, scheduler,
    and delivery; `webhooks.tsx` (1,042), `overview.tsx` (872), `treasury.tsx` (852),
    `api.ts` (850), and `seed.ts` (590) mix concerns. Extract handler modules, hooks, API
    resource modules, and shared table/filter/dialog components.
17. **Reduce unsafe casts and duplicated schemas.** Replace repeated `tx as unknown as Db` with a
    typed transaction helper; remove `as any` in `ops.tsx` and scripts; replace duplicated
    reconciliation serializers with shared functions; move route-local schemas into `schemas.ts`.
18. **Strengthen schemas/types.** `ISODate` is `z.string()` and many response fields are unbounded
    strings; use ISO datetime/date validators, enums, and max lengths consistently. Consider
    generating web types from OpenAPI or a shared schema package to stop API/web drift.
19. **Typed domain errors.** Reconciliation currently throws plain `Error` and the route matches
    error-message prefixes; use `AppError`/`errors.invalid` and handle windows via Zod.
20. **Tighten compiler options.** Enable `noUncheckedIndexedAccess`, `noUnusedLocals`,
    `noUnusedParameters`, `noImplicitReturns`, and `noFallthroughCasesInSwitch` (at least in API);
    add scripts tsconfig.
21. **Frontend performance/accessibility.** Route-level lazy loading for large pages, shared
    query-key factory, error boundary, and an axe/accessibility smoke pass.
22. **Observability polish.** Add HTTP request/duration/error metrics (optional), make worker
    heartbeat update during long drains, and consider a separate readiness signal while keeping
    liveness lightweight.
23. **Supply-chain/image hygiene.** Runtime image copies all pruned workspace `node_modules`
    including web-only production deps; prune to API runtime deps only. Consider removing root
    `gosu` entrypoint in favor of pre-owned disk/init pattern, and document container hardening.

## Checklist

### A. Baseline and process
- [ ] Run `npm ci && npm run verify` on a clean checkout; record current pass/time.
- [ ] Record baseline coverage (`vitest run --coverage`) for API and web.
- [ ] Run `npm run test:failure` and `npm run load:smoke` locally; record results.
- [ ] Create a Phase 6 issue/milestone and link this checklist.
- [ ] Define exit criteria: lint+typecheck+test+coverage+failure+Docker smoke green in CI.

### B. Testing
- [ ] Add `@vitest/coverage-v8`, `coverage` config, baseline thresholds, and CI coverage artifact.
- [ ] Add ESLint flat config (typescript-eslint, react-hooks, jsx-a11y) and `lint` scripts.
- [ ] Add `tsconfig.scripts.json` or include `scripts/**` in typecheck; remove `any` there.
- [ ] Split `app.test.ts` by domain; extract app/auth/DB/sink test factories.
- [ ] Add API unit/integration tests for items 12 above (idempotency, leases/fencing,
      shutdown, heartbeat, migrations, config guards, rate limit/proxy, auth, SSRF, CSV/dates,
      route error contracts).
- [ ] Add web page/component tests (MSW/mocked API) covering happy, loading, empty, and error
      states for all console pages; test auth persistence/logout/demo login.
- [ ] Add one Playwright E2E: demo login → create payment → worker drains → refund → report/ops.
- [ ] Extend failure harness: kill API mid-request, SQLite busy contention, slow/redirect/DNS
      webhook targets, graceful SIGTERM drain, corrupt/incomplete WAL recovery.
- [ ] Add periodic (not PR-blocking) `load:smoke` to CI/nightly and trend artifacts.

### C. Hardening (security & reliability)
- [ ] Restrict private/loopback webhook targets in demo mode; block link-local/metadata always.
- [ ] Scope demo reset to the demo merchant; make reset atomic and worker-safe.
- [ ] Add job fencing (`claimed_by`/status conditions) and lease-expiry race tests.
- [ ] Implement graceful worker drain with bounded shutdown timeout; test SIGTERM/SIGINT.
- [ ] Neutralize CSV formula injection; cap/stream report rows; add tests.
- [ ] Canonicalize/validate report and settlement dates; add calendar-date validation.
- [ ] Add production CSP (report-only first), review `/docs` exposure, set `no-store` on secret
      responses, configure log redaction.
- [ ] Make proxy trust explicit/configurable; normalize rate-limit keying; add per-route stricter
      limits where appropriate.
- [ ] Debounce `touchApiKey`; add retention cleanup for idempotency/jobs/webhooks/reconciliation.
- [ ] Update worker heartbeat during long drains; ensure shutdown waits for active tick.
- [ ] Review webhook secret storage at rest and DB file permissions in deployment docs.

### D. CI, supply chain, deployment
- [ ] CI: add lint, scripts typecheck, coverage report, `npm audit --omit=dev`/OSV scan.
- [ ] CI: add Docker build and container `/health` smoke (plus non-root user check).
- [ ] Pin GitHub Actions to commit SHAs; verify k6 archive checksum in `nightly.yml`.
- [ ] Enable Dependabot/Renovate, CodeQL, dependency review on PRs.
- [ ] Remove/parameterize `.github/hooks/impeccable.json` local Windows path.
- [ ] Slim runtime image to API production dependencies; review container privilege/init setup.

### E. Code quality
- [ ] Split `worker.ts` into handlers/scheduler/delivery modules; split large web pages and
      `api.ts`; split `seed.ts`.
- [ ] Replace `tx as unknown as Db` with a typed transaction helper; remove `as any` casts.
- [ ] Consolidate duplicated route serializers and route-local schemas.
- [ ] Strengthen Zod response/request schemas (dates, enums, max lengths); consider shared/generated
      API types for the web client.
- [ ] Replace message-matching reconciliation errors with `AppError` domain errors.
- [ ] Enable stricter TS compiler flags incrementally; add route lazy loading and error boundary.
- [ ] Add optional HTTP request metrics and review worker readiness observability.

## Suggested sequencing

1. **Quick wins (1–2 days):** items 1–4 (SSRF, reset scope, fencing, graceful drain) + CSV/date
   fixes; add lint and coverage baseline.
2. **Security/CI hardening (2–3 days):** CSP, caching/redaction, proxy/rate-limit, CI hardening,
   retention, webhook tests.
3. **Test depth (3–5 days):** split API tests, add missing API suites, web page tests, one E2E,
   extend failure harness.
4. **Refactor (ongoing):** worker/page/seed decomposition, typed transaction helper, schemas/types,
   stricter compiler flags, image slimming.

## Baseline commands

```bash
npm ci
npm run verify
npm run test:failure
npm run load:smoke
npm run format:check
# after adding coverage:
npx vitest run --coverage --root apps/api
npx vitest run --coverage --root apps/web
```
