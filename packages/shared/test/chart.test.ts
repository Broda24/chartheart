import { describe, expect, it } from "vitest";
import {
  CHART_HISTORY_SUPPORTED_TIMEFRAMES,
  CHART_RANGE_PRESETS,
  chartHistoryResponseSchema,
  chartHistoryTimeframeToVela,
  chartRangeBarCount,
  chartStreamMessageSchema,
  chartSymbolSearchResponseSchema,
  velaTimeframeToChartHistory,
} from "@chartheart/shared";

const T0 = Date.parse("2026-12-25T08:00:00.000Z");
const T1 = Date.parse("2026-12-25T09:00:00.000Z");

const directAggregation = {
  aggregated: false,
  sourceTimeframe: "1h",
  providerGranularitySeconds: 3_600,
  label: "Coinbase 1h candles",
} as const;

const validHistory = {
  status: "ready",
  generatedAt: "2026-12-25T10:00:00.000Z",
  symbol: "BTC-USD",
  name: "Bitcoin",
  assetClass: "crypto",
  precision: 2,
  currency: "USD",
  tickSize: "0.01",
  timeframe: "1h",
  aggregation: directAggregation,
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
      high: "95100.00",
      low: "94900.00",
      close: "95050.00",
      volume: "100",
    },
    {
      timestampMs: T1,
      open: "95050.00",
      high: "96500.00",
      low: "95000.00",
      close: "96123.45",
      volume: "124",
    },
  ],
  error: null,
};

