import type {
  ChartAggregationMetadata,
  ChartBar,
  ChartCoverageMetadata,
  ChartHistoryResponse,
  ChartHistoryTimeframe,
  ChartRangePreset,
  ChartStreamBarsMessage,
  ChartStreamMessage,
  ChartStreamStatusMessage,
  ChartSymbol,
  ChartSymbolSearchResponse,
} from "@chartheart/shared";
import { ApiError, requestJson } from "../api";

export const CHART_HISTORY_TIMEFRAMES: readonly ChartHistoryTimeframe[] = [
  "5m",
  "15m",
  "1h",
  "2h",
  "4h",
  "6h",
  "12h",
  "1d",
];
export const ALPACA_CHART_TIMEFRAMES: readonly ChartHistoryTimeframe[] = [
  "5m",
  "15m",
  "1h",
  "1d",
];
export function isAlpacaChartTimeframe(
  value: string,
): value is ChartHistoryTimeframe {
  return (ALPACA_CHART_TIMEFRAMES as readonly string[]).includes(value);
}
export const CHART_RANGE_PRESETS: readonly ChartRangePreset[] = [
  "1D",
  "1W",
  "1M",
  "3M",
];
export const DEFAULT_CHART_TIMEFRAME: ChartHistoryTimeframe = "1h";
export const DEFAULT_CHART_RANGE_PRESET: ChartRangePreset = "1M";
export const MAX_CHART_HISTORY_BARS = 5_000;
export const MAX_CHART_SYMBOL_SEARCH_RESULTS = 50;

export function isChartHistoryTimeframe(
  value: string,
): value is ChartHistoryTimeframe {
  return (CHART_HISTORY_TIMEFRAMES as readonly string[]).includes(value);
}

export function isChartRangePreset(value: string): value is ChartRangePreset {
  return (CHART_RANGE_PRESETS as readonly string[]).includes(value);
}

const CHART_VELA_TIMEFRAMES: Readonly<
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

export function toVelaTimeframe(timeframe: ChartHistoryTimeframe): string {
  return CHART_VELA_TIMEFRAMES[timeframe];
}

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

const DECIMAL_PATTERN = /^-?(?:0|[1-9]\d{0,39})(?:\.\d{1,40})?$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const CHART_ERROR_CODES = [
  "provider_http_error",
  "rate_limited",
  "timeout",
  "network_error",
  "invalid_payload",
  "duplicate_timestamp",
  "non_monotonic_timestamp",
  "invalid_credentials",
  "missing_credentials",
  "vault_locked",
  "unsupported_timeframe",
  "unsupported_range",
] as const;
type ChartErrorCode = (typeof CHART_ERROR_CODES)[number];
const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9._/-]{1,31}$/;

