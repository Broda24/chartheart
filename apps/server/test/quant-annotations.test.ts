import { describe, expect, it } from "vitest";
import {
  QUANT_CHART_ANNOTATION_MAX_COUNT,
  chartHistoryResponseSchema,
  quantChartAnnotationsSchema,
  type ChartBar,
  type ChartHistoryResponse,
} from "@chartheart/shared";
import {
  MIN_CHART_ANNOTATION_BARS,
  buildChartAnnotationDocument,
  computeChartAnnotations,
} from "@chartheart/server";

const HOUR_MS = 3_600_000;
const T0 = Date.parse("2026-12-25T00:00:00.000Z");

function makeBar(
  index: number,
  open: string,
  high: string,
  low: string,
  close: string,
): ChartBar {
  return {
    timestampMs: T0 + index * HOUR_MS,
    open,
    high,
    low,
    close,
    volume: "100",
  };
}

function makeHistory(
  bars: readonly ChartBar[],
  overrides: Partial<ChartHistoryResponse> = {},
): ChartHistoryResponse {
  const coverage =
    bars.length === 0
      ? {
          rangePreset: "1M" as const,
          requestedBars: 720,
          returnedBars: 0,
          truncated: false,
          earliestTimestampMs: null,
          latestTimestampMs: null,
        }
      : {
          rangePreset: "1M" as const,
          requestedBars: Math.max(bars.length, 720),
          returnedBars: bars.length,
          truncated: false,
          earliestTimestampMs: bars[0]?.timestampMs ?? null,
          latestTimestampMs: bars[bars.length - 1]?.timestampMs ?? null,
        };
  return chartHistoryResponseSchema.parse({
    status: bars.length === 0 ? "empty" : "ready",
    generatedAt: "2026-12-25T10:00:00.000Z",
    symbol: "BTC-USD",
    name: "Bitcoin",
    assetClass: "crypto",
    precision: 2,
    currency: "USD",
    tickSize: "0.01",
    timeframe: "1h",
    aggregation: {
      aggregated: false,
      sourceTimeframe: "1h",
      providerGranularitySeconds: 3_600,
      label: "Coinbase 1h candles",
    },
    coverage,
    source: "coinbase",
    sourceLabel: "Coinbase",
    venue: "Coinbase",
    delayTier: "real-time",
    freshness: bars.length === 0 ? "missing" : "live",
    asOf: bars.length === 0 ? null : "2026-12-25T10:00:00.000Z",
    fetchedAt: bars.length === 0 ? null : "2026-12-25T10:00:00.000Z",
    staleAfterMs: 3_630_000,
    snapshotId: bars.length === 0 ? null : `sha256:${"a".repeat(64)}`,
    snapshotHash: bars.length === 0 ? null : "b".repeat(64),
    dataOrigin: "provider",
    demoLabel: null,
    bars,
    error: null,
    ...overrides,
  });
}

function structureBars(): ChartBar[] {
  const rows: ReadonlyArray<readonly [string, string, string, string]> = [
    ["105.00", "106.00", "104.00", "105.00"],
    ["105.00", "107.00", "103.00", "106.00"],
    ["106.00", "108.00", "102.00", "107.00"],
    ["107.00", "109.00", "100.00", "108.00"],
    ["108.00", "110.00", "101.00", "109.00"],
    ["109.00", "111.00", "104.00", "110.00"],
    ["110.00", "112.00", "105.00", "111.00"],
    ["111.00", "113.00", "105.50", "112.00"],
    ["112.00", "114.00", "106.00", "113.00"],
    ["113.00", "115.00", "106.00", "114.00"],
    ["114.00", "118.00", "104.00", "116.00"],
    ["116.00", "119.00", "105.00", "117.00"],
    ["117.00", "120.00", "106.00", "118.00"],
    ["118.00", "119.00", "107.00", "118.50"],
    ["118.50", "119.00", "108.00", "118.80"],
  ];
  return rows.map((row, index) => makeBar(index, ...row));
}

