export type PaymentStatus =
  | "created"
  | "processing"
  | "succeeded"
  | "failed"
  | "canceled"
  | "unknown"
  | "partially_refunded"
  | "refunded";

export type RefundStatus =
  "reserved" | "processing" | "succeeded" | "failed" | "canceled" | "unknown";
export type Scenario = "auto" | "approve" | "decline" | "timeout" | "transient";

export interface Payment {
  object: "payment";
  id: string;
  status: PaymentStatus;
  amount_minor: number;
  amount: string;
  currency: string;
  customer_id: string | null;
  description: string | null;
  failure_code: string | null;
  refunded_minor: number;
  refund_reserved_minor: number;
  refundable_minor: number;
  requires_attention: boolean;
  attention_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentAttempt {
  id: string;
  attempt_number: number;
  status: string;
  processor_reference: string;
  failure_code: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface PaymentEvent {
  id: string;
  type: string;
  from_status: string | null;
  to_status: string;
  reason: string | null;
  created_at: string;
}

export interface PaymentDetail extends Payment {
  attempts: PaymentAttempt[];
  events: PaymentEvent[];
}

export interface Refund {
  object: "refund";
  id: string;
  payment_id: string;
  status: RefundStatus;
  amount_minor: number;
  amount: string;
  currency: string;
  reason: string | null;
  failure_code: string | null;
  requires_attention: boolean;
  attention_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface Page<T> {
  data: T[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface Account {
  id: string;
  code: string;
  name: string;
  kind: "asset" | "liability" | string;
  currency: string;
  debits_minor: number;
  credits_minor: number;
  balance_minor: number;
}

export interface AccountsResponse {
  data: Account[];
  trial_balance: {
    balanced: boolean;
    debits_minor: number;
    credits_minor: number;
    accounts: Account[];
  };
}

export interface JournalEntry {
  account_code: string;
  account_name: string;
  direction: "debit" | "credit";
  amount_minor: number;
  amount: string;
  currency: string;
}

export interface Journal {
  id: string;
  source_type: string;
  source_id: string;
  currency: string;
  created_at: string;
  posted_at: string | null;
  entries: JournalEntry[];
}

export interface Overview {
  merchant: { id: string; name: string };
  payments: {
    total: number;
    succeeded: number;
    failed: number;
    processing: number;
    by_status: Record<string, number>;
    success_rate: number;
  };
  volume: { gross_minor: number; refunded_minor: number; net_minor: number };
  refunds: {
    total: number;
    succeeded: number;
    by_status: Record<string, number>;
  };
  ledger: {
    balanced: boolean;
    debits_minor: number;
    credits_minor: number;
    accounts: Account[];
  };
  recent_payments: Payment[];
}

export interface WebhookEndpoint {
  object: "webhook_endpoint";
  id: string;
  url: string;
  description: string | null;
  status: "active" | "disabled";
  created_at: string;
}

export interface WebhookEvent {
  object: "webhook_event";
  id: string;
  type: string;
  status: "pending" | "delivered" | "partially_delivered" | "failed" | "dead";
  attempts: number;
  last_error: string | null;
  payload: unknown;
  created_at: string;
  updated_at: string;
}

export interface WebhookDelivery {
  object: "webhook_delivery";
  id: string;
  event_id: string;
  endpoint_id: string;
  attempt: number;
  status: "delivered" | "failed";
  response_status: number | null;
  response_body: string | null;
  error: string | null;
  created_at: string;
}

export interface ApiKey {
  object: "api_key";
  id: string;
  prefix: string;
  name: string | null;
  created_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  status: "active" | "revoked";
}

export interface Job {
  id: string;
  kind: string;
  aggregate_id: string | null;
  status:
    "pending" | "retrying" | "running" | "succeeded" | "dead" | "canceled";
  attempts: number;
  max_attempts: number;
  next_run_at: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface JobsResponse {
  data: Job[];
  summary: {
    by_status: Record<string, number>;
    oldest_active_at: string | null;
    oldest_active_age_seconds: number | null;
  };
}

export interface Merchant {
  object: "merchant";
  id: string;
  name: string;
  environment: string;
}

export interface Capabilities {
  object: "capabilities";
  api_version: string;
  environment: string;
  merchant: { id: string; name: string };
  resources: { name: string; summary: string; endpoints: string[] }[];
  simulator: {
    scenarios: string[];
    outcome_distributions: Record<string, unknown>;
  };
  webhooks: {
    event_types: string[];
    signature_header: string;
    signature_scheme: string;
  };
  limits: {
    max_amount_minor: number;
    default_page_size: number;
    max_page_size: number;
    rate_limit_per_minute: number;
    idempotency_ttl_hours: number;
    max_job_attempts: number;
  };
  error_codes: string[];
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly requestId?: string | null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function apiOrigin(): string {
  const configured = (
    import.meta.env.VITE_API_ORIGIN as string | undefined
  )?.trim();
  if (configured) return configured.replace(/\/$/, "");
  if (typeof window !== "undefined") {
    const { protocol, hostname, port } = window.location;
    if (port === "5173") return `${protocol}//${hostname}:4000`;
    return window.location.origin;
  }
  return "http://localhost:4000";
}

const KEY_STORAGE = "payflow_api_key";

export function readStoredApiKey(): string | null {
  try {
    return localStorage.getItem(KEY_STORAGE);
  } catch {
    return null;
  }
}

export function setApiKey(key: string | null): void {
  try {
    if (!key) localStorage.removeItem(KEY_STORAGE);
    else localStorage.setItem(KEY_STORAGE, key);
  } catch {
    // ignore
  }
}

export function getApiKey(): string | null {
  return readStoredApiKey();
}

function queryString(
  params: Record<string, string | number | null | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const key = getApiKey();
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("content-type"))
    headers.set("content-type", "application/json");
  if (key) headers.set("authorization", `Bearer ${key}`);

  let response: Response;
  try {
    response = await fetch(`${apiOrigin()}${path}`, { ...init, headers });
  } catch {
    throw new ApiError(
      0,
      "network_error",
      "Could not reach the PayFlow API. Check that the service is running and reachable.",
    );
  }

  const text = await response.text();
  const body = text ? (JSON.parse(text) as unknown) : null;

  if (!response.ok) {
    const err = (
      body as {
        error?: { code?: string; message?: string; request_id?: string };
      } | null
    )?.error;
    throw new ApiError(
      response.status,
      err?.code ?? "request_failed",
      err?.message ?? `Request failed (${response.status}).`,
      err?.request_id ?? null,
    );
  }

  return body as T;
}

export interface CreatePaymentInput {
  amount_minor: number;
  currency?: "INR";
  customer_id?: string;
  description?: string;
  simulator_scenario?: Scenario;
}

export interface CreateRefundInput {
  payment_id: string;
  amount_minor?: number;
  reason?: string;
  simulator_scenario?: Scenario;
}

export const api = {
  getCapabilities: () => request<Capabilities>("/v1"),
  me: () => request<Merchant>("/v1/merchants/me"),

  payments: (params?: {
    limit?: number;
    cursor?: string | null;
    status?: PaymentStatus | null;
  }) =>
    request<Page<Payment>>(
      `/v1/payments${queryString({ limit: params?.limit, cursor: params?.cursor ?? undefined, status: params?.status ?? undefined })}`,
    ),
  payment: (id: string) => request<PaymentDetail>(`/v1/payments/${id}`),
  createPayment: (input: CreatePaymentInput, idempotencyKey: string) =>
    request<Payment>("/v1/payments", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(input),
    }),
  cancelPayment: (id: string) =>
    request<Payment>(`/v1/payments/${id}/cancel`, { method: "POST" }),

  refunds: (params?: {
    limit?: number;
    cursor?: string | null;
    payment_id?: string | null;
    status?: RefundStatus | null;
  }) =>
    request<Page<Refund>>(
      `/v1/refunds${queryString({ limit: params?.limit, cursor: params?.cursor ?? undefined, payment_id: params?.payment_id ?? undefined, status: params?.status ?? undefined })}`,
    ),
  refund: (id: string) => request<Refund>(`/v1/refunds/${id}`),
  createRefund: (input: CreateRefundInput, idempotencyKey: string) =>
    request<Refund>("/v1/refunds", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(input),
    }),
  cancelRefund: (id: string) =>
    request<Refund>(`/v1/refunds/${id}/cancel`, { method: "POST" }),

  accounts: () => request<AccountsResponse>("/v1/accounts"),
  journals: (params?: { limit?: number; cursor?: string | null }) =>
    request<Page<Journal>>(
      `/v1/ledger/journals${queryString({ limit: params?.limit, cursor: params?.cursor ?? undefined })}`,
    ),
  overview: () => request<Overview>("/v1/stats/overview"),

  webhookEndpoints: () =>
    request<{ data: WebhookEndpoint[] }>("/v1/webhook_endpoints"),
  createWebhookEndpoint: (input: { url: string; description?: string }) =>
    request<WebhookEndpoint & { secret?: string }>("/v1/webhook_endpoints", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  disableWebhookEndpoint: (id: string) =>
    request<WebhookEndpoint>(`/v1/webhook_endpoints/${id}/disable`, {
      method: "POST",
    }),
  enableWebhookEndpoint: (id: string) =>
    request<WebhookEndpoint>(`/v1/webhook_endpoints/${id}/enable`, {
      method: "POST",
    }),
  webhookEvents: (params?: {
    limit?: number;
    cursor?: string | null;
    status?: string | null;
  }) =>
    request<Page<WebhookEvent>>(
      `/v1/webhook_events${queryString({ limit: params?.limit, cursor: params?.cursor ?? undefined, status: params?.status ?? undefined })}`,
    ),
  webhookEvent: (id: string) =>
    request<WebhookEvent>(`/v1/webhook_events/${id}`),
  redeliverWebhookEvent: (id: string) =>
    request<WebhookEvent>(`/v1/webhook_events/${id}/redeliver`, {
      method: "POST",
    }),
  webhookDeliveries: (params?: {
    limit?: number;
    cursor?: string | null;
    event_id?: string | null;
  }) =>
    request<Page<WebhookDelivery>>(
      `/v1/webhook_deliveries${queryString({ limit: params?.limit, cursor: params?.cursor ?? undefined, event_id: params?.event_id ?? undefined })}`,
    ),

  apiKeys: () => request<{ data: ApiKey[] }>("/v1/api_keys"),
  createApiKey: (name: string | null) =>
    request<ApiKey & { secret: string }>("/v1/api_keys", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  revokeApiKey: (id: string) =>
    request<ApiKey>(`/v1/api_keys/${id}/revoke`, { method: "POST" }),

  jobs: (params?: { limit?: number; status?: string }) =>
    request<JobsResponse>(
      `/v1/jobs${queryString({ limit: params?.limit, status: params?.status })}`,
    ),
  retryJob: (id: string) =>
    request<Job>(`/v1/jobs/${id}/retry`, { method: "POST" }),
};
