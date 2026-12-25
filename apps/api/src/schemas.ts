import { z } from "zod";
import {
  PAYMENT_STATUSES,
  REFUND_STATUSES,
  SCENARIOS,
  WEBHOOK_EVENT_TYPES,
} from "./domain";

export const ErrorResponseSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
    request_id: z.string().optional(),
  }),
});

export const ERROR_RESPONSES = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  403: ErrorResponseSchema,
  404: ErrorResponseSchema,
  409: ErrorResponseSchema,
  429: ErrorResponseSchema,
  500: ErrorResponseSchema,
} as const;

const PageInfo = {
  has_more: z.boolean(),
  next_cursor: z.string().nullable(),
};

export const PaymentStatusSchema = z.enum(PAYMENT_STATUSES);
export const RefundStatusSchema = z.enum(REFUND_STATUSES);
export const ScenarioSchema = z.enum(SCENARIOS);

export const PaymentSchema = z.object({
  object: z.literal("payment"),
  id: z.string(),
  status: PaymentStatusSchema,
  amount_minor: z.number().int(),
  amount: z.string(),
  currency: z.string(),
  customer_id: z.string().nullable(),
  description: z.string().nullable(),
  failure_code: z.string().nullable(),
  refunded_minor: z.number().int(),
  refund_reserved_minor: z.number().int(),
  refundable_minor: z.number().int(),
  requires_attention: z.boolean(),
  attention_reason: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const PaymentAttemptSchema = z.object({
  id: z.string(),
  attempt_number: z.number().int(),
  status: z.string(),
  processor_reference: z.string(),
  failure_code: z.string().nullable(),
  started_at: z.string(),
  finished_at: z.string().nullable(),
});

export const PaymentEventSchema = z.object({
  id: z.string(),
  type: z.string(),
  from_status: z.string().nullable(),
  to_status: z.string(),
  reason: z.string().nullable(),
  created_at: z.string(),
});

export const PaymentDetailSchema = PaymentSchema.extend({
  attempts: z.array(PaymentAttemptSchema),
  events: z.array(PaymentEventSchema),
});

export const PaymentListSchema = z.object({
  data: z.array(PaymentSchema),
  ...PageInfo,
});

export const CreatePaymentBody = z.object({
  amount_minor: z.number().int().positive().max(1_000_000_000),
  currency: z.literal("INR").default("INR"),
  customer_id: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().min(1).max(500).optional(),
  simulator_scenario: ScenarioSchema.optional(),
});

export const PaymentParams = z.object({ id: z.string().min(1) });

export const ListPaymentsQuery = (defaultLimit: number, maxLimit: number) =>
  z.object({
    limit: z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit),
    cursor: z.string().optional(),
    status: PaymentStatusSchema.optional(),
  });

export const RefundSchema = z.object({
  object: z.literal("refund"),
  id: z.string(),
  payment_id: z.string(),
  status: RefundStatusSchema,
  amount_minor: z.number().int(),
  amount: z.string(),
  currency: z.string(),
  reason: z.string().nullable(),
  failure_code: z.string().nullable(),
  requires_attention: z.boolean(),
  attention_reason: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const RefundListSchema = z.object({
  data: z.array(RefundSchema),
  ...PageInfo,
});

export const CreateRefundBody = z.object({
  payment_id: z.string().min(1),
  amount_minor: z.number().int().positive().max(1_000_000_000).optional(),
  reason: z.string().trim().min(1).max(500).optional(),
  simulator_scenario: ScenarioSchema.optional(),
});

export const RefundParams = z.object({ id: z.string().min(1) });

export const ListRefundsQuery = (defaultLimit: number, maxLimit: number) =>
  z.object({
    limit: z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit),
    cursor: z.string().optional(),
    payment_id: z.string().optional(),
    status: RefundStatusSchema.optional(),
  });

export const MerchantSchema = z.object({
  object: z.literal("merchant"),
  id: z.string(),
  name: z.string(),
  environment: z.string(),
});

export const AccountSchema = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  kind: z.string(),
  currency: z.string(),
  debits_minor: z.number().int(),
  credits_minor: z.number().int(),
  balance_minor: z.number().int(),
});

export const AccountsResponseSchema = z.object({
  data: z.array(AccountSchema),
  trial_balance: z.object({
    balanced: z.boolean(),
    debits_minor: z.number().int(),
    credits_minor: z.number().int(),
    accounts: z.array(AccountSchema),
  }),
});

