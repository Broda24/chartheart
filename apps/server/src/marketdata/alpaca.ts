import {
  ALPACA_CHART_TIMEFRAMES,
  MAX_CHART_HISTORY_BARS,
  chartRangeBarCount,
  createSnapshotIdentity,
  isAlpacaChartTimeframe,
  mergeCanonicalBarSnapshots,
  normalizeProviderBars,
  normalizeProviderQuote,
  percentChangeDecimalString,
  subtractDecimalStrings,
  timeframeDurationMs,
  trimTrailingSlashes,
  type CanonicalBarSnapshot,
  type CanonicalQuote,
  type ChartAggregationMetadata,
  type ChartHistoryTimeframe,
  type ChartRangePreset,
  type MarketInstrumentDefinition,
  type MarketTimeframe,
  type QuoteDelayTier,
} from "@chartheart/shared";
import {
  errorFromHttpStatus,
  errorFromTransportThrow,
  invalidProviderPayloadError,
  MarketProviderError,
} from "./errors.js";
import {
  isPlainRecord,
  parseProviderIsoTimestampMs,
  providerNumberToDecimal,
} from "./numbers.js";
import type { AlpacaCredentials } from "./credentials.js";
import {
  DEFAULT_ALPACA_FEED,
  type AlpacaFeed,
} from "./config.js";
import type {
  ProviderHttpRequest,
  ProviderTransport,
} from "../provider/transport.js";

const DAY_MS = 86_400_000;
export const ALPACA_MAX_BARS_PER_RESPONSE = 10_000;
export const ALPACA_CHART_PAGE_LIMIT = 1_000;
const MAX_ALPACA_PAGE_TOKEN_LENGTH = 1_024;
const MAX_RETRY_AFTER_MS = 86_400_000;

export interface AlpacaValidatedSnapshot {
  readonly instrument: MarketInstrumentDefinition;
  readonly quote: CanonicalQuote;
  readonly previousClose: string;
  readonly previousCloseTimestampMs: number;
  readonly changeAbsolute: string;
  readonly changePercent: string;
  readonly dailyLow: string | null;
  readonly dailyHigh: string | null;
  readonly snapshotId: string;
  readonly asOfMs: number;
}

export interface AlpacaSnapshotsParseResult {
  readonly snapshots: ReadonlyMap<string, AlpacaValidatedSnapshot>;
  readonly missingSymbols: readonly string[];
}

export interface AlpacaSnapshotsParseOptions {
  readonly instruments: readonly MarketInstrumentDefinition[];
  readonly fetchedAtMs: number;
}

export interface AlpacaBarPayloadShape {
  readonly timestampMs: number;
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly volume: string;
}

function parseAlpacaBarRecord(
  raw: unknown,
  timeframe: MarketTimeframe,
  label: string,
): AlpacaBarPayloadShape {
  if (!isPlainRecord(raw)) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: `Alpaca returned a malformed ${label} bar; the payload was rejected.`,
      retryable: false,
    });
  }
  const rawTimestampMs = parseProviderIsoTimestampMs(raw.t, "Alpaca", label);
  const timestampMs =
    timeframe === "1d"
      ? Math.floor(rawTimestampMs / DAY_MS) * DAY_MS
      : rawTimestampMs;
  return {
    timestampMs,
    open: providerNumberToDecimal(raw.o, "Alpaca", `${label} open`),
    high: providerNumberToDecimal(raw.h, "Alpaca", `${label} high`),
    low: providerNumberToDecimal(raw.l, "Alpaca", `${label} low`),
    close: providerNumberToDecimal(raw.c, "Alpaca", `${label} close`),
    volume: providerNumberToDecimal(raw.v, "Alpaca", `${label} volume`),
  };
}

