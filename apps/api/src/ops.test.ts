import { describe, expect, it } from "vitest";
import { createDb } from "./db";
import { createMerchant } from "./services/auth";
import { recordGatewayEvent } from "./services/gateway-events";
import {
  globalOpsMetrics,
  opsStatus,
  recordWorkerHeartbeat,
  renderPrometheusMetrics,
} from "./services/ops";
import { runReconciliation } from "./services/reconciliation";

const PEPPER = "ops-test-pepper";

function setup() {
  const handle = createDb(":memory:");
  const merchant = createMerchant(handle.db, "Ops Test Merchant", PEPPER);
  return { handle, merchant };
}

describe("opsStatus worker semantics", () => {
  it("reports stale when in-process worker is enabled without a heartbeat", () => {
    const { handle, merchant } = setup();
    try {
      const status = opsStatus(handle.db, merchant.merchantId, {
        workerEnabled: true,
      });
      expect(status.worker.enabled).toBe(true);
      expect(status.worker.enabled_in_process).toBe(true);
      expect(status.worker.heartbeats).toEqual([]);
      expect(status.worker.stale).toBe(true);
    } finally {
      handle.close();
    }
  });

  it("treats a fresh standalone heartbeat as healthy when API worker is disabled", () => {
    const { handle, merchant } = setup();
    try {
      const now = Date.now();
      recordWorkerHeartbeat(
        handle.db,
        "wkr_standalone",
        new Date(now - 2_000).toISOString(),
      );

      const split = opsStatus(handle.db, merchant.merchantId, {
        workerEnabled: false,
        nowMs: now,
      });
      expect(split.worker.enabled).toBe(false);
      expect(split.worker.enabled_in_process).toBe(false);
      expect(split.worker.stale).toBe(false);

      const inProcess = opsStatus(handle.db, merchant.merchantId, {
        workerEnabled: true,
        nowMs: now,
      });
      expect(inProcess.worker.enabled).toBe(true);
      expect(inProcess.worker.enabled_in_process).toBe(true);
      expect(inProcess.worker.stale).toBe(false);
    } finally {
      handle.close();
    }
  });

  it("marks old heartbeats stale regardless of process worker mode", () => {
    const { handle, merchant } = setup();
    try {
      const now = Date.now();
      recordWorkerHeartbeat(
        handle.db,
        "wkr_old",
        new Date(now - 60_000).toISOString(),
      );

      const split = opsStatus(handle.db, merchant.merchantId, {
        workerEnabled: false,
        nowMs: now,
      });
      expect(split.worker.stale).toBe(true);

      const inProcess = opsStatus(handle.db, merchant.merchantId, {
        workerEnabled: true,
        nowMs: now,
      });
      expect(inProcess.worker.stale).toBe(true);
    } finally {
      handle.close();
    }
  });
});

describe("global reconciliation metrics", () => {
  it("exports unresolved mismatches from reconciliation", () => {
    const { handle, merchant } = setup();
    try {
      recordGatewayEvent(handle.db, {
        gatewayEventId: "gw_missing_1",
        merchantId: merchant.merchantId,
        sourceType: "payment",
        sourceId: "pay_missing_1",
        type: "payment.succeeded",
        amountMinor: 5_000,
        occurredAt: "2020-01-01T00:00:00.000Z",
      });
      runReconciliation(handle.db, {
        merchantId: merchant.merchantId,
        windowFrom: "2000-01-01T00:00:00.000Z",
        windowTo: "2100-01-01T00:00:00.000Z",
        graceSeconds: 0,
      });

      const metrics = globalOpsMetrics(handle.db);
      expect(metrics.reconciliation_unresolved_mismatches).toBe(1);
      const rendered = renderPrometheusMetrics(metrics);
      expect(rendered).toContain(
        "payflow_reconciliation_unresolved_mismatches 1",
      );
    } finally {
      handle.close();
    }
  });

  it("uses only the latest reconciliation run when timestamps tie", () => {
    const { handle, merchant } = setup();
    try {
      const at = "2026-01-01T00:00:00.000Z";
      const insert = handle.sqlite.prepare(
        `INSERT INTO reconciliation_runs
         (id, merchant_id, window_from, window_to, status, checked_count, mismatch_count, summary, created_at, finished_at)
         VALUES (?, ?, ?, ?, 'completed', 1, ?, ?, ?, ?)`,
      );
      insert.run(
        "rcr_a",
        merchant.merchantId,
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T01:00:00.000Z",
        5,
        JSON.stringify({ unresolved_mismatches: 5 }),
        at,
        at,
      );
      insert.run(
        "rcr_b",
        merchant.merchantId,
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T01:00:00.000Z",
        0,
        JSON.stringify({ unresolved_mismatches: 0 }),
        at,
        at,
      );

      expect(
        globalOpsMetrics(handle.db).reconciliation_unresolved_mismatches,
      ).toBe(0);
      const status = opsStatus(handle.db, merchant.merchantId, {
        workerEnabled: false,
      });
      expect(status.reconciliation.unresolved_mismatches).toBe(0);
    } finally {
      handle.close();
    }
  });
});
