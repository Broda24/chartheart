import { createHash } from "node:crypto";
import {
  QUANT_CHART_ANNOTATION_MAX_COUNT,
  QUANT_CHART_ANNOTATION_MAX_POINTS,
  compareDecimalStrings,
  isValidPositiveDecimalString,
  quantChartAnnotationSchema,
  quantChartAnnotationsSchema,
  roundDecimalString,
  type ChartBar,
  type ChartHistoryResponse,
  type QuantChartAnnotation,
  type QuantChartAnnotationDirection,
  type QuantChartAnnotationFact,
  type QuantChartAnnotationKind,
  type QuantChartAnnotationPoint,
  type QuantChartAnnotationPreset,
  type QuantChartAnnotationSource,
  type QuantChartAnnotationStyle,
  type QuantChartAnnotations,
  type QuantChartAnnotationZone,
} from "@chartheart/shared";

export const MIN_CHART_ANNOTATION_BARS = 12;
export const MAX_CHART_ANNOTATION_BARS = 5_000;
const STRUCTURE_WINDOW_BARS = 120;
const SUPPORT_WINDOW_BARS = 120;
const ZONE_WINDOW_BARS = 120;
const FVG_WINDOW_BARS = 300;
const SWEEP_WINDOW_BARS = 300;
const SWEEP_PRIOR_BARS = 10;
const PIVOT_WINDOW = 2;
const SUPPORT_CLUSTER_TOLERANCE = 0.006;

export type ChartAnnotationComputationResult =
  | {
      readonly ok: true;
      readonly annotations: readonly QuantChartAnnotation[];
    }
  | {
      readonly ok: false;
      readonly reason: "chart_data_unavailable" | "insufficient_bars";
      readonly message: string;
    };

interface Pivot {
  readonly index: number;
  readonly bar: ChartBar;
}

function clipText(value: string, maxLength: number): string {
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed.length <= maxLength ? trimmed : trimmed.slice(0, maxLength);
}

function canonicalPrice(value: string, precision: number): string {
  const rounded = roundDecimalString(value, precision);
  return rounded !== null && isValidPositiveDecimalString(rounded)
    ? rounded
    : value;
}

function priceNumber(value: string): number {
  return Number(value);
}

function makePoints(
  points: readonly QuantChartAnnotationPoint[],
): readonly QuantChartAnnotationPoint[] {
  return points.slice(0, QUANT_CHART_ANNOTATION_MAX_POINTS);
}

function makeFact(
  label: string,
  value: string,
  barTimestampMs: number | null,
): QuantChartAnnotationFact {
  return {
    label: clipText(label, 80) || "Fact",
    value: clipText(value, 80) || "n/a",
    barTimestampMs,
  };
}

function lineStyle(
  color: string,
  lineWidth: number,
  style: "solid" | "dashed" | "dotted",
): QuantChartAnnotationStyle {
  return {
    color,
    lineWidth,
    lineStyle: style,
    fillColor: null,
    fillOpacity: null,
  };
}

function zoneStyle(color: string, fillOpacity: number): QuantChartAnnotationStyle {
  return {
    color,
    lineWidth: 1,
    lineStyle: "solid",
    fillColor: color,
    fillOpacity,
  };
}

function stableAnnotationId(input: {
  readonly symbol: string;
  readonly timeframe: string;
  readonly rangePreset: string;
  readonly kind: QuantChartAnnotationKind;
  readonly material: string;
}): string {
  const hash = createHash("sha256")
    .update(
      [
        input.symbol,
        input.timeframe,
        input.rangePreset,
        input.kind,
        input.material,
      ].join("|"),
    )
    .digest("hex")
    .slice(0, 12);
  return `qann-${input.kind}-${hash}`;
}

function findPivotLows(
  bars: readonly ChartBar[],
  window = PIVOT_WINDOW,
): Pivot[] {
  const pivots: Pivot[] = [];
  for (let index = window; index < bars.length - window; index += 1) {
    const bar = bars[index];
    if (bar === undefined) {
      continue;
    }
    let isPivot = true;
    let strictlyLower = false;
    for (
      let neighbour = index - window;
      neighbour <= index + window;
      neighbour += 1
    ) {
      if (neighbour === index) {
        continue;
      }
      const other = bars[neighbour];
      if (other === undefined) {
        continue;
      }
      const comparison = compareDecimalStrings(bar.low, other.low);
      if (comparison > 0) {
        isPivot = false;
        break;
      }
      if (comparison < 0) {
        strictlyLower = true;
      }
    }
    if (isPivot && strictlyLower) {
      pivots.push({ index, bar });
    }
  }
  return pivots;
}

