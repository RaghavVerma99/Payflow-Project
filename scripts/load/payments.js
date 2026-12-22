import http from "k6/http";
import { check } from "k6";
import { Counter } from "k6/metrics";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:4000";
const API_KEY = __ENV.API_KEY;
if (!API_KEY) {
  throw new Error("API_KEY env var is required (merchant API key)");
}

const RATE = Number(__ENV.RATE || 200);
const DURATION = __ENV.DURATION || "60s";
const PRE_ALLOCATED_VUS = Number(__ENV.PRE_ALLOCATED_VUS || 50);
const MAX_VUS = Number(__ENV.MAX_VUS || 200);

export const options = {
  scenarios: {
    payments: {
      executor: "constant-arrival-rate",
      rate: RATE,
      timeUnit: "1s",
      duration: DURATION,
      preAllocatedVUs: PRE_ALLOCATED_VUS,
      maxVUs: MAX_VUS,
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(50)<500", "p(95)<1500", "p(99)<3000"],
  },
  summaryTrendStats: ["avg", "min", "med", "max", "p(50)", "p(95)", "p(99)"],
};

const non2xx = new Counter("payflow_non_2xx");

export default function () {
  const idempotencyKey = `load-${__VU}-${__ITER}-${Date.now()}`;
  const res = http.post(
    `${BASE_URL}/v1/payments`,
    JSON.stringify({
      amount_minor: 19900,
      currency: "INR",
      description: "k6 load test",
      simulator_scenario: "approve",
    }),
    {
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      tags: { name: "POST /v1/payments" },
    },
  );

  const ok = check(res, {
    "status is 200/201/202": (r) => [200, 201, 202].includes(r.status),
  });
  if (!ok) non2xx.add(1);
}

export function handleSummary(data) {
  return {
    stdout:
      JSON.stringify(
        {
          ok: (data.metrics.http_req_failed?.values?.rate ?? 1) < 0.01,
          vus_max: data.metrics.vus_max?.values?.max ?? null,
          http_reqs: data.metrics.http_reqs?.values?.count ?? null,
          http_req_failed_rate:
            data.metrics.http_req_failed?.values?.rate ?? null,
          duration_ms: {
            p50: data.metrics.http_req_duration?.values?.["p(50)"] ?? null,
            p95: data.metrics.http_req_duration?.values?.["p(95)"] ?? null,
            p99: data.metrics.http_req_duration?.values?.["p(99)"] ?? null,
            avg: data.metrics.http_req_duration?.values?.avg ?? null,
            max: data.metrics.http_req_duration?.values?.max ?? null,
          },
        },
        null,
        2,
      ) + "\n",
  };
}
