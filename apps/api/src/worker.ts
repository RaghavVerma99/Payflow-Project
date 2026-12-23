import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { AppConfig } from "./config";
import type { Db } from "./db";
import { addPaymentEvent, transitionPayment } from "./services/payments";
import {
  claimNextJob,
  completeJob,
  enqueue,
  failJob,
  markJobAggregateForAttention,
  type JobKind,
} from "./services/jobs";
import {
  paymentJournalLines,
  payoutJournalLines,
  postJournal,
  refundJournalLines,
} from "./services/ledger";
import {
  emitPayoutEvent,
  markPayoutFailed,
  markPayoutPaid,
} from "./services/payouts";
import {
  deliverToEndpoint,
  emitWebhookEvent,
  recordDelivery,
} from "./services/webhooks";
import { recordWorkerHeartbeat } from "./services/ops";
import { recordGatewayEvent } from "./services/gateway-events";
import { runReconciliation } from "./services/reconciliation";
import {
  addSeconds,
  backoffSeconds,
  formatMinor,
  lookupSimulation,
  newId,
  nowIso,
  parseScenario,
  runSimulation,
  type PaymentMethodType,
  type PaymentStatus,
  type Scenario,
  type SimulationResult,
} from "./domain";
import {
  jobs,
  merchants,
  paymentAttempts,
  paymentMethods,
  payments,
  payouts,
  refunds,
  webhookDeliveries,
  webhookEndpoints,
  webhookEvents,
  type JobRow,
  type PaymentRow,
  type PayoutRow,
  type RefundRow,
} from "./schema";

export interface WorkerLogger {
  info: (obj: object, message?: string) => void;
  error: (obj: object, message?: string) => void;
}

export interface WorkerContext {
  db: Db;
  config: AppConfig;
  workerId: string;
  logger?: WorkerLogger;
}

interface JobPayload {
  payment_id?: string;
  refund_id?: string;
  payout_id?: string;
  event_id?: string;
  redeliver?: boolean;
  scenario?: string;
  processor_reference?: string;
  merchant_id?: string;
  window_from?: string;
  window_to?: string;
}

export async function runOnce(ctx: WorkerContext): Promise<boolean> {
  const job = claimNextJob(ctx.db, ctx.workerId, ctx.config.workerLeaseSeconds);
  if (!job) return false;

  ctx.logger?.info(
    { job_id: job.id, kind: job.kind, attempt: job.attempts },
    "worker.claimed",
  );

  try {
    await executeJob(ctx, job);
    const completed = completeJob(ctx.db, job.id, ctx.workerId);
    if (completed) {
      ctx.logger?.info({ job_id: job.id, kind: job.kind }, "worker.completed");
    } else {
      ctx.logger?.info(
        { job_id: job.id, kind: job.kind },
        "worker.stale_on_complete",
      );
    }
  } catch (error) {
    const outcome = failJob(
      ctx.db,
      job.id,
      error,
      ctx.config.maxJobAttempts,
      ctx.workerId,
    );
    if (outcome === "dead") {
      markJobDead(ctx, job);
    }
    if (outcome !== "stale") {
      ctx.logger?.error(
        { job_id: job.id, kind: job.kind, outcome, err: String(error) },
        "worker.failed",
      );
    } else {
      ctx.logger?.info(
        { job_id: job.id, kind: job.kind },
        "worker.stale_on_fail",
      );
    }
  }

  return true;
}

export async function runDrain(
  ctx: WorkerContext,
  maxJobs = 50,
): Promise<number> {
  let processed = 0;
  while (processed < maxJobs && (await runOnce(ctx))) {
    processed += 1;
  }
  return processed;
}

function markJobDead(ctx: WorkerContext, job: JobRow): void {
  if (job.kind === "deliver_webhooks") {
    const payload = parsePayload(job);
    if (!payload.event_id) return;
    ctx.db
      .update(webhookEvents)
      .set({ status: "dead", updatedAt: nowIso() })
      .where(eq(webhookEvents.id, payload.event_id))
      .run();
    return;
  }

  markJobAggregateForAttention(
    ctx.db,
    job.kind as JobKind,
    job.aggregateId,
    "A processing job exhausted its retries.",
  );
}

