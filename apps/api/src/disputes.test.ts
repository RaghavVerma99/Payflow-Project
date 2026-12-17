import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./app";
import { createMerchant } from "./services/auth";
import { runDrain } from "./worker";

const PEPPER = "test-pepper";

let app: FastifyInstance;
let key: string;

function auth() {
  return { authorization: `Bearer ${key}` };
}

async function drain(): Promise<number> {
  return runDrain({ db: app.db, config: app.config, workerId: "test-worker" });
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
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe("disputes", () => {
  it("returns updated note when resolving a dispute", async () => {
    const payment = await app.inject({
      method: "POST",
      url: "/v1/payments",
      headers: { ...auth(), "idempotency-key": "pay-dp-1" },
      payload: { amount_minor: 10000, simulator_scenario: "approve" },
    });
    expect(payment.statusCode).toBe(202);
    await drain();

    const dispute = await app.inject({
      method: "POST",
      url: "/v1/disputes",
      headers: { ...auth(), "idempotency-key": "dp-1" },
      payload: {
        payment_id: payment.json().id,
        amount_minor: 1000,
        reason: "fraudulent",
      },
    });
    expect(dispute.statusCode).toBe(201);

    const resolved = await app.inject({
      method: "POST",
      url: `/v1/disputes/${dispute.json().id}/resolve`,
      headers: auth(),
      payload: { outcome: "lost", note: "evidence insufficient" },
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json().status).toBe("lost");
    expect(resolved.json().note).toBe("evidence insufficient");
    expect(resolved.json().resolved_at).toBeTruthy();
  });
});
