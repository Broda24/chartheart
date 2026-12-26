import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChartAnnotationsBar } from "../src/chart/ChartAnnotationsBar";
import {
  EMPTY_CHART_ANNOTATION_UI_STATE,
  annotationDocumentMatchesContext,
  annotationPointPrices,
  applyAnnotationDocument,
  canUndoChartAnnotationRemoval,
  clearChartAnnotations,
  removeChartAnnotation,
  synchronizeAnnotationState,
  toVelaAnnotationDrawing,
  undoChartAnnotationRemoval,
  visibleChartAnnotations,
} from "../src/chart/chart-annotations";
import type {
  QuantChartAnnotation,
  QuantChartAnnotations,
} from "../src/quant/quant-types";

const CONTEXT = {
  symbol: "BTC-USD",
  timeframe: "1h" as const,
  rangePreset: "1M" as const,
};

function sampleAnnotation(
  overrides: Partial<QuantChartAnnotation>,
): QuantChartAnnotation {
  return {
    id: "qann-range_high-0123456789ab",
    kind: "range_high",
    label: "Range high 120.00",
    direction: null,
    points: [{ timestampMs: 1_798_000_000_000, price: "120.00" }],
    zone: null,
    style: {
      color: "#ef5350",
      lineWidth: 1,
      lineStyle: "dashed",
      fillColor: null,
      fillOpacity: null,
    },
    facts: [
      {
        label: "Bar high",
        value: "120.00",
        barTimestampMs: 1_798_000_000_000,
      },
    ],
    source: {
      sourceId: "coinbase",
      sourceLabel: "Coinbase",
      asOf: "2026-12-26T10:00:00.000Z",
      freshness: "live",
    },
    ...overrides,
  };
}

function sampleDocument(
  annotations: readonly QuantChartAnnotation[] = [
    sampleAnnotation({}),
    sampleAnnotation({
      id: "qann-trendline-1123456789ab",
      kind: "trendline",
      label: "Higher low trendline",
      direction: "bullish",
      points: [
        { timestampMs: 1_798_000_000_000, price: "100.00" },
        { timestampMs: 1_798_360_000_000, price: "104.00" },
      ],
    }),
  ],
): QuantChartAnnotations {
  return {
    schemaVersion: 1,
    generatedAt: "2026-12-26T10:00:00.000Z",
    symbol: "BTC-USD",
    timeframe: "1h",
    rangePreset: "1M",
    precision: 2,
    currency: "USD",
    preset: "structure",
    barCount: 15,
    annotations,
    limits: { maxAnnotations: 10, maxPointsPerAnnotation: 4 },
  };
}

