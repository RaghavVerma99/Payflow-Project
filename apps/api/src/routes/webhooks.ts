import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  CreateWebhookEndpointBody,
  ListWebhookDeliveriesQuery,
  ListWebhookEventsQuery,
  WebhookDeliveryListSchema,
  WebhookEndpointListSchema,
  WebhookEndpointSchema,
  WebhookEventListSchema,
  WebhookEventSchema,
  WebhookEndpointParams,
  WebhookEventParams,
} from "../schemas";
import { ERROR_RESPONSES } from "../schemas";
import {
  createEndpoint,
  disableEndpoint,
  enableEndpoint,
  getEvent,
  listDeliveries,
  listEndpoints,
  listEvents,
  redeliverEvent,
} from "../services/webhooks";
import {
  serializeWebhookDelivery,
  serializeWebhookEndpoint,
  serializeWebhookEvent,
} from "../services/serializers";

export const webhookRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    "/v1/webhook_endpoints",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "createWebhookEndpoint",
        tags: ["Webhooks"],
        summary: "Register a webhook endpoint",
        description:
          "Returns the signing secret once. Deliveries are signed with HMAC-SHA256 over `${timestamp}.${body}`.",
        body: CreateWebhookEndpointBody,
        response: {
          201: WebhookEndpointSchema.extend({ secret: z.string() }),
          ...ERROR_RESPONSES,
        },
      },
    },
    async (request, reply) => {
      const { endpoint, secret } = createEndpoint(app.db, {
        merchantId: request.merchant.id,
        url: request.body.url,
        description: request.body.description,
      });
      return reply.code(201).send({
        ...serializeWebhookEndpoint(endpoint),
        secret,
      });
    },
  );

  app.get(
    "/v1/webhook_endpoints",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "listWebhookEndpoints",
        tags: ["Webhooks"],
        summary: "List webhook endpoints",
        response: {
          200: WebhookEndpointListSchema,
          ...ERROR_RESPONSES,
        },
      },
    },
    async (request) => {
      return {
        data: listEndpoints(app.db, request.merchant.id).map(
          serializeWebhookEndpoint,
        ),
      };
    },
  );

  app.post(
    "/v1/webhook_endpoints/:id/disable",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "disableWebhookEndpoint",
        tags: ["Webhooks"],
        summary: "Disable a webhook endpoint",
        params: WebhookEndpointParams,
        response: { 200: WebhookEndpointSchema, ...ERROR_RESPONSES },
      },
    },
    async (request) => {
      return serializeWebhookEndpoint(
        disableEndpoint(app.db, request.merchant.id, request.params.id),
      );
    },
  );

  app.post(
    "/v1/webhook_endpoints/:id/enable",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "enableWebhookEndpoint",
        tags: ["Webhooks"],
        summary: "Enable a webhook endpoint",
        params: WebhookEndpointParams,
        response: { 200: WebhookEndpointSchema, ...ERROR_RESPONSES },
      },
    },
    async (request) => {
      return serializeWebhookEndpoint(
        enableEndpoint(app.db, request.merchant.id, request.params.id),
      );
    },
  );

  app.get(
    "/v1/webhook_events",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "listWebhookEvents",
        tags: ["Webhooks"],
        summary: "List webhook events",
        querystring: ListWebhookEventsQuery(
          app.config.defaultPageSize,
          app.config.maxPageSize,
        ),
        response: { 200: WebhookEventListSchema, ...ERROR_RESPONSES },
      },
    },
    async (request) => {
      const page = listEvents(
        app.db,
        request.merchant.id,
        request.query.limit,
        request.query.cursor ?? null,
        request.query.status ?? null,
      );
      return {
        data: page.data.map(serializeWebhookEvent),
        has_more: page.has_more,
        next_cursor: page.next_cursor,
      };
    },
  );

  app.get(
    "/v1/webhook_events/:id",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "getWebhookEvent",
        tags: ["Webhooks"],
        summary: "Get a webhook event",
        params: WebhookEventParams,
        response: { 200: WebhookEventSchema, ...ERROR_RESPONSES },
      },
    },
    async (request) => {
      return serializeWebhookEvent(
        getEvent(app.db, request.merchant.id, request.params.id),
      );
    },
  );

  app.post(
    "/v1/webhook_events/:id/redeliver",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "redeliverWebhookEvent",
        tags: ["Webhooks"],
        summary: "Redeliver a webhook event",
        params: WebhookEventParams,
        response: { 202: WebhookEventSchema, ...ERROR_RESPONSES },
      },
    },
    async (request, reply) => {
      const { event } = redeliverEvent(
        app.db,
        request.merchant.id,
        request.params.id,
      );
      return reply.code(202).send(serializeWebhookEvent(event));
    },
  );

  app.get(
    "/v1/webhook_deliveries",
    {
      preHandler: [app.authenticate],
      schema: {
        operationId: "listWebhookDeliveries",
        tags: ["Webhooks"],
        summary: "List webhook delivery attempts",
        querystring: ListWebhookDeliveriesQuery(
          app.config.defaultPageSize,
          app.config.maxPageSize,
        ),
        response: { 200: WebhookDeliveryListSchema, ...ERROR_RESPONSES },
      },
    },
    async (request) => {
      const page = listDeliveries(
        app.db,
        request.merchant.id,
        request.query.limit,
        request.query.cursor ?? null,
        {
          eventId: request.query.event_id ?? null,
          endpointId: request.query.endpoint_id ?? null,
          status: request.query.status ?? null,
        },
      );
      return {
        data: page.data.map(serializeWebhookDelivery),
        has_more: page.has_more,
        next_cursor: page.next_cursor,
      };
    },
  );
};
