import { z } from "zod";
import {
  addDecimalStrings,
  compareDecimalStrings,
  decimalPlaces,
  isSignedDecimalString,
  maxDecimalString,
  minDecimalString,
  normalizeDecimalString,
} from "./decimal.js";
import {
  assertDataProvenanceAllowed,
  resolveDataProvenance,
  type DataOrigin,
  type DataPolicyOptions,
  type DataProvenance,
} from "./market-data-policy.js";
import {
  ProviderDataError,
  type MarketDataErrorCode,
  type MarketDataErrorReason,
} from "./market-errors.js";
import { QUOTE_DELAY_TIERS, type QuoteDelayTier } from "./market.js";
import { createSnapshotIdentity } from "./snapshot-hash.js";
import {
  alignTimestampToTimeframe,
  isHigherTimeframeMultiple,
  isMarketTimeframe,
  isTimestampAlignedToTimeframe,
  timeframeDurationMs,
  type MarketTimeframe,
} from "./timeframes.js";

export const MAX_PROVIDER_BARS = 50_000;

const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9._/-]{0,31}$/;
const COMPONENT_PATTERN = /^[A-Z0-9]{2,16}$/;
const TIMEFRAME_TOKEN_PATTERN = /^[A-Za-z0-9]{1,8}$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const MAX_TIMESTAMP_MS = 8_640_000_000_000_000;

const decimalFieldSchema = z
  .string()
  .min(1)
  .max(40)
  .refine(isSignedDecimalString, "Expected a decimal string");

const symbolFieldSchema = z.string().min(1).max(32).regex(SYMBOL_PATTERN);
const componentFieldSchema = z.string().min(1).max(16).regex(COMPONENT_PATTERN);
const timeframeTokenSchema = z.string().min(1).max(8).regex(TIMEFRAME_TOKEN_PATTERN);

export const providerTimestampSchema = z.union([
  z
    .string()
    .min(1)
    .max(64)
    .regex(ISO_TIMESTAMP_PATTERN, "Expected an ISO-8601 timestamp")
    .refine(
      (value) => Number.isFinite(Date.parse(value)),
      "Expected a valid ISO-8601 timestamp",
    ),
  z.number().int().min(0).max(MAX_TIMESTAMP_MS),
]);

export const providerBarSchema = z
  .object({
    timestamp: providerTimestampSchema,
    open: decimalFieldSchema,
    high: decimalFieldSchema,
    low: decimalFieldSchema,
    close: decimalFieldSchema,
    volume: decimalFieldSchema,
  })
  .strict();

export type ProviderBarPayload = z.infer<typeof providerBarSchema>;

export const providerBarSeriesPayloadSchema = z
  .object({
    symbol: symbolFieldSchema,
    timeframe: timeframeTokenSchema,
    currency: componentFieldSchema,
    bars: z.array(providerBarSchema).min(1).max(MAX_PROVIDER_BARS),
  })
  .strict();

export type ProviderBarSeriesPayload = z.infer<typeof providerBarSeriesPayloadSchema>;

export const providerQuotePayloadSchema = z
  .object({
    symbol: symbolFieldSchema,
    base: componentFieldSchema,
    currency: componentFieldSchema,
    price: decimalFieldSchema,
    timestamp: providerTimestampSchema.nullable(),
  })
  .strict();

export type ProviderQuotePayload = z.infer<typeof providerQuotePayloadSchema>;

export interface ValidatedInstrumentMetadata {
  readonly source: string;
  readonly venue: string;
  readonly symbol: string;
  readonly currency: string;
  readonly precision: number;
  readonly tickSize: string;
  readonly delayTier: QuoteDelayTier;
}

export interface ValidatedBarMetadata extends ValidatedInstrumentMetadata {
  readonly timeframe: MarketTimeframe;
}

function fail(
  code: MarketDataErrorCode,
  reason: MarketDataErrorReason,
  message: string,
): never {
  throw new ProviderDataError({
    code,
    reason,
    message,
    retryable: false,
  });
}

function isNonEmptyTrimmedString(value: string): boolean {
  return value.length > 0 && value.trim() === value;
}

