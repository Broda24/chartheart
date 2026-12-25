import {
  normalizeProviderBars,
  trimTrailingSlashes,
  type CanonicalBarSnapshot,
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
export const COINBASE_CANDLE_TIMEFRAME = "1h" as const;

export interface CoinbaseCandlesParseOptions {
  readonly instrument: MarketInstrumentDefinition;
  readonly fetchedAtMs: number;
}

export interface CoinbaseCandlesRequestOptions {
  readonly baseUrl: string;
  readonly instrument: MarketInstrumentDefinition;
  readonly fetchedAtMs: number;
  readonly transport: ProviderTransport;
}

export function buildCoinbaseCandlesUrl(
  baseUrl: string,
  symbol: string,
): string {
  const trimmed = trimTrailingSlashes(baseUrl);
  return `${trimmed}/products/${encodeURIComponent(symbol)}/candles?granularity=${String(COINBASE_CANDLE_GRANULARITY_SECONDS)}`;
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
  if (!Array.isArray(payload) || payload.length === 0 || payload.length > 300) {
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
      timestampMs: rawTime * 1_000,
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
        timeframe: COINBASE_CANDLE_TIMEFRAME,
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
        timeframe: COINBASE_CANDLE_TIMEFRAME,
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
