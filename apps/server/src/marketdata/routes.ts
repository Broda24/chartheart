import type { FastifyInstance } from "fastify";
import type { WatchlistStore } from "@chartheart/db";
import {
  ALPACA_CHART_TIMEFRAMES,
  DEFAULT_CHART_RANGE_PRESET,
  DEFAULT_CHART_TIMEFRAME,
  MAX_CHART_HISTORY_BARS,
  MAX_CHART_SYMBOL_QUERY_LENGTH,
  MAX_CHART_SYMBOL_SEARCH_RESULTS,
  catalogInstrumentFor,
  chartStreamMessageSchema,
  isAlpacaChartTimeframe,
  isChartHistoryTimeframe,
  isChartRangePreset,
  normalizeCatalogSymbol,
  staleAfterMsForBar,
  timeframeDurationMs,
  watchlistAddRequestSchema,
  type AuditStore,
  type AuthRuntimeConfig,
  type ChartHistoryTimeframe,
  type ChartRangePreset,
  type ChartStreamMessage,
  type ChartStreamStatusMessage,
  type Logger,
  type MarketSurfaceError,
} from "@chartheart/shared";
import { getRequestAdminEmail } from "../auth.js";
import { COINBASE_CHART_TIMEFRAME_DEFINITIONS } from "./coinbase.js";
import { MarketProviderError, toMarketSurfaceError } from "./errors.js";
import type { MarketDataService } from "./service.js";

export const CHART_BARS_PATH = "/api/market/chart/bars";
export const CHART_SYMBOLS_PATH = "/api/market/chart/symbols";
export const CHART_STREAM_PATH = "/api/market/chart/stream";
const DEFAULT_SYMBOL_SEARCH_LIMIT = 12;
const DEFAULT_STREAM_HEARTBEAT_MS = 15_000;

const SUPPORTED_TIMEFRAME_TEXT =
  "5m, 15m, 1h, 2h, 4h, 6h, 12h or 1d";
const SUPPORTED_RANGE_TEXT = "1D, 1W, 1M or 3M";

export interface MarketDataRoutesOptions {
  readonly service: MarketDataService;
  readonly watchlistStore: WatchlistStore;
  readonly auditStore: AuditStore;
  readonly clock: () => Date;
  readonly logger: Logger;
  readonly authConfig?: AuthRuntimeConfig;
  readonly chartStreamPollIntervalMs?: number;
  readonly chartStreamLookaheadMs?: number;
}

function safeIso(clock: () => Date): string {
  const now = clock();
  const ms = now.getTime();
  return Number.isFinite(ms) ? now.toISOString() : new Date(0).toISOString();
}

function safeDate(clock: () => Date): Date {
  const now = clock();
  const ms = now.getTime();
  return Number.isFinite(ms) ? now : new Date(0);
}

function queryString(query: unknown, name: string): string | null {
  if (
    typeof query === "object" &&
    query !== null &&
    name in query &&
    typeof (query as Record<string, unknown>)[name] === "string"
  ) {
    return (query as Record<string, string>)[name] ?? null;
  }
  return null;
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

interface ParsedChartQuery {
  readonly symbol: string;
  readonly timeframe: ChartHistoryTimeframe;
  readonly rangePreset: ChartRangePreset;
  readonly limit: number | undefined;
}

function parseChartQuery(
  query: unknown,
): { readonly ok: true; readonly value: ParsedChartQuery } | {
  readonly ok: false;
  readonly status: number;
  readonly code: string;
  readonly message: string;
} {
  const rawSymbol = queryString(query, "symbol") ?? "";
  const symbol = normalizeCatalogSymbol(rawSymbol);
  if (symbol === null) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      message:
        "Query parameter symbol must be a supported market symbol.",
    };
  }
  const rawTimeframe = queryString(query, "timeframe") ?? DEFAULT_CHART_TIMEFRAME;
  if (!isChartHistoryTimeframe(rawTimeframe)) {
    return {
      ok: false,
      status: 400,
      code: "unsupported_timeframe",
      message: `Chart history timeframe must be ${SUPPORTED_TIMEFRAME_TEXT}.`,
    };
  }
  const rawRange = queryString(query, "range") ?? DEFAULT_CHART_RANGE_PRESET;
  if (!isChartRangePreset(rawRange)) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      message: `Chart range must be ${SUPPORTED_RANGE_TEXT}.`,
    };
  }
  const rawLimit = queryString(query, "limit");
  let limit: number | undefined;
  if (rawLimit !== null) {
    if (!/^[1-9]\d{0,5}$/.test(rawLimit)) {
      return {
        ok: false,
        status: 400,
        code: "validation_error",
        message: `Chart limit must be an integer between 1 and ${String(MAX_CHART_HISTORY_BARS)}.`,
      };
    }
    limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit > MAX_CHART_HISTORY_BARS) {
      return {
        ok: false,
        status: 400,
        code: "validation_error",
        message: `Chart limit must be an integer between 1 and ${String(MAX_CHART_HISTORY_BARS)}.`,
      };
    }
  }
  return {
    ok: true,
    value: { symbol, timeframe: rawTimeframe, rangePreset: rawRange, limit },
  };
}

