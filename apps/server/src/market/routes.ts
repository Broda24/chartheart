import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import type { FastifyInstance } from "fastify";
import type { AuthStore } from "@chartheart/db";
import {
  BTC_USD_SYMBOL,
  marketClientMessageSchema,
  type AuthRuntimeConfig,
  type Logger,
  type MarketClientMessage,
  type MarketServerMessage,
  type QuoteSymbol,
} from "@chartheart/shared";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import {
  expectedUpgradeOrigin,
  resolveSessionFromCookie,
} from "../auth.js";
import type { MarketQuoteFeed } from "./feed.js";

export const MARKET_STREAM_PATH = "/api/market/stream";
const MAX_CLIENT_MESSAGE_CHARS = 4_096;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;

export interface MarketRoutesOptions {
  readonly feed: MarketQuoteFeed;
  readonly authStore: AuthStore;
  readonly authConfig: AuthRuntimeConfig;
  readonly clock: () => Date;
  readonly logger: Logger;
  readonly heartbeatIntervalMs?: number;
}

function rejectUpgrade(
  socket: Duplex,
  statusCode: number,
  statusText: string,
  code: string,
  message: string,
): void {
  if (socket.destroyed) {
    return;
  }
  const body = JSON.stringify({ error: { code, message } });
  try {
    socket.write(
      `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
        "Connection: close\r\n" +
        "Content-Type: application/json\r\n" +
        `Content-Length: ${String(Buffer.byteLength(body))}\r\n` +
        "\r\n" +
        body,
    );
  } catch {
    // The peer may already have closed the connection.
  }
  socket.destroy();
}

function rawDataToText(data: RawData): string {
  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  return Buffer.from(data).toString("utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sendJson(ws: WebSocket, message: MarketServerMessage): void {
  if (ws.readyState !== ws.OPEN) {
    return;
  }
  try {
    ws.send(JSON.stringify(message));
  } catch {
    // Socket errors are handled by the close/error listeners.
  }
}

function parseClientMessage(
  raw: string,
): { readonly message: MarketClientMessage } | {
  readonly error: { readonly code: "invalid_message" | "unsupported_symbol"; readonly message: string };
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return {
      error: {
        code: "invalid_message",
        message: "Client messages must be valid JSON.",
      },
    };
  }
  const result = marketClientMessageSchema.safeParse(parsed);
  if (result.success) {
    return { message: result.data };
  }
  if (
    isRecord(parsed) &&
    (parsed.type === "subscribe" || parsed.type === "unsubscribe") &&
    typeof parsed.symbol === "string" &&
    parsed.symbol !== BTC_USD_SYMBOL
  ) {
    return {
      error: {
        code: "unsupported_symbol",
        message: "Unsupported quote symbol; only BTC-USD is available.",
      },
    };
  }
  return {
    error: {
      code: "invalid_message",
      message:
        "Invalid message. Send a read-only quote subscribe, unsubscribe or ping message.",
    },
  };
}

export function registerMarketRoutes(
  app: FastifyInstance,
  options: MarketRoutesOptions,
): void {
  const { feed, authStore, authConfig, clock, logger } = options;
  const authOptions = { store: authStore, config: authConfig, clock };

  app.get("/api/market/quote", async (_request, reply) => {
    return reply.code(200).send(feed.getSnapshot());
  });

  app.get("/api/market/quote/:symbol", async (request, reply) => {
    const params = request.params;
    const symbol =
      isRecord(params) && typeof params.symbol === "string"
        ? params.symbol
        : "";
    if (symbol !== BTC_USD_SYMBOL) {
      return reply.code(404).send({
        error: {
          code: "unsupported_symbol",
          message: "Unsupported quote symbol; only BTC-USD is available.",
        },
      });
    }
    return reply.code(200).send(feed.getSnapshot());
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  const connections = new Set<WebSocket>();
  const alive = new WeakMap<WebSocket, boolean>();
  let closed = false;
  const httpServer: HttpServer = app.server;

  const handleConnection = (ws: WebSocket): void => {
    if (closed) {
      ws.terminate();
      return;
    }
    connections.add(ws);
    alive.set(ws, true);

    let subscribed: QuoteSymbol | null = null;
    const unsubscribeFeed = feed.subscribe((snapshot) => {
      if (subscribed !== snapshot.symbol) {
        return;
      }
      sendJson(ws, { type: "quote", snapshot });
    });

    ws.on("pong", () => {
      alive.set(ws, true);
    });
    ws.on("error", () => {
      // Close/error cleanup happens on the close event.
    });
    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        sendJson(ws, {
          type: "error",
          error: {
            code: "invalid_message",
            message: "Binary messages are not supported.",
          },
        });
        return;
      }
      const raw = rawDataToText(data);
      if (raw.length > MAX_CLIENT_MESSAGE_CHARS) {
        sendJson(ws, {
          type: "error",
          error: {
            code: "invalid_message",
            message: "Client message is too large.",
          },
        });
        return;
      }
      const parsed = parseClientMessage(raw);
      if ("error" in parsed) {
        sendJson(ws, { type: "error", error: parsed.error });
        return;
      }
      const message = parsed.message;
      if (message.type === "ping") {
        sendJson(ws, { type: "pong" });
        return;
      }
      if (message.type === "subscribe") {
        subscribed = message.symbol;
        sendJson(ws, {
          type: "subscribed",
          channel: "quote",
          symbol: message.symbol,
        });
        sendJson(ws, { type: "quote", snapshot: feed.getSnapshot() });
        return;
      }
      subscribed = null;
      sendJson(ws, {
        type: "unsubscribed",
        channel: "quote",
        symbol: message.symbol,
      });
    });
    ws.on("close", () => {
      unsubscribeFeed();
      connections.delete(ws);
      alive.delete(ws);
    });
  };

  const handleUpgrade = (
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void => {
    void (async () => {
      if (closed) {
        rejectUpgrade(socket, 503, "Service Unavailable", "unavailable", "Server is shutting down");
        return;
      }
      let pathname: string;
      try {
        pathname = new URL(request.url ?? "/", "http://localhost").pathname;
      } catch {
        pathname = "";
      }
      if (pathname !== MARKET_STREAM_PATH) {
        rejectUpgrade(socket, 404, "Not Found", "not_found", "Route not found");
        return;
      }

      const encrypted = Boolean(
        (request.socket as { readonly encrypted?: boolean }).encrypted,
      );
      const allowedOrigin = expectedUpgradeOrigin(
        {
          host: request.headers.host,
          ...(request.headers["x-forwarded-proto"] === undefined
            ? {}
            : { "x-forwarded-proto": request.headers["x-forwarded-proto"] }),
        },
        authConfig,
        encrypted,
      );
      const origin = request.headers.origin;
      const secFetchSite = request.headers["sec-fetch-site"];
      if (
        allowedOrigin === null ||
        typeof origin !== "string" ||
        origin !== allowedOrigin ||
        (typeof secFetchSite === "string" &&
          secFetchSite.length > 0 &&
          secFetchSite !== "same-origin")
      ) {
        logger.warn(
          {
            service: "app",
            event: "market.ws.rejected",
            reason: "forbidden_origin",
          },
          "market stream upgrade rejected",
        );
        rejectUpgrade(socket, 403, "Forbidden", "forbidden_origin", "Request origin is not allowed");
        return;
      }

      let context;
      try {
        context = await resolveSessionFromCookie(
          request.headers.cookie,
          authOptions,
        );
      } catch (error) {
        logger.error(
          {
            service: "app",
            event: "market.ws.auth_error",
            errorName: error instanceof Error ? error.name : "Error",
          },
          "market stream authentication failed",
        );
        rejectUpgrade(socket, 500, "Internal Server Error", "internal_error", "Authentication failed");
        return;
      }
      if (context === null) {
        logger.info(
          {
            service: "app",
            event: "market.ws.rejected",
            reason: "unauthenticated",
          },
          "market stream upgrade rejected",
        );
        rejectUpgrade(socket, 401, "Unauthorized", "unauthenticated", "Authentication required");
        return;
      }
      if (closed || socket.destroyed) {
        socket.destroy();
        return;
      }

      wss.handleUpgrade(request, socket, head, (ws) => {
        handleConnection(ws);
      });
    })().catch((error: unknown) => {
      logger.error(
        {
          service: "app",
          event: "market.ws.upgrade_error",
          errorName: error instanceof Error ? error.name : "Error",
        },
        "market stream upgrade failed",
      );
      rejectUpgrade(socket, 500, "Internal Server Error", "internal_error", "Upgrade failed");
    });
  };

  httpServer.on("upgrade", handleUpgrade);

  const heartbeatIntervalMs =
    options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const heartbeat = setInterval(() => {
    for (const client of connections) {
      if (alive.get(client) === false) {
        client.terminate();
        continue;
      }
      alive.set(client, false);
      try {
        client.ping();
      } catch {
        client.terminate();
      }
    }
  }, heartbeatIntervalMs);
  heartbeat.unref?.();

  app.addHook("onClose", async () => {
    closed = true;
    clearInterval(heartbeat);
    httpServer.off("upgrade", handleUpgrade);
    for (const client of connections) {
      client.terminate();
    }
    connections.clear();
    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
  });
}