function findPivotHighs(
  bars: readonly ChartBar[],
  window = PIVOT_WINDOW,
): Pivot[] {
  const pivots: Pivot[] = [];
  for (let index = window; index < bars.length - window; index += 1) {
    const bar = bars[index];
    if (bar === undefined) {
      continue;
    }
    let isPivot = true;
    let strictlyHigher = false;
    for (
      let neighbour = index - window;
      neighbour <= index + window;
      neighbour += 1
    ) {
      if (neighbour === index) {
        continue;
      }
      const other = bars[neighbour];
      if (other === undefined) {
        continue;
      }
      const comparison = compareDecimalStrings(bar.high, other.high);
      if (comparison < 0) {
        isPivot = false;
        break;
      }
      if (comparison > 0) {
        strictlyHigher = true;
      }
    }
    if (isPivot && strictlyHigher) {
      pivots.push({ index, bar });
    }
  }
  return pivots;
}

function lowestLowBar(bars: readonly ChartBar[]): ChartBar | null {
  let lowest: ChartBar | null = null;
  for (const bar of bars) {
    if (
      lowest === null ||
      compareDecimalStrings(bar.low, lowest.low) <= 0
    ) {
      lowest = bar;
    }
  }
  return lowest;
}

function highestHighBar(bars: readonly ChartBar[]): ChartBar | null {
  let highest: ChartBar | null = null;
  for (const bar of bars) {
    if (
      highest === null ||
      compareDecimalStrings(bar.high, highest.high) >= 0
    ) {
      highest = bar;
    }
  }
  return highest;
}

interface AnnotationBuildContext {
  readonly symbol: string;
  readonly timeframe: string;
  readonly rangePreset: string;
  readonly precision: number;
  readonly source: QuantChartAnnotationSource;
  readonly latestBar: ChartBar;
}

interface AnnotationDraft {
  readonly kind: QuantChartAnnotationKind;
  readonly label: string;
  readonly direction: QuantChartAnnotationDirection | null;
  readonly points: readonly QuantChartAnnotationPoint[];
  readonly zone: QuantChartAnnotationZone | null;
  readonly style: QuantChartAnnotationStyle;
  readonly facts: readonly QuantChartAnnotationFact[];
}

function finishAnnotation(
  context: AnnotationBuildContext,
  draft: AnnotationDraft,
): QuantChartAnnotation {
  const material = [
    draft.kind,
    draft.label,
    draft.points
      .map((point) => `${point.timestampMs}:${point.price}`)
      .join(","),
    draft.zone === null
      ? "nozone"
      : `${draft.zone.low}:${draft.zone.high}:${draft.zone.fromTimestampMs}:${draft.zone.toTimestampMs}`,
  ].join("|");
  return quantChartAnnotationSchema.parse({
    id: stableAnnotationId({
      symbol: context.symbol,
      timeframe: context.timeframe,
      rangePreset: context.rangePreset,
      kind: draft.kind,
      material,
    }),
    kind: draft.kind,
    label: clipText(draft.label, 120),
    direction: draft.direction,
    points: makePoints(draft.points),
    zone: draft.zone,
    style: draft.style,
    facts: draft.facts.slice(0, 6),
    source: context.source,
  });
}

