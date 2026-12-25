import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api, type WebhookEndpoint, type WebhookEvent } from "../lib/api";
import { formatDate } from "../lib/utils";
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
  Spinner,
  Table,
  Td,
  Th,
} from "../components/ui";

export function WebhooksPage() {
  const qc = useQueryClient();
  const [url, setUrl] = useState("https://example.com/webhooks");
  const [description, setDescription] = useState("");

  const endpoints = useQuery({
    queryKey: ["webhook-endpoints"],
    queryFn: api.webhookEndpoints,
  });
  const events = useQuery({
    queryKey: ["webhook-events"],
    queryFn: () => api.webhookEvents({ limit: 20 }),
    refetchInterval: 4000,
  });

  const create = useMutation({
    mutationFn: () =>
      api.createWebhookEndpoint({ url, description: description || undefined }),
    onSuccess: (res) => {
      toast.success(
        res.secret
          ? `Endpoint created. Secret (shown once): ${res.secret}`
          : "Endpoint created",
      );
      setDescription("");
      qc.invalidateQueries({ queryKey: ["webhook-endpoints"] });
    },
    onError: (e: any) => toast.error(e.message || "Failed to create endpoint"),
  });

  const disable = useMutation({
    mutationFn: (id: string) => api.disableWebhookEndpoint(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["webhook-endpoints"] }),
    onError: (e: any) => toast.error(e.message || "Failed to disable endpoint"),
  });
  const enable = useMutation({
    mutationFn: (id: string) => api.enableWebhookEndpoint(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["webhook-endpoints"] }),
    onError: (e: any) => toast.error(e.message || "Failed to enable endpoint"),
  });
  const redeliver = useMutation({
    mutationFn: (id: string) => api.redeliverWebhookEvent(id),
    onSuccess: () => {
      toast.success("Redelivery queued");
      qc.invalidateQueries({ queryKey: ["webhook-events"] });
    },
    onError: (e: any) => toast.error(e.message || "Failed to redeliver event"),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Webhooks</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Manage endpoints and monitor signed event deliveries.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Register endpoint</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-[1fr_280px_auto] md:items-end">
          <div className="space-y-1">
            <Label htmlFor="wh-url">Endpoint URL</Label>
            <Input
              id="wh-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/webhooks"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="wh-desc">Description (optional)</Label>
            <Input
              id="wh-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="My receiver"
            />
          </div>
          <Button
            onClick={() => create.mutate()}
            disabled={create.isPending || !url.trim()}
          >
            Add endpoint
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Endpoints</CardTitle>
        </CardHeader>
        <CardContent>
          {endpoints.isLoading ? (
            <Spinner />
          ) : endpoints.error ? (
            <ErrorBox error={endpoints.error} />
          ) : endpoints.data?.data.length ? (
            <Table>
              <thead>
                <tr>
                  <Th>URL</Th>
                  <Th>Status</Th>
                  <Th>Created</Th>
                  <Th></Th>
                </tr>
              </thead>
              <tbody>
                {endpoints.data.data.map((endpoint: WebhookEndpoint) => (
                  <tr key={endpoint.id} className="border-b border-border/40">
                    <Td className="font-mono text-xs">{endpoint.url}</Td>
                    <Td>{endpoint.status}</Td>
                    <Td>{formatDate(endpoint.created_at)}</Td>
                    <Td>
                      {endpoint.status === "active" ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => disable.mutate(endpoint.id)}
                        >
                          Disable
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => enable.mutate(endpoint.id)}
                        >
                          Enable
                        </Button>
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <EmptyState
              title="No endpoints"
              description="Register an endpoint to receive webhook events."
            />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent events</CardTitle>
        </CardHeader>
        <CardContent>
          {events.isLoading ? (
            <Spinner />
          ) : events.error ? (
            <ErrorBox error={events.error} />
          ) : events.data?.data.length ? (
            <Table>
              <thead>
                <tr>
                  <Th>Type</Th>
                  <Th>Status</Th>
                  <Th>Attempts</Th>
                  <Th>Created</Th>
                  <Th></Th>
                </tr>
              </thead>
              <tbody>
                {events.data.data.map((event: WebhookEvent) => (
                  <tr key={event.id} className="border-b border-border/40">
                    <Td className="font-mono text-xs">{event.type}</Td>
                    <Td>
                      <StatusBadge status={event.status} kind="webhook" />
                    </Td>
                    <Td>{event.attempts}</Td>
                    <Td>{formatDate(event.created_at)}</Td>
                    <Td>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => redeliver.mutate(event.id)}
                      >
                        Redeliver
                      </Button>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <EmptyState
              title="No events yet"
              description="Events appear when payments or refunds are processed."
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