function normalizeSingleAlpacaBar(
  shape: AlpacaBarPayloadShape,
  instrument: MarketInstrumentDefinition,
  timeframe: MarketTimeframe,
  fetchedAtMs: number,
  delayTier: QuoteDelayTier = instrument.delayTier,
): CanonicalBarSnapshot {
  try {
    return normalizeProviderBars(
      {
        symbol: instrument.symbol,
        timeframe,
        currency: instrument.currency,
        bars: [
          {
            timestamp: shape.timestampMs,
            open: shape.open,
            high: shape.high,
            low: shape.low,
            close: shape.close,
            volume: shape.volume,
          },
        ],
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
        delayTier,
      },
    );
  } catch (error) {
    throw invalidProviderPayloadError("Alpaca", error);
  }
}

function parseSnapshotEntry(
  symbol: string,
  entry: unknown,
  instrument: MarketInstrumentDefinition,
  fetchedAtMs: number,
): AlpacaValidatedSnapshot {
  if (!isPlainRecord(entry)) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: `Alpaca returned a malformed snapshot for ${symbol}; the payload was rejected.`,
      retryable: false,
    });
  }
  const latestTrade = entry.latestTrade;
  if (!isPlainRecord(latestTrade)) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: `Alpaca snapshot for ${symbol} is missing latestTrade; the payload was rejected.`,
      retryable: false,
    });
  }
  const price = providerNumberToDecimal(
    latestTrade.p,
    "Alpaca",
    `${symbol} latest trade price`,
  );
  const tradeTimestampMs = parseProviderIsoTimestampMs(
    latestTrade.t,
    "Alpaca",
    `${symbol} latest trade`,
  );
  let quote: CanonicalQuote;
  try {
    quote = normalizeProviderQuote(
      {
        symbol,
        base: instrument.base,
        currency: instrument.currency,
        price,
        timestamp: new Date(tradeTimestampMs).toISOString(),
      },
      {
        source: instrument.source,
        venue: instrument.venue,
        sourceLabel: instrument.sourceLabel,
        symbol,
        base: instrument.base,
        currency: instrument.currency,
        precision: instrument.precision,
        tickSize: instrument.tickSize,
        fetchedAtMs,
        delayTier: instrument.delayTier,
      },
    );
  } catch (error) {
    throw invalidProviderPayloadError("Alpaca", error);
  }

  const previousBarRaw = entry.prevDailyBar;
  if (!isPlainRecord(previousBarRaw)) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: `Alpaca snapshot for ${symbol} is missing prevDailyBar; the payload was rejected.`,
      retryable: false,
    });
  }
  const previousBar = normalizeSingleAlpacaBar(
    parseAlpacaBarRecord(previousBarRaw, "1d", `${symbol} prevDailyBar`),
    instrument,
    "1d",
    fetchedAtMs,
  );
  const previousBarRecord = previousBar.bars[0];
  if (previousBarRecord === undefined) {
    throw invalidProviderPayloadError("Alpaca");
  }
  const previousClose = previousBarRecord.close;
  const changeAbsolute = subtractDecimalStrings(quote.price, previousClose);
  const changePercent = percentChangeDecimalString(
    previousClose,
    quote.price,
    2,
  );
  if (changePercent === null) {
    throw invalidProviderPayloadError("Alpaca");
  }

  let dailyLow: string | null = null;
  let dailyHigh: string | null = null;
  if (entry.dailyBar !== undefined && entry.dailyBar !== null) {
    const dailyBar = normalizeSingleAlpacaBar(
      parseAlpacaBarRecord(entry.dailyBar, "1d", `${symbol} dailyBar`),
      instrument,
      "1d",
      fetchedAtMs,
    );
    const dailyRecord = dailyBar.bars[0];
    if (dailyRecord === undefined) {
      throw invalidProviderPayloadError("Alpaca");
    }
    dailyLow = dailyRecord.low;
    dailyHigh = dailyRecord.high;
  }

  const identity = createSnapshotIdentity({
    kind: "alpaca_snapshot" as const,
    symbol,
    quoteSnapshotId: quote.snapshotId,
    previousClose,
    previousCloseTimestampMs: previousBarRecord.timestampMs,
    dailyLow,
    dailyHigh,
  });
  return {
    instrument,
    quote,
    previousClose,
    previousCloseTimestampMs: previousBarRecord.timestampMs,
    changeAbsolute,
    changePercent,
    dailyLow,
    dailyHigh,
    snapshotId: identity.snapshotId,
    asOfMs: quote.asOfMs,
  };
}