describe("chart annotation UI state", () => {
  it("applies, removes, clears, undoes and resets stale annotation documents", () => {
    const document = sampleDocument();
    const applied = synchronizeAnnotationState(
      EMPTY_CHART_ANNOTATION_UI_STATE,
      document,
      CONTEXT,
    );
    expect(applied.document).toBe(document);
    expect(visibleChartAnnotations(applied)).toHaveLength(2);

    const removed = removeChartAnnotation(
      applied,
      "qann-range_high-0123456789ab",
    );
    expect(visibleChartAnnotations(removed).map((entry) => entry.kind)).toEqual([
      "trendline",
    ]);
    expect(canUndoChartAnnotationRemoval(removed)).toBe(true);
    const restored = undoChartAnnotationRemoval(removed);
    expect(visibleChartAnnotations(restored)).toHaveLength(2);
    expect(canUndoChartAnnotationRemoval(restored)).toBe(false);

    const cleared = clearChartAnnotations(restored);
    expect(visibleChartAnnotations(cleared)).toEqual([]);
    expect(canUndoChartAnnotationRemoval(cleared)).toBe(true);
    const afterUndo = undoChartAnnotationRemoval(cleared);
    expect(visibleChartAnnotations(afterUndo)).toHaveLength(2);

    // Re-applying the same document object preserves local remove/undo state.
    expect(synchronizeAnnotationState(cleared, document, CONTEXT)).toBe(cleared);
    // A new document resets local state.
    const next = sampleDocument([
      sampleAnnotation({ id: "qann-range_low-2123456789ab", kind: "range_low", label: "Range low 90.00" }),
    ]);
    const replaced = synchronizeAnnotationState(cleared, next, CONTEXT);
    expect(replaced.document).toBe(next);
    expect(replaced.removedIds).toEqual([]);
    expect(replaced.undoStack).toEqual([]);
    expect(visibleChartAnnotations(replaced)).toHaveLength(1);

    // Stale context or null document discards all overlays safely.
    expect(
      annotationDocumentMatchesContext(document, {
        ...CONTEXT,
        symbol: "ETH-USD",
      }),
    ).toBe(false);
    expect(
      synchronizeAnnotationState(replaced, document, {
        ...CONTEXT,
        timeframe: "4h",
      }),
    ).toBe(EMPTY_CHART_ANNOTATION_UI_STATE);
    expect(
      synchronizeAnnotationState(replaced, document, {
        ...CONTEXT,
        rangePreset: "3M",
      }),
    ).toBe(EMPTY_CHART_ANNOTATION_UI_STATE);
    expect(
      synchronizeAnnotationState(replaced, null, CONTEXT),
    ).toBe(EMPTY_CHART_ANNOTATION_UI_STATE);

    const ignored = removeChartAnnotation(applied, "missing-id");
    expect(ignored).toBe(applied);
    expect(undoChartAnnotationRemoval(applied)).toBe(applied);
    expect(clearChartAnnotations(applied).removedIds).toEqual(
      document.annotations.map((entry) => entry.id),
    );
  });

  it("maps validated annotations to Vela drawing specs and price summaries", () => {
    const trend = sampleAnnotation({
      id: "qann-trendline-1123456789ab",
      kind: "trendline",
      label: "Higher low trendline",
      direction: "bullish",
      points: [
        { timestampMs: 1_798_000_000_000, price: "100.00" },
        { timestampMs: 1_798_360_000_000, price: "104.00" },
      ],
    });
    expect(toVelaAnnotationDrawing(trend)).toEqual({
      type: "trendline",
      anchors: [
        { time: 1_798_000_000_000, price: 100 },
        { time: 1_798_360_000_000, price: 104 },
      ],
      style: {
        lineColor: "#ef5350",
        lineWidth: 1,
        lineStyle: "dashed",
      },
      text: {
        value: "Higher low trendline",
        color: "#ef5350",
        size: "small",
        hAlign: "left",
        vAlign: "top",
      },
    });
    expect(toVelaAnnotationDrawing(sampleAnnotation({}))).toMatchObject({
      type: "hline",
      anchors: [{ time: 1_798_000_000_000, price: 120 }],
    });
    const zone = sampleAnnotation({
      id: "qann-fvg-0123456789ab",
      kind: "fvg",
      label: "Unfilled bullish FVG 100.00-101.00",
      direction: "bullish",
      points: [
        { timestampMs: 1_798_000_000_000, price: "101.00" },
        { timestampMs: 1_798_360_000_000, price: "100.00" },
      ],
      zone: {
        low: "100.00",
        high: "101.00",
        fromTimestampMs: 1_798_000_000_000,
        toTimestampMs: 1_798_360_000_000,
      },
      style: {
        color: "#26a69a",
        lineWidth: 1,
        lineStyle: "solid",
        fillColor: "#26a69a",
        fillOpacity: 0.2,
      },
    });
    expect(toVelaAnnotationDrawing(zone)).toMatchObject({
      type: "box",
      anchors: [
        { time: 1_798_000_000_000, price: 101 },
        { time: 1_798_360_000_000, price: 100 },
      ],
      style: {
        fillColor: "#26a69a",
        fillOpacity: 0.2,
      },
      props: { midline: false },
    });
    const sweepHigh = sampleAnnotation({
      id: "qann-liquidity_sweep-0123456789ab",
      kind: "liquidity_sweep",
      label: "Liquidity sweep high 120.00",
      direction: "bearish",
    });
    expect(toVelaAnnotationDrawing(sweepHigh)).toMatchObject({
      type: "arrowmarkdown",
      anchors: [{ time: 1_798_000_000_000, price: 120 }],
    });
    const sweepLow = sampleAnnotation({
      id: "qann-liquidity_sweep-1123456789ab",
      kind: "liquidity_sweep",
      label: "Liquidity sweep low 90.00",
      direction: "bullish",
      points: [{ timestampMs: 1_798_000_000_000, price: "90.00" }],
    });
    expect(toVelaAnnotationDrawing(sweepLow)).toMatchObject({
      type: "arrowmarkup",
    });
    expect(annotationPointPrices(trend)).toEqual(["100.00", "104.00"]);
  });

  it("renders an accessible ephemeral overlay list with clear, undo and per-overlay remove controls", () => {
    const document = sampleDocument();
    const state = applyAnnotationDocument(document);
    const html = renderToStaticMarkup(
      <ChartAnnotationsBar
        state={state}
        onRemove={() => undefined}
        onClear={() => undefined}
        onUndo={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="chart-annotations"');
    expect(html).toContain('data-ephemeral="true"');
    expect(html).toContain("Quant overlays · ephemeral");
    expect(html).toContain("Not saved to the chart workspace");
    expect(html).toContain('data-annotation-count="2"');
    expect(html).toContain('data-annotation-kind="range_high"');
    expect(html).toContain("Range high 120.00");
    expect(html).toContain('data-annotation-prices="120.00"');
    expect(html).toContain('data-annotation-timestamps="1798000000000"');
    expect(html).toContain(
      'data-annotation-points="1798000000000:120.00"',
    );
    expect(html).toContain('aria-label="Remove annotation Range high 120.00"');
    expect(html).toContain("Higher low trendline");
    expect(html).toContain('data-testid="chart-annotations-clear"');
    expect(html).toContain('data-testid="chart-annotations-undo"');
    expect(html).toContain("Coinbase");
    expect(html).toContain("live");

    const cleared = clearChartAnnotations(state);
    const clearedHtml = renderToStaticMarkup(
      <ChartAnnotationsBar
        state={cleared}
        onRemove={() => undefined}
        onClear={() => undefined}
        onUndo={() => undefined}
      />,
    );
    expect(clearedHtml).toContain('data-annotation-count="0"');
    expect(clearedHtml).toContain('data-testid="chart-annotations-empty"');
    expect(clearedHtml).toContain("All annotations are cleared");
    expect(clearedHtml).not.toContain('data-testid="chart-annotation-list"');
    expect(
      renderToStaticMarkup(
        <ChartAnnotationsBar
          state={EMPTY_CHART_ANNOTATION_UI_STATE}
          onRemove={() => undefined}
          onClear={() => undefined}
          onUndo={() => undefined}
        />,
      ),
    ).toBe("");
  });
});
