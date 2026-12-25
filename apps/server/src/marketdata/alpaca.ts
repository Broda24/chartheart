import {
  createSnapshotIdentity,
  normalizeProviderBars,
  normalizeProviderQuote,
  percentChangeDecimalString,
  subtractDecimalStrings,
  trimTrailingSlashes,
  type CanonicalBarSnapshot,
  type CanonicalQuote,
  type MarketInstrumentDefinition,
  type MarketTimeframe,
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
import type {
  ProviderHttpRequest,
  ProviderTransport,
} from "../provider/transport.js";

const DAY_MS = 86_400_000;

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
        delayTier: instrument.delayTier,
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
}

export function parseAlpacaBarsPayload(
  payload: unknown,
  options: AlpacaBarsParseOptions,
): CanonicalBarSnapshot {
  const { instrument, timeframe, fetchedAtMs } = options;
  if (!isPlainRecord(payload)) {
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
    payload.bars.length > 2_000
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
        delayTier: instrument.delayTier,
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

async function requestAlpaca(
  transport: ProviderTransport,
  request: ProviderHttpRequest,
  resource: string,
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
    throw httpError;
  }
  return response.body;
}

export interface FetchAlpacaSnapshotsOptions {
  readonly transport: ProviderTransport;
  readonly baseUrl: string;
  readonly credentials: AlpacaCredentials;
  readonly instruments: readonly MarketInstrumentDefinition[];
  readonly fetchedAtMs: number;
}

export async function fetchAlpacaSnapshots(
  options: FetchAlpacaSnapshotsOptions,
): Promise<AlpacaSnapshotsParseResult> {
  const { transport, baseUrl, credentials, instruments, fetchedAtMs } = options;
  if (instruments.length === 0) {
    return { snapshots: new Map(), missingSymbols: [] };
  }
  const symbols = instruments.map((instrument) => instrument.symbol).join(",");
  const base = trimTrailingSlashes(baseUrl);
  const body = await requestAlpaca(
    transport,
    {
      url: `${base}/v2/stocks/snapshots?symbols=${encodeURIComponent(symbols)}&feed=iex`,
      method: "GET",
      headers: alpacaHeaders(credentials),
    },
    "US large-cap snapshots",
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
  const timeframeToken = timeframe === "1d" ? "1Day" : "1Hour";
  const base = trimTrailingSlashes(baseUrl);
  const body = await requestAlpaca(
    transport,
    {
      url: `${base}/v2/stocks/${encodeURIComponent(instrument.symbol)}/bars?timeframe=${timeframeToken}&limit=${String(limit)}&feed=iex`,
      method: "GET",
      headers: alpacaHeaders(credentials),
    },
    `${instrument.symbol} bars`,
  );
  return parseAlpacaBarsPayload(body, { instrument, timeframe, fetchedAtMs });
}