function isChartErrorCode(value: unknown): value is ChartErrorCode {
  return (
    typeof value === "string" &&
    (CHART_ERROR_CODES as readonly string[]).includes(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ISO_TIMESTAMP_PATTERN.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function isPositiveDecimal(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    DECIMAL_PATTERN.test(value) &&
    !value.startsWith("-") &&
    /[1-9]/.test(value)
  );
}

function isNonNegativeDecimal(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    DECIMAL_PATTERN.test(value) &&
    !value.startsWith("-")
  );
}

function comparePositiveDecimals(left: string, right: string): number {
  const split = (value: string): [string, string] => {
    const [integerRaw = "0", fractionRaw = ""] = value.split(".");
    return [
      integerRaw.replace(/^0+(?=\d)/, "") || "0",
      fractionRaw.replace(/0+$/, ""),
    ];
  };
  const [leftInteger, leftFraction] = split(left);
  const [rightInteger, rightFraction] = split(right);
  if (leftInteger.length !== rightInteger.length) {
    return leftInteger.length < rightInteger.length ? -1 : 1;
  }
  if (leftInteger !== rightInteger) {
    return leftInteger < rightInteger ? -1 : 1;
  }
  const length = Math.max(leftFraction.length, rightFraction.length);
  const leftPadded = leftFraction.padEnd(length, "0");
  const rightPadded = rightFraction.padEnd(length, "0");
  if (leftPadded === rightPadded) {
    return 0;
  }
  return leftPadded < rightPadded ? -1 : 1;
}

function parseBar(value: unknown): ChartBar | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    !hasOnlyKeys(value, [
      "timestampMs",
      "open",
      "high",
      "low",
      "close",
      "volume",
    ]) ||
    typeof value.timestampMs !== "number" ||
    !Number.isInteger(value.timestampMs) ||
    value.timestampMs < 0 ||
    value.timestampMs > 8_640_000_000_000_000 ||
    !isPositiveDecimal(value.open) ||
    !isPositiveDecimal(value.high) ||
    !isPositiveDecimal(value.low) ||
    !isPositiveDecimal(value.close) ||
    !isNonNegativeDecimal(value.volume)
  ) {
    return null;
  }
  if (
    comparePositiveDecimals(value.high, value.open) < 0 ||
    comparePositiveDecimals(value.high, value.close) < 0 ||
    comparePositiveDecimals(value.low, value.open) > 0 ||
    comparePositiveDecimals(value.low, value.close) > 0
  ) {
    return null;
  }
  return {
    timestampMs: value.timestampMs,
    open: value.open,
    high: value.high,
    low: value.low,
    close: value.close,
    volume: value.volume,
  };
}

function parseAggregation(value: unknown): ChartAggregationMetadata | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "aggregated",
      "sourceTimeframe",
      "providerGranularitySeconds",
      "label",
    ]) ||
    typeof value.aggregated !== "boolean" ||
    typeof value.sourceTimeframe !== "string" ||
    !isChartHistoryTimeframe(value.sourceTimeframe) ||
    (value.providerGranularitySeconds !== null &&
      (typeof value.providerGranularitySeconds !== "number" ||
        !Number.isInteger(value.providerGranularitySeconds) ||
        value.providerGranularitySeconds <= 0 ||
        value.providerGranularitySeconds > 86_400)) ||
    typeof value.label !== "string" ||
    value.label.length === 0 ||
    value.label.length > 120
  ) {
    return null;
  }
  if (
    value.aggregated &&
    value.providerGranularitySeconds === null
  ) {
    return null;
  }
  return {
    aggregated: value.aggregated,
    sourceTimeframe: value.sourceTimeframe,
    providerGranularitySeconds: value.providerGranularitySeconds,
    label: value.label,
  };
}

function parseCoverage(value: unknown): ChartCoverageMetadata | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "rangePreset",
      "requestedBars",
      "returnedBars",
      "truncated",
      "earliestTimestampMs",
      "latestTimestampMs",
    ]) ||
    (value.rangePreset !== null &&
      (typeof value.rangePreset !== "string" ||
        !isChartRangePreset(value.rangePreset))) ||
    typeof value.requestedBars !== "number" ||
    !Number.isInteger(value.requestedBars) ||
    value.requestedBars < 1 ||
    value.requestedBars > 50_000 ||
    typeof value.returnedBars !== "number" ||
    !Number.isInteger(value.returnedBars) ||
    value.returnedBars < 0 ||
    value.returnedBars > MAX_CHART_HISTORY_BARS ||
    typeof value.truncated !== "boolean" ||
    (value.earliestTimestampMs !== null &&
      (typeof value.earliestTimestampMs !== "number" ||
        !Number.isInteger(value.earliestTimestampMs) ||
        value.earliestTimestampMs < 0)) ||
    (value.latestTimestampMs !== null &&
      (typeof value.latestTimestampMs !== "number" ||
        !Number.isInteger(value.latestTimestampMs) ||
        value.latestTimestampMs < 0))
  ) {
    return null;
  }
  if (value.returnedBars > value.requestedBars) {
    return null;
  }
  if (value.returnedBars === 0) {
    if (
      value.earliestTimestampMs !== null ||
      value.latestTimestampMs !== null
    ) {
      return null;
    }
  } else if (
    value.earliestTimestampMs === null ||
    value.latestTimestampMs === null ||
    value.earliestTimestampMs > value.latestTimestampMs
  ) {
    return null;
  }
  return {
    rangePreset: value.rangePreset,
    requestedBars: value.requestedBars,
    returnedBars: value.returnedBars,
    truncated: value.truncated,
    earliestTimestampMs: value.earliestTimestampMs,
    latestTimestampMs: value.latestTimestampMs,
  };
}

