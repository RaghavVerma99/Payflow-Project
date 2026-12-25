import { and, eq, sql } from "drizzle-orm";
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
  postJournal,
  refundJournalLines,
} from "./services/ledger";
import {
  deliverToEndpoint,
  emitWebhookEvent,
  recordDelivery,
} from "./services/webhooks";
import {
  addSeconds,
  formatMinor,
  lookupSimulation,
  newId,
  nowIso,
  parseScenario,
  runSimulation,
  type PaymentStatus,
  type Scenario,
  type SimulationResult,
} from "./domain";
import {
  jobs,
  paymentAttempts,
  payments,
  refunds,
  webhookDeliveries,
  webhookEndpoints,
  webhookEvents,
  type JobRow,
  type PaymentRow,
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
  event_id?: string;
  redeliver?: boolean;
  scenario?: string;
  processor_reference?: string;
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
    case "process_refund":
      if (!payload.refund_id) throw new Error("Missing refund_id.");
      processRefund(ctx, payload.refund_id, payload.scenario, job.attempts);
      return;
    case "reconcile_refund":
      if (!payload.refund_id) throw new Error("Missing refund_id.");
      reconcileRefund(ctx, payload.refund_id);
      return;
    case "deliver_webhooks":
      if (!payload.event_id) throw new Error("Missing event_id.");
      await deliverWebhook(ctx, payload.event_id, payload.redeliver === true);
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
      if (!["created", "processing"].includes(payment.status)) return null;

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

      return { attemptNumber: Number(attemptNumber), reference };
    },
    { behavior: "immediate" },
  );

  if (!prepared) return;

  const result = runSimulation(
    prepared.reference,
    scenario,
    prepared.attemptNumber,
  );
  const reconciliationReference = prepared.reference;

  ctx.db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const payment = loadPayment(t, paymentId);
      if (payment.status !== "processing") return;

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
  if (!storedReference)
    throw new Error(`No processor reference for payment ${paymentId}.`);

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
  const refund = loadRefund(ctx.db, refundId);
  if (!["reserved", "processing"].includes(refund.status)) return;

  const reference = newId("proc");
  ctx.db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const current = loadRefund(t, refundId);
      if (!["reserved", "processing"].includes(current.status)) return;
      t.update(refunds)
        .set({
          status: "processing",
          processorReference: reference,
          updatedAt: nowIso(),
        })
        .where(eq(refunds.id, refundId))
        .run();
    },
    { behavior: "immediate" },
  );

  const result = runSimulation(reference, scenario, attemptNumber);

  ctx.db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const current = loadRefund(t, refundId);
      if (!["reserved", "processing"].includes(current.status)) return;
      applyRefundOutcome(
        t,
        current,
        result,
        reference,
        ctx.config.maxJobAttempts,
      );
    },
    { behavior: "immediate" },
  );

  if (result.outcome === "error") {
    throw new Error(result.failureCode ?? "processor_unavailable");
  }
}

function applyRefundOutcome(
  tx: Db,
  refund: RefundRow,
  result: SimulationResult,
  reference: string,
  maxJobAttempts: number,
): void {
  const now = nowIso();
  const payment = tx
    .select()
    .from(payments)
    .where(eq(payments.id, refund.paymentId))
    .get();
  if (!payment)
    throw new Error(
      `Payment ${refund.paymentId} missing for refund ${refund.id}.`,
    );

  if (result.outcome === "succeeded") {
    tx.update(refunds)
      .set({
        status: "succeeded",
        failureCode: null,
        processorReference: reference,
        updatedAt: now,
      })
      .where(eq(refunds.id, refund.id))
      .run();

    tx.update(payments)
      .set({
        refundedMinor: sql`${payments.refundedMinor} + ${refund.amountMinor}`,
        refundReservedMinor: sql`${payments.refundReservedMinor} - ${refund.amountMinor}`,
        updatedAt: now,
      })
      .where(eq(payments.id, payment.id))
      .run();

    const updated = tx
      .select()
      .from(payments)
      .where(eq(payments.id, payment.id))
      .get() as PaymentRow;
    const nextStatus: PaymentStatus =
      updated.refundedMinor >= updated.amountMinor
        ? "refunded"
        : "partially_refunded";
    transitionPayment(tx, payment.id, nextStatus, {
      eventType: "refund.succeeded",
      reason: `Refund ${refund.id} succeeded.`,
      failureCode: null,
    });

    postJournal(tx, {
      merchantId: refund.merchantId,
      sourceType: "refund",
      sourceId: refund.id,
      lines: refundJournalLines(refund.amountMinor),
    });

    emitWebhookEvent(tx, refund.merchantId, "refund.succeeded", {
      id: refund.id,
      payment_id: refund.paymentId,
      status: "succeeded",
      amount_minor: refund.amountMinor,
      amount: formatMinor(refund.amountMinor),
    });
    return;
  }

  if (result.outcome === "declined") {
    tx.update(refunds)
      .set({
        status: "failed",
        failureCode: result.failureCode,
        processorReference: reference,
        updatedAt: now,
      })
      .where(eq(refunds.id, refund.id))
      .run();
    tx.update(payments)
      .set({
        refundReservedMinor: sql`${payments.refundReservedMinor} - ${refund.amountMinor}`,
        updatedAt: now,
      })
      .where(eq(payments.id, payment.id))
      .run();
    addPaymentEvent(
      tx,
      payment.id,
      "refund.failed",
      payment.status,
      payment.status,
      `Refund ${refund.id} declined.`,
    );
    emitWebhookEvent(tx, refund.merchantId, "refund.failed", {
      id: refund.id,
      payment_id: refund.paymentId,
      status: "failed",
      amount_minor: refund.amountMinor,
      failure_code: result.failureCode,
    });
    return;
  }

  if (result.outcome === "timeout") {
    tx.update(refunds)
      .set({
        status: "unknown",
        failureCode: result.failureCode,
        processorReference: reference,
        updatedAt: now,
      })
      .where(eq(refunds.id, refund.id))
      .run();
    enqueue(tx, {
      kind: "reconcile_refund",
      aggregateId: refund.id,
      payload: { refund_id: refund.id, processor_reference: reference },
      runAt: addSeconds(now, 5),
      maxAttempts: maxJobAttempts,
    });
    return;
  }

  // error: leave as processing/reserved for retry by job runner
}

