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

  const reports = targets.map((merchant) =>
    runReconciliation(handle.db, {
      merchantId: merchant.id,
      windowFrom: from,
      windowTo: to,
      graceSeconds: grace ?? config.reconciliationGraceSeconds,
    }),
  );

  console.log(JSON.stringify({ ok: true, reports }, null, 2));
} finally {
  handle.close();
}
