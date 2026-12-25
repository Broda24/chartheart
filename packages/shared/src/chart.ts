import { z } from "zod";
import { compareDecimalStrings, isSignedDecimalString } from "./decimal.js";
import { DATA_FRESHNESS_STATES } from "./freshness.js";
import { QUOTE_DELAY_TIERS } from "./market.js";
import { DATA_ORIGINS } from "./market-data-policy.js";
import { marketSurfaceErrorSchema } from "./market-snapshot.js";
import { MAX_PROVIDER_BARS } from "./market-validation.js";
import { timeframeDurationMs } from "./timeframes.js";

/**
 * Chart history contract shared by the server history, symbol search and live
 * stream routes and the browser Vela provider adapter. Bars are validated
 * canonical records; raw vendor payloads never cross this boundary.
 */
export const CHART_HISTORY_SUPPORTED_TIMEFRAMES = [
  "5m",
  "15m",
  "1h",
  "2h",
  "4h",
  "6h",
  "12h",
  "1d",
] as const;
export type ChartHistoryTimeframe =
  (typeof CHART_HISTORY_SUPPORTED_TIMEFRAMES)[number];

/** Timeframes served directly by the Alpaca US equities/ETFs chart adapter. */
export const ALPACA_CHART_TIMEFRAMES = ["5m", "15m", "1h", "1d"] as const;
export type AlpacaChartTimeframe = (typeof ALPACA_CHART_TIMEFRAMES)[number];

export function isAlpacaChartTimeframe(
  value: string,
): value is AlpacaChartTimeframe {
  return (ALPACA_CHART_TIMEFRAMES as readonly string[]).includes(value);
}

export function isChartHistoryTimeframe(
  value: string,
): value is ChartHistoryTimeframe {
  return (CHART_HISTORY_SUPPORTED_TIMEFRAMES as readonly string[]).includes(
    value,
  );
}

export const CHART_SYMBOL_SOURCES = ["coinbase", "alpaca"] as const;
export type ChartSymbolSource = (typeof CHART_SYMBOL_SOURCES)[number];

export function chartTimeframesForSource(
  source: ChartSymbolSource,
): readonly ChartHistoryTimeframe[] {
  return source === "alpaca"
    ? ALPACA_CHART_TIMEFRAMES
    : CHART_HISTORY_SUPPORTED_TIMEFRAMES;
}

export function isChartTimeframeSupportedForSource(
  source: ChartSymbolSource,
  timeframe: string,
): timeframe is ChartHistoryTimeframe {
  return (
    chartTimeframesForSource(source) as readonly string[]
  ).includes(timeframe);
}

/** Vela's canonical timeframe tokens (bare minutes, uppercase 1D). */
export const CHART_VELA_TIMEFRAMES: Readonly<
  Record<ChartHistoryTimeframe, string>
> = Object.freeze({
  "5m": "5",
  "15m": "15",
  "1h": "60",
  "2h": "120",
  "4h": "240",
  "6h": "360",
  "12h": "720",
  "1d": "1D",
});

export function chartHistoryTimeframeToVela(
  timeframe: ChartHistoryTimeframe,
): string {
  return CHART_VELA_TIMEFRAMES[timeframe];
}

/**
 * Maps Vela's timeframe tokens and aliases to Chartheart's validated history
 * timeframes. Returns null for timeframes the bridge does not serve.
 */
export function velaTimeframeToChartHistory(
  value: string,
): ChartHistoryTimeframe | null {
  const normalized = value.trim().toLowerCase();
  switch (normalized) {
    case "5":
    case "5m":
      return "5m";
    case "15":
    case "15m":
      return "15m";
    case "60":
    case "1h":
      return "1h";
    case "120":
    case "2h":
      return "2h";
    case "240":
    case "4h":
      return "4h";
    case "360":
    case "6h":
      return "6h";
    case "720":
    case "12h":
      return "12h";
    case "d":
    case "1d":
      return "1d";
    default:
      return null;
  }
}

