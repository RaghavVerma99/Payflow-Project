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

export function RefundsPage() {
  const [status, setStatus] = useState("all");
  const refunds = useQuery({
    queryKey: ["refunds", status],
    queryFn: () =>
      api.refunds({
        limit: 25,
        status: (status === "all" ? null : status) as any,
      }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl">Refunds</h1>
        <p className="text-sm text-muted-foreground">
          Track refund requests and outcomes.
        </p>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>Refunds</CardTitle>
          <div className="w-48">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All statuses</option>
              <option value="reserved">reserved</option>
              <option value="processing">processing</option>
              <option value="succeeded">succeeded</option>
              <option value="failed">failed</option>
              <option value="canceled">canceled</option>
              <option value="unknown">unknown</option>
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
                {refunds.data.data.map((r: Refund) => (
                  <tr key={r.id} className="border-b border-border/40">
                    <Td className="font-mono text-xs">{r.id}</Td>
                    <Td className="font-mono text-xs">{r.payment_id}</Td>
                    <Td>
                      <StatusBadge status={r.status} />
                    </Td>
                    <Td>{formatCurrency(r.amount_minor)}</Td>
                    <Td>{formatDate(r.created_at)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <EmptyState
              title="No refunds yet"
              description="Refunds appear when you refund a succeeded payment."
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