export const JournalEntrySchema = z.object({
  account_code: z.string(),
  account_name: z.string(),
  direction: z.enum(["debit", "credit"]),
  amount_minor: z.number().int(),
  amount: z.string(),
  currency: z.string(),
});

export const JournalSchema = z.object({
  id: z.string(),
  source_type: z.string(),
  source_id: z.string(),
  currency: z.string(),
  created_at: z.string(),
  posted_at: z.string().nullable(),
  entries: z.array(JournalEntrySchema),
});

export const JournalListSchema = z.object({
  data: z.array(JournalSchema),
  ...PageInfo,
});

export const ListJournalsQuery = (defaultLimit: number, maxLimit: number) =>
  z.object({
    limit: z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit),
    cursor: z.string().optional(),
  });

export const OverviewSchema = z.object({
  merchant: z.object({ id: z.string(), name: z.string() }),
  payments: z.object({
    total: z.number().int(),
    succeeded: z.number().int(),
    failed: z.number().int(),
    processing: z.number().int(),
    by_status: z.record(z.string(), z.number().int()),
    success_rate: z.number(),
  }),
  volume: z.object({
    gross_minor: z.number().int(),
    refunded_minor: z.number().int(),
    net_minor: z.number().int(),
  }),
  refunds: z.object({
    total: z.number().int(),
    succeeded: z.number().int(),
    by_status: z.record(z.string(), z.number().int()),
  }),
  ledger: z.object({
    balanced: z.boolean(),
    debits_minor: z.number().int(),
    credits_minor: z.number().int(),
    accounts: z.array(AccountSchema),
  }),
  recent_payments: z.array(PaymentSchema),
});

export const CreateApiKeyBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
});

export const ApiKeySchema = z.object({
  object: z.literal("api_key"),
  id: z.string(),
  prefix: z.string(),
  name: z.string().nullable(),
  created_at: z.string(),
  revoked_at: z.string().nullable(),
  last_used_at: z.string().nullable(),
  status: z.enum(["active", "revoked"]),
});

export const ApiKeyListSchema = z.object({
  data: z.array(ApiKeySchema),
});

export const ApiKeyParams = z.object({ id: z.string().min(1) });

export const WebhookEndpointSchema = z.object({
  object: z.literal("webhook_endpoint"),
  id: z.string(),
  url: z.string(),
  description: z.string().nullable(),
  status: z.enum(["active", "disabled"]),
  created_at: z.string(),
});

export const WebhookEndpointListSchema = z.object({
  data: z.array(WebhookEndpointSchema),
});

export const CreateWebhookEndpointBody = z.object({
  url: z.string().url(),
  description: z.string().trim().min(1).max(200).optional(),
});

export const WebhookEndpointParams = z.object({ id: z.string().min(1) });

export const WebhookEventSchema = z.object({
  object: z.literal("webhook_event"),
  id: z.string(),
  type: z.enum(WEBHOOK_EVENT_TYPES),
  status: z.enum([
    "pending",
    "delivered",
    "partially_delivered",
    "failed",
    "dead",
  ]),
  attempts: z.number().int(),
  last_error: z.string().nullable(),
  payload: z.unknown(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const WebhookEventListSchema = z.object({
  data: z.array(WebhookEventSchema),
  ...PageInfo,
});

export const WebhookDeliverySchema = z.object({
  object: z.literal("webhook_delivery"),
  id: z.string(),
  event_id: z.string(),
  endpoint_id: z.string(),
  attempt: z.number().int(),
  status: z.enum(["delivered", "failed"]),
  response_status: z.number().int().nullable(),
  response_body: z.string().nullable(),
  error: z.string().nullable(),
  created_at: z.string(),
});

export const WebhookDeliveryListSchema = z.object({
  data: z.array(WebhookDeliverySchema),
  ...PageInfo,
});

export const ListWebhookEventsQuery = (
  defaultLimit: number,
  maxLimit: number,
) =>
  z.object({
    limit: z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit),
    cursor: z.string().optional(),
    status: z
      .enum(["pending", "delivered", "partially_delivered", "failed", "dead"])
      .optional(),
  });

export const ListWebhookDeliveriesQuery = (
  defaultLimit: number,
  maxLimit: number,
) =>
  z.object({
    limit: z.coerce.number().int().min(1).max(maxLimit).default(defaultLimit),
    cursor: z.string().optional(),
    event_id: z.string().optional(),
    endpoint_id: z.string().optional(),
    status: z.enum(["delivered", "failed"]).optional(),
  });

export const WebhookEventParams = z.object({ id: z.string().min(1) });
