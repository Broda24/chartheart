import {
  DataUnavailableError,
  type BarRange,
  type DataProvider,
  type OHLCV,
  type ProviderInfo,
  type SymbolDescriptor,
  type SymbolInfo,
} from "@luxalgo/vela";
import type {
  ChartBar,
  ChartHistoryResponse,
  ChartHistoryTimeframe,
  ChartRangePreset,
  ChartSymbolSource,
} from "@chartheart/shared";
import { catalogInstrumentFor } from "@chartheart/shared/catalog";
import {
  ALPACA_CHART_TIMEFRAMES,
  CHART_HISTORY_TIMEFRAMES,
  DEFAULT_CHART_RANGE_PRESET,
  applyChartStreamBars,
  applyChartStreamStatus,
  chartStreamUrl,
  fetchChartHistory,
  parseChartStreamMessage,
  searchChartSymbols,
  toVelaTimeframe,
  velaTimeframeToChartHistory,
} from "./chart-api";
import { ApiError } from "../api";
import {
  INITIAL_CHART_STREAM_STATE,
  type ChartFeedHub,
  type ChartStreamUiState,
} from "./chart-feed-hub";

function supportedChartTimeframes(
  source: ChartSymbolSource,
): readonly ChartHistoryTimeframe[] {
  return source === "alpaca" ? ALPACA_CHART_TIMEFRAMES : CHART_HISTORY_TIMEFRAMES;
}

function velaTimeframesForSource(source: ChartSymbolSource): string[] {
  return supportedChartTimeframes(source).map(toVelaTimeframe);
}

function isTimeframeSupported(
  source: ChartSymbolSource,
  timeframe: ChartHistoryTimeframe,
): boolean {
  return (supportedChartTimeframes(source) as readonly string[]).includes(
    timeframe,
  );
}

export function normalizeVelaTimeframe(
  timeframe: string,
): ChartHistoryTimeframe | null {
  return velaTimeframeToChartHistory(timeframe);
}

export function filterChartBarsForRange(
  bars: readonly ChartBar[],
  range: BarRange,
): readonly ChartBar[] {
  let filtered = bars.filter((bar) => {
    if (range.from !== undefined && bar.timestampMs < range.from) {
      return false;
    }
    if (range.to !== undefined && bar.timestampMs > range.to) {
      return false;
    }
    return true;
  });
  if (
    range.limit !== undefined &&
    Number.isInteger(range.limit) &&
    range.limit > 0 &&
    filtered.length > range.limit
  ) {
    filtered = filtered.slice(filtered.length - range.limit);
  }
  return filtered;
}

export function toVelaBar(bar: ChartBar): OHLCV {
  return {
    time: bar.timestampMs,
    open: Number(bar.open),
    high: Number(bar.high),
    low: Number(bar.low),
    close: Number(bar.close),
    volume: Number(bar.volume),
  };
}

export {
  INITIAL_CHART_STREAM_STATE,
  type ChartStreamConnectionState,
  type ChartStreamUiState,
} from "./chart-feed-hub";

export interface ChartHistoryProviderOptions {
  readonly initialSnapshot: ChartHistoryResponse;
  readonly rangePreset?: ChartRangePreset;
  readonly onSnapshot?: (snapshot: ChartHistoryResponse) => void;
  readonly onStreamState?: (state: ChartStreamUiState) => void;
  readonly hub?: ChartFeedHub;
}

