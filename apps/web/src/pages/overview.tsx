import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { formatCurrency } from "../lib/utils";
import { StatusBadge } from "../components/status";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorBox,
  Spinner,
  Table,
  Td,
  Th,
} from "../components/ui";

export function OverviewPage() {
  const overview = useQuery({
    queryKey: ["overview"],
    queryFn: api.overview,
    refetchInterval: 5000,
  });

  if (overview.isLoading) return <Spinner />;
  if (overview.error) return <ErrorBox error={overview.error} />;
  const data = overview.data;
  if (!data) return null;

  const metrics = [
    { label: "Total payments", value: String(data.payments.total) },
    { label: "Success rate", value: `${data.payments.success_rate}%` },
    { label: "Gross volume", value: formatCurrency(data.volume.gross_minor) },
    { label: "Refunded", value: formatCurrency(data.volume.refunded_minor) },
    { label: "Net volume", value: formatCurrency(data.volume.net_minor) },
    {
      label: "Ledger balanced",
      value: data.ledger.balanced ? "Yes" : "Check ledger",
    },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Payment activity, refund volume, and ledger health.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-6">
        {metrics.map((metric) => (
          <Card key={metric.label}>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">{metric.label}</p>
              <p className="mt-2 text-2xl font-semibold">{metric.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Recent payments</CardTitle>
        </CardHeader>
        <CardContent>
          {data.recent_payments.length ? (
            <Table>
              <thead>
                <tr>
                  <Th>ID</Th>
                  <Th>Status</Th>
                  <Th>Amount</Th>
                  <Th>Created</Th>
                </tr>
              </thead>
              <tbody>
                {data.recent_payments.map((payment) => (
                  <tr key={payment.id} className="border-b border-border/40">
                    <Td className="font-mono text-xs">{payment.id}</Td>
                    <Td>
                      <StatusBadge status={payment.status} />
                    </Td>
                    <Td>{formatCurrency(payment.amount_minor)}</Td>
                    <Td>{new Date(payment.created_at).toLocaleString()}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <EmptyState
              title="No payments yet"
              description="Create a payment to see activity here."
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