export function parseAlpacaSnapshotsPayload(
  payload: unknown,
  options: AlpacaSnapshotsParseOptions,
): AlpacaSnapshotsParseResult {
  if (!isPlainRecord(payload)) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Alpaca returned a malformed snapshots payload; the payload was rejected.",
      retryable: false,
    });
  }
  const snapshots = new Map<string, AlpacaValidatedSnapshot>();
  const missingSymbols: string[] = [];
  for (const instrument of options.instruments) {
    const entry = payload[instrument.symbol];
    if (entry === undefined) {
      missingSymbols.push(instrument.symbol);
      continue;
    }
    snapshots.set(
      instrument.symbol,
      parseSnapshotEntry(
        instrument.symbol,
        entry,
        instrument,
        options.fetchedAtMs,
      ),
    );
  }
  return { snapshots, missingSymbols };
}

export interface AlpacaBarsParseOptions {
  readonly instrument: MarketInstrumentDefinition;
  readonly timeframe: MarketTimeframe;
  readonly fetchedAtMs: number;
  readonly delayTier?: QuoteDelayTier;
}

export function parseAlpacaBarsPayload(
  payload: unknown,
  options: AlpacaBarsParseOptions,
): CanonicalBarSnapshot {
  const { instrument, timeframe, fetchedAtMs } = options;
  const delayTier = options.delayTier ?? instrument.delayTier;
  if (!isPlainRecord(payload)) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Alpaca returned a malformed bars payload; the payload was rejected.",
      retryable: false,
    });
  }
  if (typeof payload.symbol !== "string" || payload.symbol.length === 0) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Alpaca returned a malformed bars payload; the payload was rejected.",
      retryable: false,
    });
  }
  if (payload.symbol !== instrument.symbol) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "symbol_mismatch",
      message: "Alpaca bars payload symbol did not match the requested symbol; the payload was rejected.",
      retryable: false,
    });
  }
  if (
    !Array.isArray(payload.bars) ||
    payload.bars.length === 0 ||
    payload.bars.length > ALPACA_MAX_BARS_PER_RESPONSE
  ) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: payload.bars !== undefined && Array.isArray(payload.bars) && payload.bars.length === 0
        ? "empty_series"
        : "schema_invalid",
      message: "Alpaca returned an empty or malformed bars payload; the payload was rejected.",
      retryable: false,
    });
  }
  const bars: AlpacaBarPayloadShape[] = [];
  let previousRawTimestampMs: number | null = null;
  for (const rawBar of payload.bars as unknown[]) {
    const rawTimestamp =
      isPlainRecord(rawBar) && typeof rawBar.t === "string"
        ? Date.parse(rawBar.t)
        : Number.NaN;
    if (!Number.isFinite(rawTimestamp)) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "invalid_timestamp",
        message: "Alpaca returned an invalid bar timestamp; the payload was rejected.",
        retryable: false,
      });
    }
    if (previousRawTimestampMs !== null) {
      if (rawTimestamp === previousRawTimestampMs) {
        throw new MarketProviderError({
          code: "duplicate_timestamp",
          reason: "duplicate_timestamp",
          message: "Alpaca returned duplicate bar timestamps; the payload was rejected.",
          retryable: false,
        });
      }
      if (rawTimestamp < previousRawTimestampMs) {
        throw new MarketProviderError({
          code: "non_monotonic_timestamp",
          reason: "non_monotonic_timestamp",
          message: "Alpaca returned out-of-order bar timestamps; the payload was rejected.",
          retryable: false,
        });
      }
    }
    previousRawTimestampMs = rawTimestamp;
    bars.push(parseAlpacaBarRecord(rawBar, timeframe, "intraday"));
  }
  try {
    return normalizeProviderBars(
      {
        symbol: instrument.symbol,
        timeframe,
        currency: instrument.currency,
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
        source: instrument.source,
        venue: instrument.venue,
        symbol: instrument.symbol,
        timeframe,
        currency: instrument.currency,
        precision: instrument.precision,
        tickSize: instrument.tickSize,
        fetchedAtMs,
        delayTier,
      },
    );
  } catch (error) {
    throw invalidProviderPayloadError("Alpaca", error);
  }
}

