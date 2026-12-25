import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { formatCurrency, formatDate } from "../lib/utils";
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

export function LedgerPage() {
  const accounts = useQuery({ queryKey: ["accounts"], queryFn: api.accounts });
  const journals = useQuery({
    queryKey: ["journals"],
    queryFn: () => api.journals({ limit: 20 }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Ledger</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Accounts, balances, and posted journal entries.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Accounts</CardTitle>
        </CardHeader>
        <CardContent>
          {accounts.isLoading ? (
            <Spinner />
          ) : accounts.error ? (
            <ErrorBox error={accounts.error} />
          ) : (
            <div className="space-y-4">
              <div className="text-sm text-muted-foreground">
                Trial balance:{" "}
                {accounts.data?.trial_balance.balanced
                  ? "Balanced"
                  : "Not balanced"}{" "}
                (debits{" "}
                {formatCurrency(accounts.data?.trial_balance.debits_minor ?? 0)}{" "}
                / credits{" "}
                {formatCurrency(
                  accounts.data?.trial_balance.credits_minor ?? 0,
                )}
                )
              </div>
              <Table>
                <thead>
                  <tr>
                    <Th>Code</Th>
                    <Th>Name</Th>
                    <Th>Kind</Th>
                    <Th>Debits</Th>
                    <Th>Credits</Th>
                    <Th>Balance</Th>
                  </tr>
                </thead>
                <tbody>
                  {(accounts.data?.data ?? []).map((a) => (
                    <tr key={a.id} className="border-b border-border/40">
                      <Td className="font-mono text-xs">{a.code}</Td>
                      <Td>{a.name}</Td>
                      <Td>{a.kind}</Td>
                      <Td>{formatCurrency(a.debits_minor)}</Td>
                      <Td>{formatCurrency(a.credits_minor)}</Td>
                      <Td>{formatCurrency(a.balance_minor)}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent journals</CardTitle>
        </CardHeader>
        <CardContent>
          {journals.isLoading ? (
            <Spinner />
          ) : journals.error ? (
            <ErrorBox error={journals.error} />
          ) : journals.data?.data.length ? (
            <div className="space-y-4">
              {journals.data.data.map((j) => (
                <div
                  key={j.id}
                  className="rounded-lg border border-border/60 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-mono text-xs text-muted-foreground">
                      {j.id} · {j.source_type}:{j.source_id}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {formatDate(j.created_at)}
                    </div>
                  </div>
                  <div className="mt-3">
                    <Table>
                      <thead>
                        <tr>
                          <Th>Account</Th>
                          <Th>Direction</Th>
                          <Th>Amount</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {j.entries.map((e, idx) => (
                          <tr
                            key={`${j.id}-${idx}`}
                            className="border-b border-border/40"
                          >
                            <Td>
                              {e.account_name}{" "}
                              <span className="text-muted-foreground">
                                ({e.account_code})
                              </span>
                            </Td>
                            <Td>{e.direction}</Td>
                            <Td>{formatCurrency(e.amount_minor)}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              title="No journals yet"
              description="Journals appear when payments succeed or refunds settle."
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
