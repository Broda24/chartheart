import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DataUnavailableError } from "@luxalgo/vela";
import { ChartControls } from "../src/chart/ChartControls";
import {
  ChartEmptyPanel,
  ChartErrorPanel,
  ChartLoadingPanel,
} from "../src/chart/ChartStatePanel";
import {
  applyChartStreamBars,
  applyChartStreamStatus,
  parseChartHistoryResponse,
  parseChartStreamMessage,
  parseChartSymbolSearchResponse,
} from "../src/chart/chart-api";
import {
  createChartHistoryProvider,
  filterChartBarsForRange,
  normalizeVelaTimeframe,
  toVelaBar,
} from "../src/chart/vela-provider";
import { chartheartVelaTheme } from "../src/chart/vela-theme";

const T1 = Date.parse("2026-12-25T09:00:00.000Z");
const T0 = T1 - 3_600_000;
const T2 = T1 + 3_600_000;
const T_OLD = T0 - 3_600_000;

const aggregation = {
  aggregated: false,
  sourceTimeframe: "1h",
  providerGranularitySeconds: 3_600,
  label: "Coinbase 1h candles",
} as const;

const readyResponse = {
  status: "ready",
  generatedAt: "2026-12-25T10:00:00.000Z",
  symbol: "BTC-USD",
  name: "Bitcoin",
  assetClass: "crypto",
  precision: 2,
  currency: "USD",
  tickSize: "0.01",
  timeframe: "1h",
  aggregation,
  coverage: {
    rangePreset: "1M",
    requestedBars: 2,
    returnedBars: 2,
    truncated: false,
    earliestTimestampMs: T0,
    latestTimestampMs: T1,
  },
  source: "coinbase",
  sourceLabel: "Coinbase",
  venue: "Coinbase",
  delayTier: "real-time",
  freshness: "live",
  asOf: "2026-12-25T09:00:00.000Z",
  fetchedAt: "2026-12-25T10:00:00.000Z",
  staleAfterMs: 3_630_000,
  snapshotId: `sha256:${"a".repeat(64)}`,
  snapshotHash: "b".repeat(64),
  dataOrigin: "provider",
  demoLabel: null,
  bars: [
    {
      timestampMs: T0,
      open: "95000.00",
      high: "95000.00",
      low: "94500.00",
      close: "95000.00",
      volume: "100",
    },
    {
      timestampMs: T1,
      open: "95000.00",
      high: "96500.00",
      low: "95000.00",
      close: "96123.45",
      volume: "124",
    },
  ],
  error: null,
} as const;

const emptyResponse = {
  ...readyResponse,
  status: "empty",
  coverage: {
    rangePreset: "1M",
    requestedBars: 720,
    returnedBars: 0,
    truncated: false,
    earliestTimestampMs: null,
    latestTimestampMs: null,
  },
  freshness: "missing",
  asOf: null,
  fetchedAt: null,
  snapshotId: null,
  snapshotHash: null,
  bars: [],
} as const;

const liveStatusMessage = {
  type: "status",
  symbol: "BTC-USD",
  timeframe: "1h",
  state: "live",
  freshness: "live",
  error: null,
  asOf: "2026-12-25T09:00:00.000Z",
  fetchedAt: "2026-12-25T10:00:01.000Z",
  occurredAt: "2026-12-25T10:00:01.000Z",
  aggregation,
} as const;

const staleStatusMessage = {
  ...liveStatusMessage,
  state: "stale",
  freshness: "stale",
  error: {
    code: "provider_http_error",
    reason: "http_status",
    message: "Coinbase returned HTTP 503 for BTC-USD chart history.",
    occurredAt: "2026-12-25T10:00:02.000Z",
    retryable: true,
  },
} as const;

const barsMessage = {
  type: "bars",
  symbol: "BTC-USD",
  timeframe: "1h",
  bars: [
    {
      timestampMs: T2,
      open: "96123.45",
      high: "96150.00",
      low: "96100.00",
      close: "96140.00",
      volume: "125",
    },
  ],
  freshness: "live",
  asOf: "2026-12-25T10:00:00.000Z",
  fetchedAt: "2026-12-25T10:00:01.000Z",
  updateSnapshotId: `sha256:${"c".repeat(64)}`,
  aggregation,
} as const;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

