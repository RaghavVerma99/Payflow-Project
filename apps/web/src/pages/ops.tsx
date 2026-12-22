import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock3,
  ExternalLink,
  HeartPulse,
  RefreshCw,
  RotateCcw,
  Scale,
  Webhook,
} from "lucide-react";
import { Link } from "react-router-dom";
import { PageHeader } from "../components/layout";
import { Reveal } from "../components/motion";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/ui";
import { api, type OpsStatus } from "../lib/api";
import { formatNumber, relativeTime } from "../lib/utils";
import { IdText } from "../components/status";
import { toast } from "sonner";

function MetricCard({
  title,
  value,
  detail,
  tone = "default",
}: {
  title: string;
  value: string;
  detail: string;
  tone?: "default" | "good" | "warn" | "bad";
}) {
  const toneClass =
    tone === "good"
      ? "text-emerald-700 dark:text-emerald-300"
      : tone === "bad"
        ? "text-rose-700 dark:text-rose-300"
        : tone === "warn"
          ? "text-amber-700 dark:text-amber-300"
          : "text-foreground";

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-[12px] font-medium text-muted-foreground">
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p
          className={`text-[28px] font-semibold tracking-[-0.04em] ${toneClass}`}
        >
          {value}
        </p>
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          {detail}
        </p>
      </CardContent>
    </Card>
  );
}

function lagTone(seconds: number | null): "good" | "warn" | "bad" | "default" {
  if (seconds === null) return "good";
  if (seconds > 300) return "bad";
  if (seconds > 60) return "warn";
  return "good";
}