function parseSurfaceError(value: unknown): {
  readonly code: ChartErrorCode;
  readonly reason: string;
  readonly message: string;
  readonly occurredAt: string;
  readonly retryable: boolean;
} | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "code",
      "reason",
      "message",
      "occurredAt",
      "retryable",
    ]) ||
    !isChartErrorCode(value.code) ||
    typeof value.reason !== "string" ||
    value.reason.length === 0 ||
    typeof value.message !== "string" ||
    value.message.length === 0 ||
    !isTimestamp(value.occurredAt) ||
    typeof value.retryable !== "boolean"
  ) {
    return null;
  }
  return {
    code: value.code,
    reason: value.reason,
    message: value.message,
    occurredAt: value.occurredAt,
    retryable: value.retryable,
  };
}

export function parseChartHistoryResponse(
  value: unknown,
): ChartHistoryResponse | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    !hasOnlyKeys(value, [
      "status",
      "generatedAt",
      "symbol",
      "name",
      "assetClass",
      "precision",
      "currency",
      "tickSize",
      "timeframe",
      "aggregation",
      "coverage",
      "source",
      "sourceLabel",
      "venue",
      "delayTier",
      "freshness",
      "asOf",
      "fetchedAt",
      "staleAfterMs",
      "snapshotId",
      "snapshotHash",
      "dataOrigin",
      "demoLabel",
      "bars",
      "error",
    ]) ||
    (value.status !== "ready" && value.status !== "empty") ||
    !isTimestamp(value.generatedAt) ||
    typeof value.symbol !== "string" ||
    !SYMBOL_PATTERN.test(value.symbol) ||
    typeof value.name !== "string" ||
    value.name.length === 0 ||
    (value.assetClass !== "crypto" &&
      value.assetClass !== "us_equity" &&
      value.assetClass !== "us_etf") ||
    typeof value.precision !== "number" ||
    !Number.isInteger(value.precision) ||
    value.precision < 0 ||
    value.precision > 18 ||
    typeof value.currency !== "string" ||
    value.currency.length === 0 ||
    !isPositiveDecimal(value.tickSize) ||
    typeof value.timeframe !== "string" ||
    !isChartHistoryTimeframe(value.timeframe) ||
    typeof value.source !== "string" ||
    value.source.length === 0 ||
    typeof value.sourceLabel !== "string" ||
    value.sourceLabel.length === 0 ||
    typeof value.venue !== "string" ||
    value.venue.length === 0 ||
    (value.delayTier !== "real-time" &&
      value.delayTier !== "delayed" &&
      value.delayTier !== "eod") ||
    (value.freshness !== "live" &&
      value.freshness !== "stale" &&
      value.freshness !== "delayed" &&
      value.freshness !== "cached" &&
      value.freshness !== "missing") ||
    (value.asOf !== null && !isTimestamp(value.asOf)) ||
    (value.fetchedAt !== null && !isTimestamp(value.fetchedAt)) ||
    typeof value.staleAfterMs !== "number" ||
    !Number.isInteger(value.staleAfterMs) ||
    value.staleAfterMs <= 0 ||
    (value.snapshotId !== null &&
      (typeof value.snapshotId !== "string" || value.snapshotId.length === 0)) ||
    (value.snapshotHash !== null &&
      (typeof value.snapshotHash !== "string" || value.snapshotHash.length === 0)) ||
    (value.dataOrigin !== "provider" &&
      value.dataOrigin !== "fixture" &&
      value.dataOrigin !== "demo") ||
    (value.demoLabel !== null && typeof value.demoLabel !== "string") ||
    !Array.isArray(value.bars)
  ) {
    return null;
  }
  const aggregation = parseAggregation(value.aggregation);
  const coverage = parseCoverage(value.coverage);
  if (aggregation === null || coverage === null) {
    return null;
  }
  if (value.bars.length > MAX_CHART_HISTORY_BARS) {
    return null;
  }
  const bars: ChartBar[] = [];
  let previousTimestamp: number | null = null;
  for (const entry of value.bars) {
    const bar = parseBar(entry);
    if (bar === null) {
      return null;
    }
    if (previousTimestamp !== null && bar.timestampMs <= previousTimestamp) {
      return null;
    }
    previousTimestamp = bar.timestampMs;
    bars.push(bar);
  }
  if (coverage.returnedBars !== bars.length) {
    return null;
  }
  if (bars.length === 0) {
    if (
      coverage.earliestTimestampMs !== null ||
      coverage.latestTimestampMs !== null
    ) {
      return null;
    }
  } else {
    const first = bars[0];
    const last = bars[bars.length - 1];
    if (
      first === undefined ||
      last === undefined ||
      coverage.earliestTimestampMs !== first.timestampMs ||
      coverage.latestTimestampMs !== last.timestampMs
    ) {
      return null;
    }
  }
  let error: ReturnType<typeof parseSurfaceError> = null;
  if (value.error !== null) {
    error = parseSurfaceError(value.error);
    if (error === null) {
      return null;
    }
  }
  if (value.status === "ready") {
    if (
      bars.length === 0 ||
      value.asOf === null ||
      value.fetchedAt === null ||
      value.snapshotId === null ||
      value.snapshotHash === null ||
      value.freshness === "missing"
    ) {
      return null;
    }
    const last = bars[bars.length - 1];
    if (last === undefined || Date.parse(value.asOf) !== last.timestampMs) {
      return null;
    }
  } else {
    if (
      bars.length > 0 ||
      value.asOf !== null ||
      value.fetchedAt !== null ||
      value.snapshotId !== null ||
      value.snapshotHash !== null ||
      value.freshness !== "missing"
    ) {
      return null;
    }
  }
  return {
    status: value.status,
    generatedAt: value.generatedAt,
    symbol: value.symbol,
    name: value.name,
    assetClass: value.assetClass,
    precision: value.precision,
    currency: value.currency,
    tickSize: value.tickSize,
    timeframe: value.timeframe,
    aggregation,
    coverage,
    source: value.source,
    sourceLabel: value.sourceLabel,
    venue: value.venue,
    delayTier: value.delayTier,
    freshness: value.freshness,
    asOf: value.asOf,
    fetchedAt: value.fetchedAt,
    staleAfterMs: value.staleAfterMs,
    snapshotId: value.snapshotId,
    snapshotHash: value.snapshotHash,
    dataOrigin: value.dataOrigin,
    demoLabel: value.demoLabel,
    bars,
    error,
  };
}

