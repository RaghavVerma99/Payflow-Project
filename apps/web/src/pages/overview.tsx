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
  const overview = useQuery({ queryKey: ["overview"], queryFn: api.overview });

  if (overview.isLoading) return <Spinner />;
  if (overview.error) return <ErrorBox error={overview.error} />;
  const data = overview.data;
  if (!data) return null;

  const cards = [
    { label: "Total payments", value: String(data.payments.total) },
    { label: "Success rate", value: `${data.payments.success_rate}%` },
    { label: "Gross volume", value: formatCurrency(data.volume.gross_minor) },
    { label: "Net volume", value: formatCurrency(data.volume.net_minor) },
    { label: "Refunded", value: formatCurrency(data.volume.refunded_minor) },
    { label: "Ledger balanced", value: data.ledger.balanced ? "Yes" : "No" },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl">Overview</h1>
        <p className="text-sm text-muted-foreground">
          A snapshot of payments, refunds, and ledger health.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-6">
        {cards.map((c) => (
          <Card key={c.label}>
            <CardContent className="p-4">
              <div className="text-xs text-muted-foreground">{c.label}</div>
              <div className="mt-2 text-2xl font-semibold">{c.value}</div>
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
                {data.recent_payments.map((p) => (
                  <tr key={p.id} className="border-b border-border/40">
                    <Td className="font-mono text-xs">{p.id}</Td>
                    <Td>
                      <StatusBadge status={p.status} />
                    </Td>
                    <Td>{formatCurrency(p.amount_minor)}</Td>
                    <Td>{new Date(p.created_at).toLocaleString()}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <EmptyState
              title="No payments yet"
              description="Create a payment to get started."
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
