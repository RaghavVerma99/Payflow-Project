import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db";
import { gatewayEvents, type GatewayEventRow } from "../schema";
import { newId, nowIso } from "../domain";

export type GatewayFactType =
  | "payment.succeeded"
  | "refund.succeeded"
  | "payout.paid"
  | "dispute.lost";

export interface RecordGatewayEventInput {
  gatewayEventId: string;
  merchantId: string;
  sourceType: "payment" | "refund" | "payout" | "dispute";
  sourceId: string;
  type: GatewayFactType;
  amountMinor: number;
  currency?: string;
  occurredAt?: string;
  payload?: unknown;
}

export function recordGatewayEvent(
  db: Db,
  input: RecordGatewayEventInput,
): GatewayEventRow {
  const now = nowIso();
  const row: GatewayEventRow = {
    id: newId("gw"),
    gatewayEventId: input.gatewayEventId,
    merchantId: input.merchantId,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    type: input.type,
    amountMinor: input.amountMinor,
    currency: input.currency ?? "INR",
    occurredAt: input.occurredAt ?? now,
    ingestedAt: now,
    payload: JSON.stringify(input.payload ?? {}),
  };

  db.insert(gatewayEvents)
    .values(row)
    .onConflictDoNothing({ target: gatewayEvents.gatewayEventId })
    .run();

  const existing = db
    .select()
    .from(gatewayEvents)
    .where(eq(gatewayEvents.gatewayEventId, input.gatewayEventId))
    .get();

  return existing ?? row;
}

export function listGatewayEvents(
  db: Db,
  merchantId: string,
  options?: { limit?: number },
): GatewayEventRow[] {
  return db
    .select()
    .from(gatewayEvents)
    .where(eq(gatewayEvents.merchantId, merchantId))
    .orderBy(desc(gatewayEvents.occurredAt), desc(gatewayEvents.id))
    .limit(options?.limit ?? 100)
    .all();
}

export function getGatewayEventByGatewayId(
  db: Db,
  merchantId: string,
  gatewayEventId: string,
): GatewayEventRow | null {
  return (
    db
      .select()
      .from(gatewayEvents)
      .where(
        and(
          eq(gatewayEvents.merchantId, merchantId),
          eq(gatewayEvents.gatewayEventId, gatewayEventId),
        ),
      )
      .get() ?? null
  );
}