function parseChartSymbol(value: unknown): ChartSymbol | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "symbol",
      "name",
      "base",
      "quote",
      "assetClass",
      "precision",
      "currency",
      "tickSize",
      "source",
      "venue",
      "delayTier",
      "supportedTimeframes",
      "tradable",
    ]) ||
    typeof value.symbol !== "string" ||
    !SYMBOL_PATTERN.test(value.symbol) ||
    typeof value.name !== "string" ||
    value.name.length === 0 ||
    typeof value.base !== "string" ||
    value.base.length === 0 ||
    typeof value.quote !== "string" ||
    value.quote.length === 0 ||
    (value.assetClass !== "crypto" &&
      value.assetClass !== "us_equity" &&
      value.assetClass !== "us_etf") ||
    typeof value.precision !== "number" ||
    !Number.isInteger(value.precision) ||
    value.precision < 0 ||
    value.precision > 18 ||
    typeof value.currency !== "string" ||
    value.currency.length === 0 ||
    !isPositiveDecimal(value.tickSize) ||
    (value.source !== "coinbase" && value.source !== "alpaca") ||
    typeof value.venue !== "string" ||
    value.venue.length === 0 ||
    (value.delayTier !== "real-time" &&
      value.delayTier !== "delayed" &&
      value.delayTier !== "eod") ||
    !Array.isArray(value.supportedTimeframes) ||
    value.supportedTimeframes.length < 1 ||
    value.supportedTimeframes.length > 8 ||
    !value.supportedTimeframes.every(
      (entry) => typeof entry === "string" && isChartHistoryTimeframe(entry),
    ) ||
    typeof value.tradable !== "boolean"
  ) {
    return null;
  }
  return {
    symbol: value.symbol,
    name: value.name,
    base: value.base,
    quote: value.quote,
    assetClass: value.assetClass,
    precision: value.precision,
    currency: value.currency,
    tickSize: value.tickSize,
    source: value.source,
    venue: value.venue,
    delayTier: value.delayTier,
    supportedTimeframes: value.supportedTimeframes,
    tradable: value.tradable,
  };
}