function parsePayload(job: JobRow): JobPayload {
  try {
    return JSON.parse(job.payload) as JobPayload;
  } catch {
    throw new Error(`Job ${job.id} has an unreadable payload.`);
  }
}

async function executeJob(ctx: WorkerContext, job: JobRow): Promise<void> {
  const payload = parsePayload(job);

  switch (job.kind) {
    case "process_payment":
      if (!payload.payment_id) throw new Error("Missing payment_id.");
      processPayment(ctx, payload.payment_id, payload.scenario);
      return;
    case "reconcile_payment":
      if (!payload.payment_id) throw new Error("Missing payment_id.");
      reconcilePayment(
        ctx,
        payload.payment_id,
        payload.processor_reference ?? null,
      );
      return;
    case "process_payout":
      if (!payload.payout_id) throw new Error("Missing payout_id.");
      processPayout(ctx, payload.payout_id, payload.scenario, job.attempts);
      return;
    case "reconcile_payout":
      if (!payload.payout_id) throw new Error("Missing payout_id.");
      reconcilePayout(ctx, payload.payout_id);
      return;
    case "deliver_webhooks":
      if (!payload.event_id) throw new Error("Missing event_id.");
      await deliverWebhook(ctx, payload.event_id, payload.redeliver === true);
      return;
    case "reconcile_gateway": {
      const merchantId =
        (payload.merchant_id as string | undefined) ?? job.aggregateId;
      if (!merchantId) throw new Error("Missing merchant_id.");
      const to = (payload.window_to as string | undefined) ?? nowIso();
      const from =
        (payload.window_from as string | undefined) ??
        addSeconds(to, -24 * 3600);
      runReconciliation(ctx.db, {
        merchantId,
        windowFrom: from,
        windowTo: to,
        graceSeconds: ctx.config.reconciliationGraceSeconds,
      });
      return;
    }
    case "process_refund":
      if (!payload.refund_id) throw new Error("Missing refund_id.");
      processRefund(ctx, payload.refund_id, payload.scenario, job.attempts);
      return;
    case "reconcile_refund":
      if (!payload.refund_id) throw new Error("Missing refund_id.");
      reconcileRefund(ctx, payload.refund_id);
      return;
    default:
      throw new Error(`Unknown job kind: ${job.kind}`);
  }
}

function loadPayment(db: Db, paymentId: string): PaymentRow {
  const payment = db
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId))
    .get();
  if (!payment) throw new Error(`Payment ${paymentId} does not exist.`);
  return payment;
}

function processPayment(
  ctx: WorkerContext,
  paymentId: string,
  rawScenario: string | undefined,
): void {
  const scenario: Scenario = parseScenario(rawScenario);

  const prepared = ctx.db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const payment = loadPayment(t, paymentId);
      if (!["created", "processing"].includes(payment.status)) {
        return null;
      }

      const attemptNumber =
        (t
          .select({ value: sql<number>`count(*)` })
          .from(paymentAttempts)
          .where(eq(paymentAttempts.paymentId, paymentId))
          .get()?.value ?? 0) + 1;

      const reference = newId("proc");
      const start = nowIso();

      t.insert(paymentAttempts)
        .values({
          id: newId("att"),
          paymentId,
          attemptNumber: Number(attemptNumber),
          status: "started",
          processorReference: reference,
          startedAt: start,
        })
        .run();

      if (payment.status === "created") {
        transitionPayment(t, paymentId, "processing", {
          eventType: "payment.processing",
          reason: "Submitted to processor.",
        });
      }

      const methodType: PaymentMethodType = payment.paymentMethodId
        ? ((t
            .select({ type: paymentMethods.type })
            .from(paymentMethods)
            .where(eq(paymentMethods.id, payment.paymentMethodId))
            .get()?.type as PaymentMethodType | undefined) ?? "card")
        : "card";

      return { attemptNumber: Number(attemptNumber), reference, methodType };
    },
    { behavior: "immediate" },
  );

  if (!prepared) return;

  const result = runSimulation(
    prepared.reference,
    scenario,
    prepared.attemptNumber,
    prepared.methodType,
  );

  const reconciliationReference = prepared.reference;

  ctx.db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const payment = loadPayment(t, paymentId);
      if (!["processing"].includes(payment.status)) return;

      t.update(paymentAttempts)
        .set({
          status: attemptStatus(result),
          failureCode: result.failureCode,
          finishedAt: nowIso(),
        })
        .where(
          and(
            eq(paymentAttempts.paymentId, paymentId),
            eq(paymentAttempts.attemptNumber, prepared.attemptNumber),
          ),
        )
        .run();

      applyPaymentOutcome(t, payment, result);

      if (result.outcome === "timeout") {
        enqueue(t, {
          kind: "reconcile_payment",
          aggregateId: paymentId,
          payload: {
            payment_id: paymentId,
            processor_reference: reconciliationReference,
          },
          runAt: addSeconds(nowIso(), 5),
          maxAttempts: ctx.config.maxJobAttempts,
        });
      }
    },
    { behavior: "immediate" },
  );

  if (result.outcome === "error") {
    throw new Error(result.failureCode ?? "processor_unavailable");
  }
}