function buildTrendline(
  bars: readonly ChartBar[],
  context: AnnotationBuildContext,
): QuantChartAnnotation | null {
  const windowBars = bars.slice(-Math.min(STRUCTURE_WINDOW_BARS, bars.length));
  if (windowBars.length < 2) {
    return null;
  }
  const pivots = findPivotLows(windowBars);
  let firstBar: ChartBar | undefined;
  let secondBar: ChartBar | undefined;
  if (pivots.length >= 2) {
    const lastTwo = pivots.slice(-2);
    firstBar = lastTwo[0]?.bar;
    secondBar = lastTwo[1]?.bar;
  }
  if (firstBar === undefined || secondBar === undefined) {
    const midpoint = Math.max(1, Math.floor(windowBars.length / 2));
    const firstHalf = windowBars.slice(0, midpoint);
    const secondHalf = windowBars.slice(midpoint);
    const firstFallback = lowestLowBar(firstHalf);
    const secondFallback = lowestLowBar(secondHalf);
    if (firstFallback === null || secondFallback === null) {
      return null;
    }
    firstBar = firstFallback;
    secondBar = secondFallback;
  }
  if (firstBar.timestampMs === secondBar.timestampMs) {
    return null;
  }
  const firstPrice = canonicalPrice(firstBar.low, context.precision);
  const secondPrice = canonicalPrice(secondBar.low, context.precision);
  const comparison = compareDecimalStrings(secondPrice, firstPrice);
  const higher = comparison > 0;
  const label = higher
    ? "Higher low trendline"
    : comparison < 0
      ? "Lower low trendline"
      : "Swing low trendline";
  return finishAnnotation(context, {
    kind: "trendline",
    label,
    direction: higher ? "bullish" : comparison < 0 ? "bearish" : null,
    points: [
      { timestampMs: firstBar.timestampMs, price: firstPrice },
      { timestampMs: secondBar.timestampMs, price: secondPrice },
    ],
    zone: null,
    style: lineStyle("#2962ff", 2, "solid"),
    facts: [
      makeFact("Bar low", firstPrice, firstBar.timestampMs),
      makeFact("Bar low", secondPrice, secondBar.timestampMs),
    ],
  });
}

function buildRangeExtreme(
  bars: readonly ChartBar[],
  context: AnnotationBuildContext,
  extreme: "high" | "low",
): QuantChartAnnotation | null {
  const bar =
    extreme === "high" ? highestHighBar(bars) : lowestLowBar(bars);
  if (bar === null) {
    return null;
  }
  const rawPrice = extreme === "high" ? bar.high : bar.low;
  const price = canonicalPrice(rawPrice, context.precision);
  const label =
    extreme === "high" ? `Range high ${price}` : `Range low ${price}`;
  return finishAnnotation(context, {
    kind: extreme === "high" ? "range_high" : "range_low",
    label,
    direction: null,
    points: [{ timestampMs: bar.timestampMs, price }],
    zone: null,
    style: lineStyle(
      extreme === "high" ? "#ef5350" : "#26a69a",
      1,
      "dashed",
    ),
    facts: [
      makeFact(
        extreme === "high" ? "Bar high" : "Bar low",
        price,
        bar.timestampMs,
      ),
      makeFact("Bar close", canonicalPrice(bar.close, context.precision), bar.timestampMs),
    ],
  });
}

function buildSupportShelf(
  bars: readonly ChartBar[],
  context: AnnotationBuildContext,
): QuantChartAnnotation | null {
  const windowBars = bars.slice(-Math.min(SUPPORT_WINDOW_BARS, bars.length));
  if (windowBars.length === 0) {
    return null;
  }
  const pivots = findPivotLows(windowBars).filter(
    (pivot) =>
      compareDecimalStrings(
        pivot.bar.low,
        context.latestBar.close,
      ) <= 0,
  );
  interface Cluster {
    readonly pivots: Pivot[];
    readonly anchorLow: number;
  }
  const clusters: Cluster[] = [];
  for (const pivot of pivots) {
    const price = priceNumber(pivot.bar.low);
    const cluster = clusters.find(
      (entry) =>
        Math.abs(price - entry.anchorLow) /
          Math.max(entry.anchorLow, Number.EPSILON) <=
        SUPPORT_CLUSTER_TOLERANCE,
    );
    if (cluster === undefined) {
      clusters.push({ pivots: [pivot], anchorLow: price });
    } else {
      cluster.pivots.push(pivot);
    }
  }
  const ranked = clusters
    .filter((cluster) => cluster.pivots.length >= 2)
    .sort((left, right) => {
      if (right.pivots.length !== left.pivots.length) {
        return right.pivots.length - left.pivots.length;
      }
      const leftLatest = left.pivots[left.pivots.length - 1]?.index ?? 0;
      const rightLatest = right.pivots[right.pivots.length - 1]?.index ?? 0;
      return rightLatest - leftLatest;
    });
  const selected = ranked[0];
  let anchorBar: ChartBar | undefined;
  let touchCount = 1;
  if (selected !== undefined) {
    const sorted = [...selected.pivots].sort((left, right) => {
      const comparison = compareDecimalStrings(
        left.bar.low,
        right.bar.low,
      );
      return comparison !== 0 ? comparison : left.index - right.index;
    });
    const median = sorted[Math.floor(sorted.length / 2)];
    anchorBar = median?.bar;
    touchCount = selected.pivots.length;
  }
  if (anchorBar === undefined) {
    const fallbackBars = windowBars.slice(0, Math.max(1, windowBars.length - 1));
    const fallback = lowestLowBar(fallbackBars);
    if (fallback === null) {
      return null;
    }
    anchorBar = fallback;
  }
  const price = canonicalPrice(anchorBar.low, context.precision);
  return finishAnnotation(context, {
    kind: "support_shelf",
    label: `Support shelf ${price}`,
    direction: null,
    points: [{ timestampMs: anchorBar.timestampMs, price }],
    zone: null,
    style: lineStyle("#26a69a", 2, "dotted"),
    facts: [
      makeFact("Bar low", price, anchorBar.timestampMs),
      makeFact("Touches", String(touchCount), anchorBar.timestampMs),
    ],
  });
}