function parseChartSymbolProviderStatus(value: unknown): {
  readonly id: "coinbase" | "alpaca";
  readonly venue: string;
  readonly state: "ready" | "gap";
  readonly error: ReturnType<typeof parseSurfaceError>;
} | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["id", "venue", "state", "error"]) ||
    (value.id !== "coinbase" && value.id !== "alpaca") ||
    typeof value.venue !== "string" ||
    value.venue.length === 0 ||
    (value.state !== "ready" && value.state !== "gap")
  ) {
    return null;
  }
  let error: ReturnType<typeof parseSurfaceError> = null;
  if (value.error !== null) {
    error = parseSurfaceError(value.error);
    if (error === null) {
      return null;
    }
  }
  if (value.state === "ready" && error !== null) {
    return null;
  }
  if (value.state === "gap" && error === null) {
    return null;
  }
  return {
    id: value.id,
    venue: value.venue,
    state: value.state,
    error,
  };
}

export function parseChartSymbolSearchResponse(
  value: unknown,
): ChartSymbolSearchResponse | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "query",
      "source",
      "venue",
      "fetchedAt",
      "symbols",
      "providers",
      "truncated",
      "error",
    ]) ||
    typeof value.query !== "string" ||
    value.query.length > 64 ||
    (value.source !== "coinbase" &&
      value.source !== "alpaca" &&
      value.source !== "mixed") ||
    typeof value.venue !== "string" ||
    value.venue.length === 0 ||
    (value.fetchedAt !== null && !isTimestamp(value.fetchedAt)) ||
    !Array.isArray(value.symbols) ||
    value.symbols.length > MAX_CHART_SYMBOL_SEARCH_RESULTS ||
    !Array.isArray(value.providers) ||
    value.providers.length < 1 ||
    value.providers.length > 2 ||
    typeof value.truncated !== "boolean"
  ) {
    return null;
  }
  const providers = [];
  for (const entry of value.providers) {
    const provider = parseChartSymbolProviderStatus(entry);
    if (provider === null) {
      return null;
    }
    providers.push(provider);
  }
  const symbols: ChartSymbol[] = [];
  for (const entry of value.symbols) {
    const symbol = parseChartSymbol(entry);
    if (symbol === null) {
      return null;
    }
    symbols.push(symbol);
  }
  if (symbols.length > 0 && value.fetchedAt === null) {
    return null;
  }
  let error: ReturnType<typeof parseSurfaceError> = null;
  if (value.error !== null) {
    error = parseSurfaceError(value.error);
    if (error === null) {
      return null;
    }
  }
  return {
    query: value.query,
    source: value.source,
    venue: value.venue,
    fetchedAt: value.fetchedAt,
    symbols,
    providers,
    truncated: value.truncated,
    error,
  };
}

