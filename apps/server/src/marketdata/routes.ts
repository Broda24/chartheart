import type { FastifyInstance } from "fastify";
import type { WatchlistStore } from "@chartheart/db";
import {
  catalogInstrumentFor,
  normalizeCatalogSymbol,
  watchlistAddRequestSchema,
  type AuditStore,
  type Logger,
} from "@chartheart/shared";
import { getRequestAdminEmail } from "../auth.js";
import type { MarketDataService } from "./service.js";

export interface MarketDataRoutesOptions {
  readonly service: MarketDataService;
  readonly watchlistStore: WatchlistStore;
  readonly auditStore: AuditStore;
  readonly clock: () => Date;
  readonly logger: Logger;
}

function safeIso(clock: () => Date): string {
  const now = clock();
  const ms = now.getTime();
  return Number.isFinite(ms) ? now.toISOString() : new Date(0).toISOString();
}

function symbolParam(params: unknown): string | null {
  if (
    typeof params === "object" &&
    params !== null &&
    "symbol" in params &&
    typeof (params as { symbol?: unknown }).symbol === "string"
  ) {
    return (params as { symbol: string }).symbol;
  }
  return null;
}

export function registerMarketDataRoutes(
  app: FastifyInstance,
  options: MarketDataRoutesOptions,
): void {
  const { service, watchlistStore, auditStore, clock, logger } = options;

  const watchlistResponse = async () => {
    const records = await watchlistStore.listSymbols();
    return service.getWatchlist(records.map((record) => record.symbol));
  };

  app.get("/api/market/snapshot", async (_request, reply) => {
    return reply.code(200).send(await service.getSnapshot());
  });

  app.get("/api/market/movers", async (_request, reply) => {
    return reply.code(200).send(await service.getTopMovers());
  });

  app.get("/api/market/watchlist", async (_request, reply) => {
    return reply.code(200).send(await watchlistResponse());
  });

  app.post("/api/market/watchlist", async (request, reply) => {
    const parsed = watchlistAddRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: "validation_error",
          message: "Request body must include a watchlist symbol.",
        },
      });
    }
    const symbol = normalizeCatalogSymbol(parsed.data.symbol);
    const instrument = symbol === null ? null : catalogInstrumentFor(symbol);
    if (symbol === null || instrument === null || !instrument.watchlist) {
      return reply.code(400).send({
        error: {
          code: "unsupported_symbol",
          message: "Unsupported watchlist symbol.",
        },
      });
    }
    const actor = `admin:${getRequestAdminEmail(request)}`;
    const occurredAt = safeIso(clock);
    const outcome = await watchlistStore.addSymbol({
      symbol,
      addedAt: occurredAt,
      addedBy: actor,
    });
    if (outcome === "created") {
      await auditStore.append({
        actor,
        action: "watchlist.symbol.added",
        provider: null,
        outcome: "created",
        occurredAt,
        metadata: { symbol },
      });
      request.log.info(
        { service: "app", event: "watchlist.symbol.added", symbol },
        "watchlist symbol added",
      );
    }
    return reply
      .code(outcome === "created" ? 201 : 200)
      .send(await watchlistResponse());
  });

  app.delete("/api/market/watchlist/:symbol", async (request, reply) => {
    const raw = symbolParam(request.params);
    const symbol = raw === null ? null : normalizeCatalogSymbol(raw);
    const instrument = symbol === null ? null : catalogInstrumentFor(symbol);
    if (symbol === null || instrument === null || !instrument.watchlist) {
      return reply.code(400).send({
        error: {
          code: "unsupported_symbol",
          message: "Unsupported watchlist symbol.",
        },
      });
    }
    const removed = await watchlistStore.removeSymbol(symbol);
    if (removed) {
      const actor = `admin:${getRequestAdminEmail(request)}`;
      const occurredAt = safeIso(clock);
      await auditStore.append({
        actor,
        action: "watchlist.symbol.removed",
        provider: null,
        outcome: "deleted",
        occurredAt,
        metadata: { symbol },
      });
      logger.info(
        { service: "app", event: "watchlist.symbol.removed", symbol },
        "watchlist symbol removed",
      );
    }
    return reply.code(200).send(await watchlistResponse());
  });
}
