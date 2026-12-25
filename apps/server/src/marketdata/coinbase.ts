import { z } from "zod";
import {
  MAX_CHART_HISTORY_BARS,
  MAX_PROVIDER_BARS,
  ProviderDataError,
  aggregateBarSnapshot,
  alignTimestampToTimeframe,
  chartRangeBarCount,
  compareDecimalStrings,
  decimalPlaces,
  isSignedDecimalString,
  mergeCanonicalBarSnapshots,
  normalizeDecimalString,
  normalizeProviderBars,
  timeframeDurationMs,
  trimTrailingSlashes,
  type CanonicalBarSnapshot,
  type ChartAggregationMetadata,
  type ChartHistoryTimeframe,
  type ChartRangePreset,
  type MarketInstrumentDefinition,
} from "@chartheart/shared";
import {
  errorFromHttpStatus,
  errorFromTransportThrow,
  invalidProviderPayloadError,
  MarketProviderError,
} from "./errors.js";
import { providerNumberToDecimal } from "./numbers.js";
import type {
  ProviderHttpRequest,
  ProviderTransport,
} from "../provider/transport.js";

export const COINBASE_CANDLE_GRANULARITY_SECONDS = 3_600;
export const COINBASE_MAX_CANDLES_PER_REQUEST = 300;
const MAX_COINBASE_PRODUCTS_RESPONSE_CHARS = 2_000_000;
const MAX_COINBASE_PRODUCTS = 5_000;

export interface CoinbaseTimeframeDefinition {
  readonly timeframe: ChartHistoryTimeframe;
  readonly sourceTimeframe: ChartHistoryTimeframe;
  readonly granularitySeconds: number;
  readonly aggregated: boolean;
}

export const COINBASE_CHART_TIMEFRAME_DEFINITIONS: Readonly<
  Record<ChartHistoryTimeframe, CoinbaseTimeframeDefinition>
> = Object.freeze({
  "5m": Object.freeze({
    timeframe: "5m",
    sourceTimeframe: "5m",
    granularitySeconds: 300,
    aggregated: false,
  }),
  "15m": Object.freeze({
    timeframe: "15m",
    sourceTimeframe: "15m",
    granularitySeconds: 900,
    aggregated: false,
  }),
  "1h": Object.freeze({
    timeframe: "1h",
    sourceTimeframe: "1h",
    granularitySeconds: 3_600,
    aggregated: false,
  }),
  "2h": Object.freeze({
    timeframe: "2h",
    sourceTimeframe: "1h",
    granularitySeconds: 3_600,
    aggregated: true,
  }),
  "4h": Object.freeze({
    timeframe: "4h",
    sourceTimeframe: "1h",
    granularitySeconds: 3_600,
    aggregated: true,
  }),
  "6h": Object.freeze({
    timeframe: "6h",
    sourceTimeframe: "6h",
    granularitySeconds: 21_600,
    aggregated: false,
  }),
  "12h": Object.freeze({
    timeframe: "12h",
    sourceTimeframe: "1h",
    granularitySeconds: 3_600,
    aggregated: true,
  }),
  "1d": Object.freeze({
    timeframe: "1d",
    sourceTimeframe: "1d",
    granularitySeconds: 86_400,
    aggregated: false,
  }),
});

export function coinbaseAggregationMetadata(
  timeframe: ChartHistoryTimeframe,
): ChartAggregationMetadata {
  const definition = COINBASE_CHART_TIMEFRAME_DEFINITIONS[timeframe];
  if (definition.aggregated) {
    return {
      aggregated: true,
      sourceTimeframe: definition.sourceTimeframe,
      providerGranularitySeconds: definition.granularitySeconds,
      label: `Aggregated from Coinbase ${definition.sourceTimeframe} candles`,
    };
  }
  return {
    aggregated: false,
    sourceTimeframe: definition.sourceTimeframe,
    providerGranularitySeconds: definition.granularitySeconds,
    label: `Coinbase ${definition.timeframe} candles`,
  };
}

