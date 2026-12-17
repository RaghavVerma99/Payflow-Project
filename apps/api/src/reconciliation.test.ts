import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { createMerchant } from "./services/auth";
import { recordGatewayEvent } from "./services/gateway-events";
import { postJournal, paymentJournalLines } from "./services/ledger";
import { runDrain } from "./worker";

const PEPPER = "test-pepper";

let app: FastifyInstance;
let key: string;
let merchantId: string;

function auth(keyValue = key) {
  return { authorization: `Bearer ${keyValue}` };
}

async function drain(): Promise<number> {
  return runDrain({ db: app.db, config: app.config, workerId: "test-worker" });
}

async function createPayment(payload: Record<string, unknown> = {}) {
  return app.inject({
    method: "POST",
    url: "/v1/payments",
    headers: auth(),
    payload: { amount_minor: 24_900, ...payload },
  });
}

beforeEach(async () => {
  app = createApp({
    dbPath: ":memory:",
    config: {
      env: "test",
      workerEnabled: false,
      allowSimulatorControls: true,
      apiKeyPepper: PEPPER,
      rateLimitMax: 100_000,
      logLevel: "silent",
    },
  });
  const merchant = createMerchant(app.db, "Test Merchant", PEPPER);
  key = merchant.rawKey;
  merchantId = merchant.merchantId;
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe("reconciliation", () => {
  it("reports clean after a normal settled flow", async () => {
    await createPayment({ simulator_scenario: "approve" });
    await drain();

    const from = "2000-01-01T00:00:00.000Z";
    const to = "2100-01-01T00:00:00.000Z";
    const res = await app.inject({
      method: "POST",
      url: "/v1/reconciliation/runs",
      headers: auth(),
      payload: { window_from: from, window_to: to, grace_seconds: 0 },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.run.status).toBe("completed");
    expect(body.run.mismatch_count).toBe(0);
    expect(body.run.summary.unresolved_mismatches).toBe(0);
    expect(body.mismatches).toHaveLength(0);
  });

  it("detects missing_journal, orphan_journal, amount_mismatch, currency_mismatch, duplicate_gateway_event, and unmatched_pending", async () => {
    // missing_journal (fact exists, no journal)
    recordGatewayEvent(app.db, {
      gatewayEventId: "gw_missing_1",
      merchantId,
      sourceType: "payment",
      sourceId: "pay_missing",
      type: "payment.succeeded",
      amountMinor: 1000,
      currency: "INR",
      occurredAt: "2026-01-01T00:00:00.000Z",
      payload: {},
    });

    // amount_mismatch (journal exists but amount differs)
    postJournal(app.db, {
      merchantId,
      sourceType: "payment",
      sourceId: "pay_amount",
      lines: paymentJournalLines(2000),
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    recordGatewayEvent(app.db, {
      gatewayEventId: "gw_amount_1",
      merchantId,
      sourceType: "payment",
      sourceId: "pay_amount",
      type: "payment.succeeded",
      amountMinor: 1500,
      currency: "INR",
      occurredAt: "2026-01-01T00:01:00.000Z",
      payload: {},
    });

    // currency_mismatch
    postJournal(app.db, {
      merchantId,
      sourceType: "payment",
      sourceId: "pay_currency",
      lines: paymentJournalLines(3000),
      createdAt: "2026-01-01T00:02:00.000Z",
    });
    recordGatewayEvent(app.db, {
      gatewayEventId: "gw_currency_1",
      merchantId,
      sourceType: "payment",
      sourceId: "pay_currency",
      type: "payment.succeeded",
      amountMinor: 3000,
      currency: "USD",
      occurredAt: "2026-01-01T00:02:00.000Z",
      payload: {},
    });

    // duplicate_gateway_event (same source, different gateway ids)
    postJournal(app.db, {
      merchantId,
      sourceType: "payment",
      sourceId: "pay_dup",
      lines: paymentJournalLines(500),
      createdAt: "2026-01-01T00:03:00.000Z",
    });
    recordGatewayEvent(app.db, {
      gatewayEventId: "gw_dup_1",
      merchantId,
      sourceType: "payment",
      sourceId: "pay_dup",
      type: "payment.succeeded",
      amountMinor: 500,
      currency: "INR",
      occurredAt: "2026-01-01T00:03:00.000Z",
      payload: {},
    });
    recordGatewayEvent(app.db, {
      gatewayEventId: "gw_dup_2",
      merchantId,
      sourceType: "payment",
      sourceId: "pay_dup",
      type: "payment.succeeded",
      amountMinor: 500,
      currency: "INR",
      occurredAt: "2026-01-01T00:03:01.000Z",
      payload: {},
    });

    // orphan_journal (journal exists, no gateway fact)
    postJournal(app.db, {
      merchantId,
      sourceType: "payment",
      sourceId: "pay_orphan",
      lines: paymentJournalLines(700),
      createdAt: "2026-01-01T00:04:00.000Z",
    });

    // unmatched_pending (recent fact, within grace)
    recordGatewayEvent(app.db, {
      gatewayEventId: "gw_pending_1",
      merchantId,
      sourceType: "payment",
      sourceId: "pay_pending",
      type: "payment.succeeded",
      amountMinor: 900,
      currency: "INR",
      occurredAt: new Date().toISOString(),
      payload: {},
    });

    const res = await app.inject({
      method: "POST",
      url: "/v1/reconciliation/runs",
      headers: auth(),
      payload: {
        window_from: "2026-01-01T00:00:00.000Z",
        window_to: "2100-01-01T00:00:00.000Z",
        grace_seconds: 300,
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    const categories = body.mismatches.map(
      (m: { category: string }) => m.category,
    );

    expect(categories).toContain("missing_journal");
    expect(categories).toContain("orphan_journal");
    expect(categories).toContain("amount_mismatch");
    expect(categories).toContain("currency_mismatch");
    expect(categories).toContain("duplicate_gateway_event");
    expect(categories).toContain("unmatched_pending");
    expect(body.run.summary.unresolved_mismatches).toBeGreaterThan(0);
  });

  it("lists and fetches runs with merchant isolation", async () => {
    const other = createMerchant(app.db, "Other Merchant", PEPPER);
    const from = "2000-01-01T00:00:00.000Z";
    const to = "2100-01-01T00:00:00.000Z";

    const run = await app.inject({
      method: "POST",
      url: "/v1/reconciliation/runs",
      headers: auth(),
      payload: { window_from: from, window_to: to, grace_seconds: 0 },
    });
    expect(run.statusCode).toBe(201);
    const runId = run.json().run.id;

    const list = await app.inject({
      method: "GET",
      url: "/v1/reconciliation/runs",
      headers: auth(),
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.some((r: { id: string }) => r.id === runId)).toBe(
      true,
    );

    const detail = await app.inject({
      method: "GET",
      url: `/v1/reconciliation/runs/${runId}`,
      headers: auth(),
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().run.id).toBe(runId);

    const otherDetail = await app.inject({
      method: "GET",
      url: `/v1/reconciliation/runs/${runId}`,
      headers: auth(other.rawKey),
    });
    expect(otherDetail.statusCode).toBe(404);
  });

  it("is deterministic for the same window (rerun reports same mismatch set)", async () => {
    recordGatewayEvent(app.db, {
      gatewayEventId: "gw_det_1",
      merchantId,
      sourceType: "payment",
      sourceId: "pay_det",
      type: "payment.succeeded",
      amountMinor: 1000,
      currency: "INR",
      occurredAt: "2026-01-01T00:00:00.000Z",
      payload: {},
    });

    const payload = {
      window_from: "2026-01-01T00:00:00.000Z",
      window_to: "2026-01-02T00:00:00.000Z",
      grace_seconds: 0,
    };
    const a = await app.inject({
      method: "POST",
      url: "/v1/reconciliation/runs",
      headers: auth(),
      payload,
    });
    const b = await app.inject({
      method: "POST",
      url: "/v1/reconciliation/runs",
      headers: auth(),
      payload,
    });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);

    const catsA = a
      .json()
      .mismatches.map(
        (m: { category: string; source_id: string }) =>
          `${m.category}:${m.source_id}`,
      )
      .sort();
    const catsB = b
      .json()
      .mismatches.map(
        (m: { category: string; source_id: string }) =>
          `${m.category}:${m.source_id}`,
      )
      .sort();
    expect(catsB).toEqual(catsA);
  });
});
