import { eq } from "drizzle-orm";
import { loadConfig } from "./config";
import { createDb } from "./db";
import { merchants } from "./schema";
import { runReconciliation } from "./services/reconciliation";

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

const from = arg("from");
const to = arg("to");
if (!from || !to) {
  console.error(
    "Usage: npm run reconcile -- --from <iso> --to <iso> [--merchant <id>] [--grace <seconds>]",
  );
  process.exit(2);
}

const merchantId = arg("merchant");
const grace = arg("grace") ? Number(arg("grace")) : undefined;
const config = loadConfig({ workerEnabled: false });
const handle = createDb(config.dbPath);

try {
  const targets = merchantId
    ? [{ id: merchantId }]
    : handle.db
        .select({ id: merchants.id })
        .from(merchants)
        .where(eq(merchants.status, "active"))
        .all();

  const reports = targets.map((merchant) => {
    const report = runReconciliation(handle.db, {
      merchantId: merchant.id,
      windowFrom: from,
      windowTo: to,
      graceSeconds: grace ?? config.reconciliationGraceSeconds,
    });
    return {
      run: {
        id: report.run.id,
        merchant_id: report.run.merchantId,
        window_from: report.run.windowFrom,
        window_to: report.run.windowTo,
        status: report.run.status,
        checked_count: report.run.checkedCount,
        mismatch_count: report.run.mismatchCount,
        summary: report.run.summary ? JSON.parse(report.run.summary) : null,
        created_at: report.run.createdAt,
        finished_at: report.run.finishedAt,
      },
      mismatches: report.mismatches.map((m) => ({
        id: m.id,
        run_id: m.runId,
        merchant_id: m.merchantId,
        category: m.category,
        source_type: m.sourceType,
        source_id: m.sourceId,
        gateway_event_id: m.gatewayEventId,
        expected_minor: m.expectedMinor,
        actual_minor: m.actualMinor,
        details: m.details,
        created_at: m.createdAt,
      })),
    };
  });

  console.log(JSON.stringify({ ok: true, reports }, null, 2));
} finally {
  handle.close();
}