function buildZone(
  bars: readonly ChartBar[],
  context: AnnotationBuildContext,
  zoneType: "demand" | "supply",
): QuantChartAnnotation | null {
  const windowBars = bars.slice(-Math.min(ZONE_WINDOW_BARS, bars.length));
  if (windowBars.length < 2) {
    return null;
  }
  let pivotBar: ChartBar | undefined;
  if (zoneType === "demand") {
    const pivots = findPivotLows(windowBars);
    pivotBar = pivots[pivots.length - 1]?.bar;
    if (pivotBar === undefined) {
      const fallback = lowestLowBar(windowBars.slice(0, -1));
      pivotBar = fallback ?? undefined;
    }
  } else {
    const pivots = findPivotHighs(windowBars);
    pivotBar = pivots[pivots.length - 1]?.bar;
    if (pivotBar === undefined) {
      const fallback = highestHighBar(windowBars.slice(0, -1));
      pivotBar = fallback ?? undefined;
    }
  }
  if (pivotBar === undefined) {
    return null;
  }
  const low = canonicalPrice(pivotBar.low, context.precision);
  const high = canonicalPrice(pivotBar.high, context.precision);
  const fromTimestampMs = pivotBar.timestampMs;
  const toTimestampMs = Math.max(
    fromTimestampMs,
    context.latestBar.timestampMs,
  );
  const demand = zoneType === "demand";
  const label = `${demand ? "Demand" : "Supply"} zone ${low}-${high}`;
  const color = demand ? "#26a69a" : "#ef5350";
  return finishAnnotation(context, {
    kind: demand ? "demand_zone" : "supply_zone",
    label,
    direction: demand ? "bullish" : "bearish",
    points: [
      { timestampMs: fromTimestampMs, price: high },
      { timestampMs: toTimestampMs, price: low },
    ],
    zone: {
      low,
      high,
      fromTimestampMs,
      toTimestampMs,
    },
    style: zoneStyle(color, 0.16),
    facts: [
      makeFact("Bar low", low, pivotBar.timestampMs),
      makeFact("Bar high", high, pivotBar.timestampMs),
      makeFact(
        "Bar close",
        canonicalPrice(pivotBar.close, context.precision),
        pivotBar.timestampMs,
      ),
    ],
  });
}

interface FvgCandidate {
  readonly direction: QuantChartAnnotationDirection;
  readonly low: string;
  readonly high: string;
  readonly leftBar: ChartBar;
  readonly rightBar: ChartBar;
}

function findUnfilledFvgs(bars: readonly ChartBar[]): FvgCandidate[] {
  const candidates: FvgCandidate[] = [];
  const scanStart = Math.max(2, bars.length - FVG_WINDOW_BARS);
  for (
    let index = bars.length - 1;
    index >= scanStart && candidates.length < 2;
    index -= 1
  ) {
    const left = bars[index - 2];
    const right = bars[index];
    if (left === undefined || right === undefined) {
      continue;
    }
    if (compareDecimalStrings(right.low, left.high) > 0) {
      const filled = bars
        .slice(index + 1)
        .some((bar) => compareDecimalStrings(bar.low, left.high) <= 0);
      if (!filled) {
        candidates.push({
          direction: "bullish",
          low: left.high,
          high: right.low,
          leftBar: left,
          rightBar: right,
        });
      }
      continue;
    }
    if (compareDecimalStrings(right.high, left.low) < 0) {
      const filled = bars
        .slice(index + 1)
        .some((bar) => compareDecimalStrings(bar.high, left.low) >= 0);
      if (!filled) {
        candidates.push({
          direction: "bearish",
          low: right.high,
          high: left.low,
          leftBar: left,
          rightBar: right,
        });
      }
    }
  }
  return candidates;
}