function validateFetchedAtMs(fetchedAtMs: number): number {
  if (
    !Number.isInteger(fetchedAtMs) ||
    fetchedAtMs < 0 ||
    fetchedAtMs > MAX_TIMESTAMP_MS
  ) {
    fail(
      "invalid_payload",
      "invalid_timestamp",
      "Market data fetch time must be a valid UTC epoch millisecond timestamp; the payload was rejected.",
    );
  }
  return fetchedAtMs;
}

function validateInstrumentMetadata(input: {
  readonly source: string;
  readonly venue: string;
  readonly symbol: string;
  readonly currency: string;
  readonly precision: number;
  readonly tickSize: string;
  readonly delayTier: QuoteDelayTier;
}): ValidatedInstrumentMetadata {
  if (
    !isNonEmptyTrimmedString(input.source) ||
    !isNonEmptyTrimmedString(input.venue) ||
    !SYMBOL_PATTERN.test(input.symbol) ||
    !COMPONENT_PATTERN.test(input.currency)
  ) {
    fail(
      "invalid_payload",
      "invalid_metadata",
      "Provider metadata (source, venue, symbol or currency) is invalid; the payload was rejected.",
    );
  }
  if (
    !Number.isInteger(input.precision) ||
    input.precision < 0 ||
    input.precision > 18
  ) {
    fail(
      "invalid_payload",
      "invalid_precision",
      "Instrument precision must be an integer between 0 and 18; the payload was rejected.",
    );
  }
  if (!isSignedDecimalString(input.tickSize) || compareDecimalStrings(input.tickSize, "0") <= 0) {
    fail(
      "invalid_payload",
      "invalid_tick_size",
      "Instrument tick size must be a positive decimal string; the payload was rejected.",
    );
  }
  const tickSize = normalizeDecimalString(input.tickSize);
  if (
    tickSize === null ||
    (decimalPlaces(tickSize) ?? 0) > input.precision
  ) {
    fail(
      "invalid_payload",
      "invalid_tick_size",
      "Instrument tick size is invalid for the configured precision; the payload was rejected.",
    );
  }
  if (!(QUOTE_DELAY_TIERS as readonly string[]).includes(input.delayTier)) {
    fail(
      "invalid_payload",
      "invalid_metadata",
      "Provider delay tier is invalid; the payload was rejected.",
    );
  }
  return {
    source: input.source,
    venue: input.venue,
    symbol: input.symbol,
    currency: input.currency,
    precision: input.precision,
    tickSize,
    delayTier: input.delayTier,
  };
}

function validateBarMetadata(input: {
  readonly source: string;
  readonly venue: string;
  readonly symbol: string;
  readonly timeframe: MarketTimeframe;
  readonly currency: string;
  readonly precision: number;
  readonly tickSize: string;
  readonly delayTier: QuoteDelayTier;
}): ValidatedBarMetadata {
  if (!isMarketTimeframe(input.timeframe)) {
    fail(
      "timeframe_mismatch",
      "unsupported_timeframe",
      "Requested bar timeframe is not supported; the payload was rejected.",
    );
  }
  return {
    ...validateInstrumentMetadata(input),
    timeframe: input.timeframe,
  };
}

export interface BarNormalizationOptions extends DataPolicyOptions {
  readonly source: string;
  readonly venue: string;
  readonly symbol: string;
  readonly timeframe: MarketTimeframe;
  readonly currency: string;
  readonly precision: number;
  readonly tickSize: string;
  readonly fetchedAtMs: number;
  readonly delayTier: QuoteDelayTier;
  readonly dataOrigin?: DataOrigin;
  readonly demoLabel?: string | null;
}

export interface QuoteNormalizationOptions extends DataPolicyOptions {
  readonly source: string;
  readonly venue: string;
  readonly sourceLabel?: string;
  readonly symbol: string;
  readonly base: string;
  readonly currency: string;
  readonly precision: number;
  readonly tickSize: string;
  readonly fetchedAtMs: number;
  readonly delayTier: QuoteDelayTier;
  readonly dataOrigin?: DataOrigin;
  readonly demoLabel?: string | null;
}

export interface CanonicalBarRecord {
  readonly timestampMs: number;
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly volume: string;
}