function reconcileRefund(ctx: WorkerContext, refundId: string): void {
  const refund = loadRefund(ctx.db, refundId);
  if (refund.status !== "unknown" || !refund.processorReference) return;
  const result = lookupSimulation(refund.processorReference);

  ctx.db.transaction(
    (tx) => {
      const t = tx as unknown as Db;
      const current = loadRefund(t, refundId);
      if (current.status !== "unknown" || !current.processorReference) return;
      applyRefundOutcome(
        t,
        current,
        result,
        current.processorReference,
        ctx.config.maxJobAttempts,
      );
    },
    { behavior: "immediate" },
  );
}

async function deliverWebhook(
  ctx: WorkerContext,
  eventId: string,
  redeliver: boolean,
): Promise<void> {
  const event = ctx.db
    .select()
    .from(webhookEvents)
    .where(eq(webhookEvents.id, eventId))
    .get();
  if (!event) throw new Error(`Webhook event ${eventId} not found.`);
  if (!redeliver && event.status === "delivered") return;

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
      .set({ status: "delivered", lastError: null, updatedAt: nowIso() })
      .where(eq(webhookEvents.id, eventId))
      .run();
    return;
  }

  let anyFailed = false;
  let lastError: string | null = null;

  for (const endpoint of endpoints) {
    if (!redeliver) {
      const already = ctx.db
        .select({ id: webhookDeliveries.id })
        .from(webhookDeliveries)
        .where(
          and(
            eq(webhookDeliveries.eventId, eventId),
            eq(webhookDeliveries.endpointId, endpoint.id),
            eq(webhookDeliveries.status, "delivered"),
          ),
        )
        .get();
      if (already) continue;
    }

    const attemptNumber = event.attempts + 1;
    const result = await deliverToEndpoint(endpoint, event, attemptNumber);
    recordDelivery(ctx.db, { event, attempt: attemptNumber, result });

    if (result.status !== "delivered") {
      anyFailed = true;
      lastError = result.error ?? `HTTP ${result.responseStatus ?? 0}`;
    }
  }

  ctx.db
    .update(webhookEvents)
    .set({
      status: anyFailed ? "failed" : "delivered",
      attempts: event.attempts + 1,
      lastError,
      updatedAt: nowIso(),
    })
    .where(eq(webhookEvents.id, eventId))
    .run();

  if (anyFailed) {
    throw new Error(lastError ?? "One or more webhook deliveries failed.");
  }
}

export function startWorker(ctx: WorkerContext): {
  stop: (timeoutMs?: number) => Promise<void>;
} {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<void> | null = null;

  const tick = async () => {
    if (stopped || inFlight) return;
    inFlight = (async () => {
      for (let i = 0; i < ctx.config.workerMaxJobsPerTick; i += 1) {
        if (stopped) break;
        const worked = await runOnce(ctx);
        if (!worked) break;
      }
    })().finally(() => {
      inFlight = null;
    });
    await inFlight;
  };

  timer = setInterval(() => {
    void tick().catch((error) =>
      ctx.logger?.error({ err: String(error) }, "worker.tick_failed"),
    );
  }, ctx.config.workerPollMs);
  timer.unref?.();

  void tick().catch((error) =>
    ctx.logger?.error({ err: String(error) }, "worker.tick_failed"),
  );

  return {
    stop: async (timeoutMs = 5000) => {
      stopped = true;
      if (timer) clearInterval(timer);
      const started = Date.now();
      while (inFlight && Date.now() - started < timeoutMs) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    },
  };
}