function formatLag(seconds: number | null): string {
  if (seconds === null) return "0s";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = seconds % 60;
  if (minutes < 60) return `${minutes}m ${rem}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function workerDetail(status: OpsStatus): {
  label: string;
  tone: "good" | "warn" | "bad";
  detail: string;
} {
  const heartbeats = status.worker.heartbeats;
  const newest = heartbeats[0];

  if (newest && !status.worker.stale) {
    return {
      label: "Healthy",
      tone: "good",
      detail: `Last heartbeat ${formatLag(newest.age_seconds)} ago (${newest.worker_id}).`,
    };
  }
  if (newest && status.worker.stale) {
    return {
      label: "Stale",
      tone: "bad",
      detail: `Last heartbeat ${formatLag(newest.age_seconds)} ago (${newest.worker_id}). Jobs/outbox may not drain.`,
    };
  }
  if (status.worker.enabled_in_process ?? status.worker.enabled) {
    return {
      label: "No heartbeat",
      tone: "bad",
      detail:
        "This process expects a worker, but no heartbeat has been reported yet.",
    };
  }
  return {
    label: "No worker seen",
    tone: "warn",
    detail:
      "No worker heartbeat reported. In split deployments, start the standalone worker; in-process worker is disabled on this API process.",
  };
}

function reconciliationTone(
  status: OpsStatus,
): "good" | "warn" | "bad" | "default" {
  if (status.reconciliation.status === "not_run") return "warn";
  if (status.reconciliation.status === "failed") return "bad";
  if ((status.reconciliation.unresolved_mismatches ?? 0) > 0) return "bad";
  return "good";
}

export function OpsPage() {
  const queryClient = useQueryClient();
  const { data, isLoading, error, dataUpdatedAt, isFetching, refetch } =
    useQuery({
      queryKey: ["ops-status"],
      queryFn: () => api.opsStatus(),
      refetchInterval: 5000,
    });

  const [jobStatus, setJobStatus] = useState<string>("all");
  const jobsQuery = useQuery({
    queryKey: ["jobs", jobStatus],
    queryFn: () =>
      api.jobs({
        limit: 25,
        status: jobStatus === "all" ? undefined : (jobStatus as any),
      }),
    refetchInterval: 5000,
  });

  const retryMutation = useMutation({
    mutationFn: (id: string) => api.retryJob(id),
    onSuccess: async (job) => {
      toast.success("Job requeued", { description: job.kind });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["jobs"] }),
        queryClient.invalidateQueries({ queryKey: ["ops-status"] }),
      ]);
    },
    onError: (caught) => {
      toast.error(
        caught instanceof Error ? caught.message : "Could not retry the job.",
      );
    },
  });

  const worker = data ? workerDetail(data) : null;
  const outboxTone = data
    ? lagTone(data.outbox.oldest_pending_age_seconds)
    : "default";
  const ledgerTone = data ? (data.ledger.balanced ? "good" : "bad") : "default";
  const deadJobs = data?.jobs.by_status.dead ?? 0;
  const activeJobs = Object.entries(data?.jobs.by_status ?? {}).reduce(
    (sum, [status, count]) => (status === "dead" ? sum : sum + count),
    0,
  );
  const hasDeadOutbox = (data?.outbox.dead_count ?? 0) > 0;
  const hasDeadJobs = deadJobs > 0;
  const reconMismatch = (data?.reconciliation.unresolved_mismatches ?? 0) > 0;
  const reconBad = data ? reconciliationTone(data) === "bad" : false;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Reliability"
        title="Operations"
        description="Live outbox lag, worker heartbeat, ledger balance, and reconciliation. Designed for failure drills and load runs."
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refetch()}
              disabled={isFetching}
            >
              <RefreshCw
                className={`size-3.5 ${isFetching ? "animate-spin" : ""}`}
              />
              Refresh
            </Button>
            <Link
              to="/runbook"
              className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-2 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <BookOpen className="size-3.5" />
              Runbook
            </Link>
            <a
              href="/docs"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-2 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <ExternalLink className="size-3.5" />
              API docs
            </a>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <Badge variant="secondary" className="font-normal">
          Polling every 5s
        </Badge>
        <span>
          {dataUpdatedAt
            ? `Last updated ${relativeTime(new Date(dataUpdatedAt).toISOString())}`
            : "Not loaded yet"}
        </span>
        {isFetching ? <span className="text-primary">Updating…</span> : null}
      </div>

      {error ? (
        <Card className="border-rose-500/25 bg-rose-500/[0.04]">
          <CardContent className="py-4 text-[13px] text-rose-700 dark:text-rose-300">
            Could not load operations status: {(error as Error).message}
          </CardContent>
        </Card>
      ) : null}

      {data && worker?.tone === "bad" ? (
        <Card className="border-rose-500/25 bg-rose-500/[0.04]">
          <CardContent className="flex items-start gap-3 py-4 text-[13px] text-rose-700 dark:text-rose-300">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              <p className="font-medium">Worker unhealthy</p>
              <p className="mt-1 text-rose-700/90 dark:text-rose-300/90">
                {worker.detail} See Runbook: “Worker dies mid-outbox /
                mid-flight”.
              </p>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {data && (hasDeadOutbox || hasDeadJobs) ? (
        <Card className="border-amber-500/25 bg-amber-500/[0.04]">
          <CardContent className="flex items-start gap-3 py-4 text-[13px] text-amber-800 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              <p className="font-medium">Dead-letter items need review</p>
              <p className="mt-1 text-amber-800/90 dark:text-amber-200/90">
                {hasDeadOutbox
                  ? `Dead outbox events: ${data.outbox.dead_count}. `
                  : ""}
                {hasDeadJobs ? `Dead jobs: ${deadJobs}. ` : ""}
                Inspect{" "}
                <code className="font-mono text-[11px]">
                  /v1/webhook_events
                </code>{" "}
                and <code className="font-mono text-[11px]">/v1/jobs</code>;
                follow the runbook before retrying.
              </p>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {data && (reconBad || reconMismatch) ? (
        <Card className="border-rose-500/25 bg-rose-500/[0.04]">
          <CardContent className="flex items-start gap-3 py-4 text-[13px] text-rose-700 dark:text-rose-300">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              <p className="font-medium">Reconciliation needs attention</p>
              <p className="mt-1 text-rose-700/90 dark:text-rose-300/90">
                Status: {data.reconciliation.status}. Unresolved mismatches:{" "}
                {data.reconciliation.unresolved_mismatches ?? "unknown"}. Use{" "}
                <code className="font-mono text-[11px]">
                  /v1/reconciliation/runs
                </code>{" "}
                or the reconcile CLI; do not mutate ledger entries.
              </p>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {isLoading || !data ? (
          Array.from({ length: 4 }).map((_, i) => (
            <Card key={i}>
              <CardContent className="py-6">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="mt-4 h-8 w-20" />
                <Skeleton className="mt-3 h-3 w-full" />
              </CardContent>
            </Card>
          ))
        ) : (
          <>
            <Reveal>
              <MetricCard
                title="Outbox lag"
                value={formatLag(data.outbox.oldest_pending_age_seconds)}
                detail={
                  data.outbox.oldest_pending_at
                    ? `Oldest pending/failed event ${relativeTime(data.outbox.oldest_pending_at)}.`
                    : "No pending or failed webhook events."
                }
                tone={outboxTone}
              />
            </Reveal>
            <Reveal delay={0.04}>
              <MetricCard
                title="Outbox backlog"
                value={formatNumber(
                  data.outbox.pending_count +
                    data.outbox.failed_count +
                    data.outbox.dead_count,
                )}
                detail={`Pending ${data.outbox.pending_count} · Failed ${data.outbox.failed_count} · Dead ${data.outbox.dead_count}`}
                tone={
                  data.outbox.dead_count > 0
                    ? "bad"
                    : data.outbox.failed_count > 0
                      ? "warn"
                      : "good"
                }
              />
            </Reveal>
            <Reveal delay={0.08}>
              <MetricCard
                title="Worker"
                value={worker?.label ?? "Unknown"}
                detail={worker?.detail ?? ""}
                tone={worker?.tone ?? "default"}
              />
            </Reveal>
            <Reveal delay={0.12}>
              <MetricCard
                title="Ledger"
                value={data.ledger.balanced ? "Balanced" : "Unbalanced"}
                detail={`Debits ${formatNumber(data.ledger.debits_minor)} · Credits ${formatNumber(data.ledger.credits_minor)} minor units`}
                tone={ledgerTone}
              />
            </Reveal>
          </>
        )}
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.2fr_0.8fr]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[15px]">
              <Webhook className="size-4 text-primary" />
              Outbox & jobs
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {isLoading || !data ? (
              <Skeleton className="h-24 w-full" />
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                    <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
                      Pending
                    </p>
                    <p className="mt-2 text-[22px] font-semibold">
                      {data.outbox.pending_count}
                    </p>
                  </div>
                  <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                    <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
                      Failed
                    </p>
                    <p className="mt-2 text-[22px] font-semibold">
                      {data.outbox.failed_count}
                    </p>
                  </div>
                  <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                    <p className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">
                      Dead
                    </p>
                    <p className="mt-2 text-[22px] font-semibold">
                      {data.outbox.dead_count}
                    </p>
                  </div>
                </div>
                <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-[13px] font-medium">Job queue</p>
                    <Badge
                      variant={
                        hasDeadJobs
                          ? "danger"
                          : activeJobs > 0
                            ? "warning"
                            : "success"
                      }
                    >
                      {activeJobs} active
                    </Badge>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {Object.keys(data.jobs.by_status).length === 0 ? (
                      <span className="text-[12px] text-muted-foreground">
                        No jobs yet.
                      </span>
                    ) : (
                      Object.entries(data.jobs.by_status).map(
                        ([status, count]) => (
                          <Badge
                            key={status}
                            variant={
                              status === "dead"
                                ? "danger"
                                : status === "succeeded"
                                  ? "success"
                                  : "secondary"
                            }
                          >
                            {status} {count}
                          </Badge>
                        ),
                      )
                    )}
                  </div>
                  <p className="mt-3 text-[11px] text-muted-foreground">
                    {data.jobs.oldest_active_at
                      ? `Oldest active job ${relativeTime(data.jobs.oldest_active_at)}.`
                      : "No active jobs."}
                  </p>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-[15px]">
              <HeartPulse className="size-4 text-primary" />
              Signals
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {isLoading || !data ? (
              <Skeleton className="h-28 w-full" />
            ) : (
              <>
                <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                  <div className="flex items-center gap-2">
                    <Clock3 className="size-4 text-muted-foreground" />
                    <p className="text-[13px] font-medium">Worker heartbeat</p>
                  </div>
                  <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
                    {worker?.detail}
                  </p>
                </div>
                <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                  <div className="flex items-center gap-2">
                    <Scale className="size-4 text-muted-foreground" />
                    <p className="text-[13px] font-medium">Ledger integrity</p>
                  </div>
                  <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
                    {data.ledger.balanced
                      ? "Trial balance is even for this merchant. Debits equal credits."
                      : "Trial balance is uneven. Stop payout/refund operations and follow the runbook."}
                  </p>
                </div>
                <div className="rounded-xl border border-border/70 bg-background/50 p-4">
                  <div className="flex items-center gap-2">
                    {reconciliationTone(data) === "good" ? (
                      <CheckCircle2 className="size-4 text-emerald-600" />
                    ) : (
                      <AlertTriangle className="size-4 text-amber-600" />
                    )}
                    <p className="text-[13px] font-medium">Reconciliation</p>
                  </div>
                  <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
                    {data.reconciliation.status === "not_run"
                      ? "No reconciliation run recorded yet. Run `npm run reconcile -- --from <iso> --to <iso>` or POST /v1/reconciliation/runs."
                      : `Status: ${data.reconciliation.status}. Unresolved mismatches: ${data.reconciliation.unresolved_mismatches ?? "unknown"}.`}
                  </p>
                  {data.reconciliation.last_run_at ? (
                    <p className="mt-2 text-[11px] text-muted-foreground">
                      Last run {relativeTime(data.reconciliation.last_run_at)}.
                    </p>
                  ) : null}
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex-row items-start justify-between space-y-0">
          <div>
            <CardTitle className="text-[15px]">Recent jobs</CardTitle>
            <p className="mt-1 text-[12px] text-muted-foreground">
              Inspect the merchant queue. Dead-letter jobs can be retried after
              the underlying issue is fixed.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Select
              value={jobStatus}
              onChange={(e) => setJobStatus(e.target.value)}
              aria-label="Filter jobs by status"
              className="h-8 w-[150px] text-xs"
            >
              <option value="all">All statuses</option>
              <option value="pending">Pending</option>
              <option value="retrying">Retrying</option>
              <option value="running">Running</option>
              <option value="dead">Dead</option>
              <option value="succeeded">Succeeded</option>
              <option value="canceled">Canceled</option>
            </Select>
            <Badge variant="secondary" className="font-normal">
              {jobsQuery.data?.data.length ?? 0} loaded
            </Badge>
          </div>
        </CardHeader>
        <CardContent>
          {jobsQuery.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : jobsQuery.data?.data.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Job</TableHead>
                  <TableHead>Aggregate</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Attempts</TableHead>
                  <TableHead>Error</TableHead>
                  <TableHead className="w-8" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {jobsQuery.data.data.map((job) => (
                  <TableRow key={job.id}>
                    <TableCell>
                      <p className="text-[12px] font-medium">{job.kind}</p>
                      <IdText id={job.id} />
                    </TableCell>
                    <TableCell>
                      {job.aggregate_id ? (
                        <IdText id={job.aggregate_id} />
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          job.status === "dead"
                            ? "danger"
                            : job.status === "succeeded"
                              ? "success"
                              : job.status === "running"
                                ? "warning"
                                : "secondary"
                        }
                      >
                        {job.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right font-mono text-[11px]">
                      {job.attempts}/{job.max_attempts}
                    </TableCell>
                    <TableCell className="max-w-[260px] truncate font-mono text-[10px] text-muted-foreground">
                      {job.last_error ?? "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {job.status === "dead" ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={retryMutation.isPending}
                          onClick={() => void retryMutation.mutate(job.id)}
                          title="Retry this dead-letter job"
                        >
                          <RotateCcw className="size-3.5" />
                          <span className="hidden lg:inline">Retry</span>
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-[12px] text-muted-foreground">
              No jobs recorded for this merchant yet.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
