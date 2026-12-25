import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { API_VERSION } from "../version";

const HealthSchema = z.object({
  status: z.literal("ok"),
  service: z.literal("payflow"),
  version: z.string(),
  environment: z.string(),
  timestamp: z.string(),
});

export const healthRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    "/health",
    {
      schema: {
        operationId: "getHealth",
        tags: ["System"],
        summary: "Service health",
        description: "Liveness and basic service metadata.",
        response: { 200: HealthSchema },
      },
    },
    async () => {
      return {
        status: "ok" as const,
        service: "payflow" as const,
        version: API_VERSION,
        environment: app.config.env,
        timestamp: new Date().toISOString(),
      };
    },
  );
};