export const CHART_RANGE_PRESETS = ["1D", "1W", "1M", "3M"] as const;
export const DEFAULT_CHART_RANGE_PRESET: ChartRangePreset = "1M";
export const DEFAULT_CHART_TIMEFRAME: ChartHistoryTimeframe = "1h";
export type ChartRangePreset = (typeof CHART_RANGE_PRESETS)[number];

export function isChartRangePreset(value: string): value is ChartRangePreset {
  return (CHART_RANGE_PRESETS as readonly string[]).includes(value);
}

export const CHART_RANGE_PRESET_DURATION_MS: Readonly<
  Record<ChartRangePreset, number>
> = Object.freeze({
  "1D": 86_400_000,
  "1W": 7 * 86_400_000,
  "1M": 30 * 86_400_000,
  "3M": 90 * 86_400_000,
});

/** Upper bound on bars returned by one chart history HTTP response. */
export const MAX_CHART_HISTORY_BARS = 5_000;
export const MAX_CHART_SYMBOL_SEARCH_RESULTS = 50;
export const MAX_CHART_SYMBOL_QUERY_LENGTH = 64;
export const CHART_SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9._/-]{1,31}$/;

export function chartRangeBarCount(
  range: ChartRangePreset,
  timeframe: ChartHistoryTimeframe,
): number {
  const duration = CHART_RANGE_PRESET_DURATION_MS[range];
  const barMs = timeframeDurationMs(timeframe);
  return Math.max(1, Math.ceil(duration / barMs));
}

const isoDateTimeSchema = z.iso.datetime();

const positiveDecimalStringSchema = z
  .string()
  .min(1)
  .max(40)
  .refine(
    (value) =>
      isSignedDecimalString(value) && compareDecimalStrings(value, "0") > 0,
    "Expected a positive decimal string",
  );

const nonNegativeDecimalStringSchema = z
  .string()
  .min(1)
  .max(40)
  .refine(
    (value) =>
      isSignedDecimalString(value) && compareDecimalStrings(value, "0") >= 0,
    "Expected a non-negative decimal string",
  );

export const chartBarSchema = z
  .object({
    timestampMs: z.number().int().min(0).max(8_640_000_000_000_000),
    open: positiveDecimalStringSchema,
    high: positiveDecimalStringSchema,
    low: positiveDecimalStringSchema,
    close: positiveDecimalStringSchema,
    volume: nonNegativeDecimalStringSchema,
  })
  .strict()
  .superRefine((bar, context) => {
    if (
      compareDecimalStrings(bar.high, bar.open) < 0 ||
      compareDecimalStrings(bar.high, bar.close) < 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["high"],
        message: "Bar high must be at least open and close",
      });
    }
    if (
      compareDecimalStrings(bar.low, bar.open) > 0 ||
      compareDecimalStrings(bar.low, bar.close) > 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["low"],
        message: "Bar low must be at most open and close",
      });
    }
  });
export type ChartBar = z.infer<typeof chartBarSchema>;

export const chartAggregationSchema = z
  .object({
    aggregated: z.boolean(),
    sourceTimeframe: z.enum(CHART_HISTORY_SUPPORTED_TIMEFRAMES),
    providerGranularitySeconds: z.number().int().positive().max(86_400).nullable(),
    label: z.string().min(1).max(120),
  })
  .strict()
  .superRefine((aggregation, context) => {
    if (
      aggregation.aggregated &&
      aggregation.providerGranularitySeconds === null
    ) {
      context.addIssue({
        code: "custom",
        path: ["providerGranularitySeconds"],
        message: "Aggregated series requires its provider granularity",
      });
    }
  });
export type ChartAggregationMetadata = z.infer<typeof chartAggregationSchema>;

