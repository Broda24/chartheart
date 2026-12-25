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
} from "@chartheart/shared";
import {
  CHART_HISTORY_TIMEFRAME,
  fetchChartHistory,
} from "./chart-api";

const POLL_INTERVAL_MS = 10_000;

export function normalizeVelaTimeframe(
  timeframe: string,
): ChartHistoryTimeframe | null {
  const normalized = timeframe.trim().toLowerCase();
  if (normalized === "1h" || normalized === "60") {
    return "1h";
  }
  return null;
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

export interface ChartHistoryProviderOptions {
  readonly initialSnapshot: ChartHistoryResponse;
  readonly onSnapshot?: (snapshot: ChartHistoryResponse) => void;
}

/**
 * Vela DataProvider backed exclusively by Chartheart's authenticated,
 * server-validated chart history bridge. The browser never calls Coinbase
 * directly and never invents fallback bars.
 */
export function createChartHistoryProvider(
  options: ChartHistoryProviderOptions,
): DataProvider {
  let current = options.initialSnapshot;

  const loadSeries = async (
    ticker: string,
    timeframe: ChartHistoryTimeframe,
    range: BarRange,
  ): Promise<OHLCV[]> => {
    if (
      ticker === current.symbol &&
      timeframe === current.timeframe
    ) {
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
    const next = await fetchChartHistory(ticker, timeframe);
    current = next;
    options.onSnapshot?.(next);
    return filterChartBarsForRange(next.bars, range).map(toVelaBar);
  };

  return {
    info(): ProviderInfo {
      return {
        name: "coinbase",
        displayName: "Coinbase",
        requiresApiKey: false,
        supportedTimeframes: ["60"],
        capabilities: {
          enumerate: true,
          stream: true,
          symbolInfo: true,
        },
      };
    },
    listSymbols(): Promise<SymbolDescriptor[]> {
      return Promise.resolve([
        {
          ticker: current.symbol,
          description: current.name,
          type: current.assetClass,
        },
      ]);
    },
    getSymbolInfo(ticker: string): Promise<SymbolInfo | undefined> {
      if (ticker !== current.symbol) {
        return Promise.resolve(undefined);
      }
      return Promise.resolve({
        ticker,
        description: current.name,
        type: current.assetClass,
        currency: current.currency,
        timezone: "Etc/UTC",
        session: "24x7",
        mintick: Number(current.tickSize),
        timeframes: {
          finest: "60",
          default: "60",
          list: ["60"],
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
          finest: "60",
          default: "60",
        });
      }
      if (ticker !== current.symbol) {
        throw new DataUnavailableError({
          reason: "symbol",
          symbol: ticker,
          timeframe,
          finest: "60",
          default: "60",
        });
      }
      try {
        return await loadSeries(ticker, normalized ?? CHART_HISTORY_TIMEFRAME, range);
      } catch {
        return [];
      }
    },
    subscribe(
      ticker: string,
      timeframe: string,
      onBar: (bar: OHLCV) => void,
    ): () => void {
      const normalized = normalizeVelaTimeframe(timeframe);
      if (normalized === null || ticker !== current.symbol) {
        return () => undefined;
      }
      let stopped = false;
      let lastTime: number | null = null;
      const timer = setInterval(() => {
        if (stopped) {
          return;
        }
        void fetchChartHistory(ticker, normalized)
          .then((next) => {
            if (stopped) {
              return;
            }
            current = next;
            options.onSnapshot?.(next);
            const latest = next.bars[next.bars.length - 1];
            if (latest !== undefined && latest.timestampMs !== lastTime) {
              lastTime = latest.timestampMs;
              onBar(toVelaBar(latest));
            }
          })
          .catch(() => {
            // Keep the last validated chart; the next poll may recover.
          });
      }, POLL_INTERVAL_MS);
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },
  };
}