export interface CanonicalBar extends CanonicalBarRecord {
  readonly source: string;
  readonly venue: string;
  readonly symbol: string;
  readonly timeframe: MarketTimeframe;
  readonly currency: string;
  readonly precision: number;
  readonly tickSize: string;
  readonly fetchedAtMs: number;
  readonly delayTier: QuoteDelayTier;
  readonly dataOrigin: DataOrigin;
  readonly demoLabel: string | null;
  readonly snapshotId: string;
  readonly snapshotHash: string;
}

export interface CanonicalBarSnapshot {
  readonly kind: "bars";
  readonly source: string;
  readonly venue: string;
  readonly symbol: string;
  readonly timeframe: MarketTimeframe;
  readonly currency: string;
  readonly precision: number;
  readonly tickSize: string;
  readonly fetchedAtMs: number;
  readonly delayTier: QuoteDelayTier;
  readonly dataOrigin: DataOrigin;
  readonly demoLabel: string | null;
  readonly snapshotId: string;
  readonly snapshotHash: string;
  readonly bars: readonly CanonicalBar[];
}

export interface CanonicalQuote {
  readonly kind: "quote";
  readonly source: string;
  readonly venue: string;
  readonly sourceLabel: string;
  readonly symbol: string;
  readonly base: string;
  readonly currency: string;
  readonly precision: number;
  readonly tickSize: string;
  readonly price: string;
  readonly asOfMs: number;
  readonly fetchedAtMs: number;
  readonly timestampSource: "provider" | "server_fetch";
  readonly providerTimestampMs: number | null;
  readonly delayTier: QuoteDelayTier;
  readonly dataOrigin: DataOrigin;
  readonly demoLabel: string | null;
  readonly snapshotId: string;
  readonly snapshotHash: string;
}

function normalizePriceForPrecision(
  value: string,
  precision: number,
): string | null {
  if (!isSignedDecimalString(value)) {
    return null;
  }
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const dotIndex = unsigned.indexOf(".");
  const integerRaw = dotIndex === -1 ? unsigned : unsigned.slice(0, dotIndex);
  const fractionRaw = dotIndex === -1 ? "" : unsigned.slice(dotIndex + 1);
  if (/[1-9]/.test(fractionRaw.slice(precision))) {
    return null;
  }
  const fraction = fractionRaw.slice(0, precision).padEnd(precision, "0");
  const integer = integerRaw.replace(/^0+(?=\d)/, "") || "0";
  const isZero = /^0+$/.test(integer) && /^0+$/.test(fraction);
  return `${negative && !isZero ? "-" : ""}${integer}${
    precision > 0 ? `.${fraction}` : ""
  }`;
}

function parseBoundaryTimestampMs(value: string | number): number | null {
  if (typeof value === "number") {
    if (
      !Number.isInteger(value) ||
      value < 0 ||
      value > MAX_TIMESTAMP_MS
    ) {
      return null;
    }
    return value;
  }
  const ms = Date.parse(value);
  if (
    !Number.isFinite(ms) ||
    !Number.isInteger(ms) ||
    ms < 0 ||
    ms > MAX_TIMESTAMP_MS
  ) {
    return null;
  }
  return ms;
}

function normalizeOhlcField(
  value: string,
  field: "open" | "high" | "low" | "close",
  precision: number,
  barNumber: number,
): string {
  if (compareDecimalStrings(value, "0") <= 0) {
    fail(
      "invalid_ohlc",
      "non_positive_price",
      `Bar ${barNumber} has a non-positive ${field} price; the payload was rejected.`,
    );
  }
  const normalized = normalizePriceForPrecision(value, precision);
  if (normalized === null) {
    fail(
      "invalid_payload",
      "price_precision_exceeded",
      `Bar ${barNumber} exceeds the configured price precision; the payload was rejected.`,
    );
  }
  return normalized;
}