function attemptStatus(result: SimulationResult): string {
  switch (result.outcome) {
    case "succeeded":
      return "succeeded";
    case "declined":
      return "declined";
    case "timeout":
      return "timed_out";
    case "error":
      return "errored";
  }
}

function applyPaymentOutcome(
  tx: Db,
  payment: PaymentRow,
  result: SimulationResult,
): void {
  switch (result.outcome) {
    case "succeeded":
      transitionPayment(tx, payment.id, "succeeded", {
        eventType: "payment.succeeded",
        reason: "Processor approved the charge.",
        failureCode: null,
      });
      postJournal(tx, {
        merchantId: payment.merchantId,
        sourceType: "payment",
        sourceId: payment.id,
        lines: paymentJournalLines(payment.amountMinor),
      });
      recordGatewayEvent(tx, {
        gatewayEventId: `gw_payment_${payment.id}_succeeded`,
        merchantId: payment.merchantId,
        sourceType: "payment",
        sourceId: payment.id,
        type: "payment.succeeded",
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        payload: { payment_id: payment.id },
      });
      emitWebhookEvent(tx, payment.merchantId, "payment.succeeded", {
        id: payment.id,
        status: "succeeded",
        amount_minor: payment.amountMinor,
        amount: formatMinor(payment.amountMinor),
        currency: payment.currency,
      });
      return;
    case "declined":
      transitionPayment(tx, payment.id, "failed", {
        eventType: "payment.failed",
        reason: "Processor declined the charge.",
        failureCode: result.failureCode,
      });
      emitWebhookEvent(tx, payment.merchantId, "payment.failed", {
        id: payment.id,
        status: "failed",
        amount_minor: payment.amountMinor,
        amount: formatMinor(payment.amountMinor),
        failure_code: result.failureCode,
      });
      return;
    case "timeout":
      transitionPayment(tx, payment.id, "unknown", {
        eventType: "payment.unknown",
        reason: "Processor timed out; reconciliation scheduled.",
        failureCode: result.failureCode,
      });
      emitWebhookEvent(tx, payment.merchantId, "payment.unknown", {
        id: payment.id,
        status: "unknown",
        amount_minor: payment.amountMinor,
      });
      return;
    case "error":
      return;
  }
}

function reconcilePayment(
  ctx: WorkerContext,
  paymentId: string,
  reference: string | null,
): void {
  const payment = loadPayment(ctx.db, paymentId);
  if (payment.status !== "unknown") return;

  const storedReference = reference ?? latestReference(ctx.db, paymentId);
  if (!storedReference) {
    throw new Error(`No processor reference for payment ${paymentId}.`);
  }

  const result = lookupSimulation(storedReference);

  ctx.db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const current = loadPayment(t, paymentId);
      if (current.status !== "unknown") return;
      applyPaymentOutcome(t, current, result);
    },
    { behavior: "immediate" },
  );
}

function latestReference(db: Db, paymentId: string): string | null {
  const attempt = db
    .select()
    .from(paymentAttempts)
    .where(eq(paymentAttempts.paymentId, paymentId))
    .orderBy(sql`${paymentAttempts.attemptNumber} desc`)
    .limit(1)
    .get();
  return attempt?.processorReference ?? null;
}