export const chartCoverageSchema = z
  .object({
    rangePreset: z.enum(CHART_RANGE_PRESETS).nullable(),
    requestedBars: z.number().int().min(1).max(MAX_PROVIDER_BARS),
    returnedBars: z.number().int().min(0).max(MAX_CHART_HISTORY_BARS),
    truncated: z.boolean(),
    earliestTimestampMs: z.number().int().min(0).nullable(),
    latestTimestampMs: z.number().int().min(0).nullable(),
  })
  .strict()
  .superRefine((coverage, context) => {
    if (coverage.returnedBars === 0) {
      if (
        coverage.earliestTimestampMs !== null ||
        coverage.latestTimestampMs !== null
      ) {
        context.addIssue({
          code: "custom",
          path: ["earliestTimestampMs"],
          message: "Empty coverage must not carry bar timestamps",
        });
      }
      return;
    }
    const { earliestTimestampMs, latestTimestampMs } = coverage;
    if (earliestTimestampMs === null || latestTimestampMs === null) {
      context.addIssue({
        code: "custom",
        path: ["earliestTimestampMs"],
        message: "Coverage with bars requires earliest and latest timestamps",
      });
      return;
    }
    if (earliestTimestampMs > latestTimestampMs) {
      context.addIssue({
        code: "custom",
        path: ["earliestTimestampMs"],
        message: "Coverage earliest timestamp exceeds latest timestamp",
      });
    }
    if (coverage.returnedBars > coverage.requestedBars) {
      context.addIssue({
        code: "custom",
        path: ["returnedBars"],
        message: "Coverage returned bars cannot exceed requested bars",
      });
    }
    if (!coverage.truncated && coverage.returnedBars > coverage.requestedBars) {
      context.addIssue({
        code: "custom",
        path: ["returnedBars"],
        message: "Untruncated coverage cannot exceed requested bars",
      });
    }
  });
export type ChartCoverageMetadata = z.infer<typeof chartCoverageSchema>;

export const chartHistoryResponseSchema = z
  .object({
    status: z.enum(["ready", "empty"]),
    generatedAt: isoDateTimeSchema,
    symbol: z.string().min(1).max(32),
    name: z.string().min(1).max(80),
    assetClass: z.enum(["crypto", "us_equity", "us_etf"]),
    precision: z.number().int().min(0).max(18),
    currency: z.string().min(1).max(16),
    tickSize: positiveDecimalStringSchema,
    timeframe: z.enum(CHART_HISTORY_SUPPORTED_TIMEFRAMES),
    aggregation: chartAggregationSchema,
    coverage: chartCoverageSchema,
    source: z.string().min(1).max(32),
    sourceLabel: z.string().min(1).max(80),
    venue: z.string().min(1).max(80),
    delayTier: z.enum(QUOTE_DELAY_TIERS),
    freshness: z.enum(DATA_FRESHNESS_STATES),
    asOf: isoDateTimeSchema.nullable(),
    fetchedAt: isoDateTimeSchema.nullable(),
    staleAfterMs: z.number().int().positive(),
    snapshotId: z.string().min(1).max(160).nullable(),
    snapshotHash: z.string().min(1).max(160).nullable(),
    dataOrigin: z.enum(DATA_ORIGINS),
    demoLabel: z.string().min(1).max(160).nullable(),
    bars: z.array(chartBarSchema).max(MAX_CHART_HISTORY_BARS),
    error: marketSurfaceErrorSchema.nullable(),
  })
  .strict()
  .superRefine((response, context) => {
    const issue = (message: string, path: string): void => {
      context.addIssue({ code: "custom", message, path: [path] });
    };
    if (response.coverage.returnedBars !== response.bars.length) {
      issue(
        "Coverage returned bars must equal the validated bar count",
        "coverage",
      );
    }
    if (response.bars.length > 0) {
      const first = response.bars[0];
      const last = response.bars[response.bars.length - 1];
      if (
        first !== undefined &&
        response.coverage.earliestTimestampMs !== first.timestampMs
      ) {
        issue(
          "Coverage earliest timestamp must match the first bar",
          "coverage",
        );
      }
      if (
        last !== undefined &&
        response.coverage.latestTimestampMs !== last.timestampMs
      ) {
        issue(
          "Coverage latest timestamp must match the last bar",
          "coverage",
        );
      }
      for (let index = 1; index < response.bars.length; index += 1) {
        const previous = response.bars[index - 1];
        const current = response.bars[index];
        if (
          previous !== undefined &&
          current !== undefined &&
          current.timestampMs <= previous.timestampMs
        ) {
          issue(
            "Chart bars must be strictly ascending with unique timestamps",
            "bars",
          );
          break;
        }
      }
    }
    if (response.status === "empty") {
      if (response.bars.length > 0) {
        issue("Empty chart history must not carry bars", "bars");
      }
      if (
        response.asOf !== null ||
        response.snapshotId !== null ||
        response.snapshotHash !== null
      ) {
        issue(
          "Empty chart history must not carry bar freshness metadata",
          "asOf",
        );
      }
      if (response.freshness !== "missing") {
        issue("Empty chart history freshness must be missing", "freshness");
      }
      return;
    }
    if (response.bars.length === 0) {
      issue("Ready chart history requires at least one validated bar", "bars");
    }
    if (
      response.asOf === null ||
      response.fetchedAt === null ||
      response.snapshotId === null ||
      response.snapshotHash === null
    ) {
      issue(
        "Ready chart history requires asOf, fetchedAt and snapshot identity",
        "asOf",
      );
    }
    if (response.freshness === "missing") {
      issue("Ready chart history cannot be missing", "freshness");
    }
  });