function buildFvgs(
  bars: readonly ChartBar[],
  context: AnnotationBuildContext,
): QuantChartAnnotation[] {
  const annotations: QuantChartAnnotation[] = [];
  for (const candidate of findUnfilledFvgs(bars)) {
    const low = canonicalPrice(candidate.low, context.precision);
    const high = canonicalPrice(candidate.high, context.precision);
    if (compareDecimalStrings(low, high) > 0) {
      continue;
    }
    const color = candidate.direction === "bullish" ? "#26a69a" : "#ef5350";
    annotations.push(
      finishAnnotation(context, {
        kind: "fvg",
        label: `Unfilled ${candidate.direction} FVG ${low}-${high}`,
        direction: candidate.direction,
        points: [
          { timestampMs: candidate.leftBar.timestampMs, price: high },
          { timestampMs: context.latestBar.timestampMs, price: low },
        ],
        zone: {
          low,
          high,
          fromTimestampMs: candidate.leftBar.timestampMs,
          toTimestampMs: Math.max(
            candidate.leftBar.timestampMs,
            context.latestBar.timestampMs,
          ),
        },
        style: zoneStyle(color, 0.2),
        facts: [
          makeFact(
            "Left bar high",
            canonicalPrice(candidate.leftBar.high, context.precision),
            candidate.leftBar.timestampMs,
          ),
          makeFact(
            "Right bar low",
            canonicalPrice(candidate.rightBar.low, context.precision),
            candidate.rightBar.timestampMs,
          ),
        ],
      }),
    );
  }
  return annotations;
}

function buildLiquiditySweeps(
  bars: readonly ChartBar[],
  context: AnnotationBuildContext,
): QuantChartAnnotation[] {
  const annotations: QuantChartAnnotation[] = [];
  const scanStart = Math.max(1, bars.length - SWEEP_WINDOW_BARS);
  for (
    let index = bars.length - 1;
    index >= scanStart && annotations.length < 2;
    index -= 1
  ) {
    const bar = bars[index];
    if (bar === undefined) {
      continue;
    }
    const priorBars = bars.slice(
      Math.max(0, index - SWEEP_PRIOR_BARS),
      index,
    );
    if (priorBars.length === 0) {
      continue;
    }
    const priorHighBar = highestHighBar(priorBars);
    const priorLowBar = lowestLowBar(priorBars);
    if (priorHighBar === null || priorLowBar === null) {
      continue;
    }
    if (
      compareDecimalStrings(bar.high, priorHighBar.high) > 0 &&
      compareDecimalStrings(bar.close, priorHighBar.high) < 0
    ) {
      const price = canonicalPrice(bar.high, context.precision);
      annotations.push(
        finishAnnotation(context, {
          kind: "liquidity_sweep",
          label: `Liquidity sweep high ${price}`,
          direction: "bearish",
          points: [{ timestampMs: bar.timestampMs, price }],
          zone: null,
          style: lineStyle("#ef5350", 2, "solid"),
          facts: [
            makeFact("Bar high", price, bar.timestampMs),
            makeFact(
              "Bar close",
              canonicalPrice(bar.close, context.precision),
              bar.timestampMs,
            ),
            makeFact(
              "Prior high",
              canonicalPrice(priorHighBar.high, context.precision),
              priorHighBar.timestampMs,
            ),
          ],
        }),
      );
    }
    if (
      annotations.length < 2 &&
      compareDecimalStrings(bar.low, priorLowBar.low) < 0 &&
      compareDecimalStrings(bar.close, priorLowBar.low) > 0
    ) {
      const price = canonicalPrice(bar.low, context.precision);
      annotations.push(
        finishAnnotation(context, {
          kind: "liquidity_sweep",
          label: `Liquidity sweep low ${price}`,
          direction: "bullish",
          points: [{ timestampMs: bar.timestampMs, price }],
          zone: null,
          style: lineStyle("#26a69a", 2, "solid"),
          facts: [
            makeFact("Bar low", price, bar.timestampMs),
            makeFact(
              "Bar close",
              canonicalPrice(bar.close, context.precision),
              bar.timestampMs,
            ),
            makeFact(
              "Prior low",
              canonicalPrice(priorLowBar.low, context.precision),
              priorLowBar.timestampMs,
            ),
          ],
        }),
      );
    }
  }
  return annotations;
}