function loadRefund(db: Db, refundId: string): RefundRow {
  const refund = db
    .select()
    .from(refunds)
    .where(eq(refunds.id, refundId))
    .get();
  if (!refund) throw new Error(`Refund ${refundId} does not exist.`);
  return refund;
}

function processRefund(
  ctx: WorkerContext,
  refundId: string,
  rawScenario: string | undefined,
  attemptNumber: number,
): void {
  const scenario = parseScenario(rawScenario);

  const prepared = ctx.db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const refund = loadRefund(t, refundId);
      if (!["reserved", "processing"].includes(refund.status)) return null;

      const reference = refund.processorReference ?? newId("proc");
      t.update(refunds)
        .set({
          status: "processing",
          processorReference: reference,
          updatedAt: nowIso(),
        })
        .where(eq(refunds.id, refundId))
        .run();

      return { reference };
    },
    { behavior: "immediate" },
  );

  if (!prepared) return;

  const result = runSimulation(
    prepared.reference,
    scenario,
    Math.max(1, attemptNumber),
  );

  const reconcile = settleRefund(ctx.db, refundId, result);

  if (result.outcome === "error") {
    throw new Error(result.failureCode ?? "processor_unavailable");
  }

  if (reconcile) {
    enqueue(ctx.db, {
      kind: "reconcile_refund",
      aggregateId: refundId,
      payload: {
        refund_id: refundId,
        processor_reference: prepared.reference,
      },
      runAt: addSeconds(nowIso(), 5),
      maxAttempts: ctx.config.maxJobAttempts,
    });
  }
}

function reconcileRefund(ctx: WorkerContext, refundId: string): void {
  const refund = loadRefund(ctx.db, refundId);
  if (refund.status !== "unknown") return;
  if (!refund.processorReference) {
    throw new Error(`No processor reference for refund ${refundId}.`);
  }

  const result = lookupSimulation(refund.processorReference);
  settleRefund(ctx.db, refundId, result);
}

function settleRefund(
  db: Db,
  refundId: string,
  result: SimulationResult,
): boolean {
  return db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const refund = loadRefund(t, refundId);
      if (!["processing", "unknown"].includes(refund.status)) return false;

      const payment = loadPayment(t, refund.paymentId);
      const now = nowIso();

      if (result.outcome === "timeout") {
        t.update(refunds)
          .set({
            status: "unknown",
            failureCode: result.failureCode,
            updatedAt: now,
          })
          .where(eq(refunds.id, refundId))
          .run();
        addPaymentEvent(
          t,
          refund.paymentId,
          "refund.unknown",
          payment.status,
          payment.status,
          `Refund ${refund.id} timed out; reconciliation scheduled.`,
        );
        return true;
      }

      if (result.outcome === "error") {
        t.update(refunds)
          .set({ status: "reserved", updatedAt: now })
          .where(eq(refunds.id, refundId))
          .run();
        return false;
      }

      if (result.outcome === "declined") {
        t.update(refunds)
          .set({
            status: "failed",
            failureCode: result.failureCode,
            updatedAt: now,
          })
          .where(eq(refunds.id, refundId))
          .run();

        releaseReservation(t, refund);
        addPaymentEvent(
          t,
          refund.paymentId,
          "refund.failed",
          payment.status,
          payment.status,
          `Refund ${refund.id} failed; reservation released.`,
        );
        emitWebhookEvent(t, payment.merchantId, "refund.failed", {
          id: refund.id,
          payment_id: refund.paymentId,
          amount_minor: refund.amountMinor,
          amount: formatMinor(refund.amountMinor),
          status: "failed",
          failure_code: result.failureCode,
        });
        return false;
      }

      t.update(refunds)
        .set({
          status: "succeeded",
          failureCode: null,
          updatedAt: now,
        })
        .where(eq(refunds.id, refundId))
        .run();

      const settled = t
        .update(payments)
        .set({
          refundedMinor: sql`${payments.refundedMinor} + ${refund.amountMinor}`,
          refundReservedMinor: sql`${payments.refundReservedMinor} - ${refund.amountMinor}`,
          updatedAt: now,
        })
        .where(
          and(
            eq(payments.id, payment.id),
            gte(payments.refundReservedMinor, refund.amountMinor),
          ),
        )
        .run();

      if (settled.changes !== 1) {
        throw new Error(
          `Refund ${refund.id} could not be settled: reservation missing.`,
        );
      }

      const after = loadPayment(t, payment.id);
      const target: PaymentStatus =
        after.refundedMinor >= after.amountMinor
          ? "refunded"
          : "partially_refunded";

      if (after.status === target) {
        addPaymentEvent(
          t,
          payment.id,
          "refund.succeeded",
          after.status,
          target,
          `Refund ${refund.id} settled.`,
        );
      } else {
        transitionPayment(t, payment.id, target, {
          eventType: "refund.succeeded",
          reason: `Refund ${refund.id} settled.`,
        });
      }

      postJournal(t, {
        merchantId: payment.merchantId,
        sourceType: "refund",
        sourceId: refund.id,
        lines: refundJournalLines(refund.amountMinor),
      });
      recordGatewayEvent(t, {
        gatewayEventId: `gw_refund_${refund.id}_succeeded`,
        merchantId: payment.merchantId,
        sourceType: "refund",
        sourceId: refund.id,
        type: "refund.succeeded",
        amountMinor: refund.amountMinor,
        currency: refund.currency,
        payload: { refund_id: refund.id, payment_id: payment.id },
      });

      emitWebhookEvent(t, payment.merchantId, "refund.succeeded", {
        id: refund.id,
        payment_id: payment.id,
        amount_minor: refund.amountMinor,
        amount: formatMinor(refund.amountMinor),
        status: "succeeded",
      });

      return false;
    },
    { behavior: "immediate" },
  );
}