function providerErrorStatus(error: MarketProviderError): number {
  if (error.reason === "unsupported_symbol") {
    return 404;
  }
  if (
    error.reason === "unsupported_timeframe" ||
    error.reason === "unsupported_range" ||
    error.reason === "invalid_limit"
  ) {
    return 400;
  }
  if (error.code === "missing_credentials") {
    return 409;
  }
  if (error.code === "vault_locked") {
    return 423;
  }
  if (error.code === "rate_limited") {
    return 429;
  }
  return error.retryable ? 503 : 502;
}

function retryAfterSeconds(error: MarketProviderError): number | null {
  return error.retryAfterMs === null
    ? null
    : Math.max(1, Math.ceil(error.retryAfterMs / 1_000));
}

function providerErrorPayload(
  error: MarketProviderError,
  occurredAt: string,
): {
  readonly error: {
    readonly code: string;
    readonly reason: string;
    readonly message: string;
    readonly occurredAt: string;
    readonly retryable: boolean;
    readonly retryAfterSeconds?: number;
  };
} {
  const retryAfter = retryAfterSeconds(error);
  return {
    error: {
      code:
        error.reason === "unsupported_symbol" ? "unsupported_symbol" : error.code,
      reason: error.reason,
      message: error.message,
      occurredAt,
      retryable: error.retryable,
      ...(retryAfter === null ? {} : { retryAfterSeconds: retryAfter }),
    },
  };
}

function streamErrorMessage(
  error: MarketProviderError,
  occurredAt: string,
): MarketSurfaceError {
  return toMarketSurfaceError(error, occurredAt);
}

