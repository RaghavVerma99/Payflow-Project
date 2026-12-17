import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock3,
  ExternalLink,
  HeartPulse,
  Scale,
  Webhook,
} from "lucide-react";
import { PageHeader } from "../components/layout";
import { Reveal } from "../components/motion";
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Skeleton,
} from "../components/ui";
import { api, type OpsStatus } from "../lib/api";
import { formatNumber, relativeTime } from "../lib/utils";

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
  return "default";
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
  if (!status.worker.enabled) {
    return {
      label: "Disabled",
      tone: "warn",
      detail:
        "The in-process worker is disabled. A standalone worker must be running to drain jobs.",
    };
  }
  if (status.worker.heartbeats.length === 0) {
    return {
      label: "No heartbeat",
      tone: "bad",
      detail: "Worker is enabled but has not reported a heartbeat yet.",
    };
  }
  const newest = status.worker.heartbeats[0];
  if (status.worker.stale) {
    return {
      label: "Stale",
      tone: "bad",
      detail: `Last heartbeat ${formatLag(newest.age_seconds)} ago (${newest.worker_id}).`,
    };
  }
  return {
    label: "Healthy",
    tone: "good",
    detail: `Last heartbeat ${formatLag(newest.age_seconds)} ago (${newest.worker_id}).`,
  };
}

export function OpsPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: ["ops-status"],
    queryFn: () => api.opsStatus(),
    refetchInterval: 5000,
  });

  const worker = data ? workerDetail(data) : null;
  const outboxTone = data
    ? lagTone(data.outbox.oldest_pending_age_seconds)
    : "default";
  const ledgerTone = data ? (data.ledger.balanced ? "good" : "bad") : "default";

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Reliability"
        title="Operations"
        description="Live outbox lag, worker heartbeat, and ledger health. This surface is designed for failure drills and load runs."
        actions={
          <a
            href="/docs"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-2 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <ExternalLink className="size-3.5" />
            API docs
          </a>
        }
      />

      {error ? (
        <Card className="border-rose-500/25 bg-rose-500/[0.04]">
          <CardContent className="py-4 text-[13px] text-rose-700 dark:text-rose-300">
            Could not load operations status: {(error as Error).message}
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
                  data.outbox.dead_count > 0 || data.outbox.failed_count > 0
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
                      variant={data.jobs.by_status.dead ? "danger" : "outline"}
                    >
                      {data.jobs.by_status.dead
                        ? `${data.jobs.by_status.dead} dead`
                        : "No dead jobs"}
                    </Badge>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {Object.entries(data.jobs.by_status).length === 0 ? (
                      <span className="text-[12px] text-muted-foreground">
                        No jobs recorded.
                      </span>
                    ) : (
                      Object.entries(data.jobs.by_status).map(
                        ([status, count]) => (
                          <span
                            key={status}
                            className="rounded-full border border-border bg-muted/40 px-2.5 py-1 font-mono text-[10px] text-muted-foreground"
                          >
                            {status}: {count}
                          </span>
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
              <Skeleton className="h-24 w-full" />
            ) : (
              <>
                <div className="flex items-start gap-3 rounded-xl border border-border/70 bg-background/50 p-4">
                  <Activity className="mt-0.5 size-4 text-muted-foreground" />
                  <div>
                    <p className="text-[13px] font-medium">Worker heartbeat</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                      {worker?.detail}
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3 rounded-xl border border-border/70 bg-background/50 p-4">
                  <Scale className="mt-0.5 size-4 text-muted-foreground" />
                  <div>
                    <p className="text-[13px] font-medium">Trial balance</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                      {data.ledger.balanced
                        ? "Debits equal credits for this merchant."
                        : "Ledger is unbalanced. Stop and follow the runbook."}
                    </p>
                  </div>
                </div>
                <div className="flex items-start gap-3 rounded-xl border border-border/70 bg-background/50 p-4">
                  {data.reconciliation.status === "not_implemented" ? (
                    <Clock3 className="mt-0.5 size-4 text-muted-foreground" />
                  ) : data.reconciliation.unresolved_mismatches ? (
                    <AlertTriangle className="mt-0.5 size-4 text-amber-500" />
                  ) : (
                    <CheckCircle2 className="mt-0.5 size-4 text-emerald-500" />
                  )}
                  <div>
                    <p className="text-[13px] font-medium">Reconciliation</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                      Gateway-to-ledger reconciliation is planned (not
                      implemented yet). Existing timeout reconciliation jobs
                      still resolve unknown outcomes.
                    </p>
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
