import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { and, eq } from "drizzle-orm";
import { demoKeyPath, loadConfig } from "./config";
import { createDb, type Db } from "./db";
import { newId, nowIso } from "./domain";
import {
  merchants,
  paymentAttempts,
  paymentEvents,
  payments,
  refunds,
  webhookEndpoints,
} from "./schema";
import {
  createApiKeyForMerchant,
  createMerchant,
  resolveApiKey,
} from "./services/auth";
import {
  paymentJournalLines,
  postJournal,
  refundJournalLines,
} from "./services/ledger";
import { emitWebhookEvent } from "./services/webhooks";
import { enqueue } from "./services/jobs";

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DESCRIPTIONS = [
  "Order #1042",
  "Pro plan renewal",
  "Coffee subscription",
  "Invoice 2041",
  "Annual licence",
  "Hardware deposit",
  "Consulting retainer",
];

interface DemoStats {
  payments: number;
  refunds: number;
}

function insertEvent(
  tx: Db,
  paymentId: string,
  type: string,
  fromStatus: string | null,
  toStatus: string,
  reason: string | null,
  createdAt: string,
): void {
  tx.insert(paymentEvents)
    .values({
      id: newId("evt"),
      paymentId,
      type,
      fromStatus,
      toStatus,
      reason,
      createdAt,
    })
    .run();
}

export function seedDemo(db: Db, merchantId: string): DemoStats {
  const existing = db
    .select({ id: payments.id })
    .from(payments)
    .where(eq(payments.merchantId, merchantId))
    .limit(1)
    .get();
  if (existing) return { payments: 0, refunds: 0 };

  const rng = mulberry32(20261020);
  let paymentCount = 0;
  let refundCount = 0;

  db.transaction(
    (tx) => {
      const t = tx as unknown as Db;

      for (let daysAgo = 13; daysAgo >= 0; daysAgo -= 1) {
        const perDay = 2 + Math.floor(rng() * 4);
        for (let index = 0; index < perDay; index += 1) {
          const id = newId("pay");
          const amount = (10 + Math.floor(rng() * 400)) * 100;
          const created = new Date(
            Date.now() -
              daysAgo * 86_400_000 -
              Math.floor(rng() * 20 * 3_600_000) -
              Math.floor(rng() * 60_000),
          ).toISOString();

          const roll = rng();
          const outcome =
            roll < 0.74
              ? "succeeded"
              : roll < 0.86
                ? "failed"
                : roll < 0.93
                  ? "partially_refunded"
                  : "refunded";

          const failed = outcome === "failed";
          const refunded =
            outcome === "refunded"
              ? amount
              : outcome === "partially_refunded"
                ? Math.max(100, Math.floor((amount * 0.4) / 100) * 100)
                : 0;

          t.insert(payments)
            .values({
              id,
              merchantId,
              amountMinor: amount,
              currency: "INR",
              status: outcome,
              customerId: `cus_demo_${String(paymentCount + 1).padStart(3, "0")}`,
              description:
                DESCRIPTIONS[Math.floor(rng() * DESCRIPTIONS.length)],
              failureCode: failed ? "card_declined" : null,
              refundedMinor: refunded,
              refundReservedMinor: 0,
              requiresAttention: false,
              attentionReason: null,
              createdAt: created,
              updatedAt: created,
            })
            .run();

          t.insert(paymentAttempts)
            .values({
              id: newId("att"),
              paymentId: id,
              attemptNumber: 1,
              status: failed ? "declined" : "succeeded",
              processorReference: newId("proc"),
              failureCode: failed ? "card_declined" : null,
              startedAt: created,
              finishedAt: new Date(
                new Date(created).getTime() + 1200,
              ).toISOString(),
            })
            .run();

          insertEvent(t, id, "payment.created", null, "created", null, created);
          insertEvent(
            t,
            id,
            "payment.processing",
            "created",
            "processing",
            "Submitted to processor.",
            created,
          );
          insertEvent(
            t,
            id,
            failed ? "payment.failed" : "payment.succeeded",
            "processing",
            failed ? "failed" : "succeeded",
            failed ? "Processor declined the charge." : "Processor approved.",
            created,
          );

          if (!failed) {
            postJournal(t, {
              merchantId,
              sourceType: "payment",
              sourceId: id,
              lines: paymentJournalLines(amount),
              createdAt: created,
            });
          }

          if (refunded > 0) {
            const refundId = newId("ref");
            const refundedAt = new Date(
              new Date(created).getTime() + 30_000,
            ).toISOString();
            t.insert(refunds)
              .values({
                id: refundId,
                paymentId: id,
                merchantId,
                amountMinor: refunded,
                currency: "INR",
                status: "succeeded",
                reason: "Demo seeded refund",
                failureCode: null,
                processorReference: newId("proc"),
                requiresAttention: false,
                attentionReason: null,
                createdAt: refundedAt,
                updatedAt: refundedAt,
              })
              .run();
            postJournal(t, {
              merchantId,
              sourceType: "refund",
              sourceId: refundId,
              lines: refundJournalLines(refunded),
              createdAt: refundedAt,
            });
            insertEvent(
              t,
              id,
              "refund.succeeded",
              failed ? "failed" : "succeeded",
              outcome,
              `Refund ${refundId} succeeded.`,
              refundedAt,
            );
            refundCount += 1;
          }

          paymentCount += 1;
        }
      }

      const endpointId = newId("we");
      t.insert(webhookEndpoints)
        .values({
          id: endpointId,
          merchantId,
          url: "http://localhost:4000/_sink/demo",
          secret: `whsec_${newId("secret")}`,
          description: "Local demo sink (optional)",
          status: "disabled",
          createdAt: nowIso(),
        })
        .run();
    },
    { behavior: "immediate" },
  );

  return { payments: paymentCount, refunds: refundCount };
}