function buildCanonicalBarSnapshot(
  metadata: ValidatedBarMetadata,
  provenance: DataProvenance,
  fetchedAtMs: number,
  bars: readonly CanonicalBarRecord[],
): CanonicalBarSnapshot {
  const content = {
    kind: "bars" as const,
    source: metadata.source,
    venue: metadata.venue,
    symbol: metadata.symbol,
    timeframe: metadata.timeframe,
    currency: metadata.currency,
    precision: metadata.precision,
    tickSize: metadata.tickSize,
    delayTier: metadata.delayTier,
    dataOrigin: provenance.origin,
    demoLabel: provenance.label,
    bars: bars.map((bar) => ({
      timestampMs: bar.timestampMs,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
    })),
  };
  const identity = createSnapshotIdentity(content);
  return {
    kind: "bars",
    source: metadata.source,
    venue: metadata.venue,
    symbol: metadata.symbol,
    timeframe: metadata.timeframe,
    currency: metadata.currency,
    precision: metadata.precision,
    tickSize: metadata.tickSize,
    fetchedAtMs,
    delayTier: metadata.delayTier,
    dataOrigin: provenance.origin,
    demoLabel: provenance.label,
    snapshotId: identity.snapshotId,
    snapshotHash: identity.snapshotHash,
    bars: bars.map((bar) => ({
      source: metadata.source,
      venue: metadata.venue,
      symbol: metadata.symbol,
      timeframe: metadata.timeframe,
      currency: metadata.currency,
      precision: metadata.precision,
      tickSize: metadata.tickSize,
      timestampMs: bar.timestampMs,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
      fetchedAtMs,
      delayTier: metadata.delayTier,
      dataOrigin: provenance.origin,
      demoLabel: provenance.label,
      snapshotId: identity.snapshotId,
      snapshotHash: identity.snapshotHash,
    })),
  };
}

/**
 * Strictly validates provider bar payload and returns a canonical snapshot.
 * Malformed, duplicate, out-of-order, misaligned, wrong-symbol,
 * wrong-timeframe or invariant-breaking bars become explicit ProviderDataError
 * rejections and never get repaired.
 */
export function normalizeProviderBars(
  payload: unknown,
  options: BarNormalizationOptions,
): CanonicalBarSnapshot {
  const provenance = resolveDataProvenance(options);
  const metadata = validateBarMetadata(options);
  const fetchedAtMs = validateFetchedAtMs(options.fetchedAtMs);

  const parsed = providerBarSeriesPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    fail(
      "invalid_payload",
      "schema_invalid",
      "Provider bar payload failed schema validation; the payload was rejected.",
    );
  }
  const series = parsed.data;
  if (series.symbol !== metadata.symbol) {
    fail(
      "symbol_mismatch",
      "symbol_mismatch",
      "Provider bar payload symbol does not match the requested symbol; the payload was rejected.",
    );
  }
  if (!isMarketTimeframe(series.timeframe)) {
    fail(
      "timeframe_mismatch",
      "unsupported_timeframe",
      "Provider bar payload timeframe is not supported; the payload was rejected.",
    );
  }
  if (series.timeframe !== metadata.timeframe) {
    fail(
      "timeframe_mismatch",
      "timeframe_mismatch",
      "Provider bar payload timeframe does not match the requested timeframe; the payload was rejected.",
    );
  }
  if (series.currency !== metadata.currency) {
    fail(
      "invalid_payload",
      "currency_mismatch",
      "Provider bar payload currency does not match the requested currency; the payload was rejected.",
    );
  }

  const verifiedBars: CanonicalBarRecord[] = [];
  let previousTimestampMs: number | null = null;
  for (const [index, bar] of series.bars.entries()) {
    const barNumber = index + 1;
    const timestampMs = parseBoundaryTimestampMs(bar.timestamp);
    if (timestampMs === null) {
      fail(
        "invalid_payload",
        "invalid_timestamp",
        `Bar ${barNumber} has an invalid timestamp; the payload was rejected.`,
      );
    }
    if (!isTimestampAlignedToTimeframe(timestampMs, metadata.timeframe)) {
      fail(
        "invalid_payload",
        "unaligned_timestamp",
        `Bar ${barNumber} is not aligned to the ${metadata.timeframe} timeframe; the payload was rejected.`,
      );
    }
    if (previousTimestampMs !== null) {
      if (timestampMs === previousTimestampMs) {
        fail(
          "duplicate_timestamp",
          "duplicate_timestamp",
          `Bar ${barNumber} duplicates the previous bar timestamp; the payload was rejected.`,
        );
      }
      if (timestampMs < previousTimestampMs) {
        fail(
          "non_monotonic_timestamp",
          "non_monotonic_timestamp",
          `Bar ${barNumber} moves backwards in time; the payload was rejected.`,
        );
      }
    }
    previousTimestampMs = timestampMs;

    const open = normalizeOhlcField(bar.open, "open", metadata.precision, barNumber);
    const high = normalizeOhlcField(bar.high, "high", metadata.precision, barNumber);
    const low = normalizeOhlcField(bar.low, "low", metadata.precision, barNumber);
    const close = normalizeOhlcField(bar.close, "close", metadata.precision, barNumber);
    if (
      compareDecimalStrings(high, open) < 0 ||
      compareDecimalStrings(high, close) < 0
    ) {
      fail(
        "invalid_ohlc",
        "high_below_open_close",
        `Bar ${barNumber} has a high below open or close; the payload was rejected.`,
      );
    }
    if (
      compareDecimalStrings(low, open) > 0 ||
      compareDecimalStrings(low, close) > 0
    ) {
      fail(
        "invalid_ohlc",
        "low_above_open_close",
        `Bar ${barNumber} has a low above open or close; the payload was rejected.`,
      );
    }
    if (compareDecimalStrings(bar.volume, "0") < 0) {
      fail(
        "negative_volume",
        "negative_volume",
        `Bar ${barNumber} has negative volume; the payload was rejected.`,
      );
    }
    const volume = normalizeDecimalString(bar.volume);
    if (volume === null) {
      fail(
        "invalid_payload",
        "schema_invalid",
        `Bar ${barNumber} has an invalid volume; the payload was rejected.`,
      );
    }
    verifiedBars.push({
      timestampMs,
      open,
      high,
      low,
      close,
      volume,
    });
  }

  return buildCanonicalBarSnapshot(
    metadata,
    provenance,
    fetchedAtMs,
    verifiedBars,
  );
}