function alpacaHeaders(
  credentials: AlpacaCredentials,
): Readonly<Record<string, string>> {
  return {
    accept: "application/json",
    "APCA-API-KEY-ID": credentials.apiKey,
    "APCA-API-SECRET-KEY": credentials.apiSecret,
  };
}

function parseRetryAfterMs(header: string | undefined): number | null {
  if (header === undefined) {
    return null;
  }
  const trimmed = header.trim();
  if (!/^\d{1,7}$/.test(trimmed)) {
    return null;
  }
  const seconds = Number(trimmed);
  if (!Number.isSafeInteger(seconds) || seconds <= 0) {
    return null;
  }
  return Math.min(seconds * 1_000, MAX_RETRY_AFTER_MS);
}

async function requestAlpaca(
  transport: ProviderTransport,
  request: ProviderHttpRequest,
  resource: string,
  feed: AlpacaFeed = DEFAULT_ALPACA_FEED,
): Promise<unknown> {
  let response;
  try {
    response = await transport.request(request);
  } catch (error) {
    throw errorFromTransportThrow(error);
  }
  const httpError = errorFromHttpStatus(response.status, "Alpaca", resource, {
    unauthorizedIsInvalidCredentials: true,
  });
  if (httpError !== null) {
    if (response.status === 403 && feed !== "iex") {
      throw new MarketProviderError({
        code: "provider_http_error",
        reason: "feed_unavailable",
        message: `Alpaca rejected the configured ${feed.toUpperCase()} feed for ${resource} (HTTP ${String(response.status)}). The API plan does not include that feed; select the IEX feed or upgrade the Alpaca plan.`,
        retryable: false,
        httpStatus: response.status,
      });
    }
    if (httpError.code === "rate_limited") {
      const retryAfterMs = parseRetryAfterMs(response.headers?.["retry-after"]);
      if (retryAfterMs !== null) {
        throw new MarketProviderError({
          code: httpError.code,
          reason: httpError.reason,
          message: httpError.message,
          retryable: httpError.retryable,
          httpStatus: httpError.httpStatus ?? 429,
          retryAfterMs,
        });
      }
    }
    throw httpError;
  }
  return response.body;
}

export function alpacaFeedLabel(feed: AlpacaFeed): string {
  switch (feed) {
    case "iex":
      return "Alpaca IEX";
    case "sip":
      return "Alpaca SIP";
    case "delayed_sip":
      return "Alpaca SIP 15m delayed";
  }
}

export function alpacaFeedDelayTier(feed: AlpacaFeed): QuoteDelayTier {
  return feed === "delayed_sip" ? "delayed" : "real-time";
}

const ALPACA_TIMEFRAME_TOKENS: Readonly<
  Record<(typeof ALPACA_CHART_TIMEFRAMES)[number], string>
> = Object.freeze({
  "5m": "5Min",
  "15m": "15Min",
  "1h": "1Hour",
  "1d": "1Day",
});

export function alpacaChartAggregationMetadata(
  timeframe: ChartHistoryTimeframe,
  feed: AlpacaFeed = DEFAULT_ALPACA_FEED,
): ChartAggregationMetadata {
  return {
    aggregated: false,
    sourceTimeframe: timeframe,
    providerGranularitySeconds: timeframeDurationMs(timeframe) / 1_000,
    label: `${alpacaFeedLabel(feed)} ${timeframe} bars`,
  };
}

export interface AlpacaChartBarsPage {
  readonly snapshot: CanonicalBarSnapshot | null;
  readonly nextPageToken: string | null;
}

export interface AlpacaChartBarsPageOptions {
  readonly instrument: MarketInstrumentDefinition;
  readonly timeframe: ChartHistoryTimeframe;
  readonly fetchedAtMs: number;
  readonly delayTier: QuoteDelayTier;
}