describe("chart contract shared schemas", () => {
  it("defines supported timeframes, range presets and Vela mappings deterministically", () => {
    expect(CHART_HISTORY_SUPPORTED_TIMEFRAMES).toEqual([
      "5m",
      "15m",
      "1h",
      "2h",
      "4h",
      "6h",
      "12h",
      "1d",
    ]);
    expect(CHART_RANGE_PRESETS).toEqual(["1D", "1W", "1M", "3M"]);
    expect(chartRangeBarCount("1M", "1h")).toBe(720);
    expect(chartRangeBarCount("3M", "1h")).toBe(2_160);
    expect(chartRangeBarCount("1M", "4h")).toBe(180);
    for (const timeframe of CHART_HISTORY_SUPPORTED_TIMEFRAMES) {
      const vela = chartHistoryTimeframeToVela(timeframe);
      expect(velaTimeframeToChartHistory(vela)).toBe(timeframe);
    }
    expect(velaTimeframeToChartHistory("1h")).toBe("1h");
    expect(velaTimeframeToChartHistory("60")).toBe("1h");
    expect(velaTimeframeToChartHistory("1M")).toBeNull();
  });

  it("accepts validated history and rejects corrupt bars, coverage, aggregation and stream payloads", () => {
    expect(chartHistoryResponseSchema.parse(validHistory).bars).toHaveLength(2);

    const corruptions: readonly Record<string, unknown>[] = [
      { ...validHistory, timeframe: "1y" },
      {
        ...validHistory,
        bars: [{ ...validHistory.bars[0], high: "1.00" }, validHistory.bars[1]],
      },
      {
        ...validHistory,
        bars: [{ ...validHistory.bars[0], low: "99999.00" }, validHistory.bars[1]],
      },
      {
        ...validHistory,
        bars: [{ ...validHistory.bars[0], volume: "-1" }, validHistory.bars[1]],
      },
      {
        ...validHistory,
        bars: [
          validHistory.bars[0],
          { ...validHistory.bars[1], timestampMs: T0 },
        ],
      },
      {
        ...validHistory,
        coverage: { ...validHistory.coverage, returnedBars: 1 },
      },
      {
        ...validHistory,
        aggregation: {
          aggregated: true,
          sourceTimeframe: "1h",
          providerGranularitySeconds: null,
          label: "Aggregated from Coinbase 1h candles",
        },
      },
      { ...validHistory, extra: true },
    ];
    for (const corruption of corruptions) {
      expect(chartHistoryResponseSchema.safeParse(corruption).success).toBe(false);
    }

    expect(
      chartSymbolSearchResponseSchema.parse({
        query: "link",
        source: "coinbase",
        venue: "Coinbase",
        fetchedAt: "2026-12-25T10:00:00.000Z",
        symbols: [
          {
            symbol: "LINK-USD",
            name: "Chainlink",
            base: "LINK",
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
          { id: "alpaca", venue: "Alpaca", state: "ready", error: null },
        ],
        truncated: false,
        error: null,
      }).symbols[0]?.symbol,
    ).toBe("LINK-USD");

    expect(
      chartSymbolSearchResponseSchema.parse({
        query: "aapl",
        source: "alpaca",
        venue: "Alpaca",
        fetchedAt: "2026-12-25T10:00:00.000Z",
        symbols: [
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
      }).symbols[0]?.source,
    ).toBe("alpaca");
    expect(
      chartSymbolSearchResponseSchema.safeParse({
        query: "aapl",
        source: "alpaca",
        venue: "Alpaca",
        fetchedAt: null,
        symbols: [],
        providers: [
          { id: "alpaca", venue: "Alpaca", state: "gap", error: null },
        ],
        truncated: false,
        error: null,
      }).success,
    ).toBe(false);

    expect(
      chartStreamMessageSchema.parse({
        type: "status",
        symbol: "BTC-USD",
        timeframe: "1h",
        state: "live",
        freshness: "live",
        error: null,
        asOf: "2026-12-25T09:00:00.000Z",
        fetchedAt: "2026-12-25T10:00:00.000Z",
        occurredAt: "2026-12-25T10:00:00.000Z",
        aggregation: directAggregation,
      }).type,
    ).toBe("status");
    expect(
      chartStreamMessageSchema.parse({
        type: "bars",
        symbol: "BTC-USD",
        timeframe: "1h",
        bars: [validHistory.bars[1]],
        freshness: "live",
        asOf: "2026-12-25T09:00:00.000Z",
        fetchedAt: "2026-12-25T10:00:00.000Z",
        updateSnapshotId: `sha256:${"c".repeat(64)}`,
        aggregation: directAggregation,
      }).type,
    ).toBe("bars");
    expect(
      chartStreamMessageSchema.safeParse({
        type: "bars",
        symbol: "BTC-USD",
        timeframe: "1h",
        bars: [validHistory.bars[1], validHistory.bars[1]],
        freshness: "live",
        asOf: "2026-12-25T09:00:00.000Z",
        fetchedAt: "2026-12-25T10:00:00.000Z",
        updateSnapshotId: `sha256:${"c".repeat(64)}`,
        aggregation: directAggregation,
      }).success,
    ).toBe(false);
    expect(
      chartStreamMessageSchema.safeParse({
        type: "status",
        symbol: "BTC-USD",
        timeframe: "1h",
        state: "stale",
        freshness: "stale",
        error: null,
        asOf: null,
        fetchedAt: null,
        occurredAt: "2026-12-25T10:00:00.000Z",
        aggregation: directAggregation,
      }).success,
    ).toBe(false);
    expect(
      chartStreamMessageSchema.parse({
        type: "status",
        symbol: "AAPL",
        timeframe: "1h",
        state: "live",
        freshness: "delayed",
        error: null,
        asOf: "2026-12-25T09:00:00.000Z",
        fetchedAt: "2026-12-25T10:00:00.000Z",
        occurredAt: "2026-12-25T10:00:00.000Z",
        aggregation: {
          aggregated: false,
          sourceTimeframe: "1h",
          providerGranularitySeconds: 3_600,
          label: "Alpaca SIP 15m delayed 1h bars",
        },
      }).freshness,
    ).toBe("delayed");
    expect(
      chartStreamMessageSchema.parse({
        type: "bars",
        symbol: "AAPL",
        timeframe: "1h",
        bars: [validHistory.bars[1]],
        freshness: "delayed",
        asOf: "2026-12-25T09:00:00.000Z",
        fetchedAt: "2026-12-25T10:00:00.000Z",
        updateSnapshotId: `sha256:${"c".repeat(64)}`,
        aggregation: {
          aggregated: false,
          sourceTimeframe: "1h",
          providerGranularitySeconds: 3_600,
          label: "Alpaca SIP 15m delayed 1h bars",
        },
      }).freshness,
    ).toBe("delayed");
  });
});