/**
 * Strictly validates a provider quote payload and returns a canonical quote
 * record with metadata, UTC millisecond timestamps and snapshot identity.
 */
export function normalizeProviderQuote(
  payload: unknown,
  options: QuoteNormalizationOptions,
): CanonicalQuote {
  const provenance = resolveDataProvenance(options);
  const metadata = validateInstrumentMetadata(options);
  const fetchedAtMs = validateFetchedAtMs(options.fetchedAtMs);
  if (!COMPONENT_PATTERN.test(options.base)) {
    fail(
      "invalid_payload",
      "invalid_metadata",
      "Provider quote base asset is invalid; the payload was rejected.",
    );
  }
  const sourceLabel = options.sourceLabel ?? options.venue;
  if (!isNonEmptyTrimmedString(sourceLabel)) {
    fail(
      "invalid_payload",
      "invalid_metadata",
      "Provider quote source label is invalid; the payload was rejected.",
    );
  }

  const parsed = providerQuotePayloadSchema.safeParse(payload);
  if (!parsed.success) {
    fail(
      "invalid_payload",
      "schema_invalid",
      "Provider quote payload failed schema validation; the payload was rejected.",
    );
  }
  const quote = parsed.data;
  if (quote.symbol !== options.symbol) {
    fail(
      "symbol_mismatch",
      "symbol_mismatch",
      "Provider quote payload symbol does not match the requested symbol; the payload was rejected.",
    );
  }
  if (quote.base !== options.base) {
    fail(
      "invalid_payload",
      "base_mismatch",
      "Provider quote payload base asset does not match the requested base; the payload was rejected.",
    );
  }
  if (quote.currency !== options.currency) {
    fail(
      "invalid_payload",
      "currency_mismatch",
      "Provider quote payload currency does not match the requested currency; the payload was rejected.",
    );
  }
  if (compareDecimalStrings(quote.price, "0") <= 0) {
    fail(
      "invalid_quote",
      "non_positive_price",
      "Provider quote price must be positive; the payload was rejected.",
    );
  }
  const price = normalizePriceForPrecision(quote.price, metadata.precision);
  if (price === null) {
    fail(
      "invalid_quote",
      "price_precision_exceeded",
      "Provider quote price exceeds the configured precision; the payload was rejected.",
    );
  }

  let timestampSource: "provider" | "server_fetch";
  let providerTimestampMs: number | null;
  let asOfMs: number;
  if (quote.timestamp === null) {
    timestampSource = "server_fetch";
    providerTimestampMs = null;
    asOfMs = fetchedAtMs;
  } else {
    const timestampMs = parseBoundaryTimestampMs(quote.timestamp);
    if (timestampMs === null) {
      fail(
        "invalid_payload",
        "invalid_timestamp",
        "Provider quote timestamp is invalid; the payload was rejected.",
      );
    }
    timestampSource = "provider";
    providerTimestampMs = timestampMs;
    asOfMs = timestampMs;
  }

  const identity = createSnapshotIdentity({
    kind: "quote" as const,
    source: metadata.source,
    venue: metadata.venue,
    sourceLabel,
    symbol: options.symbol,
    base: options.base,
    currency: metadata.currency,
    precision: metadata.precision,
    tickSize: metadata.tickSize,
    price,
    asOfMs,
    timestampSource,
    providerTimestampMs,
    delayTier: metadata.delayTier,
    dataOrigin: provenance.origin,
    demoLabel: provenance.label,
  });

  return {
    kind: "quote",
    source: metadata.source,
    venue: metadata.venue,
    sourceLabel,
    symbol: options.symbol,
    base: options.base,
    currency: metadata.currency,
    precision: metadata.precision,
    tickSize: metadata.tickSize,
    price,
    asOfMs,
    fetchedAtMs,
    timestampSource,
    providerTimestampMs,
    delayTier: metadata.delayTier,
    dataOrigin: provenance.origin,
    demoLabel: provenance.label,
    snapshotId: identity.snapshotId,
    snapshotHash: identity.snapshotHash,
  };
}