export interface CoinbaseCandlesParseOptions {
  readonly instrument: MarketInstrumentDefinition;
  readonly fetchedAtMs: number;
  readonly timeframe?: ChartHistoryTimeframe;
  readonly granularitySeconds?: number;
}

export interface CoinbaseCandlesRequestOptions {
  readonly baseUrl: string;
  readonly instrument: MarketInstrumentDefinition;
  readonly fetchedAtMs: number;
  readonly transport: ProviderTransport;
}

export interface CoinbaseCandlesUrlOptions {
  readonly granularitySeconds?: number;
  readonly startMs?: number;
  readonly endMs?: number;
}

export function buildCoinbaseCandlesUrl(
  baseUrl: string,
  symbol: string,
  options: CoinbaseCandlesUrlOptions = {},
): string {
  const trimmed = trimTrailingSlashes(baseUrl);
  const granularity =
    options.granularitySeconds ?? COINBASE_CANDLE_GRANULARITY_SECONDS;
  const query = new URLSearchParams({
    granularity: String(granularity),
  });
  if (options.startMs !== undefined) {
    query.set("start", new Date(options.startMs).toISOString());
  }
  if (options.endMs !== undefined) {
    query.set("end", new Date(options.endMs).toISOString());
  }
  return `${trimmed}/products/${encodeURIComponent(symbol)}/candles?${query.toString()}`;
}

/**
 * Validates Coinbase's newest-first candle tuples and normalizes them through
 * the shared strict bar validator. Duplicate/out-of-order timestamps, invalid
 * numbers, OHLC invariant violations and precision overflow are rejected.
 */
const CANDLE_TUPLE_LENGTH = 6;

function isCandleTuple(
  value: unknown,
): value is readonly [unknown, unknown, unknown, unknown, unknown, unknown] {
  return Array.isArray(value) && value.length === CANDLE_TUPLE_LENGTH;
}

export function parseCoinbaseCandlesPayload(
  payload: unknown,
  options: CoinbaseCandlesParseOptions,
): CanonicalBarSnapshot {
  const { instrument, fetchedAtMs } = options;
  const timeframe =
    options.timeframe ??
    (options.granularitySeconds === undefined ||
    options.granularitySeconds === COINBASE_CANDLE_GRANULARITY_SECONDS
      ? "1h"
      : null);
  if (timeframe === null) {
    throw invalidProviderPayloadError(
      "Coinbase",
      new ProviderDataError({
        code: "timeframe_mismatch",
        reason: "unsupported_timeframe",
        message:
          "Coinbase candle timeframe does not match the requested granularity; the payload was rejected.",
      }),
    );
  }
  const granularityMs =
    (options.granularitySeconds ??
      COINBASE_CHART_TIMEFRAME_DEFINITIONS[timeframe].granularitySeconds) *
    1_000;
  if (
    !Array.isArray(payload) ||
    payload.length === 0 ||
    payload.length > COINBASE_MAX_CANDLES_PER_REQUEST
  ) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Coinbase returned an empty or malformed candles payload; the payload was rejected.",
      retryable: false,
    });
  }
  const rows: Array<{
    readonly timestampMs: number;
    readonly low: string;
    readonly high: string;
    readonly open: string;
    readonly close: string;
    readonly volume: string;
  }> = [];
  let previousRawTimestamp: number | null = null;
  for (const entry of payload as readonly unknown[]) {
    if (!isCandleTuple(entry)) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "schema_invalid",
        message: "Coinbase returned a malformed candle entry; the payload was rejected.",
        retryable: false,
      });
    }
    const rawTime = entry[0];
    if (
      typeof rawTime !== "number" ||
      !Number.isInteger(rawTime) ||
      rawTime < 0 ||
      !Number.isSafeInteger(rawTime * 1_000)
    ) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "invalid_timestamp",
        message: "Coinbase returned an invalid candle timestamp; the payload was rejected.",
        retryable: false,
      });
    }
    const timestampMs = rawTime * 1_000;
    if (timestampMs % granularityMs !== 0) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "unaligned_timestamp",
        message: "Coinbase returned an unaligned candle timestamp; the payload was rejected.",
        retryable: false,
      });
    }
    if (previousRawTimestamp !== null) {
      if (rawTime === previousRawTimestamp) {
        throw new MarketProviderError({
          code: "duplicate_timestamp",
          reason: "duplicate_timestamp",
          message: "Coinbase returned duplicate candle timestamps; the payload was rejected.",
          retryable: false,
        });
      }
      if (rawTime > previousRawTimestamp) {
        throw new MarketProviderError({
          code: "non_monotonic_timestamp",
          reason: "non_monotonic_timestamp",
          message: "Coinbase returned out-of-order candle timestamps; the payload was rejected.",
          retryable: false,
        });
      }
    }
    previousRawTimestamp = rawTime;
    rows.push({
      timestampMs,
      low: providerNumberToDecimal(entry[1], "Coinbase", "candle low"),
      high: providerNumberToDecimal(entry[2], "Coinbase", "candle high"),
      open: providerNumberToDecimal(entry[3], "Coinbase", "candle open"),
      close: providerNumberToDecimal(entry[4], "Coinbase", "candle close"),
      volume: providerNumberToDecimal(entry[5], "Coinbase", "candle volume"),
    });
  }
  const ascending = [...rows].reverse();
  try {
    return normalizeProviderBars(
      {
        symbol: instrument.symbol,
        timeframe,
        currency: instrument.currency,
        bars: ascending.map((row) => ({
          timestamp: row.timestampMs,
          open: row.open,
          high: row.high,
          low: row.low,
          close: row.close,
          volume: row.volume,
        })),
      },
      {
        source: instrument.source,
        venue: instrument.venue,
        symbol: instrument.symbol,
        timeframe,
        currency: instrument.currency,
        precision: instrument.precision,
        tickSize: instrument.tickSize,
        fetchedAtMs,
        delayTier: instrument.delayTier,
      },
    );
  } catch (error) {
    throw invalidProviderPayloadError("Coinbase", error);
  }
}

