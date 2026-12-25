import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api, type WebhookEndpoint, type WebhookEvent } from "../lib/api";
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
  });

  const create = useMutation({
    mutationFn: () =>
      api.createWebhookEndpoint({ url, description: description || undefined }),
    onSuccess: (res) => {
      toast.success(
        res.secret
          ? `Endpoint created. Secret: ${res.secret}`
          : "Endpoint created",
      );
      qc.invalidateQueries({ queryKey: ["webhook-endpoints"] });
    },
    onError: (e: any) => toast.error(e.message || "Failed"),
  });

  const disable = useMutation({
    mutationFn: (id: string) => api.disableWebhookEndpoint(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["webhook-endpoints"] }),
  });
  const enable = useMutation({
    mutationFn: (id: string) => api.enableWebhookEndpoint(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["webhook-endpoints"] }),
  });
  const redeliver = useMutation({
    mutationFn: (id: string) => api.redeliverWebhookEvent(id),
    onSuccess: () => {
      toast.success("Redelivery queued");
      qc.invalidateQueries({ queryKey: ["webhook-events"] });
    },
    onError: (e: any) => toast.error(e.message || "Failed"),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-3xl">Webhooks</h1>
        <p className="text-sm text-muted-foreground">
          Register endpoints and inspect signed event deliveries.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Register endpoint</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-3">
          <div className="space-y-1 md:col-span-2">
            <Label>URL</Label>
            <Input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/webhooks"
            />
          </div>
          <div className="space-y-1">
            <Label>Description</Label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="My receiver"
            />
          </div>
          <div>
            <Button onClick={() => create.mutate()} disabled={create.isPending}>
              Add endpoint
            </Button>
          </div>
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
                {endpoints.data.data.map((ep: WebhookEndpoint) => (
                  <tr key={ep.id} className="border-b border-border/40">
                    <Td className="font-mono text-xs">{ep.url}</Td>
                    <Td>{ep.status}</Td>
                    <Td>{formatDate(ep.created_at)}</Td>
                    <Td>
                      {ep.status === "active" ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => disable.mutate(ep.id)}
                        >
                          Disable
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => enable.mutate(ep.id)}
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
              description="Add a webhook endpoint to receive events."
            />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Events</CardTitle>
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
                {events.data.data.map((ev: WebhookEvent) => (
                  <tr key={ev.id} className="border-b border-border/40">
                    <Td className="font-mono text-xs">{ev.type}</Td>
                    <Td>{ev.status}</Td>
                    <Td>{ev.attempts}</Td>
                    <Td>{formatDate(ev.created_at)}</Td>
                    <Td>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => redeliver.mutate(ev.id)}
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
              description="Events appear after payments/refunds are processed."
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
