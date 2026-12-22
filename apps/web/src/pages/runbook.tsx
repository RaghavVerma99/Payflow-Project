import {
  AlertTriangle,
  BookOpen,
  Clock3,
  Database,
  ExternalLink,
  HeartPulse,
  Scale,
  ShieldAlert,
  Webhook,
} from "lucide-react";
import { Link } from "react-router-dom";
import { PageHeader } from "../components/layout";
import { Reveal } from "../components/motion";
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "../components/ui";

const thresholds = [
  [
    "Outbox lag (oldest pending/failed)",
    "< 60s",
    "60s - 5 min",
    "> 5 min or any dead event",
  ],
  [
    "Outbox queue depth (pending+failed)",
    "draining",
    "sustained growth",
    "never drains or dead event",
  ],
  ["Dead outbox events", "0", "—", "> 0"],
  [
    "Active/dead jobs",
    "active stable, dead 0",
    "active growing 5 min",
    "dead > 0",
  ],
  ["Worker heartbeat age", "< 10s", "10-30s", "> 30s"],
  ["Trial balance", "balanced", "—", "unbalanced (always page)"],
  [
    "Reconciliation unresolved mismatches",
    "0",
    "—",
    "> 0 (after grace window)",
  ],
];

function Code({ children }: { children: string }) {
  return (
    <pre className="overflow-x-auto rounded-lg border border-border/70 bg-background/70 p-3 text-[11px] leading-relaxed text-foreground/90">
      <code>{children}</code>
    </pre>
  );
}

function Section({
  icon: Icon,
  title,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-[15px]">
          <Icon className="size-4 text-primary" />
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-[13px] leading-relaxed text-muted-foreground">
        {children}
      </CardContent>
    </Card>
  );
}