function rebuildSnapshot(
  source: CanonicalBarSnapshot,
  bars: readonly CanonicalBarSnapshot["bars"][number][],
): CanonicalBarSnapshot {
  try {
    return normalizeProviderBars(
      {
        symbol: source.symbol,
        timeframe: source.timeframe,
        currency: source.currency,
        bars: bars.map((bar) => ({
          timestamp: bar.timestampMs,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
        })),
      },
      {
        source: source.source,
        venue: source.venue,
        symbol: source.symbol,
        timeframe: source.timeframe,
        currency: source.currency,
        precision: source.precision,
        tickSize: source.tickSize,
        fetchedAtMs: source.fetchedAtMs,
        delayTier: source.delayTier,
        dataOrigin: source.dataOrigin,
        demoLabel: source.demoLabel,
      },
    );
  } catch (error) {
    throw invalidProviderPayloadError("Coinbase", error);
  }
}

function emptySeriesError(): MarketProviderError {
  return new MarketProviderError({
    code: "invalid_payload",
    reason: "schema_invalid",
    message: "Coinbase returned no candles for the requested window; the payload was rejected.",
    retryable: false,
  });
}

interface DirectBarsOptions {
  readonly transport: ProviderTransport;
  readonly baseUrl: string;
  readonly instrument: MarketInstrumentDefinition;
  readonly timeframe: ChartHistoryTimeframe;
  readonly granularitySeconds: number;
  readonly limit: number;
  readonly endMs: number;
  readonly fetchedAtMs: number;
}

interface DirectBarsResult {
  readonly snapshot: CanonicalBarSnapshot;
  readonly pageCount: number;
}