function zonesBars(): ChartBar[] {
  const rows: ReadonlyArray<readonly [string, string, string, string]> = [
    ["106.00", "108.00", "105.00", "107.00"],
    ["107.00", "109.00", "104.00", "108.00"],
    ["108.00", "110.00", "102.00", "109.00"],
    ["109.00", "111.00", "100.00", "110.00"],
    ["110.00", "112.00", "101.00", "111.00"],
    ["111.00", "113.00", "106.00", "112.00"],
    ["112.00", "114.00", "107.00", "113.00"],
    ["113.00", "115.00", "108.00", "114.00"],
    ["114.00", "116.00", "109.00", "115.00"],
    ["115.00", "118.00", "112.00", "114.00"],
    ["114.00", "116.00", "110.00", "115.00"],
    ["115.00", "117.00", "111.00", "116.00"],
    ["116.00", "116.50", "112.00", "116.00"],
    ["104.00", "108.00", "103.00", "107.00"],
    ["107.00", "109.00", "104.00", "108.50"],
    ["110.00", "120.00", "109.00", "110.00"],
  ];
  return rows.map((row, index) => makeBar(index, ...row));
}

describe("chart annotation computation", () => {
  it("computes deterministic structure overlays at canonical bar prices and timestamps", () => {
    const history = makeHistory(structureBars());
    const first = computeChartAnnotations({ history, preset: "structure" });
    const second = computeChartAnnotations({ history, preset: "structure" });
    expect(first.ok).toBe(true);
    if (!first.ok || !second.ok) {
      throw new Error("Expected structure annotations");
    }
    expect(second.annotations.map((annotation) => annotation.id)).toEqual(
      first.annotations.map((annotation) => annotation.id),
    );
    expect(first.annotations.map((annotation) => annotation.kind)).toEqual([
      "trendline",
      "range_high",
      "range_low",
      "support_shelf",
    ]);

    const trendline = first.annotations[0];
    expect(trendline).toMatchObject({
      kind: "trendline",
      label: "Higher low trendline",
      direction: "bullish",
      zone: null,
      source: {
        sourceId: "coinbase",
        sourceLabel: "Coinbase",
        freshness: "live",
      },
    });
    expect(trendline?.points).toEqual([
      { timestampMs: T0 + 3 * HOUR_MS, price: "100.00" },
      { timestampMs: T0 + 10 * HOUR_MS, price: "104.00" },
    ]);
    expect(trendline?.facts).toEqual([
      {
        label: "Bar low",
        value: "100.00",
        barTimestampMs: T0 + 3 * HOUR_MS,
      },
      {
        label: "Bar low",
        value: "104.00",
        barTimestampMs: T0 + 10 * HOUR_MS,
      },
    ]);

    const rangeHigh = first.annotations.find(
      (annotation) => annotation.kind === "range_high",
    );
    expect(rangeHigh).toMatchObject({
      label: "Range high 120.00",
      points: [{ timestampMs: T0 + 12 * HOUR_MS, price: "120.00" }],
    });
    const rangeLow = first.annotations.find(
      (annotation) => annotation.kind === "range_low",
    );
    expect(rangeLow).toMatchObject({
      label: "Range low 100.00",
      points: [{ timestampMs: T0 + 3 * HOUR_MS, price: "100.00" }],
    });
    const support = first.annotations.find(
      (annotation) => annotation.kind === "support_shelf",
    );
    expect(support).toMatchObject({
      label: "Support shelf 100.00",
      style: {
        color: "#26a69a",
        lineWidth: 2,
        lineStyle: "dotted",
        fillColor: null,
        fillOpacity: null,
      },
    });
    for (const annotation of first.annotations) {
      expect(quantChartAnnotationsSchema.safeParse({
        schemaVersion: 1,
        generatedAt: "2026-12-25T10:00:00.000Z",
        symbol: history.symbol,
        timeframe: history.timeframe,
        rangePreset: "1M",
        precision: history.precision,
        currency: history.currency,
        preset: "structure",
        barCount: history.bars.length,
        annotations: [annotation],
        limits: {
          maxAnnotations: QUANT_CHART_ANNOTATION_MAX_COUNT,
          maxPointsPerAnnotation: 4,
        },
      }).success).toBe(true);
    }
  });

  it("clusters repeated support touches and reports the touch count", () => {
    const bars = structureBars().map((bar, index) => {
      if (index === 10) {
        return { ...bar, low: "100.20", open: "100.20" };
      }
      return bar;
    });
    const history = makeHistory(bars);
    const result = computeChartAnnotations({ history, preset: "structure" });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("Expected structure annotations");
    }
    const support = result.annotations.find(
      (annotation) => annotation.kind === "support_shelf",
    );
    expect(support?.label).toBe("Support shelf 100.20");
    expect(support?.facts).toContainEqual({
      label: "Touches",
      value: "2",
      barTimestampMs: T0 + 10 * HOUR_MS,
    });
  });

  it("computes demand/supply zones, unfilled FVG and liquidity sweep markers from bars", () => {
    const history = makeHistory(zonesBars());
    const result = computeChartAnnotations({ history, preset: "zones" });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("Expected zone annotations");
    }
    const byKind = (kind: string) =>
      result.annotations.filter((annotation) => annotation.kind === kind);
    const demand = byKind("demand_zone")[0];
    expect(demand).toMatchObject({
      label: "Demand zone 103.00-108.00",
      direction: "bullish",
      zone: {
        low: "103.00",
        high: "108.00",
        fromTimestampMs: T0 + 13 * HOUR_MS,
        toTimestampMs: T0 + 15 * HOUR_MS,
      },
      points: [
        { timestampMs: T0 + 13 * HOUR_MS, price: "108.00" },
        { timestampMs: T0 + 15 * HOUR_MS, price: "103.00" },
      ],
    });
    const supply = byKind("supply_zone")[0];
    expect(supply).toMatchObject({
      label: "Supply zone 112.00-118.00",
      direction: "bearish",
      zone: {
        low: "112.00",
        high: "118.00",
        fromTimestampMs: T0 + 9 * HOUR_MS,
        toTimestampMs: T0 + 15 * HOUR_MS,
      },
    });
    const fvgs = byKind("fvg");
    expect(fvgs.length).toBeGreaterThan(0);
    expect(fvgs[0]).toMatchObject({
      label: "Unfilled bullish FVG 108.00-109.00",
      direction: "bullish",
      zone: {
        low: "108.00",
        high: "109.00",
        fromTimestampMs: T0 + 13 * HOUR_MS,
        toTimestampMs: T0 + 15 * HOUR_MS,
      },
    });
    const sweeps = byKind("liquidity_sweep");
    expect(sweeps[0]).toMatchObject({
      label: "Liquidity sweep high 120.00",
      direction: "bearish",
      points: [{ timestampMs: T0 + 15 * HOUR_MS, price: "120.00" }],
    });
  });

  it("ignores filled fair value gaps and detects low sweeps", () => {
    const baseline: ChartBar[] = [];
    for (let index = 0; index < 15; index += 1) {
      if (index === 4) {
        baseline.push(makeBar(index, "100.00", "102.00", "99.00", "101.00"));
      } else if (index === 5) {
        baseline.push(makeBar(index, "104.00", "106.00", "103.00", "105.00"));
      } else if (index === 6) {
        baseline.push(makeBar(index, "105.00", "106.00", "99.00", "100.00"));
      } else {
        baseline.push(makeBar(index, "100.00", "104.00", "99.00", "100.00"));
      }
    }
    const filledHistory = makeHistory(baseline);
    const filledResult = computeChartAnnotations({
      history: filledHistory,
      preset: "zones",
    });
    expect(filledResult.ok).toBe(true);
    if (!filledResult.ok) {
      throw new Error("Expected zone annotations");
    }
    expect(
      filledResult.annotations.filter((annotation) => annotation.kind === "fvg"),
    ).toEqual([]);

    const sweepLowBars = baseline.map((_bar, index) => {
      if (index === 14) {
        return makeBar(index, "100.00", "101.50", "90.00", "100.50");
      }
      return makeBar(index, "100.00", "104.00", "99.00", "100.00");
    });
    const sweepResult = computeChartAnnotations({
      history: makeHistory(sweepLowBars),
      preset: "zones",
    });
    expect(sweepResult.ok).toBe(true);
    if (!sweepResult.ok) {
      throw new Error("Expected sweep annotations");
    }
    expect(
      sweepResult.annotations.find(
        (annotation) => annotation.kind === "liquidity_sweep",
      ),
    ).toMatchObject({
      label: "Liquidity sweep low 90.00",
      direction: "bullish",
      points: [{ timestampMs: T0 + 14 * HOUR_MS, price: "90.00" }],
    });
  });

  it("filters by preset, caps output, rounds to canonical precision and changes IDs by context", () => {
    const history = makeHistory(structureBars(), {
      precision: 0,
    });
    const structure = computeChartAnnotations({ history, preset: "structure" });
    const zones = computeChartAnnotations({ history, preset: "zones" });
    const all = computeChartAnnotations({ history, preset: "all" });
    expect(structure.ok && zones.ok && all.ok).toBe(true);
    if (!structure.ok || !zones.ok || !all.ok) {
      throw new Error("Expected annotations");
    }
    expect(
      structure.annotations.every((annotation) =>
        ["trendline", "range_high", "range_low", "support_shelf"].includes(
          annotation.kind,
        ),
      ),
    ).toBe(true);
    expect(
      zones.annotations.every((annotation) =>
        ["demand_zone", "supply_zone", "fvg", "liquidity_sweep"].includes(
          annotation.kind,
        ),
      ),
    ).toBe(true);
    expect(all.annotations.length).toBeLessThanOrEqual(
      QUANT_CHART_ANNOTATION_MAX_COUNT,
    );
    expect(all.annotations.length).toBe(
      structure.annotations.length + zones.annotations.length,
    );
    expect(structure.annotations[1]?.points[0]?.price).toBe("120");
    const differentRange = computeChartAnnotations({
      history: makeHistory(structureBars()),
      preset: "structure",
      rangePreset: "3M",
    });
    expect(differentRange.ok).toBe(true);
    if (differentRange.ok) {
      expect(differentRange.annotations[0]?.id).not.toBe(
        structure.annotations[0]?.id,
      );
    }
  });

  it("returns explicit errors and no overlays for missing, empty or insufficient bars", () => {
    const empty = computeChartAnnotations({
      history: makeHistory([]),
      preset: "all",
    });
    expect(empty).toMatchObject({
      ok: false,
      reason: "chart_data_unavailable",
    });
    const shortBars = structureBars().slice(0, MIN_CHART_ANNOTATION_BARS - 1);
    const short = computeChartAnnotations({
      history: makeHistory(shortBars),
      preset: "all",
    });
    expect(short).toMatchObject({
      ok: false,
      reason: "insufficient_bars",
    });
    if (!short.ok) {
      expect(short.message).toContain(
        `At least ${String(MIN_CHART_ANNOTATION_BARS)}`,
      );
      expect(short.message).toContain("drew nothing");
    }
  });

  it("builds a strict documented annotation payload with limits and generated time", () => {
    const history = makeHistory(structureBars());
    const computed = computeChartAnnotations({ history, preset: "structure" });
    if (!computed.ok) {
      throw new Error("Expected annotations");
    }
    const document = quantChartAnnotationsSchema.parse(
      buildChartAnnotationDocument({
        history,
        preset: "structure",
        annotations: computed.annotations,
        generatedAt: "2026-12-25T10:00:00.000Z",
        rangePreset: "1M",
      }),
    );
    expect(document).toMatchObject({
      schemaVersion: 1,
      symbol: "BTC-USD",
      timeframe: "1h",
      rangePreset: "1M",
      precision: 2,
      currency: "USD",
      preset: "structure",
      barCount: 15,
      limits: { maxAnnotations: 10, maxPointsPerAnnotation: 4 },
    });
    expect(document.annotations).toHaveLength(4);
  });
});