export function parseAlpacaChartBarsPage(
  payload: unknown,
  options: AlpacaChartBarsPageOptions,
): AlpacaChartBarsPage {
  if (!isPlainRecord(payload)) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Alpaca returned a malformed chart bars payload; the payload was rejected.",
      retryable: false,
    });
  }
  if (typeof payload.symbol !== "string" || payload.symbol.length === 0) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Alpaca returned a malformed chart bars payload; the payload was rejected.",
      retryable: false,
    });
  }
  if (payload.symbol !== options.instrument.symbol) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "symbol_mismatch",
      message: "Alpaca chart bars payload symbol did not match the requested symbol; the payload was rejected.",
      retryable: false,
    });
  }
  const rawToken = payload.next_page_token;
  let nextPageToken: string | null;
  if (rawToken === undefined || rawToken === null) {
    nextPageToken = null;
  } else if (
    typeof rawToken === "string" &&
    rawToken.length > 0 &&
    rawToken.length <= MAX_ALPACA_PAGE_TOKEN_LENGTH &&
    ![...rawToken].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  ) {
    nextPageToken = rawToken;
  } else {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Alpaca returned an invalid chart pagination token; the payload was rejected.",
      retryable: false,
    });
  }
  if (!Array.isArray(payload.bars)) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Alpaca returned a malformed chart bars payload; the payload was rejected.",
      retryable: false,
    });
  }
  if (payload.bars.length > ALPACA_MAX_BARS_PER_RESPONSE) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Alpaca returned too many bars in one chart page; the payload was rejected.",
      retryable: false,
    });
  }
  if (payload.bars.length === 0) {
    return { snapshot: null, nextPageToken };
  }
  const snapshot = parseAlpacaBarsPayload(payload, {
    instrument: options.instrument,
    timeframe: options.timeframe,
    fetchedAtMs: options.fetchedAtMs,
    delayTier: options.delayTier,
  });
  return { snapshot, nextPageToken };
}

function rebuildAlpacaBarSnapshot(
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
      },
    );
  } catch (error) {
    throw invalidProviderPayloadError("Alpaca", error);
  }
}

export function buildAlpacaChartBarsUrl(
  baseUrl: string,
  symbol: string,
  options: {
    readonly timeframe: ChartHistoryTimeframe;
    readonly startMs: number;
    readonly endMs: number;
    readonly limit: number;
    readonly feed?: AlpacaFeed;
    readonly pageToken?: string | null;
  },
): string {
  if (!isAlpacaChartTimeframe(options.timeframe)) {
    throw new MarketProviderError({
      code: "unsupported_timeframe",
      reason: "unsupported_timeframe",
      message: `Alpaca US equity and ETF charts support ${ALPACA_CHART_TIMEFRAMES.join(", ")} timeframes; ${options.timeframe} is not available.`,
      retryable: false,
    });
  }
  const query = new URLSearchParams({
    timeframe: ALPACA_TIMEFRAME_TOKENS[options.timeframe],
    limit: String(options.limit),
    feed: options.feed ?? DEFAULT_ALPACA_FEED,
    start: new Date(options.startMs).toISOString(),
    end: new Date(options.endMs).toISOString(),
  });
  if (options.pageToken !== undefined && options.pageToken !== null) {
    query.set("page_token", options.pageToken);
  }
  return `${trimTrailingSlashes(baseUrl)}/v2/stocks/${encodeURIComponent(symbol)}/bars?${query.toString()}`;
}

export interface AlpacaChartHistoryOptions {
  readonly transport: ProviderTransport;
  readonly baseUrl: string;
  readonly credentials: AlpacaCredentials;
  readonly instrument: MarketInstrumentDefinition;
  readonly timeframe: ChartHistoryTimeframe;
  readonly rangePreset?: ChartRangePreset | null;
  readonly limit?: number;
  readonly endMs?: number;
  readonly fetchedAtMs: number;
  readonly feed?: AlpacaFeed;
}

export interface AlpacaChartHistoryResult {
  readonly snapshot: CanonicalBarSnapshot;
  readonly timeframe: ChartHistoryTimeframe;
  readonly rangePreset: ChartRangePreset | null;
  readonly requestedBars: number;
  readonly returnedBars: number;
  readonly truncated: boolean;
  readonly aggregation: ChartAggregationMetadata;
  readonly pageCount: number;
  readonly feed: AlpacaFeed;
}

