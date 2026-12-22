import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Play, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "../components/layout";
import { IdText } from "../components/status";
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/ui";
import { api, type ReconciliationRunDetail } from "../lib/api";
import { formatDate, relativeTime } from "../lib/utils";

function isoStart(date: string): string {
  return `${date}T00:00:00.000Z`;
}
function isoEnd(date: string): string {
  return `${date}T23:59:59.999Z`;
}

export function ReconciliationPage() {
  const queryClient = useQueryClient();
  const today = new Date().toISOString().slice(0, 10);
  const weekAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const [from, setFrom] = useState(weekAgo);
  const [to, setTo] = useState(today);
  const [selected, setSelected] = useState<ReconciliationRunDetail | null>(
    null,
  );

  const runsQuery = useQuery({
    queryKey: ["reconciliation-runs"],
    queryFn: () => api.reconciliationRuns({ limit: 25 }),
    refetchInterval: 10000,
  });

  const runMutation = useMutation({
    mutationFn: () =>
      api.createReconciliationRun({
        window_from: isoStart(from),
        window_to: isoEnd(to),
      }),
    onSuccess: async (run) => {
      toast.success("Reconciliation finished", {
        description:
          run.mismatch_count === 0
            ? "No mismatches found."
            : `${run.mismatch_count} mismatch(es) found.`,
      });
      setSelected(run);
      await queryClient.invalidateQueries({
        queryKey: ["reconciliation-runs"],
      });
      await queryClient.invalidateQueries({ queryKey: ["ops-status"] });
    },
    onError: (caught) => {
      toast.error(
        caught instanceof Error
          ? caught.message
          : "Could not run reconciliation.",
      );
    },
  });

  const openRun = async (id: string) => {
    try {
      const run = await api.reconciliationRun(id);
      setSelected(run);
    } catch (caught) {
      toast.error(
        caught instanceof Error ? caught.message : "Could not load run.",
      );
    }
  };

  const runs = runsQuery.data?.data ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Reliability"
        title="Reconciliation"
        description="Compare gateway settlement facts to posted ledger journals. Report-only: it never mutates money movement."
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void runsQuery.refetch()}
            disabled={runsQuery.isFetching}
          >
            <RefreshCw
              className={`size-3.5 ${runsQuery.isFetching ? "animate-spin" : ""}`}
            />
            Refresh
          </Button>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-[15px]">Run reconciliation</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="recon-from">From</Label>
            <Input
              id="recon-from"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="recon-to">To</Label>
            <Input
              id="recon-to"
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          <Button
            onClick={() => void runMutation.mutate()}
            disabled={runMutation.isPending || !from || !to}
          >
            <Play className="size-3.5" />
            {runMutation.isPending ? "Running…" : "Run check"}
          </Button>
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-[1.1fr_0.9fr]">
        <Card>
          <CardHeader className="flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle className="text-[15px]">Runs</CardTitle>
              <p className="mt-1 text-[12px] text-muted-foreground">
                Recent reconciliation runs for this merchant.
              </p>
            </div>
            <Badge variant="secondary" className="font-normal">
              {runs.length} loaded
            </Badge>
          </CardHeader>
          <CardContent>
            {runsQuery.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : runs.length === 0 ? (
              <p className="text-[12px] text-muted-foreground">
                No runs yet. Run a check to compare gateway facts with the
                ledger.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Run</TableHead>
                    <TableHead>Window</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Mismatches</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {runs.map((run) => (
                    <TableRow
                      key={run.id}
                      className="cursor-pointer"
                      onClick={() => void openRun(run.id)}
                    >
                      <TableCell>
                        <IdText id={run.id} />
                        <p className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.08em] text-muted-foreground/70">
                          {relativeTime(run.created_at)}
                        </p>
                      </TableCell>
                      <TableCell className="font-mono text-[10px] text-muted-foreground">
                        {run.window_from.slice(0, 10)} →{" "}
                        {run.window_to.slice(0, 10)}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            run.status === "clean"
                              ? "success"
                              : run.status === "mismatch"
                                ? "danger"
                                : "secondary"
                          }
                        >
                          {run.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right font-mono text-[11px]">
                        {run.mismatch_count}/{run.checked_count}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-[15px]">Run detail</CardTitle>
          </CardHeader>
          <CardContent>
            {!selected ? (
              <p className="text-[12px] text-muted-foreground">
                Select a run to inspect mismatches.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center gap-2">
                  {selected.mismatch_count === 0 ? (
                    <CheckCircle2 className="size-4 text-emerald-600" />
                  ) : (
                    <AlertTriangle className="size-4 text-rose-600" />
                  )}
                  <p className="text-[13px] font-medium">
                    {selected.mismatch_count === 0
                      ? "No mismatches"
                      : `${selected.mismatch_count} mismatch(es)`}
                  </p>
                  <Badge
                    variant={
                      selected.mismatch_count === 0 ? "success" : "danger"
                    }
                  >
                    {selected.status}
                  </Badge>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Window {formatDate(selected.window_from)} →{" "}
                  {formatDate(selected.window_to)} · checked{" "}
                  {selected.checked_count}
                </p>
                {selected.mismatches.length > 0 ? (
                  <div className="space-y-2">
                    {selected.mismatches.map((m) => (
                      <div
                        key={m.id}
                        className="rounded-xl border border-border/70 bg-background/50 p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[12px] font-medium">
                            {m.category}
                          </p>
                          <span className="font-mono text-[9px] text-muted-foreground">
                            {m.source_type ?? "—"}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-muted-foreground">
                          {m.details ?? "No details."}
                        </p>
                        <div className="mt-2 flex flex-wrap gap-2 font-mono text-[9px] text-muted-foreground/80">
                          {m.source_id ? (
                            <span>source {m.source_id}</span>
                          ) : null}
                          {m.expected_minor !== null ? (
                            <span>expected {m.expected_minor}</span>
                          ) : null}
                          {m.actual_minor !== null ? (
                            <span>actual {m.actual_minor}</span>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