function subscribeThroughHub(
  hub: ChartFeedHub,
  input: {
    readonly ticker: string;
    readonly normalized: ChartHistoryTimeframe;
    readonly onBar: (bar: OHLCV) => void;
    readonly getCurrent: () => ChartHistoryResponse;
    readonly setCurrent: (next: ChartHistoryResponse) => void;
    readonly onSnapshot: ((snapshot: ChartHistoryResponse) => void) | undefined;
    readonly onStreamState: ((state: ChartStreamUiState) => void) | undefined;
    readonly defaultRangePreset: ChartRangePreset;
    readonly fetchForBackfill: (
      symbol: string,
      timeframe: ChartHistoryTimeframe,
    ) => Promise<ChartHistoryResponse>;
  },
): () => void {
  let disposed = false;
  let stale = false;
  let streamState: ChartStreamUiState = {
    ...INITIAL_CHART_STREAM_STATE,
    connection: "connecting",
  };
  const emitState = (patch: Partial<ChartStreamUiState>): void => {
    streamState = { ...streamState, ...patch };
    input.onStreamState?.(streamState);
  };
  const updateCurrent = (next: ChartHistoryResponse): void => {
    if (disposed) {
      return;
    }
    input.setCurrent(next);
    input.onSnapshot?.(next);
  };
  const markStaleFailure = (message: string): void => {
    if (disposed) {
      return;
    }
    const current = input.getCurrent();
    updateCurrent({
      ...current,
      freshness: "stale",
      error: {
        code: "network_error",
        reason: "stream_disconnected",
        message,
        occurredAt: new Date().toISOString(),
        retryable: true,
      },
    });
  };
  const backfill = async (): Promise<void> => {
    try {
      const next = await input.fetchForBackfill(input.ticker, input.normalized);
      if (disposed) {
        return;
      }
      updateCurrent(next);
      const latest = next.bars[next.bars.length - 1];
      if (latest !== undefined) {
        input.onBar(toVelaBar(latest));
      }
    } catch (error) {
      if (disposed) {
        return;
      }
      const message =
        error instanceof ApiError
          ? error.message
          : "Chart history backfill failed after reconnect.";
      const current = input.getCurrent();
      updateCurrent({
        ...current,
        freshness: "stale",
        error: {
          code: "network_error",
          reason: "backfill_failed",
          message,
          occurredAt: new Date().toISOString(),
          retryable: true,
        },
      });
      emitState({
        connection: "stale",
        error: message,
      });
    }
  };
  const startStream = (): () => void =>
    hub.subscribeStream(input.ticker, input.normalized, {
      onMessage: (_eventType, message) => {
        if (disposed) {
          return;
        }
        const current = input.getCurrent();
        if (message.type === "status") {
          const wasStale = stale || current.freshness === "stale";
          const next = applyChartStreamStatus(current, message);
          if (next === null) {
            emitState({
              connection: "error",
              protocolError: "Stream status did not match the active chart series.",
            });
            return;
          }
          updateCurrent(next);
          if (message.state === "stale") {
            stale = true;
            return;
          }
          stale = false;
          if (wasStale) {
            void backfill();
          }
          return;
        }
        const next = applyChartStreamBars(current, message);
        if (next === null) {
          emitState({
            connection: "error",
            protocolError: "Stream bar update did not match the active chart series.",
          });
          return;
        }
        stale = false;
        updateCurrent(next);
        for (const bar of message.bars) {
          input.onBar(toVelaBar(bar));
        }
      },
      onTransportError: (message) => {
        if (disposed) {
          return;
        }
        stale = true;
        markStaleFailure(message);
      },
      onStreamState: (next) => {
        if (disposed) {
          return;
        }
        emitState({ ...next });
      },
    });
  if (
    input.ticker === input.getCurrent().symbol &&
    input.normalized === input.getCurrent().timeframe
  ) {
    return startStream();
  }
  emitState({ connection: "connecting", reconnectAttempt: 0 });
  let unsubscribe: (() => void) | null = null;
  void hub
    .fetchHistory(input.ticker, input.normalized, input.defaultRangePreset)
    .then((next) => {
      if (disposed) {
        return;
      }
      input.setCurrent(next);
      input.onSnapshot?.(next);
      unsubscribe = startStream();
    })
    .catch((error: unknown) => {
      if (disposed) {
        return;
      }
      emitState({
        connection: "error",
        error:
          error instanceof ApiError
            ? error.message
            : "Chart history could not be loaded for the stream.",
      });
    });
  return () => {
    disposed = true;
    unsubscribe?.();
  };
}

/**
 * Vela DataProvider backed exclusively by Chartheart's authenticated,
 * server-validated chart history, symbol search and live SSE bridge. The
 * browser never calls Coinbase directly and never invents fallback bars.
 */