function releaseReservation(tx: Db, refund: RefundRow): void {
  const released = tx
    .update(payments)
    .set({
      refundReservedMinor: sql`${payments.refundReservedMinor} - ${refund.amountMinor}`,
      updatedAt: nowIso(),
    })
    .where(
      and(
        eq(payments.id, refund.paymentId),
        gte(payments.refundReservedMinor, refund.amountMinor),
      ),
    )
    .run();

  if (released.changes !== 1) {
    throw new Error(
      `Refund ${refund.id} reservation could not be released safely.`,
    );
  }
}

function enqueueScheduledReconciliation(ctx: WorkerContext): void {
  const now = nowIso();
  const windowTo = now;
  const windowFrom = addSeconds(now, -24 * 3600);
  const merchantRows = ctx.db
    .select({ id: merchants.id })
    .from(merchants)
    .where(eq(merchants.status, "active"))
    .all();

  for (const merchant of merchantRows) {
    const existing = ctx.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.kind, "reconcile_gateway"),
          eq(jobs.aggregateId, merchant.id),
          inArray(jobs.status, ["pending", "retrying", "running"]),
        ),
      )
      .get();
    if (existing) continue;

    enqueue(ctx.db, {
      kind: "reconcile_gateway",
      aggregateId: merchant.id,
      payload: {
        merchant_id: merchant.id,
        window_from: windowFrom,
        window_to: windowTo,
      },
      maxAttempts: ctx.config.maxJobAttempts,
    });
  }
}

