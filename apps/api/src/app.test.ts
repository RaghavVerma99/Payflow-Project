import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { createMerchant } from "./services/auth";
import { runDrain } from "./worker";

describe("PayFlow core", () => {
  let app = createApp({
    config: {
      env: "test",
      workerEnabled: false,
      allowSimulatorControls: true,
    },
    dbPath: ":memory:",
  });
  let key = "";
  let merchantId = "";

  beforeEach(() => {
    app = createApp({
      config: {
        env: "test",
        workerEnabled: false,
        allowSimulatorControls: true,
        apiKeyPepper: "test-pepper-1234567890",
      },
      dbPath: ":memory:",
    });
    const created = createMerchant(
      app.db,
      "Test merchant",
      app.config.apiKeyPepper,
    );
    merchantId = created.merchantId;
    key = created.rawKey;
  });

  afterEach(async () => {
    await app.close();
  });

  it("GET /health returns ok", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("ok");
    expect(body.service).toBe("payflow");
  });

  it("rejects unauthenticated requests", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/payments" });
    expect(res.statusCode).toBe(401);
  });

  it("creates and lists a payment (idempotent)", async () => {
    const headers = {
      authorization: `Bearer ${key}`,
      "idempotency-key": "idem_1",
    };
    const payload = {
      amount_minor: 2500,
      currency: "INR",
      description: "Test",
    };

    const first = await app.inject({
      method: "POST",
      url: "/v1/payments",
      headers,
      payload,
    });
    expect(first.statusCode).toBe(202);
    const p1 = first.json();
    expect(p1.amount_minor).toBe(2500);
    expect(p1.status).toBe("created");

    const replay = await app.inject({
      method: "POST",
      url: "/v1/payments",
      headers,
      payload,
    });
    expect(replay.statusCode).toBe(202);
    expect(replay.json().id).toBe(p1.id);

    const list = await app.inject({
      method: "GET",
      url: "/v1/payments",
      headers: { authorization: `Bearer ${key}` },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().data.length).toBe(1);
  });

  it("processes a payment via worker and posts ledger", async () => {
    const headers = {
      authorization: `Bearer ${key}`,
      "idempotency-key": "idem_p",
    };
    const created = await app.inject({
      method: "POST",
      url: "/v1/payments",
      headers,
      payload: {
        amount_minor: 5000,
        currency: "INR",
        simulator_scenario: "approve",
      },
    });
    const payment = created.json();

    await runDrain(
      { db: app.db, config: app.config, workerId: "wkr_test" },
      10,
    );

    const fetched = await app.inject({
      method: "GET",
      url: `/v1/payments/${payment.id}`,
      headers: { authorization: `Bearer ${key}` },
    });
    expect(fetched.statusCode).toBe(200);
    const body = fetched.json();
    expect(body.status).toBe("succeeded");

    const accounts = await app.inject({
      method: "GET",
      url: "/v1/accounts",
      headers: { authorization: `Bearer ${key}` },
    });
    expect(accounts.statusCode).toBe(200);
    const acct = accounts.json();
    expect(acct.trial_balance.balanced).toBe(true);
    expect(acct.trial_balance.debits_minor).toBe(5000);
  });

  it("creates and processes a refund", async () => {
    const headers = { authorization: `Bearer ${key}` };
    const created = await app.inject({
      method: "POST",
      url: "/v1/payments",
      headers: { ...headers, "idempotency-key": "idem_pay_ref" },
      payload: {
        amount_minor: 3000,
        currency: "INR",
        simulator_scenario: "approve",
      },
    });
    const payment = created.json();
    await runDrain(
      { db: app.db, config: app.config, workerId: "wkr_test" },
      10,
    );

    const refundRes = await app.inject({
      method: "POST",
      url: "/v1/refunds",
      headers: { ...headers, "idempotency-key": "idem_ref" },
      payload: {
        payment_id: payment.id,
        amount_minor: 1000,
        simulator_scenario: "approve",
      },
    });
    expect(refundRes.statusCode).toBe(202);
    await runDrain(
      { db: app.db, config: app.config, workerId: "wkr_test" },
      10,
    );

    const refund = refundRes.json();
    const fetched = await app.inject({
      method: "GET",
      url: `/v1/refunds/${refund.id}`,
      headers,
    });
    expect(fetched.json().status).toBe("succeeded");

    const paymentAfter = await app.inject({
      method: "GET",
      url: `/v1/payments/${payment.id}`,
      headers,
    });
    expect(paymentAfter.json().status).toBe("partially_refunded");
    expect(paymentAfter.json().refunded_minor).toBe(1000);
  });

  it("creates webhook endpoint and lists it", async () => {
    const headers = { authorization: `Bearer ${key}` };
    const created = await app.inject({
      method: "POST",
      url: "/v1/webhook_endpoints",
      headers,
      payload: { url: "https://example.com/webhooks", description: "Test" },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json();
    expect(body.secret).toMatch(/^whsec_/);

    const list = await app.inject({
      method: "GET",
      url: "/v1/webhook_endpoints",
      headers,
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().data[0].url).toBe("https://example.com/webhooks");
  });
});
