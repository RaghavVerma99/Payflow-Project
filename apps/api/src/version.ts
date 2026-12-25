export const API_VERSION = "1.0.0";
export const API_TITLE = "PayFlow Simulator API";
export const API_DESCRIPTION =
  "A local payment-processing simulator. It creates idempotent payments, simulates processor outcomes, applies refunds with double-entry ledger posting, and delivers signed webhooks from an outbox.";

export const API_TAGS = [
  { name: "System", description: "Health and service metadata." },
  { name: "Merchants", description: "Merchant identity and API keys." },
  { name: "Payments", description: "Create, inspect, and cancel payments." },
  { name: "Refunds", description: "Refund succeeded payments safely." },
  { name: "Ledger", description: "Accounts and posted journals." },
  { name: "Webhooks", description: "Endpoints, events, and deliveries." },
  { name: "Operations", description: "Jobs and overview." },
];