export type ChartHistoryResponse = z.infer<typeof chartHistoryResponseSchema>;

export const chartSymbolSchema = z
  .object({
    symbol: z.string().min(2).max(32).regex(CHART_SYMBOL_PATTERN),
    name: z.string().min(1).max(120),
    base: z.string().min(1).max(32),
    quote: z.string().min(1).max(16),
    assetClass: z.enum(["crypto", "us_equity", "us_etf"]),
    precision: z.number().int().min(0).max(18),
    currency: z.string().min(1).max(16),
    tickSize: positiveDecimalStringSchema,
    source: z.enum(CHART_SYMBOL_SOURCES),
    venue: z.string().min(1).max(80),
    delayTier: z.enum(QUOTE_DELAY_TIERS),
    supportedTimeframes: z
      .array(z.enum(CHART_HISTORY_SUPPORTED_TIMEFRAMES))
      .min(1)
      .max(CHART_HISTORY_SUPPORTED_TIMEFRAMES.length),
    tradable: z.boolean(),
  })
  .strict();
export type ChartSymbol = z.infer<typeof chartSymbolSchema>;

export const chartSymbolProviderStatusSchema = z
  .object({
    id: z.enum(CHART_SYMBOL_SOURCES),
    venue: z.string().min(1).max(80),
    state: z.enum(["ready", "gap"]),
    error: marketSurfaceErrorSchema.nullable(),
  })
  .strict()
  .superRefine((provider, context) => {
    if (provider.state === "ready" && provider.error !== null) {
      context.addIssue({
        code: "custom",
        path: ["error"],
        message: "Ready symbol provider must not carry an error",
      });
    }
    if (provider.state === "gap" && provider.error === null) {
      context.addIssue({
        code: "custom",
        path: ["error"],
        message: "Gap symbol provider requires an explicit error",
      });
    }
  });
export type ChartSymbolProviderStatus = z.infer<
  typeof chartSymbolProviderStatusSchema
>;

export const CHART_SYMBOL_SEARCH_SOURCES = [
  "coinbase",
  "alpaca",
  "mixed",
] as const;
export type ChartSymbolSearchSource =
  (typeof CHART_SYMBOL_SEARCH_SOURCES)[number];

export const chartSymbolSearchResponseSchema = z
  .object({
    query: z.string().max(MAX_CHART_SYMBOL_QUERY_LENGTH),
    source: z.enum(CHART_SYMBOL_SEARCH_SOURCES),
    venue: z.string().min(1).max(80),
    fetchedAt: isoDateTimeSchema.nullable(),
    symbols: z.array(chartSymbolSchema).max(MAX_CHART_SYMBOL_SEARCH_RESULTS),
    providers: z.array(chartSymbolProviderStatusSchema).min(1).max(2),
    truncated: z.boolean(),
    error: marketSurfaceErrorSchema.nullable(),
  })
  .strict()
  .superRefine((response, context) => {
    if (response.symbols.length > 0 && response.fetchedAt === null) {
      context.addIssue({
        code: "custom",
        path: ["fetchedAt"],
        message: "Symbol results require a validated fetch time",
      });
    }
  });