export function RunbookPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Reliability"
        title="Runbook"
        description="Operator actions for outbox lag, worker failure, DB restart, reconciliation mismatches, and load-test regressions. Mirrors RUNBOOK.md."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/ops"
              className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-2 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <Clock3 className="size-3.5" />
              Operations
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
            <a
              href="/health"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-2 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <HeartPulse className="size-3.5" />
              Health
            </a>
          </div>
        }
      />

      <Reveal>
        <Card>
          <CardHeader>
            <CardTitle className="text-[15px]">Thresholds</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-[12px]">
              <thead>
                <tr className="border-b border-border/70 text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">Signal</th>
                  <th className="py-2 pr-3 font-medium">Healthy</th>
                  <th className="py-2 pr-3 font-medium">Warn</th>
                  <th className="py-2 font-medium">Page</th>
                </tr>
              </thead>
              <tbody>
                {thresholds.map((row) => (
                  <tr
                    key={row[0]}
                    className="border-b border-border/40 align-top"
                  >
                    <td className="py-2 pr-3 font-medium text-foreground/90">
                      {row[0]}
                    </td>
                    <td className="py-2 pr-3">{row[1]}</td>
                    <td className="py-2 pr-3">{row[2]}</td>
                    <td className="py-2 text-rose-700 dark:text-rose-300">
                      {row[3]}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      </Reveal>

      <div className="grid gap-4 xl:grid-cols-2">
        <Section icon={BookOpen} title="1. First five minutes">
          <p>
            Confirm impact before changing data. Read ops status and preserve
            evidence.
          </p>
          <Code>{`curl -sS http://localhost:4000/health
curl -sS -H "Authorization: Bearer $PAYFLOW_API_KEY" http://localhost:4000/v1/ops/status
curl -sS -H "Authorization: Bearer $PAYFLOW_API_KEY" http://localhost:4000/v1/jobs?status=dead`}</Code>
          <p>
            Capture: UTC time, endpoint/merchant, outbox lag/counts, worker
            heartbeat, trial balance, latest reconciliation, recent
            deploy/change.
          </p>
          <p>
            <Badge variant="danger">Rule</Badge> Do not manually edit ledger
            rows to “fix” an alert. Ledger entries are append-only evidence.
          </p>
        </Section>

        <Section icon={Webhook} title="2. Stalled outbox / webhook backlog">
          <p>
            <strong>Signals:</strong> outbox lag rising, pending/failed growing,
            dead events &gt; 0.
          </p>
          <p>
            <strong>Action:</strong> check worker heartbeat and logs, verify
            endpoint health, fix endpoint, then retry only after root cause is
            understood.
          </p>
          <Code>{`SELECT status, COUNT(*), MIN(created_at) AS oldest_created_at
FROM webhook_events WHERE status IN ('pending','failed','dead')
GROUP BY status;`}</Code>
          <p>
            After recovery: lag returns near zero, no dead events without
            operator decision, reconciliation remains clean.
          </p>
        </Section>

        <Section icon={AlertTriangle} title="3. Duplicate webhooks">
          <p>
            PayFlow delivery is at-least-once. Duplicates are usually expected
            after retries/timeouts. Verify by{" "}
            <code className="font-mono text-[11px]">X-Payflow-Event-Id</code>{" "}
            (stable per event) and{" "}
            <code className="font-mono text-[11px]">X-Payflow-Delivery</code>{" "}
            (per attempt).
          </p>
          <p>
            Receiver must dedupe by event ID. Duplicate deliveries must not
            create duplicate ledger side effects.
          </p>
        </Section>

        <Section icon={Clock3} title="4. Worker dies mid-outbox / mid-flight">
          <p>
            <strong>Signals:</strong> heartbeat stale &gt; 30s, pending grows,
            jobs stay active.
          </p>
          <Code>{`npm run worker
# after restart, confirm /v1/ops/status heartbeat recovers and lag drains`}</Code>
          <p>
            Safe to restart (jobs are durable/idempotent). Do not delete
            jobs/events to clear backlog. If active jobs remain stuck, inspect{" "}
            <code className="font-mono text-[11px]">/v1/jobs</code> and
            release/retry only with the runbook procedure.
          </p>
        </Section>

        <Section icon={Database} title="5. DB restart / crash recovery">
          <p>
            Restart API/worker and verify{" "}
            <code className="font-mono text-[11px]">/health</code> and{" "}
            <code className="font-mono text-[11px]">/v1/ops/status</code>. A
            committed write must not be lost; an uncommitted write may fail and
            should be retried with idempotency.
          </p>
          <p>
            For evidence, run the failure harness:{" "}
            <code className="font-mono text-[11px]">npm run test:failure</code>{" "}
            (isolated temp DB, JSON report in{" "}
            <code className="font-mono text-[11px]">reports/</code>).
          </p>
        </Section>

        <Section icon={Scale} title="6. Reconciliation mismatches">
          <p>
            <strong>Gateway-vs-ledger reconciliation is report-only.</strong> It
            never mutates ledger entries.
          </p>
          <Code>{`npm run reconcile -- --from <iso> --to <iso> [--merchant <id>]
curl -sS -H "Authorization: Bearer $PAYFLOW_API_KEY" http://localhost:4000/v1/reconciliation/runs`}</Code>
          <p>
            Categories:{" "}
            <code className="font-mono text-[11px]">missing_journal</code>,{" "}
            <code className="font-mono text-[11px]">orphan_journal</code>,{" "}
            <code className="font-mono text-[11px]">amount_mismatch</code>,{" "}
            <code className="font-mono text-[11px]">currency_mismatch</code>,{" "}
            <code className="font-mono text-[11px]">
              duplicate_gateway_event
            </code>
            , <code className="font-mono text-[11px]">unmatched_pending</code>{" "}
            (grace window).
          </p>
          <p>
            Investigate source records before any manual compensating action. If
            a real financial correction is required, post a new compensating
            journal entry — never edit/delete existing entries.
          </p>
        </Section>

        <Section icon={AlertTriangle} title="7. Ledger imbalance">
          <p>
            <Badge variant="danger">Page immediately</Badge> Stop refund/payout
            operations. Preserve DB/log evidence.
          </p>
          <Code>{`SELECT a.merchant_id,
  SUM(CASE WHEN le.direction='debit' THEN le.amount_minor ELSE 0 END) AS debits,
  SUM(CASE WHEN le.direction='credit' THEN le.amount_minor ELSE 0 END) AS credits
FROM ledger_entries le JOIN accounts a ON a.id = le.account_id
GROUP BY a.merchant_id HAVING debits <> credits;`}</Code>
          <p>
            Do not patch ledger rows manually. Identify the posting bug, add a
            regression test, then post a reviewed compensating entry if needed.
          </p>
        </Section>

        <Section icon={BookOpen} title="8. Load-test regression (k6)">
          <p>
            Run only against an isolated local/test DB. The runner refuses
            non-local targets and uses a temp DB.
          </p>
          <Code>{`npm run load:test
# optional: RATE=200 DURATION=60s npm run load:test`}</Code>
          <p>
            Expected evidence: achieved req/s, p50/p95/p99, error rate, drain
            status, ledger checks, and post-run reconciliation snapshot (JSON in{" "}
            <code className="font-mono text-[11px]">reports/</code>). The
            committed baseline is in{" "}
            <code className="font-mono text-[11px]">
              docs/LOAD_TEST_BASELINE.md
            </code>
            ; for a quick sanity check use{" "}
            <code className="font-mono text-[11px]">npm run load:smoke</code>.
            If outbox lag grows without bound, treat as a drain bottleneck.
          </p>
        </Section>

        <Section icon={ShieldAlert} title="9. Security and escalation">
          <p>
            <strong>Secrets:</strong> treat API keys,{" "}
            <code className="font-mono text-[11px]">
              PAYFLOW_API_KEY_PEPPER
            </code>
            , reset tokens, and{" "}
            <code className="font-mono text-[11px]">PAYFLOW_METRICS_TOKEN</code>{" "}
            as sensitive; never paste them into tickets or screenshots.
          </p>
          <p>
            <strong>Single writer:</strong> keep exactly one API instance with
            the mounted SQLite disk; do not run horizontal replicas.
          </p>
          <p>
            <strong>Escalate</strong> for an unbalanced ledger, unexplained
            reconciliation mismatches, suspected data loss/corruption, or
            repeated dead webhook events after endpoint repair.
          </p>
          <p>
            <strong>Post-incident:</strong> attach the DB snapshot reference,
            timeline, metrics/dashboard excerpt, SQL/curl output, and
            failure-harness or k6 evidence summary.
          </p>
        </Section>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-[15px]">Quick reference</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 text-[12px] text-muted-foreground md:grid-cols-2">
          <div className="rounded-xl border border-border/70 bg-background/50 p-4">
            <p className="font-medium text-foreground/90">Endpoints</p>
            <ul className="mt-2 space-y-1 font-mono text-[11px]">
              <li>GET /health</li>
              <li>GET /v1/ops/status</li>
              <li>GET /metrics (Bearer PAYFLOW_METRICS_TOKEN)</li>
              <li>GET /v1/jobs?status=dead</li>
              <li>POST /v1/reconciliation/runs</li>
              <li>GET /v1/reconciliation/runs</li>
            </ul>
          </div>
          <div className="rounded-xl border border-border/70 bg-background/50 p-4">
            <p className="font-medium text-foreground/90">Commands</p>
            <ul className="mt-2 space-y-1 font-mono text-[11px]">
              <li>npm run dev</li>
              <li>npm run worker</li>
              <li>npm run reconcile -- --from &lt;iso&gt; --to &lt;iso&gt;</li>
              <li>npm run test:failure</li>
              <li>npm run load:smoke</li>
              <li>npm run load:test</li>
            </ul>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
