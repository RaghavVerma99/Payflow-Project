import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api, type ApiKey } from "../lib/api";
import { formatDate } from "../lib/utils";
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
  Spinner,
  Table,
  Td,
  Th,
} from "../components/ui";

export function ApiKeysPage() {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);

  const keys = useQuery({ queryKey: ["api-keys"], queryFn: api.apiKeys });

  const create = useMutation({
    mutationFn: () => api.createApiKey(name.trim() || null),
    onSuccess: (res) => {
      setCreatedSecret(res.secret);
      setName("");
      toast.success("API key created");
      qc.invalidateQueries({ queryKey: ["api-keys"] });
    },
    onError: (e: any) => toast.error(e.message || "Failed to create API key"),
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeApiKey(id),
    onSuccess: () => {
      toast.success("API key revoked");
      qc.invalidateQueries({ queryKey: ["api-keys"] });
    },
    onError: (e: any) => toast.error(e.message || "Failed to revoke API key"),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">API keys</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Create and revoke merchant API keys for the simulator.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Create API key</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 md:grid-cols-[1fr_auto] md:items-end">
            <div className="space-y-1">
              <Label htmlFor="key-name">Name (optional)</Label>
              <Input
                id="key-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Local test key"
              />
            </div>
            <Button onClick={() => create.mutate()} disabled={create.isPending}>
              Create key
            </Button>
          </div>
          {createdSecret ? (
            <div className="rounded-lg border border-border/70 bg-muted/30 p-3">
              <p className="text-xs text-muted-foreground">
                New key (copy now — it is shown only once)
              </p>
              <p className="mt-2 break-all font-mono text-sm">
                {createdSecret}
              </p>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Existing keys</CardTitle>
        </CardHeader>
        <CardContent>
          {keys.isLoading ? (
            <Spinner />
          ) : keys.error ? (
            <ErrorBox error={keys.error} />
          ) : keys.data?.data.length ? (
            <Table>
              <thead>
                <tr>
                  <Th>Name</Th>
                  <Th>Prefix</Th>
                  <Th>Status</Th>
                  <Th>Created</Th>
                  <Th></Th>
                </tr>
              </thead>
              <tbody>
                {keys.data.data.map((key: ApiKey) => (
                  <tr key={key.id} className="border-b border-border/40">
                    <Td>{key.name ?? "—"}</Td>
                    <Td className="font-mono text-xs">{key.prefix}</Td>
                    <Td>{key.status}</Td>
                    <Td>{formatDate(key.created_at)}</Td>
                    <Td>
                      {key.status === "active" ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => revoke.mutate(key.id)}
                        >
                          Revoke
                        </Button>
                      ) : null}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <EmptyState
              title="No API keys"
              description="Create a key to authenticate API requests."
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