export type ChartSymbolSearchResponse = z.infer<
  typeof chartSymbolSearchResponseSchema
>;

export const CHART_STREAM_STATUS_STATES = ["live", "stale"] as const;
export type ChartStreamStatusState = (typeof CHART_STREAM_STATUS_STATES)[number];
export const CHART_STREAM_FRESHNESS_STATES = [
  "live",
  "stale",
  "delayed",
] as const;
export type ChartStreamFreshness =
  (typeof CHART_STREAM_FRESHNESS_STATES)[number];

export const chartStreamStatusMessageSchema = z
  .object({
    type: z.literal("status"),
    symbol: z.string().min(1).max(32),
    timeframe: z.enum(CHART_HISTORY_SUPPORTED_TIMEFRAMES),
    state: z.enum(CHART_STREAM_STATUS_STATES),
    freshness: z.enum(CHART_STREAM_FRESHNESS_STATES),
    error: marketSurfaceErrorSchema.nullable(),
    asOf: isoDateTimeSchema.nullable(),
    fetchedAt: isoDateTimeSchema.nullable(),
    occurredAt: isoDateTimeSchema,
    aggregation: chartAggregationSchema,
  })
  .strict()
  .superRefine((message, context) => {
    if (message.state === "live") {
      if (message.freshness === "stale") {
        context.addIssue({
          code: "custom",
          path: ["freshness"],
          message: "Live stream status requires live or delayed freshness",
        });
      }
      if (message.error !== null) {
        context.addIssue({
          code: "custom",
          path: ["error"],
          message: "Live stream status must not carry an error",
        });
      }
      if (message.asOf === null || message.fetchedAt === null) {
        context.addIssue({
          code: "custom",
          path: ["asOf"],
          message: "Live stream status requires asOf and fetchedAt",
        });
      }
    } else {
      if (message.freshness !== "stale") {
        context.addIssue({
          code: "custom",
          path: ["freshness"],
          message: "Stale stream status requires stale freshness",
        });
      }
      if (message.error === null) {
        context.addIssue({
          code: "custom",
          path: ["error"],
          message: "Stale stream status requires an error",
        });
      }
    }
  });
export type ChartStreamStatusMessage = z.infer<
  typeof chartStreamStatusMessageSchema
>;

export const CHART_STREAM_BARS_FRESHNESS_STATES = ["live", "delayed"] as const;

export const chartStreamBarsMessageSchema = z
  .object({
    type: z.literal("bars"),
    symbol: z.string().min(1).max(32),
    timeframe: z.enum(CHART_HISTORY_SUPPORTED_TIMEFRAMES),
    bars: z.array(chartBarSchema).min(1).max(5),
    freshness: z.enum(CHART_STREAM_BARS_FRESHNESS_STATES),
    asOf: isoDateTimeSchema,
    fetchedAt: isoDateTimeSchema,
    updateSnapshotId: z.string().min(1).max(160),
    aggregation: chartAggregationSchema,
  })
  .strict()
  .superRefine((message, context) => {
    let previousTimestampMs: number | null = null;
    for (const bar of message.bars) {
      if (previousTimestampMs !== null && bar.timestampMs <= previousTimestampMs) {
        context.addIssue({
          code: "custom",
          path: ["bars"],
          message: "Stream bars must be strictly ascending and unique",
        });
        break;
      }
      previousTimestampMs = bar.timestampMs;
    }
    const last = message.bars[message.bars.length - 1];
    if (last !== undefined && Date.parse(message.asOf) !== last.timestampMs) {
      context.addIssue({
        code: "custom",
        path: ["asOf"],
        message: "Stream bars asOf must match the last bar timestamp",
      });
    }
  });
export type ChartStreamBarsMessage = z.infer<typeof chartStreamBarsMessageSchema>;

export const chartStreamMessageSchema = z.discriminatedUnion("type", [
  chartStreamStatusMessageSchema,
  chartStreamBarsMessageSchema,
]);
export type ChartStreamMessage = z.infer<typeof chartStreamMessageSchema>;