export function startWorker(
  ctx: WorkerContext,
  options: { pollMs?: number; maxJobsPerTick?: number } = {},
): { stop: (timeoutMs?: number) => Promise<void> } {
  const pollMs = options.pollMs ?? ctx.config.workerPollMs;
  const maxJobsPerTick =
    options.maxJobsPerTick ?? ctx.config.workerMaxJobsPerTick;
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let reconcileTimer: NodeJS.Timeout | null = null;
  let reconcileStartupTimer: NodeJS.Timeout | null = null;
  let inFlight: Promise<void> | null = null;

  const heartbeat = () => {
    try {
      recordWorkerHeartbeat(ctx.db, ctx.workerId);
    } catch (error) {
      ctx.logger?.error({ err: String(error) }, "worker.heartbeat_failed");
    }
  };

  const tick = () => {
    if (stopped) return;
    heartbeat();
    inFlight = runDrain(ctx, maxJobsPerTick)
      .catch((error) => {
        ctx.logger?.error({ err: String(error) }, "worker.tick_failed");
      })
      .finally(() => {
        inFlight = null;
        if (!stopped) {
          timer = setTimeout(tick, pollMs);
        }
      });
  };

  timer = setTimeout(tick, 25);

  if (ctx.config.reconciliationIntervalSeconds > 0) {
    const schedule = () => {
      try {
        enqueueScheduledReconciliation(ctx);
      } catch (error) {
        ctx.logger?.error(
          { err: String(error) },
          "worker.reconcile_schedule_failed",
        );
      }
    };
    reconcileTimer = setInterval(
      schedule,
      ctx.config.reconciliationIntervalSeconds * 1000,
    );
    // Schedule one soon after startup.
    reconcileStartupTimer = setTimeout(schedule, 1000);
  }

  return {
    stop: async (timeoutMs = 5000) => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (reconcileTimer) clearInterval(reconcileTimer);
      if (reconcileStartupTimer) clearTimeout(reconcileStartupTimer);
      if (inFlight) {
        await Promise.race([
          inFlight,
          new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
        ]);
      }
    },
  };
}

export function jobQueueDepth(db: Db): number {
  const row = db
    .select({ value: sql<number>`count(*)` })
    .from(jobs)
    .where(sql`${jobs.status} in ('pending','retrying','running')`)
    .get();
  return Number(row?.value ?? 0);
}

function loadPayout(db: Db, payoutId: string): PayoutRow {
  const payout = db
    .select()
    .from(payouts)
    .where(eq(payouts.id, payoutId))
    .get();
  if (!payout) throw new Error(`Payout ${payoutId} does not exist.`);
  return payout;
}

function processPayout(
  ctx: WorkerContext,
  payoutId: string,
  rawScenario: string | undefined,
  attemptNumber: number,
): void {
  const scenario: Scenario = parseScenario(rawScenario);

  const prepared = ctx.db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const payout = loadPayout(t, payoutId);
      if (!["pending", "processing"].includes(payout.status)) return null;

      const reference = payout.processorReference ?? newId("proc");
      t.update(payouts)
        .set({
          status: "processing",
          processorReference: reference,
          updatedAt: nowIso(),
        })
        .where(eq(payouts.id, payoutId))
        .run();

      return { reference };
    },
    { behavior: "immediate" },
  );

  if (!prepared) return;

  const result = runSimulation(
    prepared.reference,
    scenario,
    Math.max(1, attemptNumber),
  );

  ctx.db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const payout = loadPayout(t, payoutId);
      if (!["pending", "processing"].includes(payout.status)) return;

      if (result.outcome === "succeeded") {
        markPayoutPaid(t, payout, prepared.reference);
        postJournal(t, {
          merchantId: payout.merchantId,
          sourceType: "payout",
          sourceId: payout.id,
          lines: payoutJournalLines(payout.amountMinor),
        });
        recordGatewayEvent(t, {
          gatewayEventId: `gw_payout_${payout.id}_paid`,
          merchantId: payout.merchantId,
          sourceType: "payout",
          sourceId: payout.id,
          type: "payout.paid",
          amountMinor: payout.amountMinor,
          currency: payout.currency,
          payload: { payout_id: payout.id },
        });
        emitPayoutEvent(t, { ...payout, status: "paid" }, "payout.paid");
        return;
      }

      if (result.outcome === "declined") {
        markPayoutFailed(
          t,
          payout,
          prepared.reference,
          result.failureCode ?? "payout_failed",
        );
        emitPayoutEvent(t, { ...payout, status: "failed" }, "payout.failed");
        return;
      }

      if (result.outcome === "timeout") {
        t.update(payouts)
          .set({
            status: "unknown",
            failureCode: result.failureCode,
            updatedAt: nowIso(),
          })
          .where(eq(payouts.id, payoutId))
          .run();
        enqueue(t, {
          kind: "reconcile_payout",
          aggregateId: payoutId,
          payload: { payout_id: payoutId },
          runAt: addSeconds(nowIso(), 5),
          maxAttempts: ctx.config.maxJobAttempts,
        });
        return;
      }

      t.update(payouts)
        .set({ status: "pending", updatedAt: nowIso() })
        .where(eq(payouts.id, payoutId))
        .run();
    },
    { behavior: "immediate" },
  );

  if (result.outcome === "error") {
    throw new Error(result.failureCode ?? "processor_unavailable");
  }
}