export function parseChartStreamMessage(
  value: unknown,
): ChartStreamMessage | null {
  if (!isRecord(value)) {
    return null;
  }
  const symbol = value.symbol;
  const timeframe = value.timeframe;
  const aggregation = parseAggregation(value.aggregation);
  if (
    typeof symbol !== "string" ||
    !SYMBOL_PATTERN.test(symbol) ||
    typeof timeframe !== "string" ||
    !isChartHistoryTimeframe(timeframe) ||
    aggregation === null
  ) {
    return null;
  }
  if (value.type === "status") {
    if (
      !hasOnlyKeys(value, [
        "type",
        "symbol",
        "timeframe",
        "state",
        "freshness",
        "error",
        "asOf",
        "fetchedAt",
        "occurredAt",
        "aggregation",
      ]) ||
      (value.state !== "live" && value.state !== "stale") ||
      (value.freshness !== "live" &&
        value.freshness !== "stale" &&
        value.freshness !== "delayed") ||
      (value.asOf !== null && !isTimestamp(value.asOf)) ||
      (value.fetchedAt !== null && !isTimestamp(value.fetchedAt)) ||
      !isTimestamp(value.occurredAt)
    ) {
      return null;
    }
    let error: ReturnType<typeof parseSurfaceError> = null;
    if (value.error !== null) {
      error = parseSurfaceError(value.error);
      if (error === null) {
        return null;
      }
    }
    if (value.state === "live") {
      if (
        (value.freshness !== "live" && value.freshness !== "delayed") ||
        error !== null ||
        value.asOf === null ||
        value.fetchedAt === null
      ) {
        return null;
      }
    } else if (value.freshness !== "stale" || error === null) {
      return null;
    }
    const message: ChartStreamStatusMessage = {
      type: "status",
      symbol,
      timeframe,
      state: value.state,
      freshness: value.freshness,
      error,
      asOf: value.asOf,
      fetchedAt: value.fetchedAt,
      occurredAt: value.occurredAt,
      aggregation,
    };
    return message;
  }
  if (value.type === "bars") {
    if (
      !hasOnlyKeys(value, [
        "type",
        "symbol",
        "timeframe",
        "bars",
        "freshness",
        "asOf",
        "fetchedAt",
        "updateSnapshotId",
        "aggregation",
      ]) ||
      !Array.isArray(value.bars) ||
      value.bars.length < 1 ||
      value.bars.length > 5 ||
      (value.freshness !== "live" && value.freshness !== "delayed") ||
      !isTimestamp(value.asOf) ||
      !isTimestamp(value.fetchedAt) ||
      typeof value.updateSnapshotId !== "string" ||
      value.updateSnapshotId.length === 0 ||
      value.updateSnapshotId.length > 160
    ) {
      return null;
    }
    const bars: ChartBar[] = [];
    let previous: number | null = null;
    for (const entry of value.bars) {
      const bar = parseBar(entry);
      if (bar === null) {
        return null;
      }
      if (previous !== null && bar.timestampMs <= previous) {
        return null;
      }
      previous = bar.timestampMs;
      bars.push(bar);
    }
    const last = bars[bars.length - 1];
    if (last === undefined || Date.parse(value.asOf) !== last.timestampMs) {
      return null;
    }
    const message: ChartStreamBarsMessage = {
      type: "bars",
      symbol,
      timeframe,
      bars,
      freshness: value.freshness,
      asOf: value.asOf,
      fetchedAt: value.fetchedAt,
      updateSnapshotId: value.updateSnapshotId,
      aggregation,
    };
    return message;
  }
  return null;
}