function sameBarValues(left: CanonicalBarRecord, right: CanonicalBarRecord): boolean {
  return (
    left.timestampMs === right.timestampMs &&
    left.open === right.open &&
    left.high === right.high &&
    left.low === right.low &&
    left.close === right.close &&
    left.volume === right.volume
  );
}

/**
 * Merges canonical bar snapshots with identical metadata, sorting by
 * timestamp, deduplicating identical duplicate bars and rejecting conflicts.
 */
export function mergeCanonicalBarSnapshots(
  snapshots: readonly CanonicalBarSnapshot[],
): CanonicalBarSnapshot {
  const first = snapshots[0];
  if (first === undefined) {
    fail(
      "invalid_payload",
      "empty_series",
      "At least one bar snapshot is required for merging; the merge was rejected.",
    );
  }
  const metadata: ValidatedBarMetadata = {
    source: first.source,
    venue: first.venue,
    symbol: first.symbol,
    timeframe: first.timeframe,
    currency: first.currency,
    precision: first.precision,
    tickSize: first.tickSize,
    delayTier: first.delayTier,
  };
  for (const snapshot of snapshots.slice(1)) {
    if (
      snapshot.source !== first.source ||
      snapshot.venue !== first.venue ||
      snapshot.symbol !== first.symbol ||
      snapshot.timeframe !== first.timeframe ||
      snapshot.currency !== first.currency ||
      snapshot.precision !== first.precision ||
      snapshot.tickSize !== first.tickSize ||
      snapshot.delayTier !== first.delayTier ||
      snapshot.dataOrigin !== first.dataOrigin ||
      snapshot.demoLabel !== first.demoLabel
    ) {
      fail(
        "invalid_payload",
        "incompatible_metadata",
        "Bar snapshots have incompatible metadata and cannot be merged; the merge was rejected.",
      );
    }
  }

  const byTimestamp = new Map<number, CanonicalBarRecord>();
  let fetchedAtMs = first.fetchedAtMs;
  for (const snapshot of snapshots) {
    fetchedAtMs = Math.max(fetchedAtMs, snapshot.fetchedAtMs);
    for (const bar of snapshot.bars) {
      const record: CanonicalBarRecord = {
        timestampMs: bar.timestampMs,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
      };
      const existing = byTimestamp.get(record.timestampMs);
      if (existing === undefined) {
        byTimestamp.set(record.timestampMs, record);
      } else if (!sameBarValues(existing, record)) {
        fail(
          "duplicate_timestamp",
          "conflicting_duplicate",
          "Bar snapshots contain conflicting values for the same timestamp; the merge was rejected.",
        );
      }
    }
  }
  const sortedBars = [...byTimestamp.values()].sort(
    (left, right) => left.timestampMs - right.timestampMs,
  );
  const provenance = assertDataProvenanceAllowed(
    { origin: first.dataOrigin, label: first.demoLabel },
    { allowNonProductionData: first.dataOrigin !== "provider" },
  );
  return buildCanonicalBarSnapshot(
    metadata,
    provenance,
    validateFetchedAtMs(fetchedAtMs),
    sortedBars,
  );
}