async function fetchCoinbaseDirectBars(
  options: DirectBarsOptions,
): Promise<DirectBarsResult> {
  const {
    transport,
    baseUrl,
    instrument,
    timeframe,
    granularitySeconds,
    limit,
    endMs,
    fetchedAtMs,
  } = options;
  const granularityMs = granularitySeconds * 1_000;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PROVIDER_BARS) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Requested Coinbase candle limit is invalid; the request was rejected.",
      retryable: false,
    });
  }
  const latestOpenMs = Math.floor(endMs / granularityMs) * granularityMs;
  const targetStartMs = latestOpenMs - (limit - 1) * granularityMs;
  let cursorEndMs = latestOpenMs + granularityMs;
  const pages: CanonicalBarSnapshot[] = [];
  let pageCount = 0;
  const maxPages = Math.max(4, Math.ceil(limit / 100) + 4);
  let earliestSeenMs = Number.POSITIVE_INFINITY;

  while (
    cursorEndMs > targetStartMs &&
    earliestSeenMs > targetStartMs &&
    pageCount < maxPages
  ) {
    const remainingBuckets = Math.max(
      1,
      Math.round((cursorEndMs - targetStartMs) / granularityMs),
    );
    const requestBuckets = Math.min(
      COINBASE_MAX_CANDLES_PER_REQUEST,
      remainingBuckets,
    );
    const pageStartMs = cursorEndMs - requestBuckets * granularityMs;
    const requestEndMs = Math.min(cursorEndMs, endMs + 1);
    if (requestEndMs <= pageStartMs) {
      break;
    }
    const request: ProviderHttpRequest = {
      url: buildCoinbaseCandlesUrl(baseUrl, instrument.symbol, {
        granularitySeconds,
        startMs: pageStartMs,
        endMs: requestEndMs,
      }),
      method: "GET",
      headers: { accept: "application/json" },
    };
    let response;
    try {
      response = await transport.request(request);
    } catch (error) {
      throw errorFromTransportThrow(error);
    }
    const httpError = errorFromHttpStatus(
      response.status,
      "Coinbase",
      `${instrument.symbol} candles`,
    );
    if (httpError !== null) {
      throw httpError;
    }
    if (
      pages.length > 0 &&
      Array.isArray(response.body) &&
      response.body.length === 0
    ) {
      // The provider has no candles older than the already-fetched pages;
      // return the validated coverage instead of inventing bars.
      break;
    }
    pageCount += 1;
    const parsed = parseCoinbaseCandlesPayload(response.body, {
      instrument,
      fetchedAtMs,
      timeframe,
      granularitySeconds,
    });
    const windowBars = parsed.bars.filter(
      (bar) =>
        bar.timestampMs >= pageStartMs && bar.timestampMs < cursorEndMs,
    );
    if (windowBars.length === 0) {
      break;
    }
    const earliestReturnedMs = windowBars[0]?.timestampMs;
    if (earliestReturnedMs === undefined) {
      break;
    }
    if (earliestReturnedMs >= cursorEndMs) {
      break;
    }
    const windowSnapshot = rebuildSnapshot(parsed, windowBars);
    pages.push(windowSnapshot);
    const newEarliest = Math.min(earliestSeenMs, earliestReturnedMs);
    if (newEarliest >= earliestSeenMs) {
      break;
    }
    earliestSeenMs = newEarliest;
    cursorEndMs = earliestReturnedMs;
    if (earliestSeenMs <= targetStartMs) {
      break;
    }
  }

  if (pages.length === 0) {
    throw emptySeriesError();
  }
  const first = pages[0];
  if (first === undefined) {
    throw emptySeriesError();
  }
  let merged: CanonicalBarSnapshot;
  try {
    merged =
      pages.length === 1 ? first : mergeCanonicalBarSnapshots(pages);
  } catch (error) {
    throw invalidProviderPayloadError("Coinbase", error);
  }
  if (merged.bars.length > limit) {
    merged = rebuildSnapshot(merged, merged.bars.slice(merged.bars.length - limit));
  }
  return { snapshot: merged, pageCount };
}

function invalidAggregationMessage(message: string): MarketProviderError {
  return new MarketProviderError({
    code: "invalid_payload",
    reason: "schema_invalid",
    message,
    retryable: false,
  });
}