export async function fetchChartHistory(
  symbol: string,
  timeframe: ChartHistoryTimeframe = DEFAULT_CHART_TIMEFRAME,
  rangePreset: ChartRangePreset = DEFAULT_CHART_RANGE_PRESET,
  options: { readonly signal?: AbortSignal } = {},
): Promise<ChartHistoryResponse> {
  const params = new URLSearchParams({ symbol, timeframe, range: rangePreset });
  const body = await requestJson(`/api/market/chart/bars?${params.toString()}`, {
    method: "GET",
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const parsed = parseChartHistoryResponse(body);
  if (parsed === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected chart history response.",
    );
  }
  return parsed;
}

export async function searchChartSymbols(
  query: string,
  options: { readonly limit?: number; readonly signal?: AbortSignal } = {},
): Promise<ChartSymbolSearchResponse> {
  const params = new URLSearchParams({
    query,
    limit: String(options.limit ?? 12),
  });
  const body = await requestJson(
    `/api/market/chart/symbols?${params.toString()}`,
    {
      method: "GET",
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    },
  );
  const parsed = parseChartSymbolSearchResponse(body);
  if (parsed === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected chart symbol response.",
    );
  }
  return parsed;
}

export function chartStreamUrl(
  symbol: string,
  timeframe: ChartHistoryTimeframe,
): string {
  const params = new URLSearchParams({ symbol, timeframe });
  return `/api/market/chart/stream?${params.toString()}`;
}

export function applyChartStreamStatus(
  snapshot: ChartHistoryResponse,
  message: ChartStreamStatusMessage,
): ChartHistoryResponse | null {
  if (
    snapshot.symbol !== message.symbol ||
    snapshot.timeframe !== message.timeframe
  ) {
    return null;
  }
  if (message.state === "stale") {
    return {
      ...snapshot,
      freshness: "stale",
      error: message.error,
      aggregation: message.aggregation,
      ...(message.fetchedAt === null ? {} : { fetchedAt: message.fetchedAt }),
    };
  }
  return {
    ...snapshot,
    freshness: message.freshness,
    error: null,
    aggregation: message.aggregation,
    ...(message.fetchedAt === null ? {} : { fetchedAt: message.fetchedAt }),
  };
}

export function applyChartStreamBars(
  snapshot: ChartHistoryResponse,
  message: ChartStreamBarsMessage,
): ChartHistoryResponse | null {
  if (
    snapshot.symbol !== message.symbol ||
    snapshot.timeframe !== message.timeframe
  ) {
    return null;
  }
  const byTimestamp = new Map<number, ChartBar>();
  for (const bar of snapshot.bars) {
    byTimestamp.set(bar.timestampMs, bar);
  }
  const lastExistingTimestamp =
    snapshot.bars[snapshot.bars.length - 1]?.timestampMs ?? null;
  for (const bar of message.bars) {
    const existing = byTimestamp.get(bar.timestampMs);
    if (existing !== undefined) {
      byTimestamp.set(bar.timestampMs, bar);
      continue;
    }
    if (
      lastExistingTimestamp !== null &&
      bar.timestampMs < lastExistingTimestamp
    ) {
      // An unseen historical bar would be a gap: do not fabricate or splice
      // it into the series from the live stream.
      return null;
    }
    byTimestamp.set(bar.timestampMs, bar);
  }
  let bars = [...byTimestamp.values()].sort(
    (left, right) => left.timestampMs - right.timestampMs,
  );
  if (bars.length > MAX_CHART_HISTORY_BARS) {
    bars = bars.slice(bars.length - MAX_CHART_HISTORY_BARS);
  }
  const first = bars[0];
  const last = bars[bars.length - 1];
  if (first === undefined || last === undefined) {
    return null;
  }
  const requestedBars = Math.max(snapshot.coverage.requestedBars, bars.length);
  return {
    ...snapshot,
    freshness: message.freshness,
    error: null,
    asOf: new Date(last.timestampMs).toISOString(),
    fetchedAt: message.fetchedAt,
    aggregation: message.aggregation,
    bars,
    coverage: {
      ...snapshot.coverage,
      requestedBars,
      returnedBars: bars.length,
      earliestTimestampMs: first.timestampMs,
      latestTimestampMs: last.timestampMs,
    },
  };
}