export function createChartHistoryProvider(
  options: ChartHistoryProviderOptions,
): DataProvider {
  let current = options.initialSnapshot;
  const defaultRangePreset: ChartRangePreset =
    options.rangePreset ??
    current.coverage.rangePreset ??
    DEFAULT_CHART_RANGE_PRESET;

  const loadSeries = async (
    ticker: string,
    timeframe: ChartHistoryTimeframe,
    range: BarRange,
    rangePreset: ChartRangePreset = defaultRangePreset,
  ): Promise<OHLCV[]> => {
    if (ticker === current.symbol && timeframe === current.timeframe) {
      const earliest = current.bars[0]?.timestampMs;
      if (
        earliest !== undefined &&
        range.to !== undefined &&
        range.to < earliest
      ) {
        return [];
      }
      return filterChartBarsForRange(current.bars, range).map(toVelaBar);
    }
    try {
      const next =
        options.hub === undefined
          ? await fetchChartHistory(ticker, timeframe, rangePreset)
          : await options.hub.fetchHistory(ticker, timeframe, rangePreset);
      current = next;
      options.onSnapshot?.(next);
      return filterChartBarsForRange(next.bars, range).map(toVelaBar);
    } catch (error) {
      if (error instanceof ApiError && error.code === "unsupported_symbol") {
        throw new DataUnavailableError({
          reason: "symbol",
          symbol: ticker,
          timeframe,
          finest: toVelaTimeframe("5m"),
          default: toVelaTimeframe("1h"),
        });
      }
      if (error instanceof ApiError && error.code === "unsupported_timeframe") {
        throw new DataUnavailableError({
          reason: "timeframe",
          symbol: ticker,
          timeframe,
          finest: toVelaTimeframe("5m"),
          default: toVelaTimeframe("1h"),
        });
      }
      if (error instanceof ApiError) {
        return [];
      }
      return [];
    }
  };

  return {
    info(): ProviderInfo {
      const source = current.source === "alpaca" ? "alpaca" : "coinbase";
      return {
        name: source,
        displayName: current.venue,
        requiresApiKey: source === "alpaca",
        supportedTimeframes: velaTimeframesForSource(source),
        capabilities: {
          enumerate: true,
          stream: true,
          symbolInfo: true,
        },
      };
    },
    async listSymbols(): Promise<SymbolDescriptor[]> {
      const symbols: SymbolDescriptor[] = [
        {
          ticker: current.symbol,
          description: current.name,
          type: current.assetClass,
        },
      ];
      const seen = new Set([current.symbol]);
      try {
        const result = await searchChartSymbols("", { limit: 50 });
        for (const item of result.symbols) {
          if (seen.has(item.symbol)) {
            continue;
          }
          seen.add(item.symbol);
          symbols.push({
            ticker: item.symbol,
            description: item.name,
            type: item.assetClass,
          });
        }
      } catch {
        // Keep at least the current validated symbol so the active chart
        // resolves; the host search control retries on demand.
      }
      return symbols;
    },
    getSymbolInfo(ticker: string): Promise<SymbolInfo | undefined> {
      if (!/^[A-Z0-9][A-Z0-9._/-]{1,31}$/.test(ticker)) {
        return Promise.resolve(undefined);
      }
      const isCurrent = ticker === current.symbol;
      const catalog = isCurrent ? null : catalogInstrumentFor(ticker);
      const source: ChartSymbolSource = isCurrent
        ? current.source === "alpaca"
          ? "alpaca"
          : "coinbase"
        : catalog?.source === "alpaca" || ticker.includes("-") === false
          ? "alpaca"
          : "coinbase";
      const type = isCurrent
        ? current.assetClass
        : (catalog?.assetClass ??
            (source === "alpaca" ? "us_equity" : "crypto"));
      const currency = isCurrent
        ? current.currency
        : (catalog?.currency ?? "USD");
      const tickSize = isCurrent
        ? current.tickSize
        : (catalog?.tickSize ?? "0.01");
      const description = isCurrent
        ? current.name
        : (catalog?.name ?? ticker);
      const timeframes = velaTimeframesForSource(source);
      return Promise.resolve({
        ticker,
        description,
        type,
        currency,
        timezone: source === "alpaca" ? "America/New_York" : "Etc/UTC",
        session: source === "alpaca" ? "0930-1600" : "24x7",
        mintick: Number(tickSize),
        timeframes: {
          finest: timeframes[0] ?? toVelaTimeframe("1h"),
          default: toVelaTimeframe("1h"),
          list: timeframes,
        },
        volume: true,
      });
    },
    async getBars(
      ticker: string,
      timeframe: string,
      range: BarRange,
    ): Promise<OHLCV[]> {
      const normalized = normalizeVelaTimeframe(timeframe);
      if (normalized === null) {
        throw new DataUnavailableError({
          reason: "timeframe",
          symbol: ticker,
          timeframe,
          finest: toVelaTimeframe("5m"),
          default: toVelaTimeframe("1h"),
        });
      }
      if (!/^[A-Z0-9][A-Z0-9._/-]{1,31}$/.test(ticker)) {
        throw new DataUnavailableError({
          reason: "symbol",
          symbol: ticker,
          timeframe,
          finest: toVelaTimeframe("5m"),
          default: toVelaTimeframe("1h"),
        });
      }
      const catalog = catalogInstrumentFor(ticker);
      const source: ChartSymbolSource =
        ticker === current.symbol
          ? current.source === "alpaca"
            ? "alpaca"
            : "coinbase"
          : catalog?.source === "alpaca" || !ticker.includes("-")
            ? "alpaca"
            : "coinbase";
      if (!isTimeframeSupported(source, normalized)) {
        throw new DataUnavailableError({
          reason: "timeframe",
          symbol: ticker,
          timeframe,
          finest: velaTimeframesForSource(source)[0] ?? toVelaTimeframe("5m"),
          default: toVelaTimeframe("1h"),
        });
      }
      return loadSeries(ticker, normalized, range);
    },
    subscribe(
      ticker: string,
      timeframe: string,
      onBar: (bar: OHLCV) => void,
    ): () => void {
      const normalized = normalizeVelaTimeframe(timeframe);
      if (normalized === null) {
        return () => undefined;
      }
      const hub = options.hub;
      if (hub !== undefined) {
        return subscribeThroughHub(hub, {
          ticker,
          normalized,
          onBar,
          getCurrent: () => current,
          setCurrent: (next) => {
            current = next;
          },
          onSnapshot: options.onSnapshot,
          onStreamState: options.onStreamState,
          defaultRangePreset,
          fetchForBackfill: (symbol, seriesTimeframe) =>
            hub.fetchHistory(symbol, seriesTimeframe, defaultRangePreset, {
              force: true,
            }),
        });
      }
      let disposed = false;
      let source: EventSource | null = null;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let reconnectAttempt = 0;
      let stale = false;
      let disconnected = false;
      let streamState: ChartStreamUiState = {
        ...INITIAL_CHART_STREAM_STATE,
        connection: "connecting",
      };

      const emitState = (patch: Partial<ChartStreamUiState>): void => {
        streamState = { ...streamState, ...patch };
        options.onStreamState?.(streamState);
      };

      const updateCurrent = (next: ChartHistoryResponse | null): void => {
        if (next === null || disposed) {
          return;
        }
        current = next;
        options.onSnapshot?.(next);
      };

      const markStaleFailure = (message: string): void => {
        if (disposed) {
          return;
        }
        const occurredAt = new Date().toISOString();
        updateCurrent({
          ...current,
          freshness: "stale",
          error: {
            code: "network_error",
            reason: "stream_disconnected",
            message,
            occurredAt,
            retryable: true,
          },
        });
      };

      const backfill = async (): Promise<void> => {
        try {
          const next = await fetchChartHistory(
            current.symbol,
            normalized,
            defaultRangePreset,
          );
          if (disposed) {
            return;
          }
          current = next;
          options.onSnapshot?.(next);
          const latest = next.bars[next.bars.length - 1];
          if (latest !== undefined) {
            onBar(toVelaBar(latest));
          }
        } catch (error) {
          if (disposed) {
            return;
          }
          const message =
            error instanceof ApiError
              ? error.message
              : "Chart history backfill failed after reconnect.";
          updateCurrent({
            ...current,
            freshness: "stale",
            error: {
              code: "network_error",
              reason: "backfill_failed",
              message,
              occurredAt: new Date().toISOString(),
              retryable: true,
            },
          });
          emitState({
            connection: "stale",
            error: message,
          });
        }
      };

      const handleEvent = (eventType: string, rawData: unknown): void => {
        if (disposed || typeof rawData !== "string") {
          return;
        }
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawData) as unknown;
        } catch {
          emitState({
            connection: "error",
            protocolError: "Stream message was not valid JSON and was rejected.",
          });
          return;
        }
        const message = parseChartStreamMessage(parsedJson);
        if (message === null) {
          emitState({
            connection: "error",
            protocolError: `Rejected invalid ${eventType} stream message.`,
          });
          return;
        }
        if (message.type === "status") {
          const wasStale =
            stale || disconnected || current.freshness === "stale";
          const next = applyChartStreamStatus(current, message);
          if (next === null) {
            emitState({
              connection: "error",
              protocolError: "Stream status did not match the active chart series.",
            });
            return;
          }
          updateCurrent(next);
          if (message.state === "stale") {
            stale = true;
            emitState({
              connection: "stale",
              error: message.error?.message ?? "Provider error.",
              protocolError: null,
              updatedAt: message.occurredAt,
            });
            return;
          }
          stale = false;
          disconnected = false;
          reconnectAttempt = 0;
          emitState({
            connection: "live",
            error: null,
            protocolError: null,
            updatedAt: message.fetchedAt,
            reconnectAttempt: 0,
          });
          if (wasStale) {
            void backfill();
          }
          return;
        }
        const next = applyChartStreamBars(current, message);
        if (next === null) {
          emitState({
            connection: "error",
            protocolError: "Stream bar update did not match the active chart series.",
          });
          return;
        }
        stale = false;
        disconnected = false;
        reconnectAttempt = 0;
        updateCurrent(next);
        emitState({
          connection: "live",
          error: null,
          protocolError: null,
          updateSnapshotId: message.updateSnapshotId,
          updatedAt: message.fetchedAt,
          reconnectAttempt: 0,
        });
        for (const bar of message.bars) {
          onBar(toVelaBar(bar));
        }
      };

      const scheduleReconnect = (): void => {
        if (disposed || reconnectTimer !== null) {
          return;
        }
        reconnectAttempt += 1;
        const delay = Math.min(500 * 2 ** Math.min(reconnectAttempt - 1, 4), 8_000);
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connect();
        }, delay);
      };

      const connect = (): void => {
        if (disposed) {
          return;
        }
        emitState({
          connection: disconnected || stale ? "reconnecting" : "connecting",
          reconnectAttempt,
        });
        let eventSource: EventSource;
        try {
          eventSource = new EventSource(chartStreamUrl(current.symbol, normalized));
        } catch {
          disconnected = true;
          markStaleFailure("Chart stream could not be opened; reconnecting.");
          emitState({
            connection: "reconnecting",
            error: "Chart stream could not be opened; reconnecting.",
          });
          scheduleReconnect();
          return;
        }
        source = eventSource;
        const listener = (eventType: string) => (event: Event): void => {
          if (source !== eventSource) {
            return;
          }
          const messageEvent = event as MessageEvent<unknown>;
          handleEvent(eventType, messageEvent.data);
        };
        eventSource.addEventListener("status", listener("status"));
        eventSource.addEventListener("bars", listener("bars"));
        eventSource.onerror = () => {
          if (disposed || source !== eventSource) {
            return;
          }
          source = null;
          disconnected = true;
          try {
            eventSource.close();
          } catch {
            // The connection is already closed.
          }
          markStaleFailure("Chart stream disconnected; reconnecting for live updates.");
          emitState({
            connection: "reconnecting",
            error: "Chart stream disconnected; reconnecting for live updates.",
            updatedAt: new Date().toISOString(),
            reconnectAttempt,
          });
          scheduleReconnect();
        };
      };

      if (ticker === current.symbol && normalized === current.timeframe) {
        connect();
      } else {
        emitState({ connection: "connecting", reconnectAttempt: 0 });
        void fetchChartHistory(ticker, normalized, defaultRangePreset)
          .then((next) => {
            if (disposed) {
              return;
            }
            current = next;
            options.onSnapshot?.(next);
            connect();
          })
          .catch((error: unknown) => {
            if (disposed) {
              return;
            }
            emitState({
              connection: "error",
              error:
                error instanceof ApiError
                  ? error.message
                  : "Chart history could not be loaded for the stream.",
            });
          });
      }
      return () => {
        disposed = true;
        if (reconnectTimer !== null) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        if (source !== null) {
          try {
            source.close();
          } catch {
            // Already closed.
          }
          source = null;
        }
      };
    },
    resolveSymbolIcon(): string | undefined {
      return undefined;
    },
  };
}
