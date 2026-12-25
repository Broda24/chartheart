import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { APP_NAME } from "@chartheart/shared";

export const SERVER_SERVICE_ID = "server" as const;

export function buildServer(): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get("/health", () => ({
    status: "ok",
    service: SERVER_SERVICE_ID,
    app: APP_NAME,
  }));

  return app;
}