function aggregateCoinbaseBars(
  source: CanonicalBarSnapshot,
  targetTimeframe: ChartHistoryTimeframe,
  targetStartMs: number,
  targetLatestOpenMs: number,
  latestSourceOpenMs: number,
): CanonicalBarSnapshot {
  const sourceMs = timeframeDurationMs(source.timeframe);
  const targetMs = timeframeDurationMs(targetTimeframe);
  const factor = targetMs / sourceMs;
  if (!Number.isInteger(factor) || factor < 2) {
    throw invalidAggregationMessage(
      "Coinbase aggregation target is not a valid multiple of the source timeframe; the payload was rejected.",
    );
  }
  const buckets = new Map<number, CanonicalBarSnapshot["bars"][number][]>();
  for (const bar of source.bars) {
    if (bar.timestampMs < targetStartMs || bar.timestampMs > latestSourceOpenMs) {
      continue;
    }
    const bucketStartMs = alignTimestampToTimeframe(
      bar.timestampMs,
      targetTimeframe,
    );
    const bucket = buckets.get(bucketStartMs);
    if (bucket === undefined) {
      buckets.set(bucketStartMs, [bar]);
    } else {
      bucket.push(bar);
    }
  }
  const latestBucketStartMs = alignTimestampToTimeframe(
    latestSourceOpenMs,
    targetTimeframe,
  );
  const validSourceBars: CanonicalBarSnapshot["bars"][number][] = [];
  let validBucketCount = 0;
  for (let bucketStartMs = targetStartMs; bucketStartMs <= targetLatestOpenMs; bucketStartMs += targetMs) {
    const isLatestFormingBucket = bucketStartMs === latestBucketStartMs;
    const expectedSourceCount = isLatestFormingBucket
      ? Math.floor((latestSourceOpenMs - bucketStartMs) / sourceMs) + 1
      : factor;
    const actual = buckets.get(bucketStartMs) ?? [];
    let complete = actual.length === expectedSourceCount;
    if (complete) {
      for (let index = 0; index < expectedSourceCount; index += 1) {
        if (actual[index]?.timestampMs !== bucketStartMs + index * sourceMs) {
          complete = false;
          break;
        }
      }
    }
    if (!complete) {
      if (bucketStartMs === targetStartMs && targetStartMs < latestBucketStartMs) {
        // Provider history starts inside the requested oldest bucket: drop it
        // instead of publishing a partial aggregate.
        continue;
      }
      throw invalidAggregationMessage(
        "Coinbase returned an incomplete source bucket for deterministic aggregation; the payload was rejected.",
      );
    }
    validBucketCount += 1;
    for (const bar of actual) {
      validSourceBars.push(bar);
    }
  }
  if (validBucketCount === 0 || validSourceBars.length === 0) {
    throw invalidAggregationMessage(
      "Coinbase returned no complete source buckets for aggregation; the payload was rejected.",
    );
  }
  const validSourceSnapshot = rebuildSnapshot(source, validSourceBars);
  try {
    return aggregateBarSnapshot(
      validSourceSnapshot,
      targetTimeframe,
    );
  } catch (error) {
    throw invalidProviderPayloadError("Coinbase", error);
  }
}

export interface CoinbaseChartHistoryOptions {
  readonly baseUrl: string;
  readonly instrument: MarketInstrumentDefinition;
  readonly timeframe: ChartHistoryTimeframe;
  readonly rangePreset?: ChartRangePreset | null;
  readonly limit?: number;
  readonly endMs?: number;
  readonly fetchedAtMs: number;
  readonly transport: ProviderTransport;
}

export interface CoinbaseChartHistoryResult {
  readonly snapshot: CanonicalBarSnapshot;
  readonly timeframe: ChartHistoryTimeframe;
  readonly rangePreset: ChartRangePreset | null;
  readonly requestedBars: number;
  readonly returnedBars: number;
  readonly truncated: boolean;
  readonly aggregation: ChartAggregationMetadata;
  readonly pageCount: number;
}

