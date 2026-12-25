import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, type Refund } from "../lib/api";
import { formatCurrency, formatDate } from "../lib/utils";
import { StatusBadge } from "../components/status";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorBox,
  Select,
  Spinner,
  Table,
  Td,
  Th,
} from "../components/ui";

const STATUSES = [
  "all",
  "reserved",
  "processing",
  "succeeded",
  "failed",
  "canceled",
  "unknown",
] as const;

export function RefundsPage() {
  const [status, setStatus] = useState<(typeof STATUSES)[number]>("all");
  const refunds = useQuery({
    queryKey: ["refunds", status],
    queryFn: () =>
      api.refunds({
        limit: 25,
        status: (status === "all" ? null : status) as any,
      }),
    refetchInterval: 4000,
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Refunds</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Track refund requests and their processing status.
        </p>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <CardTitle>Refund history</CardTitle>
          <div className="w-48">
            <Select
              value={status}
              onChange={(e) => setStatus(e.target.value as any)}
              aria-label="Filter by status"
            >
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s === "all" ? "All statuses" : s}
                </option>
              ))}
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          {refunds.isLoading ? (
            <Spinner />
          ) : refunds.error ? (
            <ErrorBox error={refunds.error} />
          ) : refunds.data?.data.length ? (
            <Table>
              <thead>
                <tr>
                  <Th>ID</Th>
                  <Th>Payment</Th>
                  <Th>Status</Th>
                  <Th>Amount</Th>
                  <Th>Created</Th>
                </tr>
              </thead>
              <tbody>
                {refunds.data.data.map((refund: Refund) => (
                  <tr key={refund.id} className="border-b border-border/40">
                    <Td className="font-mono text-xs">{refund.id}</Td>
                    <Td className="font-mono text-xs">{refund.payment_id}</Td>
                    <Td>
                      <StatusBadge status={refund.status} kind="refund" />
                    </Td>
                    <Td>{formatCurrency(refund.amount_minor)}</Td>
                    <Td>{formatDate(refund.created_at)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <EmptyState
              title="No refunds found"
              description="Refunds appear after you refund a succeeded payment."
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