export interface SeedResult {
  reset: boolean;
  merchant_id: string;
  api_key: string;
  api_key_prefix: string;
  key_path: string;
  db_path: string;
  demo: DemoStats;
}

function readPersistedKey(path: string): string | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as {
      api_key?: unknown;
    };
    return typeof parsed.api_key === "string" && parsed.api_key
      ? parsed.api_key
      : null;
  } catch {
    return null;
  }
}

export function runSeed(options: { reset?: boolean } = {}): SeedResult {
  const config = loadConfig();
  const dbPath = config.dbPath;
  const reset = options.reset ?? process.argv.includes("--reset");

  if (reset && dbPath !== ":memory:" && existsSync(dbPath)) {
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = `${dbPath}${suffix}`;
      if (existsSync(file)) rmSync(file, { force: true });
    }
  }

  const handle = createDb(dbPath);
  const db = handle.db;
  const keyPath = demoKeyPath(dbPath);

  try {
    const existing = db.select().from(merchants).get();
    let merchantId = existing?.id;
    let secret: string;
    let prefix: string;

    const persisted = readPersistedKey(keyPath);
    const persistedMatch =
      persisted && merchantId
        ? resolveApiKey(db, persisted, config.apiKeyPepper)
        : null;

    if (merchantId && persisted && persistedMatch?.id === merchantId) {
      secret = persisted;
      prefix = persisted.slice(0, 16) + "...";
    } else if (!merchantId) {
      const created = createMerchant(db, "Demo merchant", config.apiKeyPepper);
      merchantId = created.merchantId;
      secret = created.rawKey;
      prefix = created.keyPrefix;
    } else {
      const key = createApiKeyForMerchant(db, merchantId, config.apiKeyPepper);
      secret = key.rawKey;
      prefix = key.keyPrefix;
    }

    const demo = seedDemo(db, merchantId);

    const payload = {
      merchant_id: merchantId,
      api_key: secret,
      api_key_prefix: prefix,
      created_at: nowIso(),
      db_path: dbPath,
    };
    mkdirSync(path.dirname(keyPath), { recursive: true });
    writeFileSync(keyPath, JSON.stringify(payload, null, 2), "utf8");

    return {
      reset,
      merchant_id: merchantId,
      api_key: secret,
      api_key_prefix: prefix,
      key_path: keyPath,
      db_path: dbPath,
      demo,
    };
  } finally {
    handle.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = runSeed();
  console.log(JSON.stringify(result, null, 2));
}