export async function fetchCoinbaseChartHistory(
  options: CoinbaseChartHistoryOptions,
): Promise<CoinbaseChartHistoryResult> {
  const {
    baseUrl,
    instrument,
    timeframe,
    rangePreset = null,
    limit,
    fetchedAtMs,
    transport,
  } = options;
  const definition = COINBASE_CHART_TIMEFRAME_DEFINITIONS[timeframe];
  if (definition === undefined) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "unsupported_timeframe",
      message: "Requested Coinbase chart timeframe is not supported.",
      retryable: false,
    });
  }
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_PROVIDER_BARS)) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Requested Coinbase chart limit is invalid; the request was rejected.",
      retryable: false,
    });
  }
  if (rangePreset === null && limit === undefined) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Coinbase chart history requires a range preset or bar limit.",
      retryable: false,
    });
  }
  const requestedBars =
    limit ?? chartRangeBarCount(rangePreset ?? "1M", timeframe);
  const endMs = options.endMs ?? fetchedAtMs;
  const sourceFactor = definition.aggregated
    ? timeframeDurationMs(timeframe) /
      timeframeDurationMs(definition.sourceTimeframe)
    : 1;
  const maxTargetBars = Math.max(
    1,
    Math.floor(MAX_CHART_HISTORY_BARS / sourceFactor),
  );
  const targetBars = Math.min(requestedBars, maxTargetBars);
  const truncated = requestedBars > targetBars;
  const aggregation = coinbaseAggregationMetadata(timeframe);

  let snapshot: CanonicalBarSnapshot;
  let pageCount: number;
  if (!definition.aggregated) {
    const direct = await fetchCoinbaseDirectBars({
      transport,
      baseUrl,
      instrument,
      timeframe,
      granularitySeconds: definition.granularitySeconds,
      limit: targetBars,
      endMs,
      fetchedAtMs,
    });
    snapshot = direct.snapshot;
    pageCount = direct.pageCount;
  } else {
    const sourceMs = timeframeDurationMs(definition.sourceTimeframe);
    const targetMs = timeframeDurationMs(timeframe);
    const latestSourceOpenMs = Math.floor(endMs / sourceMs) * sourceMs;
    const targetLatestOpenMs = Math.floor(endMs / targetMs) * targetMs;
    const targetStartMs = targetLatestOpenMs - (targetBars - 1) * targetMs;
    const sourceBarsNeeded =
      Math.floor((latestSourceOpenMs - targetStartMs) / sourceMs) + 1;
    const direct = await fetchCoinbaseDirectBars({
      transport,
      baseUrl,
      instrument,
      timeframe: definition.sourceTimeframe,
      granularitySeconds: definition.granularitySeconds,
      limit: sourceBarsNeeded,
      endMs,
      fetchedAtMs,
    });
    pageCount = direct.pageCount;
    snapshot = aggregateCoinbaseBars(
      direct.snapshot,
      timeframe,
      targetStartMs,
      targetLatestOpenMs,
      latestSourceOpenMs,
    );
  }
  return {
    snapshot,
    timeframe,
    rangePreset,
    requestedBars,
    returnedBars: snapshot.bars.length,
    truncated,
    aggregation,
    pageCount,
  };
}

/**
 * Backwards-compatible single-request helper used by Market Pulse/watchlist
 * summaries. Chart history uses fetchCoinbaseChartHistory above.
 */
export async function fetchCoinbaseCandles(
  options: CoinbaseCandlesRequestOptions,
): Promise<CanonicalBarSnapshot> {
  const { transport, baseUrl, instrument, fetchedAtMs } = options;
  const request: ProviderHttpRequest = {
    url: buildCoinbaseCandlesUrl(baseUrl, instrument.symbol),
    method: "GET",
    headers: { accept: "application/json" },
  };
  let response;
  try {
    response = await transport.request(request);
  } catch (error) {
    throw errorFromTransportThrow(error);
  }
  const httpError = errorFromHttpStatus(
    response.status,
    "Coinbase",
    `${instrument.symbol} candles`,
  );
  if (httpError !== null) {
    throw httpError;
  }
  return parseCoinbaseCandlesPayload(response.body, {
    instrument,
    fetchedAtMs,
  });
}

const coinbaseProductPayloadSchema = z.object({
  id: z
    .string()
    .min(3)
    .max(32)
    .regex(/^[A-Z0-9][A-Z0-9._/-]{1,31}$/),
  base_currency: z.string().min(1).max(32),
  quote_currency: z.string().min(1).max(16),
  display_name: z.string().min(1).max(120).optional(),
  status: z.string().min(1).max(32).optional(),
  trading_disabled: z.boolean().optional(),
  quote_increment: z.string().min(1).max(40),
});

