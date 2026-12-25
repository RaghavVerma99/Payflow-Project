import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api, type Payment, type Scenario } from "../lib/api";
import { formatCurrency, formatDate } from "../lib/utils";
import { StatusBadge } from "../components/status";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorBox,
  Input,
  Label,
  Select,
  Spinner,
  Table,
  Td,
  Th,
} from "../components/ui";

const STATUSES = [
  "",
  "created",
  "processing",
  "succeeded",
  "failed",
  "canceled",
  "unknown",
  "partially_refunded",
  "refunded",
] as const;

export function PaymentsPage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState("");
  const [amount, setAmount] = useState("2500");
  const [description, setDescription] = useState("");
  const [scenario, setScenario] = useState<Scenario>("auto");

  const payments = useQuery({
    queryKey: ["payments", status],
    queryFn: () => api.payments({ limit: 25, status: (status || null) as any }),
    refetchInterval: 4000,
  });

  const create = useMutation({
    mutationFn: () =>
      api.createPayment(
        {
          amount_minor: Number(amount),
          currency: "INR",
          description: description || undefined,
          simulator_scenario: scenario,
        },
        `idem_${Date.now()}_${Math.random().toString(16).slice(2)}`,
      ),
    onSuccess: () => {
      toast.success("Payment created");
      qc.invalidateQueries({ queryKey: ["payments"] });
      qc.invalidateQueries({ queryKey: ["overview"] });
    },
    onError: (e: any) => toast.error(e.message || "Failed to create payment"),
  });

  const cancel = useMutation({
    mutationFn: (id: string) => api.cancelPayment(id),
    onSuccess: () => {
      toast.success("Payment canceled");
      qc.invalidateQueries({ queryKey: ["payments"] });
      qc.invalidateQueries({ queryKey: ["overview"] });
    },
    onError: (e: any) => toast.error(e.message || "Failed to cancel payment"),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Payments</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Create simulated payments and track their lifecycle.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Create payment</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-5">
          <div className="space-y-1">
            <Label htmlFor="amount">Amount (minor)</Label>
            <Input
              id="amount"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              type="number"
              min={1}
            />
          </div>
          <div className="space-y-1 md:col-span-2">
            <Label htmlFor="description">Description</Label>
            <Input
              id="description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Order #1042"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="scenario">Scenario</Label>
            <Select
              id="scenario"
              value={scenario}
              onChange={(e) => setScenario(e.target.value as Scenario)}
            >
              <option value="auto">auto</option>
              <option value="approve">approve</option>
              <option value="decline">decline</option>
              <option value="timeout">timeout</option>
              <option value="transient">transient</option>
            </Select>
          </div>
          <div className="flex items-end">
            <Button
              onClick={() => create.mutate()}
              disabled={create.isPending || !Number(amount)}
            >
              {create.isPending ? <Spinner /> : "Create payment"}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <CardTitle>Payment history</CardTitle>
          <div className="w-48">
            <Select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              aria-label="Filter by status"
            >
              {STATUSES.map((s) => (
                <option key={s || "all"} value={s}>
                  {s || "All statuses"}
                </option>
              ))}
            </Select>
          </div>
        </CardHeader>
        <CardContent>
          {payments.isLoading ? (
            <Spinner />
          ) : payments.error ? (
            <ErrorBox error={payments.error} />
          ) : payments.data?.data.length ? (
            <Table>
              <thead>
                <tr>
                  <Th>ID</Th>
                  <Th>Status</Th>
                  <Th>Amount</Th>
                  <Th>Customer</Th>
                  <Th>Created</Th>
                  <Th></Th>
                </tr>
              </thead>
              <tbody>
                {payments.data.data.map((payment: Payment) => (
                  <tr key={payment.id} className="border-b border-border/40">
                    <Td className="font-mono text-xs">{payment.id}</Td>
                    <Td>
                      <StatusBadge status={payment.status} />
                    </Td>
                    <Td>{formatCurrency(payment.amount_minor)}</Td>
                    <Td>{payment.customer_id ?? "—"}</Td>
                    <Td>{formatDate(payment.created_at)}</Td>
                    <Td>
                      {payment.status === "created" ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => cancel.mutate(payment.id)}
                        >
                          Cancel
                        </Button>
                      ) : null}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <EmptyState
              title="No payments found"
              description="Create a payment or adjust the filter."
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