export async function fetchAlpacaChartHistory(
  options: AlpacaChartHistoryOptions,
): Promise<AlpacaChartHistoryResult> {
  const {
    transport,
    baseUrl,
    credentials,
    instrument,
    timeframe,
    rangePreset = null,
    limit,
    fetchedAtMs,
  } = options;
  const feed = options.feed ?? DEFAULT_ALPACA_FEED;
  if (instrument.source !== "alpaca") {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "unsupported_symbol",
      message: "Alpaca chart history only serves US equities and ETFs from the validated catalog.",
      retryable: false,
    });
  }
  if (!isAlpacaChartTimeframe(timeframe)) {
    throw new MarketProviderError({
      code: "unsupported_timeframe",
      reason: "unsupported_timeframe",
      message: `Alpaca US equity and ETF charts support ${ALPACA_CHART_TIMEFRAMES.join(", ")} timeframes; ${timeframe} is not available for ${instrument.symbol}.`,
      retryable: false,
    });
  }
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_CHART_HISTORY_BARS)) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "invalid_limit",
      message: "Requested Alpaca chart limit is invalid; the request was rejected.",
      retryable: false,
    });
  }
  if (rangePreset === null && limit === undefined) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Alpaca chart history requires a range preset or bar limit.",
      retryable: false,
    });
  }
  const requestedBars =
    limit ?? chartRangeBarCount(rangePreset ?? "1M", timeframe);
  const targetBars = Math.min(requestedBars, MAX_CHART_HISTORY_BARS);
  const truncated = requestedBars > targetBars;
  const endMs = options.endMs ?? fetchedAtMs;
  const barMs = timeframeDurationMs(timeframe);
  const latestOpenMs = Math.floor(endMs / barMs) * barMs;
  const targetStartMs = latestOpenMs - (targetBars - 1) * barMs;
  const windowEndMs = latestOpenMs + barMs;
  const delayTier = alpacaFeedDelayTier(feed);
  const pages: CanonicalBarSnapshot[] = [];
  const seenTokens = new Set<string>();
  let pageToken: string | null = null;
  let pageCount = 0;
  const maxPages = 32;

  for (;;) {
    if (pageCount >= maxPages) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "pagination_limit",
        message: "Alpaca chart pagination exceeded the bounded page limit; the payload was rejected.",
        retryable: false,
      });
    }
    const url = buildAlpacaChartBarsUrl(baseUrl, instrument.symbol, {
      timeframe,
      startMs: targetStartMs,
      endMs: windowEndMs,
      limit: ALPACA_CHART_PAGE_LIMIT,
      feed,
      pageToken,
    });
    const body = await requestAlpaca(
      transport,
      {
        url,
        method: "GET",
        headers: alpacaHeaders(credentials),
        maxResponseChars: 2_000_000,
      },
      `${instrument.symbol} chart bars`,
      feed,
    );
    pageCount += 1;
    const page = parseAlpacaChartBarsPage(body, {
      instrument,
      timeframe,
      fetchedAtMs,
      delayTier,
    });
    if (page.snapshot === null) {
      if (pageCount === 1) {
        throw new MarketProviderError({
          code: "invalid_payload",
          reason: "empty_series",
          message: `Alpaca returned no validated ${timeframe} bars for ${instrument.symbol}.`,
          retryable: false,
        });
      }
      if (page.nextPageToken !== null) {
        throw new MarketProviderError({
          code: "invalid_payload",
          reason: "schema_invalid",
          message: "Alpaca returned an empty chart page with a continuation token; the payload was rejected.",
          retryable: false,
        });
      }
      break;
    }
    const windowBars = page.snapshot.bars.filter(
      (bar) => bar.timestampMs >= targetStartMs && bar.timestampMs <= latestOpenMs,
    );
    if (windowBars.length > 0) {
      pages.push(
        windowBars.length === page.snapshot.bars.length
          ? page.snapshot
          : rebuildAlpacaBarSnapshot(page.snapshot, windowBars),
      );
    }
    if (page.nextPageToken === null) {
      break;
    }
    if (page.nextPageToken === pageToken || seenTokens.has(page.nextPageToken)) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "schema_invalid",
        message: "Alpaca returned a repeated chart pagination token; the payload was rejected.",
        retryable: false,
      });
    }
    seenTokens.add(page.nextPageToken);
    pageToken = page.nextPageToken;
  }

  if (pages.length === 0) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "empty_series",
      message: `Alpaca returned no validated ${timeframe} bars for ${instrument.symbol} in the requested window.`,
      retryable: false,
    });
  }
  const first = pages[0];
  if (first === undefined) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "empty_series",
      message: `Alpaca returned no validated ${timeframe} bars for ${instrument.symbol}.`,
      retryable: false,
    });
  }
  let merged: CanonicalBarSnapshot;
  try {
    merged =
      pages.length === 1 ? first : mergeCanonicalBarSnapshots(pages);
  } catch (error) {
    throw invalidProviderPayloadError("Alpaca", error);
  }
  if (merged.bars.length > targetBars) {
    merged = rebuildAlpacaBarSnapshot(
      merged,
      merged.bars.slice(merged.bars.length - targetBars),
    );
  }
  return {
    snapshot: merged,
    timeframe,
    rangePreset,
    requestedBars,
    returnedBars: merged.bars.length,
    truncated,
    aggregation: alpacaChartAggregationMetadata(timeframe, feed),
    pageCount,
    feed,
  };
}