export interface CoinbaseProduct {
  readonly symbol: string;
  readonly base: string;
  readonly quote: string;
  readonly name: string;
  readonly precision: number;
  readonly tickSize: string;
  readonly status: string;
  readonly tradingDisabled: boolean;
}

export function parseCoinbaseProductsPayload(
  payload: unknown,
): readonly CoinbaseProduct[] {
  if (
    !Array.isArray(payload) ||
    payload.length > MAX_COINBASE_PRODUCTS
  ) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Coinbase returned a malformed products payload; the payload was rejected.",
      retryable: false,
    });
  }
  const products: CoinbaseProduct[] = [];
  const seen = new Set<string>();
  for (const entry of payload) {
    const parsed = coinbaseProductPayloadSchema.safeParse(entry);
    if (!parsed.success) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "schema_invalid",
        message: "Coinbase returned a malformed product entry; the payload was rejected.",
        retryable: false,
      });
    }
    const product = parsed.data;
    if (
      !/^[A-Z0-9][A-Z0-9._/-]{0,31}$/.test(product.base_currency) ||
      !/^[A-Z0-9][A-Z0-9._/-]{0,15}$/.test(product.quote_currency)
    ) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "schema_invalid",
        message: "Coinbase returned a product with invalid currency metadata; the payload was rejected.",
        retryable: false,
      });
    }
    if (
      !isSignedDecimalString(product.quote_increment) ||
      compareDecimalStrings(product.quote_increment, "0") <= 0
    ) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "schema_invalid",
        message: "Coinbase returned a product with an invalid quote increment; the payload was rejected.",
        retryable: false,
      });
    }
    const tickSize = normalizeDecimalString(product.quote_increment);
    const precision = tickSize === null ? null : decimalPlaces(tickSize);
    if (tickSize === null || precision === null || precision > 18) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "schema_invalid",
        message: "Coinbase returned a product with invalid price precision; the payload was rejected.",
        retryable: false,
      });
    }
    if (seen.has(product.id)) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "schema_invalid",
        message: "Coinbase returned duplicate product identifiers; the payload was rejected.",
        retryable: false,
      });
    }
    seen.add(product.id);
    products.push({
      symbol: product.id,
      base: product.base_currency,
      quote: product.quote_currency,
      name: product.display_name ?? `${product.base_currency} / ${product.quote_currency}`,
      precision,
      tickSize,
      status: product.status ?? "online",
      tradingDisabled: product.trading_disabled === true,
    });
  }
  return products;
}

export interface CoinbaseProductsRequestOptions {
  readonly baseUrl: string;
  readonly transport: ProviderTransport;
}

export async function fetchCoinbaseProducts(
  options: CoinbaseProductsRequestOptions,
): Promise<readonly CoinbaseProduct[]> {
  const trimmed = trimTrailingSlashes(options.baseUrl);
  const request: ProviderHttpRequest = {
    url: `${trimmed}/products`,
    method: "GET",
    headers: { accept: "application/json" },
    maxResponseChars: MAX_COINBASE_PRODUCTS_RESPONSE_CHARS,
  };
  let response;
  try {
    response = await options.transport.request(request);
  } catch (error) {
    throw errorFromTransportThrow(error);
  }
  const httpError = errorFromHttpStatus(response.status, "Coinbase", "products");
  if (httpError !== null) {
    throw httpError;
  }
  return parseCoinbaseProductsPayload(response.body);
}

export function coinbaseProductToInstrument(
  product: CoinbaseProduct,
): MarketInstrumentDefinition | null {
  if (
    product.quote !== "USD" ||
    product.status !== "online" ||
    product.tradingDisabled
  ) {
    return null;
  }
  return {
    symbol: product.symbol,
    name: product.name,
    assetClass: "crypto",
    base: product.base,
    currency: "USD",
    precision: product.precision,
    tickSize: product.tickSize,
    source: "coinbase",
    venue: "Coinbase",
    sourceLabel: "Coinbase",
    delayTier: "real-time",
    watchlist: false,
    moverGroup: null,
    indexProxy: false,
  };
}
