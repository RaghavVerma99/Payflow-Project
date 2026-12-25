import type {
  PaymentAttemptRow,
  PaymentEventRow,
  PaymentRow,
  RefundRow,
  WebhookDeliveryRow,
  WebhookEndpointRow,
  WebhookEventRow,
} from "../schema";
import { formatMinor, type PaymentStatus, type RefundStatus } from "../domain";

export function serializePayment(payment: PaymentRow) {
  return {
    object: "payment" as const,
    id: payment.id,
    status: payment.status as PaymentStatus,
    amount_minor: payment.amountMinor,
    amount: formatMinor(payment.amountMinor),
    currency: payment.currency,
    customer_id: payment.customerId,
    description: payment.description,
    failure_code: payment.failureCode,
    refunded_minor: payment.refundedMinor,
    refund_reserved_minor: payment.refundReservedMinor,
    refundable_minor: Math.max(
      0,
      payment.amountMinor - payment.refundedMinor - payment.refundReservedMinor,
    ),
    requires_attention: payment.requiresAttention,
    attention_reason: payment.attentionReason,
    created_at: payment.createdAt,
    updated_at: payment.updatedAt,
  };
}

export type PaymentView = ReturnType<typeof serializePayment>;

export function serializeRefund(refund: RefundRow) {
  return {
    object: "refund" as const,
    id: refund.id,
    payment_id: refund.paymentId,
    status: refund.status as RefundStatus,
    amount_minor: refund.amountMinor,
    amount: formatMinor(refund.amountMinor),
    currency: refund.currency,
    reason: refund.reason,
    failure_code: refund.failureCode,
    requires_attention: refund.requiresAttention,
    attention_reason: refund.attentionReason,
    created_at: refund.createdAt,
    updated_at: refund.updatedAt,
  };
}

export type RefundView = ReturnType<typeof serializeRefund>;

export function serializeAttempt(attempt: PaymentAttemptRow) {
  return {
    id: attempt.id,
    attempt_number: attempt.attemptNumber,
    status: attempt.status,
    processor_reference: attempt.processorReference,
    failure_code: attempt.failureCode,
    started_at: attempt.startedAt,
    finished_at: attempt.finishedAt,
  };
}

export function serializeEvent(event: PaymentEventRow) {
  return {
    id: event.id,
    type: event.type,
    from_status: event.fromStatus,
    to_status: event.toStatus,
    reason: event.reason,
    created_at: event.createdAt,
  };
}

export function serializeWebhookEndpoint(endpoint: WebhookEndpointRow) {
  return {
    object: "webhook_endpoint" as const,
    id: endpoint.id,
    url: endpoint.url,
    description: endpoint.description,
    status: endpoint.status as "active" | "disabled",
    created_at: endpoint.createdAt,
  };
}

export function serializeWebhookEvent(event: WebhookEventRow) {
  return {
    object: "webhook_event" as const,
    id: event.id,
    type: event.type as
      | "payment.created"
      | "payment.succeeded"
      | "payment.failed"
      | "payment.canceled"
      | "payment.unknown"
      | "refund.succeeded"
      | "refund.failed"
      | "refund.canceled",
    status: event.status as
      "pending" | "delivered" | "partially_delivered" | "failed" | "dead",
    attempts: event.attempts,
    last_error: event.lastError,
    payload: JSON.parse(event.payload) as unknown,
    created_at: event.createdAt,
    updated_at: event.updatedAt,
  };
}

export function serializeWebhookDelivery(delivery: WebhookDeliveryRow) {
  return {
    object: "webhook_delivery" as const,
    id: delivery.id,
    event_id: delivery.eventId,
    endpoint_id: delivery.endpointId,
    attempt: delivery.attempt,
    status: delivery.status as "delivered" | "failed",
    response_status: delivery.responseStatus,
    response_body: delivery.responseBody,
    error: delivery.error,
    created_at: delivery.createdAt,
  };
}