export interface FetchAlpacaSnapshotsOptions {
  readonly transport: ProviderTransport;
  readonly baseUrl: string;
  readonly credentials: AlpacaCredentials;
  readonly instruments: readonly MarketInstrumentDefinition[];
  readonly fetchedAtMs: number;
  readonly feed?: AlpacaFeed;
}

export async function fetchAlpacaSnapshots(
  options: FetchAlpacaSnapshotsOptions,
): Promise<AlpacaSnapshotsParseResult> {
  const { transport, baseUrl, credentials, instruments, fetchedAtMs } = options;
  const feed = options.feed ?? DEFAULT_ALPACA_FEED;
  if (instruments.length === 0) {
    return { snapshots: new Map(), missingSymbols: [] };
  }
  const symbols = instruments.map((instrument) => instrument.symbol).join(",");
  const base = trimTrailingSlashes(baseUrl);
  const body = await requestAlpaca(
    transport,
    {
      url: `${base}/v2/stocks/snapshots?symbols=${encodeURIComponent(symbols)}&feed=${feed}`,
      method: "GET",
      headers: alpacaHeaders(credentials),
    },
    "US large-cap snapshots",
    feed,
  );
  return parseAlpacaSnapshotsPayload(body, { instruments, fetchedAtMs });
}

export interface FetchAlpacaBarsOptions {
  readonly transport: ProviderTransport;
  readonly baseUrl: string;
  readonly credentials: AlpacaCredentials;
  readonly instrument: MarketInstrumentDefinition;
  readonly timeframe: MarketTimeframe;
  readonly limit: number;
  readonly fetchedAtMs: number;
  readonly feed?: AlpacaFeed;
}

export async function fetchAlpacaBars(
  options: FetchAlpacaBarsOptions,
): Promise<CanonicalBarSnapshot> {
  const {
    transport,
    baseUrl,
    credentials,
    instrument,
    timeframe,
    limit,
    fetchedAtMs,
  } = options;
  const feed = options.feed ?? DEFAULT_ALPACA_FEED;
  const timeframeToken = timeframe === "1d" ? "1Day" : "1Hour";
  const base = trimTrailingSlashes(baseUrl);
  const body = await requestAlpaca(
    transport,
    {
      url: `${base}/v2/stocks/${encodeURIComponent(instrument.symbol)}/bars?timeframe=${timeframeToken}&limit=${String(limit)}&feed=${feed}`,
      method: "GET",
      headers: alpacaHeaders(credentials),
    },
    `${instrument.symbol} bars`,
    feed,
  );
  return parseAlpacaBarsPayload(body, { instrument, timeframe, fetchedAtMs });
}