export function registerMarketDataRoutes(
  app: FastifyInstance,
  options: MarketDataRoutesOptions,
): void {
  const { service, watchlistStore, auditStore, clock, logger } = options;
  const streamPollIntervalMs = Math.max(
    25,
    options.chartStreamPollIntervalMs ?? 3_000,
  );
  const streamLookaheadMs = Math.max(0, options.chartStreamLookaheadMs ?? 0);
  const activeStreamCleanups = new Set<() => void>();

  app.addHook("onClose", () => {
    for (const cleanup of [...activeStreamCleanups]) {
      cleanup();
    }
    activeStreamCleanups.clear();
  });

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

  app.get(CHART_BARS_PATH, async (request, reply) => {
    const parsed = parseChartQuery(request.query);
    if (!parsed.ok) {
      return reply.code(parsed.status).send({
        error: { code: parsed.code, message: parsed.message },
      });
    }
    const { symbol, timeframe, rangePreset, limit } = parsed.value;
    const resolved = await service.resolveChartInstrument(symbol);
    if (!resolved.ok) {
      logger.warn(
        {
          service: "app",
          event: "marketdata.chart.symbol_error",
          provider: "market",
          symbol,
          code: resolved.error.code,
          reason: resolved.error.reason,
          retryable: resolved.error.retryable,
        },
        "chart symbol resolution failed",
      );
      const errorStatus = providerErrorStatus(resolved.error);
      const retryAfter = retryAfterSeconds(resolved.error);
      if (retryAfter !== null) {
        reply.header("retry-after", String(retryAfter));
      }
      return reply
        .code(errorStatus)
        .send(providerErrorPayload(resolved.error, resolved.occurredAt));
    }
    const lookup = await service.getChartHistory(resolved.instrument, timeframe, {
      rangePreset,
      ...(limit === undefined ? {} : { limit }),
    });
    if (!lookup.ok) {
      logger.warn(
        {
          service: "app",
          event: "marketdata.chart.provider_error",
          provider: resolved.instrument.source,
          symbol,
          timeframe,
          range: rangePreset,
          code: lookup.error.code,
          reason: lookup.error.reason,
          retryable: lookup.error.retryable,
        },
        "chart history provider request failed",
      );
      const retryAfter = retryAfterSeconds(lookup.error);
      if (retryAfter !== null) {
        reply.header("retry-after", String(retryAfter));
      }
      return reply
        .code(providerErrorStatus(lookup.error))
        .send(providerErrorPayload(lookup.error, lookup.occurredAt));
    }
    return reply.code(200).send(lookup.history);
  });

  app.get(CHART_SYMBOLS_PATH, async (request, reply) => {
    const rawQuery = queryString(request.query, "query") ?? "";
    if (rawQuery.length > MAX_CHART_SYMBOL_QUERY_LENGTH) {
      return reply.code(400).send({
        error: {
          code: "validation_error",
          message: `Symbol search query must be at most ${String(MAX_CHART_SYMBOL_QUERY_LENGTH)} characters.`,
        },
      });
    }
    const rawLimit = queryString(request.query, "limit");
    let limit = DEFAULT_SYMBOL_SEARCH_LIMIT;
    if (rawLimit !== null) {
      if (!/^[1-9]\d{0,2}$/.test(rawLimit)) {
        return reply.code(400).send({
          error: {
            code: "validation_error",
            message: `Symbol search limit must be an integer between 1 and ${String(MAX_CHART_SYMBOL_SEARCH_RESULTS)}.`,
          },
        });
      }
      limit = Number(rawLimit);
      if (!Number.isInteger(limit) || limit > MAX_CHART_SYMBOL_SEARCH_RESULTS) {
        return reply.code(400).send({
          error: {
            code: "validation_error",
            message: `Symbol search limit must be an integer between 1 and ${String(MAX_CHART_SYMBOL_SEARCH_RESULTS)}.`,
          },
        });
      }
    }
    const lookup = await service.searchChartSymbols(rawQuery, limit);
    if (!lookup.ok) {
      logger.warn(
        {
          service: "app",
          event: "marketdata.chart.symbol_search_error",
          provider: "market",
          code: lookup.error.code,
          reason: lookup.error.reason,
          retryable: lookup.error.retryable,
        },
        "chart symbol search provider request failed",
      );
      return reply
        .code(providerErrorStatus(lookup.error))
        .send(providerErrorPayload(lookup.error, lookup.occurredAt));
    }
    return reply.code(200).send(lookup.result);
  });

  app.get(CHART_STREAM_PATH, async (request, reply) => {
    const parsed = parseChartQuery(request.query);
    if (!parsed.ok) {
      return reply.code(parsed.status).send({
        error: { code: parsed.code, message: parsed.message },
      });
    }
    const secFetchSite = request.headers["sec-fetch-site"];
    if (
      typeof secFetchSite === "string" &&
      secFetchSite.length > 0 &&
      secFetchSite !== "same-origin"
    ) {
      logger.warn(
        {
          service: "app",
          event: "marketdata.chart.stream_rejected",
          reason: "forbidden_origin",
        },
        "chart stream request rejected",
      );
      return reply.code(403).send({
        error: {
          code: "forbidden_origin",
          message: "Request origin is not allowed",
        },
      });
    }
    const originHeader = request.headers.origin;
    if (typeof originHeader === "string" && originHeader.length > 0) {
      let allowedOrigin: string | null = options.authConfig?.publicOrigin ?? null;
      if (allowedOrigin === null) {
        const host = request.headers.host;
        if (typeof host === "string" && host.length > 0) {
          try {
            const parsedOrigin = new URL(`${request.protocol}://${host}`);
            allowedOrigin =
              parsedOrigin.username === "" && parsedOrigin.password === ""
                ? parsedOrigin.origin
                : null;
          } catch {
            allowedOrigin = null;
          }
        }
      }
      if (allowedOrigin === null || originHeader !== allowedOrigin) {
        logger.warn(
          {
            service: "app",
            event: "marketdata.chart.stream_rejected",
            reason: "forbidden_origin",
          },
          "chart stream request rejected",
        );
        return reply.code(403).send({
          error: {
            code: "forbidden_origin",
            message: "Request origin is not allowed",
          },
        });
      }
    }
    const { symbol, timeframe } = parsed.value;
    const resolved = await service.resolveChartInstrument(symbol);
    if (!resolved.ok) {
      logger.warn(
        {
          service: "app",
          event: "marketdata.chart.stream_symbol_error",
          provider: "market",
          symbol,
          timeframe,
          code: resolved.error.code,
          reason: resolved.error.reason,
          retryable: resolved.error.retryable,
        },
        "chart stream symbol resolution failed",
      );
      return reply
        .code(providerErrorStatus(resolved.error))
        .send(providerErrorPayload(resolved.error, resolved.occurredAt));
    }
    const instrument = resolved.instrument;
    if (
      instrument.source === "alpaca" &&
      !isAlpacaChartTimeframe(timeframe)
    ) {
      const error = new MarketProviderError({
        code: "unsupported_timeframe",
        reason: "unsupported_timeframe",
        message: `Alpaca US equity and ETF charts support ${ALPACA_CHART_TIMEFRAMES.join(", ")} timeframes; ${timeframe} is not available for ${instrument.symbol}.`,
        retryable: false,
      });
      logger.warn(
        {
          service: "app",
          event: "marketdata.chart.stream_provider_error",
          provider: instrument.source,
          symbol,
          timeframe,
          code: error.code,
          reason: error.reason,
          retryable: error.retryable,
        },
        "chart stream timeframe is not supported by the provider",
      );
      return reply
        .code(400)
        .send(providerErrorPayload(error, safeIso(clock)));
    }
    const providerLabel = instrument.source === "alpaca" ? "Alpaca" : "Coinbase";
    const aggregationMetadata = service.chartAggregationMetadata(
      instrument,
      timeframe,
    );
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
    });
    raw.flushHeaders?.();
    raw.write("retry: 2000\n\n");

    let closed = false;
    let polling = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let lastStatusState: "live" | "stale" | null = null;
    let lastErrorSignature: string | null = null;
    let hasSentBars = false;
    let lastKnownBars: Map<number, string> = new Map();
    let lastAsOf: string | null = null;
    let lastFetchedAt: string | null = null;

    const cleanup = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      activeStreamCleanups.delete(cleanup);
      request.raw.off("close", cleanup);
      raw.off("close", cleanup);
      raw.off("error", cleanup);
    };
    activeStreamCleanups.add(cleanup);
    request.raw.once("close", cleanup);
    raw.once("close", cleanup);
    raw.once("error", cleanup);

    const writeEvent = (message: ChartStreamMessage): void => {
      if (closed || raw.writableEnded || raw.destroyed) {
        return;
      }
      const validated = chartStreamMessageSchema.parse(message);
      try {
        raw.write(`event: ${validated.type}\ndata: ${JSON.stringify(validated)}\n\n`);
      } catch {
        cleanup();
      }
    };

    const schedulePoll = (): void => {
      if (closed) {
        return;
      }
      pollTimer = setTimeout(() => {
        pollTimer = null;
        void poll();
      }, streamPollIntervalMs);
      pollTimer.unref?.();
    };

    const barSignature = (bar: {
      readonly open: string;
      readonly high: string;
      readonly low: string;
      readonly close: string;
      readonly volume: string;
    }): string =>
      `${bar.open}|${bar.high}|${bar.low}|${bar.close}|${bar.volume}`;

    const reportProviderError = (
      error: unknown,
      occurredAt: string,
    ): void => {
      const normalized =
        error instanceof MarketProviderError
          ? error
          : new MarketProviderError({
              code: "provider_http_error",
              reason: "unknown_error",
              message: "The market data provider failed unexpectedly.",
              retryable: false,
            });
      const signature = `${normalized.code}:${normalized.reason}`;
      if (lastStatusState !== "stale" || lastErrorSignature !== signature) {
        lastStatusState = "stale";
        lastErrorSignature = signature;
        logger.warn(
          {
            service: "app",
            event: "marketdata.chart.stream_provider_error",
            provider: instrument.source,
            symbol,
            timeframe,
            code: normalized.code,
            reason: normalized.reason,
            retryable: normalized.retryable,
          },
          "chart stream provider request failed",
        );
        try {
          writeEvent({
            type: "status",
            symbol,
            timeframe,
            state: "stale",
            freshness: "stale",
            error: streamErrorMessage(normalized, occurredAt),
            asOf: lastAsOf,
            fetchedAt: lastFetchedAt,
            occurredAt,
            aggregation: aggregationMetadata,
          } satisfies ChartStreamStatusMessage);
        } catch {
          cleanup();
        }
      }
    };

    const poll = async (): Promise<void> => {
      if (closed || polling) {
        return;
      }
      polling = true;
      try {
        const streamNowMs = safeDate(clock).getTime();
        const definition =
          instrument.source === "coinbase"
            ? COINBASE_CHART_TIMEFRAME_DEFINITIONS[timeframe]
            : null;
        const timeframeMs = timeframeDurationMs(timeframe);
        const effectiveLookaheadMs =
          definition !== null && definition.aggregated
            ? 0
            : Math.min(streamLookaheadMs, timeframeMs);
        const latest = await service.getChartLatestSnapshot(instrument, timeframe, {
          endMs: streamNowMs + effectiveLookaheadMs,
        });
        if (closed) {
          return;
        }
        const snapshot = latest.snapshot;
        const bars = snapshot.bars;
        const latestBar = bars[bars.length - 1];
        if (latestBar === undefined) {
          throw new MarketProviderError({
            code: "invalid_payload",
            reason: "empty_series",
            message: `${providerLabel} returned no validated chart bars for the live stream.`,
            retryable: false,
          });
        }
        const occurredAt = safeIso(clock);
        const staleAfterMs = staleAfterMsForBar(instrument.source, timeframe);
        if (streamNowMs - latestBar.timestampMs > staleAfterMs) {
          throw new MarketProviderError({
            code: "timeout",
            reason: "stale_data",
            message: `${providerLabel} returned no recent validated ${timeframe} bars within the freshness threshold; stale data is not streamed as live.`,
            retryable: true,
          });
        }
        const asOf = new Date(latestBar.timestampMs).toISOString();
        const fetchedAt = new Date(latest.fetchedAtMs).toISOString();
        const streamFreshness =
          snapshot.delayTier === "delayed" ? "delayed" : "live";
        lastAsOf = asOf;
        lastFetchedAt = fetchedAt;
        const hadError = lastStatusState === "stale";
        if (lastStatusState !== "live" || hadError) {
          lastStatusState = "live";
          lastErrorSignature = null;
          writeEvent({
            type: "status",
            symbol,
            timeframe,
            state: "live",
            freshness: streamFreshness,
            error: null,
            asOf,
            fetchedAt,
            occurredAt,
            aggregation: latest.aggregation,
          } satisfies ChartStreamStatusMessage);
        }
        const changed = bars.filter((bar) => {
          const signature = lastKnownBars.get(bar.timestampMs);
          return signature === undefined || signature !== barSignature(bar);
        });
        if (changed.length > 0 || hadError || !hasSentBars) {
          let toSendBars: Array<{
            readonly timestampMs: number;
            readonly open: string;
            readonly high: string;
            readonly low: string;
            readonly close: string;
            readonly volume: string;
          }>;
          if (!hasSentBars) {
            toSendBars = [
              {
                timestampMs: latestBar.timestampMs,
                open: latestBar.open,
                high: latestBar.high,
                low: latestBar.low,
                close: latestBar.close,
                volume: latestBar.volume,
              },
            ];
          } else {
            if (
              !changed.some((bar) => bar.timestampMs === latestBar.timestampMs)
            ) {
              changed.push(latestBar);
            }
            toSendBars = changed.slice(-5).map((bar) => ({
              timestampMs: bar.timestampMs,
              open: bar.open,
              high: bar.high,
              low: bar.low,
              close: bar.close,
              volume: bar.volume,
            }));
          }
          writeEvent({
            type: "bars",
            symbol,
            timeframe,
            bars: toSendBars,
            freshness: streamFreshness,
            asOf,
            fetchedAt,
            updateSnapshotId: snapshot.snapshotId,
            aggregation: latest.aggregation,
          });
          hasSentBars = true;
        }
        lastKnownBars = new Map(
          bars.map((bar) => [bar.timestampMs, barSignature(bar)]),
        );
      } catch (error) {
        if (closed) {
          return;
        }
        reportProviderError(error, safeIso(clock));
      } finally {
        polling = false;
        if (!closed) {
          schedulePoll();
        }
      }
    };

    heartbeatTimer = setInterval(() => {
      if (!closed && !raw.writableEnded && !raw.destroyed) {
        try {
          raw.write(": keep-alive\n\n");
        } catch {
          cleanup();
        }
      }
    }, DEFAULT_STREAM_HEARTBEAT_MS);
    heartbeatTimer.unref?.();

    raw.once("close", cleanup);
    request.raw.once("aborted", cleanup);
    void poll();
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
