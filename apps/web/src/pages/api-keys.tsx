import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Plus, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { PageHeader } from "../components/layout";
import { IdText } from "../components/status";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Input,
  Label,
  Skeleton,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/ui";
import { api, type ApiKey } from "../lib/api";
import { cn, relativeTime } from "../lib/utils";

export function ApiKeysPage() {
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);

  const keysQuery = useQuery({
    queryKey: ["api_keys"],
    queryFn: () => api.apiKeys(),
  });

  const keys = useMemo(() => keysQuery.data?.data ?? [], [keysQuery.data]);

  const createMutation = useMutation({
    mutationFn: (input: { name?: string | null }) =>
      api.createApiKey(input.name ?? null),
    onSuccess: (created) => {
      setRevealedSecret(created.secret);
      setCreateOpen(false);
      setName("");
      void queryClient.invalidateQueries({ queryKey: ["api_keys"] });
    },
    onError: (caught) => {
      const message =
        caught instanceof Error ? caught.message : "Could not create the key.";
      toast.error("Key creation failed", { description: message });
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => api.revokeApiKey(id),
    onSuccess: () => {
      toast.success("API key revoked");
      void queryClient.invalidateQueries({ queryKey: ["api_keys"] });
    },
    onError: (caught) => {
      toast.error("Revoke failed", {
        description:
          caught instanceof Error ? caught.message : "Unknown error.",
      });
    },
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await createMutation.mutateAsync({ name });
    } catch {
      return;
    }
  };

  const activeCount = keys.filter((key) => key.status === "active").length;

  return (
    <div>
      <PageHeader
        eyebrow="Chapter 10 · The keys"
        title="API keys"
        description="Merchant-scoped credentials for the simulator. The secret is shown once, at creation; only its hash is stored."
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void keysQuery.refetch()}
            >
              <RefreshCw
                className={cn(
                  "size-3.5",
                  keysQuery.isFetching && "animate-spin",
                )}
              />
              Refresh
            </Button>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="size-4" />
              New key
            </Button>
          </>
        }
      />

      {revealedSecret ? (
        <Card className="mb-4 border-amber-500/30 bg-amber-500/5">
          <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-amber-700 dark:text-amber-300">
                <ShieldCheck className="size-3.5" />
                Store this secret now
              </p>
              <p className="mt-2 font-mono text-[12px] break-all text-amber-800 dark:text-amber-200">
                {revealedSecret}
              </p>
              <p className="mt-1.5 text-[10px] text-muted-foreground">
                It is shown once and never again. The API rejects anything that
                is not this secret.
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setRevealedSecret(null)}
            >
              Done
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <Card className="overflow-hidden">
        {keysQuery.isLoading ? (
          <div className="space-y-3 p-5">
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton key={index} className="h-12 w-full" />
            ))}
          </div>
        ) : keysQuery.isError ? (
          <div className="m-4 rounded-xl border border-rose-500/25 bg-rose-500/10 p-4 text-xs text-rose-700 dark:text-rose-300">
            <p className="font-medium">The keys could not be loaded.</p>
            <p className="mt-1 opacity-80">
              {keysQuery.error instanceof Error
                ? keysQuery.error.message
                : "Unknown error."}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => void keysQuery.refetch()}
            >
              <RefreshCw className="size-3.5" />
              Retry
            </Button>
          </div>
        ) : keys.length === 0 ? (
          <EmptyState
            className="m-4 border-0"
            icon={<KeyRound className="size-4" />}
            title="No API keys yet"
            description="Create a merchant-scoped key to explore the API or wire a receiver."
            action={
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <Plus className="size-4" />
                New key
              </Button>
            }
          />
        ) : (
          <Table>
            <TableHeader className="bg-muted/20">
              <TableRow className="hover:bg-transparent">
                <TableHead>Key</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden sm:table-cell">Created</TableHead>
                <TableHead className="hidden md:table-cell">
                  Last used
                </TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {keys.map((key, index) => (
                <TableRow key={key.id}>
                  <TableCell>
                    <div className="flex items-start gap-3">
                      <span className="row-index mt-0.5 w-5 shrink-0 font-mono text-[9px] text-muted-foreground/30">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <div className="min-w-0">
                        <p className="max-w-[220px] truncate text-[12px] font-medium">
                          {key.name ?? "Untitled key"}
                        </p>
                        <IdText id={key.id} />
                        <p className="mt-1 font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/60">
                          {key.prefix}
                        </p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={key.status === "active" ? "success" : "outline"}
                    >
                      {key.status === "active" ? "Active" : "Revoked"}
                    </Badge>
                  </TableCell>
                  <TableCell className="hidden font-mono text-[10px] text-muted-foreground sm:table-cell">
                    {relativeTime(key.created_at)}
                  </TableCell>
                  <TableCell className="hidden font-mono text-[10px] text-muted-foreground md:table-cell">
                    {key.last_used_at ? relativeTime(key.last_used_at) : "—"}
                  </TableCell>
                  <TableCell className="text-right">
                    {key.status === "active" ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="opacity-70 transition-opacity hover:opacity-100"
                        disabled={revokeMutation.isPending}
                        onClick={() => void revokeMutation.mutate(key.id)}
                        title="Revoke this key"
                      >
                        <Trash2 className="size-3.5" />
                        <span className="hidden lg:inline">Revoke</span>
                      </Button>
                    ) : (
                      <span className="font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground/40">
                        —
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border/60 bg-background/20 px-4 py-3 text-[10px] text-muted-foreground">
        <p className="inline-flex items-center gap-2">
          <KeyRound className="size-3 text-primary" />
          Revoking a key stops new calls immediately; existing secrets stop
          working on their next use.
        </p>
        <p className="font-mono text-[8px] uppercase tracking-[0.12em] text-muted-foreground/60">
          {activeCount} of {keys.length} active
        </p>
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New API key</DialogTitle>
            <DialogDescription>
              The secret is returned once and never again. Store it somewhere
              safe — it is the only credential that proves merchant access.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={submit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="api-key-name">Name (optional)</Label>
              <Input
                id="api-key-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="CI pipeline"
              />
            </div>

            {createMutation.isError ? (
              <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {createMutation.error instanceof Error
                  ? createMutation.error.message
                  : "Could not create the key."}
              </div>
            ) : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
                disabled={createMutation.isPending}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? (
                  <Spinner />
                ) : (
                  <Plus className="size-4" />
                )}
                Create key
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
