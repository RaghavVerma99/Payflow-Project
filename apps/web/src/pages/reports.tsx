import { useQuery } from "@tanstack/react-query";
import { Download, RefreshCw } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "../components/layout";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Skeleton,
} from "../components/ui";
import { api, rawRequest } from "../lib/api";
import { formatCurrency, formatNumber } from "../lib/utils";

export function ReportsPage() {
  const today = new Date().toISOString().slice(0, 10);
  const monthAgo = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const [from, setFrom] = useState(monthAgo);
  const [to, setTo] = useState(today);
  const [settlementDate, setSettlementDate] = useState(today);

  const paymentsQuery = useQuery({
    queryKey: ["reports", "payments", from, to],
    queryFn: () => api.paymentReport(from, to),
    enabled: Boolean(from && to),
  });

  const settlementQuery = useQuery({
    queryKey: ["reports", "settlement", settlementDate],
    queryFn: () => api.settlementReport(settlementDate),
    enabled: Boolean(settlementDate),
  });

  const downloadCsv = async () => {
    const response = await rawRequest({
      method: "GET",
      path: `/v1/reports/payments?from=${from}&to=${to}&format=csv`,
    });
    const csv =
      typeof response.body === "string"
        ? response.body
        : JSON.stringify(response.body);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `payflow-payments-${from}-${to}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const report = paymentsQuery.data;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Reporting"
        title="Reports"
        description="Windowed payment totals and daily settlement summaries. Export the same payment window as CSV."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void paymentsQuery.refetch();
              void settlementQuery.refetch();
            }}
            disabled={paymentsQuery.isFetching || settlementQuery.isFetching}
          >
            <RefreshCw
              className={`size-3.5 ${paymentsQuery.isFetching || settlementQuery.isFetching ? "animate-spin" : ""}`}
            />
            Refresh
          </Button>
        }
      />

      <Card>
        <CardHeader className="flex-row items-start justify-between space-y-0">
          <div>
            <CardTitle className="text-[15px]">Payment report</CardTitle>
            <p className="mt-1 text-[12px] text-muted-foreground">
              Gross, refunded, and net totals for the selected window.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void downloadCsv()}
            disabled={!from || !to}
          >
            <Download className="size-3.5" />
            Export CSV
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="space-y-1.5">
              <Label htmlFor="report-from">From</Label>
              <Input
                id="report-from"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="report-to">To</Label>
              <Input
                id="report-to"
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </div>
            <Badge variant="outline" className="w-fit">
              {formatNumber(report?.payments ?? 0)} payments
            </Badge>
          </div>

          {paymentsQuery.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
              <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Payments
                </p>
                <p className="mt-2 text-[22px] font-semibold">
                  {formatNumber(report?.payments ?? 0)}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {formatNumber(report?.succeeded ?? 0)} succeeded ·{" "}
                  {formatNumber(report?.failed ?? 0)} failed
                </p>
              </div>
              <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Gross
                </p>
                <p className="mt-2 text-[22px] font-semibold">
                  {formatCurrency(report?.gross_minor ?? 0)}
                </p>
              </div>
              <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Refunded
                </p>
                <p className="mt-2 text-[22px] font-semibold">
                  {formatCurrency(report?.refunded_minor ?? 0)}
                </p>
              </div>
              <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Net
                </p>
                <p className="mt-2 text-[22px] font-semibold">
                  {formatCurrency(report?.net_minor ?? 0)}
                </p>
              </div>
              <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Window
                </p>
                <p className="mt-2 text-[13px] font-medium">
                  {from} → {to}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Dates are interpreted as UTC window bounds.
                </p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-[15px]">Settlement report</CardTitle>
          <p className="mt-1 text-[12px] text-muted-foreground">
            Daily settlement view for a single UTC day.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="space-y-1.5">
              <Label htmlFor="settlement-date">Date</Label>
              <Input
                id="settlement-date"
                type="date"
                value={settlementDate}
                onChange={(e) => setSettlementDate(e.target.value)}
              />
            </div>
            <Badge variant="outline" className="w-fit">
              Net {formatCurrency(settlementQuery.data?.net_minor ?? 0)}
            </Badge>
          </div>

          {settlementQuery.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Captured
                </p>
                <p className="mt-2 text-[22px] font-semibold">
                  {formatCurrency(settlementQuery.data?.captured_minor ?? 0)}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {formatNumber(settlementQuery.data?.payments ?? 0)} payments
                </p>
              </div>
              <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Refunded
                </p>
                <p className="mt-2 text-[22px] font-semibold">
                  {formatCurrency(settlementQuery.data?.refunded_minor ?? 0)}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {formatNumber(settlementQuery.data?.refunds ?? 0)} refunds
                </p>
              </div>
              <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Paid out
                </p>
                <p className="mt-2 text-[22px] font-semibold">
                  {formatCurrency(settlementQuery.data?.paid_out_minor ?? 0)}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {formatNumber(settlementQuery.data?.payouts ?? 0)} payouts
                </p>
              </div>
              <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                <p className="text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
                  Dispute loss
                </p>
                <p className="mt-2 text-[22px] font-semibold">
                  {formatCurrency(
                    settlementQuery.data?.dispute_loss_minor ?? 0,
                  )}
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {formatNumber(settlementQuery.data?.disputes ?? 0)} disputes
                </p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
