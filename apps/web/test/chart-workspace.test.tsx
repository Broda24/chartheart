import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DataUnavailableError } from "@luxalgo/vela";
import {
  ChartEmptyPanel,
  ChartErrorPanel,
  ChartLoadingPanel,
} from "../src/chart/ChartStatePanel";
import { parseChartHistoryResponse } from "../src/chart/chart-api";
import {
  createChartHistoryProvider,
  filterChartBarsForRange,
  normalizeVelaTimeframe,
  toVelaBar,
} from "../src/chart/vela-provider";
import { chartheartVelaTheme } from "../src/chart/vela-theme";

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
      timestampMs: 1_766_643_600_000,
      open: "95000.00",
      high: "95000.00",
      low: "94500.00",
      close: "95000.00",
      volume: "100",
    },
    {
      timestampMs: 1_766_647_200_000,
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
  freshness: "missing",
  asOf: null,
  fetchedAt: null,
  snapshotId: null,
  snapshotHash: null,
  bars: [],
} as const;

describe("chart history response parser", () => {
  it("accepts validated ready and empty responses from the server bridge", () => {
    const ready = parseChartHistoryResponse(readyResponse);
    expect(ready).not.toBeNull();
    expect(ready?.status).toBe("ready");
    expect(ready?.bars).toHaveLength(2);
    expect(ready?.bars[1]?.close).toBe("96123.45");
    expect(ready?.venue).toBe("Coinbase");
    expect(ready?.timeframe).toBe("1h");

    const empty = parseChartHistoryResponse(emptyResponse);
    expect(empty).not.toBeNull();
    expect(empty?.status).toBe("empty");
    expect(empty?.bars).toHaveLength(0);
  });

  it("rejects malformed bars, inconsistent empty/ready states and non-canonical decimals", () => {
    expect(parseChartHistoryResponse(null)).toBeNull();
    expect(
      parseChartHistoryResponse({ ...readyResponse, timeframe: "1d" }),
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
        bars: [{ ...readyResponse.bars[0], timestampMs: 1.5 }],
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
});

describe("Vela chart history provider adapter", () => {
  it("maps canonical bars to Vela OHLCV and filters ranges without synthesizing bars", () => {
    expect(normalizeVelaTimeframe("1h")).toBe("1h");
    expect(normalizeVelaTimeframe("60")).toBe("1h");
    expect(normalizeVelaTimeframe("1d")).toBeNull();
    expect(toVelaBar(readyResponse.bars[1])).toEqual({
      time: 1_766_647_200_000,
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
        to: 1_766_643_600_000,
      }).map((bar) => bar.close),
    ).toEqual(["95000.00"]);
    expect(
      filterChartBarsForRange([...readyResponse.bars], {
        from: 1_766_650_000_000,
      }),
    ).toHaveLength(0);
  });

  it("serves preloaded validated bars, refuses unsupported timeframes and exposes venue metadata", async () => {
    const parsed = parseChartHistoryResponse(readyResponse);
    expect(parsed).not.toBeNull();
    if (parsed === null) {
      throw new Error("Expected valid ready fixture");
    }
    const provider = createChartHistoryProvider({ initialSnapshot: parsed });
    expect(provider.info?.()).toMatchObject({
      name: "coinbase",
      displayName: "Coinbase",
      requiresApiKey: false,
      capabilities: { enumerate: true, stream: true, symbolInfo: true },
    });
    await expect(provider.listSymbols?.()).resolves.toEqual([
      { ticker: "BTC-USD", description: "Bitcoin", type: "crypto" },
    ]);
    await expect(provider.getSymbolInfo?.("BTC-USD")).resolves.toMatchObject({
      ticker: "BTC-USD",
      timezone: "Etc/UTC",
      session: "24x7",
      timeframes: { finest: "60", default: "60", list: ["60"] },
    });
    const bars = await provider.getBars("BTC-USD", "1h", { limit: 10 });
    expect(bars).toHaveLength(2);
    expect(bars[1]?.close).toBe(96123.45);

    let thrown: unknown;
    try {
      await provider.getBars("BTC-USD", "1d", {});
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(DataUnavailableError);
    expect(thrown).toMatchObject({
      name: "DataUnavailableError",
      reason: "timeframe",
      finest: "60",
      default: "60",
    });
    await expect(provider.getBars("BTC-USD", "1h", {
      to: 1_766_643_600_000 - 3_600_000,
    })).resolves.toEqual([]);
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

describe("chart workspace state panels", () => {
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
  });
});