export function annotationPresetIncludes(
  preset: QuantChartAnnotationPreset,
  group: "structure" | "zones",
): boolean {
  return preset === "all" || preset === group;
}

export function computeChartAnnotations(input: {
  readonly history: ChartHistoryResponse;
  readonly preset: QuantChartAnnotationPreset;
  readonly rangePreset?: ChartHistoryResponse["coverage"]["rangePreset"];
}): ChartAnnotationComputationResult {
  const { history, preset } = input;
  if (history.status !== "ready" || history.bars.length === 0) {
    return {
      ok: false,
      reason: "chart_data_unavailable",
      message: `No validated ${history.timeframe} bars are available for ${history.symbol}; no chart annotations were drawn.`,
    };
  }
  if (history.bars.length < MIN_CHART_ANNOTATION_BARS) {
    return {
      ok: false,
      reason: "insufficient_bars",
      message: `At least ${String(MIN_CHART_ANNOTATION_BARS)} validated ${history.timeframe} bars are required to compute chart annotations for ${history.symbol}; received ${String(history.bars.length)} and drew nothing.`,
    };
  }
  const bars = history.bars.slice(-MAX_CHART_ANNOTATION_BARS);
  const latestBar = bars[bars.length - 1];
  if (latestBar === undefined) {
    return {
      ok: false,
      reason: "chart_data_unavailable",
      message: `No validated ${history.timeframe} bars are available for ${history.symbol}; no chart annotations were drawn.`,
    };
  }
  const source: QuantChartAnnotationSource = {
    sourceId: history.source,
    sourceLabel: history.sourceLabel,
    asOf: history.asOf,
    freshness: history.freshness,
  };
  const context: AnnotationBuildContext = {
    symbol: history.symbol,
    timeframe: history.timeframe,
    rangePreset: input.rangePreset ?? history.coverage.rangePreset ?? "1M",
    precision: history.precision,
    source,
    latestBar,
  };
  const annotations: QuantChartAnnotation[] = [];
  if (annotationPresetIncludes(preset, "structure")) {
    const trendline = buildTrendline(bars, context);
    if (trendline !== null) {
      annotations.push(trendline);
    }
    const rangeHigh = buildRangeExtreme(bars, context, "high");
    if (rangeHigh !== null) {
      annotations.push(rangeHigh);
    }
    const rangeLow = buildRangeExtreme(bars, context, "low");
    if (rangeLow !== null) {
      annotations.push(rangeLow);
    }
    const support = buildSupportShelf(bars, context);
    if (support !== null) {
      annotations.push(support);
    }
  }
  if (annotationPresetIncludes(preset, "zones")) {
    const demand = buildZone(bars, context, "demand");
    if (demand !== null) {
      annotations.push(demand);
    }
    const supply = buildZone(bars, context, "supply");
    if (supply !== null) {
      annotations.push(supply);
    }
    annotations.push(...buildFvgs(bars, context));
    annotations.push(...buildLiquiditySweeps(bars, context));
  }
  return {
    ok: true,
    annotations: annotations.slice(0, QUANT_CHART_ANNOTATION_MAX_COUNT),
  };
}

export function buildChartAnnotationDocument(input: {
  readonly history: ChartHistoryResponse;
  readonly preset: QuantChartAnnotationPreset;
  readonly annotations: readonly QuantChartAnnotation[];
  readonly generatedAt: string;
  readonly rangePreset?: ChartHistoryResponse["coverage"]["rangePreset"];
}): QuantChartAnnotations {
  return quantChartAnnotationsSchema.parse({
    schemaVersion: 1,
    generatedAt: input.generatedAt,
    symbol: input.history.symbol,
    timeframe: input.history.timeframe,
    rangePreset:
      input.rangePreset ?? input.history.coverage.rangePreset ?? "1M",
    precision: input.history.precision,
    currency: input.history.currency,
    preset: input.preset,
    barCount: input.history.bars.length,
    annotations: [...input.annotations].slice(0, QUANT_CHART_ANNOTATION_MAX_COUNT),
    limits: {
      maxAnnotations: QUANT_CHART_ANNOTATION_MAX_COUNT,
      maxPointsPerAnnotation: QUANT_CHART_ANNOTATION_MAX_POINTS,
    },
  });
}