/**
 * Deterministically aggregates canonical bars into a higher timeframe:
 * open = first open, high = max high, low = min low, close = last close,
 * volume = exact decimal sum.
 */
export function aggregateBarSnapshot(
  snapshot: CanonicalBarSnapshot,
  targetTimeframe: MarketTimeframe,
): CanonicalBarSnapshot {
  if (!isMarketTimeframe(targetTimeframe)) {
    fail(
      "invalid_aggregation",
      "aggregation_timeframe_mismatch",
      "Aggregation target timeframe is not supported; the aggregation was rejected.",
    );
  }
  if (targetTimeframe === snapshot.timeframe) {
    return snapshot;
  }
  if (!isHigherTimeframeMultiple(snapshot.timeframe, targetTimeframe)) {
    fail(
      "invalid_aggregation",
      "aggregation_not_multiple",
      "Aggregation target must be a higher timeframe that is an exact multiple of the source timeframe; the aggregation was rejected.",
    );
  }

  const groups = new Map<number, CanonicalBarRecord[]>();
  for (const bar of snapshot.bars) {
    const bucketMs = alignTimestampToTimeframe(bar.timestampMs, targetTimeframe);
    const bucket = groups.get(bucketMs);
    if (bucket === undefined) {
      groups.set(bucketMs, [bar]);
    } else {
      bucket.push(bar);
    }
  }
  const aggregated: CanonicalBarRecord[] = [];
  for (const [bucketMs, bars] of groups) {
    const firstBar = bars[0];
    const lastBar = bars[bars.length - 1];
    if (firstBar === undefined || lastBar === undefined) {
      continue;
    }
    let high = firstBar.high;
    let low = firstBar.low;
    let volume = "0";
    for (const bar of bars) {
      high = maxDecimalString(high, bar.high);
      low = minDecimalString(low, bar.low);
      volume = addDecimalStrings(volume, bar.volume);
    }
    aggregated.push({
      timestampMs: bucketMs,
      open: firstBar.open,
      high,
      low,
      close: lastBar.close,
      volume,
    });
  }

  const metadata: ValidatedBarMetadata = {
    source: snapshot.source,
    venue: snapshot.venue,
    symbol: snapshot.symbol,
    timeframe: targetTimeframe,
    currency: snapshot.currency,
    precision: snapshot.precision,
    tickSize: snapshot.tickSize,
    delayTier: snapshot.delayTier,
  };
  return buildCanonicalBarSnapshot(
    metadata,
    { origin: snapshot.dataOrigin, label: snapshot.demoLabel },
    snapshot.fetchedAtMs,
    aggregated,
  );
}

export interface BarGap {
  readonly fromMs: number;
  readonly toMs: number;
  readonly missingBars: number;
}

/** Records missing-bar windows in a canonical sorted bar sequence. */
export function findBarGaps(
  bars: readonly Pick<CanonicalBarRecord, "timestampMs">[],
  timeframe: MarketTimeframe,
): readonly BarGap[] {
  const stepMs = timeframeDurationMs(timeframe);
  const gaps: BarGap[] = [];
  for (let index = 1; index < bars.length; index += 1) {
    const previous = bars[index - 1];
    const current = bars[index];
    if (previous === undefined || current === undefined) {
      continue;
    }
    const deltaMs = current.timestampMs - previous.timestampMs;
    if (deltaMs > stepMs) {
      const missingBars = Math.round(deltaMs / stepMs) - 1;
      if (missingBars > 0) {
        gaps.push({
          fromMs: previous.timestampMs + stepMs,
          toMs: current.timestampMs - stepMs,
          missingBars,
        });
      }
    }
  }
  return gaps;
}