function reconcilePayout(ctx: WorkerContext, payoutId: string): void {
  const payout = loadPayout(ctx.db, payoutId);
  if (payout.status !== "unknown") return;
  if (!payout.processorReference) {
    throw new Error(`No processor reference for payout ${payoutId}.`);
  }

  const result = lookupSimulation(payout.processorReference);

  ctx.db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const current = loadPayout(t, payoutId);
      if (current.status !== "unknown") return;

      if (result.outcome === "succeeded") {
        markPayoutPaid(t, current, current.processorReference as string);
        postJournal(t, {
          merchantId: current.merchantId,
          sourceType: "payout",
          sourceId: current.id,
          lines: payoutJournalLines(current.amountMinor),
        });
        recordGatewayEvent(t, {
          gatewayEventId: `gw_payout_${current.id}_paid`,
          merchantId: current.merchantId,
          sourceType: "payout",
          sourceId: current.id,
          type: "payout.paid",
          amountMinor: current.amountMinor,
          currency: current.currency,
          payload: { payout_id: current.id },
        });
        emitPayoutEvent(t, { ...current, status: "paid" }, "payout.paid");
        return;
      }

      if (result.outcome === "declined") {
        markPayoutFailed(
          t,
          current,
          current.processorReference as string,
          result.failureCode ?? "payout_failed",
        );
        emitPayoutEvent(t, { ...current, status: "failed" }, "payout.failed");
      }
    },
    { behavior: "immediate" },
  );
}

async function deliverWebhook(
  ctx: WorkerContext,
  eventId: string,
  redeliver = false,
): Promise<void> {
  const event = ctx.db
    .select()
    .from(webhookEvents)
    .where(eq(webhookEvents.id, eventId))
    .get();

  if (!event) throw new Error(`Webhook event ${eventId} does not exist.`);
  if (event.status === "delivered" || event.status === "dead") return;

  const endpoints = ctx.db
    .select()
    .from(webhookEndpoints)
    .where(
      and(
        eq(webhookEndpoints.merchantId, event.merchantId),
        eq(webhookEndpoints.status, "active"),
      ),
    )
    .all();

  if (endpoints.length === 0) {
    ctx.db
      .update(webhookEvents)
      .set({ status: "delivered", updatedAt: nowIso() })
      .where(eq(webhookEvents.id, eventId))
      .run();
    return;
  }

  const delivered = new Set(
    redeliver
      ? []
      : ctx.db
          .select({ endpointId: webhookDeliveries.endpointId })
          .from(webhookDeliveries)
          .where(
            and(
              eq(webhookDeliveries.eventId, eventId),
              eq(webhookDeliveries.status, "delivered"),
            ),
          )
          .all()
          .map((row) => row.endpointId),
  );

  const attempt = event.attempts + 1;
  let failures = 0;
  let lastError: string | null = null;

  for (const endpoint of endpoints) {
    if (delivered.has(endpoint.id)) continue;

    const result = await deliverToEndpoint(
      endpoint,
      event,
      attempt,
      4000,
      ctx.config.env !== "production",
      false,
    );
    recordDelivery(ctx.db, { event, attempt, result });

    if (result.status === "failed") {
      failures += 1;
      lastError = result.error;
    }
  }

  const now = nowIso();
  const nextAttemptAt =
    failures > 0 ? addSeconds(now, backoffSeconds(attempt)) : now;

  ctx.db
    .update(webhookEvents)
    .set({
      status:
        failures === 0
          ? "delivered"
          : failures === endpoints.length
            ? "failed"
            : "partially_delivered",
      attempts: attempt,
      nextAttemptAt,
      lastError,
      updatedAt: now,
    })
    .where(eq(webhookEvents.id, eventId))
    .run();

  if (failures > 0) {
    throw new Error(
      `Webhook event ${eventId} failed on ${failures} of ${endpoints.length} endpoint(s): ${lastError ?? "unknown error"}`,
    );
  }
}