class FakeEventSource {
  static readonly instances: FakeEventSource[] = [];
  readonly url: string;
  readonly listeners = new Map<string, Array<(event: Event) => void>>();
  onerror: ((event: Event) => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  emit(type: string, data: unknown): void {
    const event = { data } as MessageEvent;
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  emitError(): void {
    this.onerror?.(new Event("error"));
  }

  close(): void {
    this.closed = true;
  }
}

describe("chart history response parser", () => {
  it("accepts validated ready and empty responses with aggregation and coverage metadata", () => {
    const ready = parseChartHistoryResponse(readyResponse);
    expect(ready).not.toBeNull();
    expect(ready?.status).toBe("ready");
    expect(ready?.bars).toHaveLength(2);
    expect(ready?.bars[1]?.close).toBe("96123.45");
    expect(ready?.venue).toBe("Coinbase");
    expect(ready?.timeframe).toBe("1h");
    expect(ready?.aggregation).toEqual({
      aggregated: false,
      sourceTimeframe: "1h",
      providerGranularitySeconds: 3_600,
      label: "Coinbase 1h candles",
    });
    expect(ready?.coverage).toMatchObject({
      rangePreset: "1M",
      requestedBars: 2,
      returnedBars: 2,
      truncated: false,
    });

    const empty = parseChartHistoryResponse(emptyResponse);
    expect(empty).not.toBeNull();
    expect(empty?.status).toBe("empty");
    expect(empty?.bars).toHaveLength(0);
  });

  it("rejects malformed bars, OHLC violations, coverage mismatches, bad aggregation and non-canonical decimals", () => {
    expect(parseChartHistoryResponse(null)).toBeNull();
    expect(
      parseChartHistoryResponse({ ...readyResponse, timeframe: "1y" }),
    ).toBeNull();
    expect(
      parseChartHistoryResponse({
        ...readyResponse,
        bars: [{ ...readyResponse.bars[0], open: "-1" }],
      }),
    ).toBeNull();
    expect(
      parseChartHistoryResponse({
        ...readyResponse,
        bars: [{ ...readyResponse.bars[0], high: "94000.00" }],
      }),
    ).toBeNull();
    expect(
      parseChartHistoryResponse({
        ...readyResponse,
        bars: [{ ...readyResponse.bars[0], low: "96000.00" }],
      }),
    ).toBeNull();
    expect(
      parseChartHistoryResponse({
        ...readyResponse,
        bars: [{ ...readyResponse.bars[0], timestampMs: 1.5 }],
      }),
    ).toBeNull();
    expect(
      parseChartHistoryResponse({
        ...readyResponse,
        bars: [readyResponse.bars[1], readyResponse.bars[0]],
        coverage: {
          ...readyResponse.coverage,
          earliestTimestampMs: readyResponse.bars[1].timestampMs,
          latestTimestampMs: readyResponse.bars[0].timestampMs,
        },
      }),
    ).toBeNull();
    expect(
      parseChartHistoryResponse({
        ...readyResponse,
        aggregation: {
          aggregated: true,
          sourceTimeframe: "1h",
          providerGranularitySeconds: null,
          label: "Aggregated from Coinbase 1h candles",
        },
      }),
    ).toBeNull();
    expect(
      parseChartHistoryResponse({
        ...readyResponse,
        coverage: { ...readyResponse.coverage, returnedBars: 3 },
      }),
    ).toBeNull();
    expect(
      parseChartHistoryResponse({
        ...readyResponse,
        coverage: {
          ...readyResponse.coverage,
          requestedBars: 1,
          returnedBars: 2,
        },
      }),
    ).toBeNull();
    expect(
      parseChartHistoryResponse({
        ...readyResponse,
        extraField: true,
      }),
    ).toBeNull();
    expect(
      parseChartHistoryResponse({ ...emptyResponse, bars: readyResponse.bars }),
    ).toBeNull();
    expect(
      parseChartHistoryResponse({ ...readyResponse, bars: [] }),
    ).toBeNull();
    expect(
      parseChartHistoryResponse({
        ...readyResponse,
        error: {
          code: "unknown",
          reason: "x",
          message: "x",
          occurredAt: "2026-12-25T10:00:00.000Z",
          retryable: false,
        },
      }),
    ).toBeNull();
  });

  it("parses symbol search responses and stream messages with strict validation", () => {
    const search = parseChartSymbolSearchResponse({
      query: "ltc",
      source: "coinbase",
      venue: "Coinbase",
      fetchedAt: "2026-12-25T10:00:00.000Z",
      symbols: [
        {
          symbol: "LTC-USD",
          name: "Litecoin",
          base: "LTC",
          quote: "USD",
          assetClass: "crypto",
          precision: 2,
          currency: "USD",
          tickSize: "0.01",
          source: "coinbase",
          venue: "Coinbase",
          delayTier: "real-time",
          supportedTimeframes: [
            "5m",
            "15m",
            "1h",
            "2h",
            "4h",
            "6h",
            "12h",
            "1d",
          ],
          tradable: true,
        },
      ],
      providers: [
        { id: "coinbase", venue: "Coinbase", state: "ready", error: null },
        {
          id: "alpaca",
          venue: "Alpaca",
          state: "gap",
          error: {
            code: "missing_credentials",
            reason: "not_configured",
            message: "Alpaca API key ID and API secret are not configured.",
            occurredAt: "2026-12-25T10:00:00.000Z",
            retryable: false,
          },
        },
      ],
      truncated: false,
      error: null,
    });
    expect(search?.symbols[0]?.symbol).toBe("LTC-USD");
    expect(search?.providers[1]).toMatchObject({
      id: "alpaca",
      state: "gap",
    });

    const mixed = parseChartSymbolSearchResponse({
      ...search,
      query: "a",
      source: "mixed",
      venue: "Multiple venues",
      symbols: [
        ...(search?.symbols ?? []),
        {
          symbol: "AAPL",
          name: "Apple",
          base: "AAPL",
          quote: "USD",
          assetClass: "us_equity",
          precision: 2,
          currency: "USD",
          tickSize: "0.01",
          source: "alpaca",
          venue: "Alpaca",
          delayTier: "real-time",
          supportedTimeframes: ["5m", "15m", "1h", "1d"],
          tradable: true,
        },
      ],
    });
    expect(mixed?.symbols.map((entry) => entry.source)).toEqual([
      "coinbase",
      "alpaca",
    ]);
    expect(mixed?.symbols[1]?.supportedTimeframes).toEqual([
      "5m",
      "15m",
      "1h",
      "1d",
    ]);
    expect(
      parseChartSymbolSearchResponse({
        query: "x",
        source: "coinbase",
        venue: "Coinbase",
        fetchedAt: null,
        symbols: [{ symbol: "BAD SYMBOL", name: "Bad" }],
        providers: [],
        truncated: false,
        error: null,
      }),
    ).toBeNull();
    expect(
      parseChartSymbolSearchResponse({
        ...search,
        providers: [
          { id: "alpaca", venue: "Alpaca", state: "gap", error: null },
        ],
      }),
    ).toBeNull();
    expect(
      parseChartSymbolSearchResponse({
        ...search,
        symbols: [
          {
            ...search?.symbols[0],
            supportedTimeframes: [],
          },
        ],
      }),
    ).toBeNull();

    expect(parseChartStreamMessage(liveStatusMessage)).toMatchObject({
      type: "status",
      state: "live",
    });
    expect(parseChartStreamMessage(staleStatusMessage)).toMatchObject({
      type: "status",
      state: "stale",
      error: { code: "provider_http_error" },
    });
    expect(parseChartStreamMessage(barsMessage)).toMatchObject({
      type: "bars",
      bars: [{ close: "96140.00" }],
    });
    expect(
      parseChartStreamMessage({
        ...liveStatusMessage,
        symbol: "AAPL",
        freshness: "delayed",
      }),
    ).toMatchObject({
      type: "status",
      state: "live",
      freshness: "delayed",
    });
    expect(
      parseChartStreamMessage({
        ...barsMessage,
        symbol: "AAPL",
        freshness: "delayed",
      }),
    ).toMatchObject({
      type: "bars",
      freshness: "delayed",
    });
    expect(
      parseChartStreamMessage({
        ...barsMessage,
        freshness: "stale",
      }),
    ).toBeNull();
    expect(
      parseChartStreamMessage({
        ...liveStatusMessage,
        state: "stale",
      }),
    ).toBeNull();
    expect(
      parseChartStreamMessage({
        ...staleStatusMessage,
        error: null,
      }),
    ).toBeNull();
    expect(
      parseChartStreamMessage({
        ...barsMessage,
        bars: [
          barsMessage.bars[0],
          { ...barsMessage.bars[0], close: "96141.00" },
        ],
      }),
    ).toBeNull();
    expect(
      parseChartStreamMessage({
        ...barsMessage,
        bars: [{ ...barsMessage.bars[0], high: "1.00" }],
      }),
    ).toBeNull();
    expect(
      parseChartStreamMessage({
        ...barsMessage,
        asOf: "2026-12-25T09:00:00.000Z",
      }),
    ).toBeNull();
    expect(parseChartStreamMessage({ type: "bars" })).toBeNull();
  });
});

describe("chart stream snapshot application", () => {
  it("marks cached bars stale on provider errors and clears the error on live status", () => {
    const parsed = parseChartHistoryResponse(readyResponse);
    if (parsed === null) {
      throw new Error("Expected valid ready fixture");
    }
    const stale = applyChartStreamStatus(parsed, {
      type: "status",
      symbol: "BTC-USD",
      timeframe: "1h",
      state: "stale",
      freshness: "stale",
      error: staleStatusMessage.error,
      asOf: parsed.asOf,
      fetchedAt: parsed.fetchedAt,
      occurredAt: "2026-12-25T10:00:02.000Z",
      aggregation,
    });
    expect(stale).not.toBeNull();
    if (stale === null) {
      throw new Error("Expected stale chart snapshot");
    }
    expect(stale).toMatchObject({
      freshness: "stale",
      error: { code: "provider_http_error" },
    });
    expect(stale.bars).toEqual(parsed.bars);
    expect(stale.snapshotId).toBe(parsed.snapshotId);

    const live = applyChartStreamStatus(stale, {
      type: "status",
      symbol: "BTC-USD",
      timeframe: "1h",
      state: "live",
      freshness: "live",
      error: null,
      asOf: "2026-12-25T09:00:00.000Z",
      fetchedAt: "2026-12-25T10:00:03.000Z",
      occurredAt: "2026-12-25T10:00:03.000Z",
      aggregation,
    });
    expect(live).toMatchObject({
      freshness: "live",
      error: null,
      fetchedAt: "2026-12-25T10:00:03.000Z",
    });
    expect(
      applyChartStreamStatus(parsed, {
        ...liveStatusMessage,
        symbol: "ETH-USD",
      }),
    ).toBeNull();
  });

  it("replaces forming candles, appends new bars and rejects unseen older or mismatched bars", () => {
    const parsed = parseChartHistoryResponse(readyResponse);
    if (parsed === null) {
      throw new Error("Expected valid ready fixture");
    }
    const updatedBar = {
      timestampMs: T1,
      open: "95000.00",
      high: "96600.00",
      low: "95000.00",
      close: "96500.00",
      volume: "150",
    };
    const updated = applyChartStreamBars(parsed, {
      type: "bars",
      symbol: "BTC-USD",
      timeframe: "1h",
      bars: [updatedBar],
      freshness: "live",
      asOf: new Date(updatedBar.timestampMs).toISOString(),
      fetchedAt: "2026-12-25T10:00:05.000Z",
      updateSnapshotId: barsMessage.updateSnapshotId,
      aggregation,
    });
    expect(updated).not.toBeNull();
    expect(updated?.bars).toHaveLength(2);
    expect(updated?.bars[1]?.close).toBe("96500.00");
    expect(updated?.bars[1]?.high).toBe("96600.00");

    expect(updated).not.toBeNull();
    if (updated === null) {
      throw new Error("Expected updated chart snapshot");
    }
    const appendedBar = {
      timestampMs: T2,
      open: "96500.00",
      high: "96700.00",
      low: "96400.00",
      close: "96650.00",
      volume: "120",
    };
    const appended = applyChartStreamBars(updated, {
      type: "bars",
      symbol: "BTC-USD",
      timeframe: "1h",
      bars: [appendedBar],
      freshness: "live",
      asOf: new Date(appendedBar.timestampMs).toISOString(),
      fetchedAt: "2026-12-25T10:00:06.000Z",
      updateSnapshotId: barsMessage.updateSnapshotId,
      aggregation,
    });
    expect(appended?.bars).toHaveLength(3);
    expect(appended?.bars.at(-1)?.timestampMs).toBe(appendedBar.timestampMs);
    expect(appended?.coverage).toMatchObject({
      requestedBars: 3,
      returnedBars: 3,
      earliestTimestampMs: T0,
      latestTimestampMs: appendedBar.timestampMs,
    });
    expect(appended?.asOf).toBe(
      new Date(appendedBar.timestampMs).toISOString(),
    );
    expect(appended?.freshness).toBe("live");
    expect(appended?.error).toBeNull();
    expect(appended?.snapshotId).toBe(parsed.snapshotId);

    expect(
      applyChartStreamBars(parsed, {
        type: "bars",
        symbol: "BTC-USD",
        timeframe: "1h",
        bars: [
          {
            timestampMs: T_OLD,
            open: "95000.00",
            high: "95000.00",
            low: "94500.00",
            close: "95000.00",
            volume: "100",
          },
        ],
        freshness: "live",
        asOf: new Date(T_OLD).toISOString(),
        fetchedAt: "2026-12-25T10:00:07.000Z",
        updateSnapshotId: barsMessage.updateSnapshotId,
        aggregation,
      }),
    ).toBeNull();
    expect(
      applyChartStreamBars(parsed, {
        ...barsMessage,
        bars: [...barsMessage.bars],
        timeframe: "4h",
      }),
    ).toBeNull();
  });
});

describe("Vela chart history provider adapter", () => {
  it("maps canonical bars to Vela OHLCV, timeframes and filters ranges without synthesizing bars", () => {
    expect(normalizeVelaTimeframe("1h")).toBe("1h");
    expect(normalizeVelaTimeframe("60")).toBe("1h");
    expect(normalizeVelaTimeframe("1d")).toBe("1d");
    expect(normalizeVelaTimeframe("D")).toBe("1d");
    expect(normalizeVelaTimeframe("240")).toBe("4h");
    expect(normalizeVelaTimeframe("12h")).toBe("12h");
    expect(normalizeVelaTimeframe("M")).toBeNull();
    expect(normalizeVelaTimeframe("1y")).toBeNull();
    expect(toVelaBar(readyResponse.bars[1])).toEqual({
      time: T1,
      open: 95000,
      high: 96500,
      low: 95000,
      close: 96123.45,
      volume: 124,
    });
    expect(
      filterChartBarsForRange([...readyResponse.bars], { limit: 1 }).map(
        (bar) => bar.close,
      ),
    ).toEqual(["96123.45"]);
    expect(
      filterChartBarsForRange([...readyResponse.bars], {
        to: T0,
      }).map((bar) => bar.close),
    ).toEqual(["95000.00"]);
    expect(
      filterChartBarsForRange([...readyResponse.bars], {
        from: T2,
      }),
    ).toHaveLength(0);
  });

  it("serves preloaded validated bars, search-backed symbols, supported timeframes and refuses unsupported timeframes", async () => {
    const parsed = parseChartHistoryResponse(readyResponse);
    expect(parsed).not.toBeNull();
    if (parsed === null) {
      throw new Error("Expected valid ready fixture");
    }
    const searchResponse = {
      query: "",
      source: "coinbase",
      venue: "Coinbase",
      fetchedAt: "2026-12-25T10:00:00.000Z",
      symbols: [
        {
          symbol: "BTC-USD",
          name: "Bitcoin",
          base: "BTC",
          quote: "USD",
          assetClass: "crypto",
          precision: 2,
          currency: "USD",
          tickSize: "0.01",
          source: "coinbase",
          venue: "Coinbase",
          delayTier: "real-time",
          supportedTimeframes: [
            "5m",
            "15m",
            "1h",
            "2h",
            "4h",
            "6h",
            "12h",
            "1d",
          ],
          tradable: true,
        },
        {
          symbol: "LTC-USD",
          name: "Litecoin",
          base: "LTC",
          quote: "USD",
          assetClass: "crypto",
          precision: 2,
          currency: "USD",
          tickSize: "0.01",
          source: "coinbase",
          venue: "Coinbase",
          delayTier: "real-time",
          supportedTimeframes: [
            "5m",
            "15m",
            "1h",
            "2h",
            "4h",
            "6h",
            "12h",
            "1d",
          ],
          tradable: true,
        },
        {
          symbol: "AAPL",
          name: "Apple",
          base: "AAPL",
          quote: "USD",
          assetClass: "us_equity",
          precision: 2,
          currency: "USD",
          tickSize: "0.01",
          source: "alpaca",
          venue: "Alpaca",
          delayTier: "real-time",
          supportedTimeframes: ["5m", "15m", "1h", "1d"],
          tradable: true,
        },
      ],
      providers: [
        { id: "coinbase", venue: "Coinbase", state: "ready", error: null },
        { id: "alpaca", venue: "Alpaca", state: "ready", error: null },
      ],
      truncated: false,
      error: null,
    };
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.startsWith("/api/market/chart/symbols")) {
        return new Response(JSON.stringify(searchResponse), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("DOGE-USD")) {
        return new Response(
          JSON.stringify({
            error: {
              code: "unsupported_symbol",
              message:
                "Coinbase product DOGE-USD is not available for USD spot charting.",
            },
          }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ error: { code: "not_found", message: "not found" } }),
        { status: 404, headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = createChartHistoryProvider({ initialSnapshot: parsed });
    expect(provider.info?.()).toMatchObject({
      name: "coinbase",
      displayName: "Coinbase",
      requiresApiKey: false,
      supportedTimeframes: ["5", "15", "60", "120", "240", "360", "720", "1D"],
      capabilities: { enumerate: true, stream: true, symbolInfo: true },
    });
    await expect(provider.listSymbols?.()).resolves.toEqual([
      { ticker: "BTC-USD", description: "Bitcoin", type: "crypto" },
      { ticker: "LTC-USD", description: "Litecoin", type: "crypto" },
      { ticker: "AAPL", description: "Apple", type: "us_equity" },
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/market/chart/symbols?query=&limit=50",
      expect.objectContaining({ method: "GET" }),
    );
    await expect(provider.getSymbolInfo?.("BTC-USD")).resolves.toMatchObject({
      ticker: "BTC-USD",
      timezone: "Etc/UTC",
      session: "24x7",
      timeframes: {
        finest: "5",
        default: "60",
        list: ["5", "15", "60", "120", "240", "360", "720", "1D"],
      },
      volume: true,
    });
    const bars = await provider.getBars("BTC-USD", "1h", { limit: 10 });
    expect(bars).toHaveLength(2);
    expect(bars[1]?.close).toBe(96123.45);

    let thrown: unknown;
    try {
      await provider.getBars("BTC-USD", "1M", {});
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DataUnavailableError);
    expect(thrown).toMatchObject({
      name: "DataUnavailableError",
      reason: "timeframe",
      finest: "5",
      default: "60",
    });
    await expect(
      provider.getBars("BTC-USD", "1h", {
        to: T0 - 3_600_000,
      }),
    ).resolves.toEqual([]);

    let missingSymbol: unknown;
    try {
      await provider.getBars("DOGE-USD", "1h", {});
    } catch (error) {
      missingSymbol = error;
    }
    expect(missingSymbol).toBeInstanceOf(DataUnavailableError);
    expect(missingSymbol).toMatchObject({
      name: "DataUnavailableError",
      reason: "symbol",
    });
  });

  it("consumes the authenticated SSE stream, updates snapshots, reconnects with backoff and backfills history", async () => {
    const streamRequests: string[] = [];
    class TrackingEventSource extends FakeEventSource {
      constructor(url: string) {
        super(url);
        streamRequests.push(url);
      }
    }
    vi.stubGlobal("EventSource", TrackingEventSource);
    let backfillCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url.startsWith("/api/market/chart/bars")) {
          backfillCount += 1;
          return new Response(
            JSON.stringify({
              ...readyResponse,
              fetchedAt: "2026-12-25T10:00:05.000Z",
              bars: [
                readyResponse.bars[0],
                {
                  ...readyResponse.bars[1],
                  timestampMs: T2,
                  open: "96123.45",
                  high: "96950.00",
                  low: "96100.00",
                  close: "96900.00",
                  volume: "200",
                },
              ],
              coverage: {
                ...readyResponse.coverage,
                earliestTimestampMs: readyResponse.bars[0].timestampMs,
                latestTimestampMs: T2,
              },
              asOf: "2026-12-25T10:00:00.000Z",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({ error: { code: "not_found", message: "not found" } }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }),
    );
    const parsed = parseChartHistoryResponse(readyResponse);
    if (parsed === null) {
      throw new Error("Expected valid ready fixture");
    }
    const snapshots: unknown[] = [];
    const streamStates: unknown[] = [];
    const barsSeen: number[] = [];
    const provider = createChartHistoryProvider({
      initialSnapshot: parsed,
      onSnapshot: (next) => snapshots.push(next),
      onStreamState: (next) => streamStates.push(next),
    });
    const unsubscribe = provider.subscribe?.("BTC-USD", "1h", (bar) => {
      barsSeen.push(bar.time);
    });
    expect(unsubscribe).toBeTypeOf("function");
    expect(streamRequests).toEqual([
      "/api/market/chart/stream?symbol=BTC-USD&timeframe=1h",
    ]);
    const first = TrackingEventSource.instances[0];
    if (first === undefined) {
      throw new Error("Expected EventSource instance");
    }
    first.emit("status", JSON.stringify(liveStatusMessage));
    first.emit(
      "bars",
      JSON.stringify({
        ...barsMessage,
        bars: [
          {
            timestampMs: T1,
            open: "95000.00",
            high: "96600.00",
            low: "95000.00",
            close: "96500.00",
            volume: "150",
          },
        ],
        asOf: new Date(T1).toISOString(),
      }),
    );
    expect(streamStates.at(-1)).toMatchObject({ connection: "live" });
    expect(snapshots.length).toBeGreaterThanOrEqual(1);
    expect((snapshots.at(-1) as { bars: { close: string }[] }).bars.at(-1)?.close).toBe(
      "96500.00",
    );
    expect(barsSeen).toContain(T1);

    first.emitError();
    expect(first.closed).toBe(true);
    expect(streamStates.at(-1)).toMatchObject({
      connection: "reconnecting",
    });
    expect(snapshots.at(-1)).toMatchObject({ freshness: "stale" });
    expect((snapshots.at(-1) as { error: { code: string } }).error.code).toBe(
      "network_error",
    );

    await new Promise((resolve) => setTimeout(resolve, 600));
    const reconnected = TrackingEventSource.instances[1];
    expect(reconnected).toBeDefined();
    if (reconnected === undefined) {
      unsubscribe?.();
      return;
    }
    reconnected.emit("status", JSON.stringify(liveStatusMessage));
    await vi.waitFor(() => expect(backfillCount).toBe(1));
    await vi.waitFor(() => expect(barsSeen).toContain(T2));
    const latestSnapshot = snapshots.at(-1) as {
      freshness: string;
      bars: { close: string }[];
    };
    expect(latestSnapshot.freshness).toBe("live");
    expect(latestSnapshot.bars.at(-1)?.close).toBe("96900.00");
    unsubscribe?.();
  });

  it("exposes Alpaca provider metadata, timeout/unsupported timeframe handling and delayed freshness labels", async () => {
    const alpacaSnapshot = {
      ...readyResponse,
      symbol: "AAPL",
      name: "Apple",
      assetClass: "us_equity",
      source: "alpaca",
      sourceLabel: "Alpaca IEX",
      venue: "Alpaca",
      aggregation: {
        aggregated: false,
        sourceTimeframe: "1h",
        providerGranularitySeconds: 3_600,
        label: "Alpaca IEX 1h bars",
      },
      staleAfterMs: 3_660_000,
    };
    const parsed = parseChartHistoryResponse(alpacaSnapshot);
    expect(parsed).not.toBeNull();
    if (parsed === null) {
      throw new Error("Expected valid Alpaca chart fixture");
    }
    const provider = createChartHistoryProvider({ initialSnapshot: parsed });
    expect(provider.info?.()).toMatchObject({
      name: "alpaca",
      displayName: "Alpaca",
      requiresApiKey: true,
      supportedTimeframes: ["5", "15", "60", "1D"],
      capabilities: { enumerate: true, stream: true, symbolInfo: true },
    });
    await expect(provider.getSymbolInfo?.("AAPL")).resolves.toMatchObject({
      ticker: "AAPL",
      type: "us_equity",
      currency: "USD",
      timezone: "America/New_York",
      session: "0930-1600",
      mintick: 0.01,
      timeframes: {
        finest: "5",
        default: "60",
        list: ["5", "15", "60", "1D"],
      },
    });
    let unsupported: unknown;
    try {
      await provider.getBars("AAPL", "240", {});
    } catch (error) {
      unsupported = error;
    }
    expect(unsupported).toBeInstanceOf(DataUnavailableError);
    expect(unsupported).toMatchObject({ reason: "timeframe" });

    const delayedStatus = parseChartStreamMessage({
      ...liveStatusMessage,
      symbol: "AAPL",
      freshness: "delayed",
      aggregation: {
        aggregated: false,
        sourceTimeframe: "1h",
        providerGranularitySeconds: 3_600,
        label: "Alpaca SIP 15m delayed 1h bars",
      },
    });
    if (delayedStatus === null || delayedStatus.type !== "status") {
      throw new Error("Expected parsed delayed status");
    }
    const delayedSnapshot = applyChartStreamStatus(parsed, delayedStatus);
    expect(delayedSnapshot).toMatchObject({
      freshness: "delayed",
      error: null,
      delayTier: "real-time",
    });
    const delayedBars = parseChartStreamMessage({
      ...barsMessage,
      symbol: "AAPL",
      freshness: "delayed",
    });
    if (delayedBars === null || delayedBars.type !== "bars") {
      throw new Error("Expected parsed delayed bars");
    }
    expect(applyChartStreamBars(parsed, delayedBars)).toMatchObject({
      freshness: "delayed",
      error: null,
    });
  });
});

describe("Vela theme tokens", () => {
  it("maps Chartheart dark/light design tokens onto Vela chart and UI tokens", () => {
    const dark = chartheartVelaTheme("dark");
    expect(dark.chart).toMatchObject({
      background: "#131722",
      textColor: "#d1d4dc",
      gridColor: "#1e222d",
      borderColor: "#2a2e39",
      upColor: "#26a69a",
      downColor: "#f26b68",
    });
    expect(dark.tokens["--vela-bg"]).toBe("#131722");
    expect(dark.tokens["--vela-accent"]).toBe("#2962ff");

    const light = chartheartVelaTheme("light");
    expect(light.chart).toMatchObject({
      background: "#ffffff",
      textColor: "#1e222d",
      gridColor: "#f0f3fa",
      borderColor: "#d1d4dc",
      upColor: "#077564",
      downColor: "#bf2435",
    });
    expect(light.tokens["--vela-bg"]).toBe("#ffffff");
    expect(light.tokens["--vela-accent"]).toBe("#2962ff");
  });
});

describe("chart workspace state panels and controls", () => {
  it("keeps workspace context and names the missing dependency in loading, error and empty states", () => {
    const loading = renderToStaticMarkup(
      <ChartLoadingPanel symbol="BTC-USD" />,
    );
    expect(loading).toContain('data-testid="chart-workspace-loading"');
    expect(loading).toContain('role="status"');
    expect(loading).toContain("Loading Vela chart workspace");
    expect(loading).toContain("BTC-USD");
    expect(loading).toContain("Coinbase market data bridge");

    const error = renderToStaticMarkup(
      <ChartErrorPanel
        symbol="BTC-USD"
        message="Coinbase returned HTTP 503 for BTC-USD candles."
        dependency="Coinbase provider via the Chartheart market data bridge"
        onRetry={() => undefined}
      />,
    );
    expect(error).toContain('data-testid="chart-workspace-error"');
    expect(error).toContain('role="alert"');
    expect(error).toContain("Coinbase returned HTTP 503");
    expect(error).toContain("Coinbase provider");
    expect(error).toContain('data-testid="chart-retry"');

    const empty = renderToStaticMarkup(
      <ChartEmptyPanel
        symbol="BTC-USD"
        title="No validated Coinbase bars for BTC-USD"
        message="Coinbase returned no validated 1h bars for BTC-USD."
        dependency="Coinbase market data provider (empty bar series)"
      />,
    );
    expect(empty).toContain('data-testid="chart-workspace-empty"');
    expect(empty).toContain('role="status"');
    expect(empty).toContain("No validated Coinbase bars for BTC-USD");
    expect(empty).toContain("Coinbase market data provider");

    const settingsGap = renderToStaticMarkup(
      <ChartErrorPanel
        symbol="AAPL"
        provider="Alpaca"
        message="Alpaca API key ID and API secret are not configured. Add them in Settings to load US equities."
        dependency="Alpaca BYOK credentials in Settings"
        settingsLink
        onRetry={() => undefined}
      />,
    );
    expect(settingsGap).toContain("Alpaca chart history could not be loaded");
    expect(settingsGap).toContain("Alpaca market data bridge");
    expect(settingsGap).toContain('data-testid="chart-settings-link"');
    expect(settingsGap).toContain('href="/settings"');
    expect(settingsGap).toContain("Open Settings");

    const loadingEquity = renderToStaticMarkup(
      <ChartLoadingPanel symbol="SPY" />,
    );
    expect(loadingEquity).toContain("Loading validated Alpaca bars for SPY");
    expect(loadingEquity).toContain("Alpaca market data bridge");
  });

  it("renders accessible symbol search, timeframe and range controls with aggregation labels", () => {
    const html = renderToStaticMarkup(
      <ChartControls
        symbol="BTC-USD"
        timeframe="4h"
        rangePreset="1M"
        snapshot={readyResponse as never}
        onSelectSymbol={() => undefined}
        onSelectTimeframe={() => undefined}
        onSelectRange={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="chart-controls"');
    expect(html).toContain('for="chart-symbol-search"');
    expect(html).toContain("Search markets and symbols");
    expect(html).toContain('data-testid="chart-timeframe-select"');
    expect(html).toContain("4h · aggregated from 1h");
    expect(html).toContain("5m · Coinbase");
    expect(html).toContain('data-testid="chart-range-1D"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("1M · 2 bars");
  });

  it("renders provider-aware timeframes for Alpaca equities and marks unsupported intervals explicitly", () => {
    const html = renderToStaticMarkup(
      <ChartControls
        symbol="AAPL"
        timeframe="1h"
        rangePreset="1M"
        onSelectSymbol={() => undefined}
        onSelectTimeframe={() => undefined}
        onSelectRange={() => undefined}
      />,
    );
    expect(html).toContain('data-provider="alpaca"');
    expect(html).toContain("1h · Alpaca");
    expect(html).toContain("5m · Alpaca");
    expect(html).toContain("1d · Alpaca");
    expect(html).toContain("4h · not supported by Alpaca");
    expect(html).toContain('<option value="4h" disabled="">4h · not supported by Alpaca</option>');
    expect(html).not.toContain("2h · aggregated from 1h");
  });
});
