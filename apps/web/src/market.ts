export const BTC_USD_SYMBOL = "BTC-USD" as const;

export type QuoteDelayTier = "real-time" | "delayed" | "eod";
export type QuoteFreshness = "live" | "stale";
export type QuoteSnapshotStatus = "live" | "stale" | "error" | "empty";

export interface MarketQuoteError {
  readonly code: string;
  readonly reason: string;
  readonly message: string;
  readonly occurredAt: string;
  readonly retryable: boolean;
}

export interface MarketQuote {
  readonly symbol: "BTC-USD";
  readonly base: "BTC";
  readonly currency: "USD";
  readonly price: string;
  readonly precision: number;
  readonly source: "coinbase";
  readonly venue: "Coinbase";
  readonly sourceLabel: "Coinbase";
  readonly asOf: string;
  readonly fetchedAt: string;
  readonly timestampSource: "provider" | "server_fetch";
  readonly providerTimestamp: string | null;
  readonly delayTier: QuoteDelayTier;
  readonly freshness: QuoteFreshness;
  readonly staleAfterMs: number;
  readonly ageMs: number;
  readonly sequence: number;
}

export interface MarketQuoteSnapshot {
  readonly symbol: "BTC-USD";
  readonly status: QuoteSnapshotStatus;
  readonly quote: MarketQuote | null;
  readonly error: MarketQuoteError | null;
  readonly staleAfterMs: number;
  readonly pollIntervalMs: number;
  readonly serverTime: string;
}

export type MarketServerMessage =
  | { readonly type: "quote"; readonly snapshot: MarketQuoteSnapshot }
  | {
      readonly type: "subscribed" | "unsubscribed";
      readonly channel: "quote";
      readonly symbol: "BTC-USD";
    }
  | {
      readonly type: "error";
      readonly error: { readonly code: string; readonly message: string };
    }
  | { readonly type: "pong" };

const DECIMAL_PATTERN = /^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveDecimal(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 40 &&
    DECIMAL_PATTERN.test(value) &&
    /[1-9]/.test(value)
  );
}

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ISO_TIMESTAMP_PATTERN.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function parseQuoteError(value: unknown): MarketQuoteError | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    typeof value.code !== "string" ||
    typeof value.reason !== "string" ||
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

function parseQuote(value: unknown): MarketQuote | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    value.symbol !== BTC_USD_SYMBOL ||
    value.base !== "BTC" ||
    value.currency !== "USD" ||
    !isPositiveDecimal(value.price) ||
    typeof value.precision !== "number" ||
    !Number.isInteger(value.precision) ||
    value.precision < 0 ||
    value.precision > 18 ||
    value.source !== "coinbase" ||
    value.venue !== "Coinbase" ||
    value.sourceLabel !== "Coinbase" ||
    !isTimestamp(value.asOf) ||
    !isTimestamp(value.fetchedAt) ||
    (value.timestampSource !== "provider" &&
      value.timestampSource !== "server_fetch") ||
    (value.providerTimestamp !== null && !isTimestamp(value.providerTimestamp)) ||
    (value.delayTier !== "real-time" &&
      value.delayTier !== "delayed" &&
      value.delayTier !== "eod") ||
    (value.freshness !== "live" && value.freshness !== "stale") ||
    !isPositiveInteger(value.staleAfterMs) ||
    !isNonNegativeInteger(value.ageMs) ||
    !isPositiveInteger(value.sequence)
  ) {
    return null;
  }
  return {
    symbol: BTC_USD_SYMBOL,
    base: "BTC",
    currency: "USD",
    price: value.price,
    precision: value.precision,
    source: "coinbase",
    venue: "Coinbase",
    sourceLabel: "Coinbase",
    asOf: value.asOf,
    fetchedAt: value.fetchedAt,
    timestampSource: value.timestampSource,
    providerTimestamp: value.providerTimestamp,
    delayTier: value.delayTier,
    freshness: value.freshness,
    staleAfterMs: value.staleAfterMs,
    ageMs: value.ageMs,
    sequence: value.sequence,
  };
}

export function parseMarketQuoteSnapshot(
  value: unknown,
): MarketQuoteSnapshot | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    value.symbol !== BTC_USD_SYMBOL ||
    (value.status !== "live" &&
      value.status !== "stale" &&
      value.status !== "error" &&
      value.status !== "empty") ||
    !isPositiveInteger(value.staleAfterMs) ||
    !isPositiveInteger(value.pollIntervalMs) ||
    !isTimestamp(value.serverTime)
  ) {
    return null;
  }
  const error = value.error === null ? null : parseQuoteError(value.error);
  if (value.error !== null && error === null) {
    return null;
  }
  const quote = value.quote === null ? null : parseQuote(value.quote);
  if (value.quote !== null && quote === null) {
    return null;
  }
  if (quote !== null) {
    if (quote.staleAfterMs !== value.staleAfterMs) {
      return null;
    }
  }
  if (value.status === "live") {
    if (quote === null || quote.freshness !== "live" || error !== null) {
      return null;
    }
  } else if (value.status === "stale") {
    if (quote === null || quote.freshness !== "stale") {
      return null;
    }
  } else if (value.status === "error") {
    if (quote !== null || error === null) {
      return null;
    }
  } else if (quote !== null || error !== null) {
    return null;
  }
  return {
    symbol: BTC_USD_SYMBOL,
    status: value.status,
    quote,
    error,
    staleAfterMs: value.staleAfterMs,
    pollIntervalMs: value.pollIntervalMs,
    serverTime: value.serverTime,
  };
}

export function parseMarketServerMessage(
  value: unknown,
): MarketServerMessage | null {
  if (!isRecord(value) || typeof value.type !== "string") {
    return null;
  }
  if (value.type === "quote") {
    const snapshot = parseMarketQuoteSnapshot(value.snapshot);
    return snapshot === null ? null : { type: "quote", snapshot };
  }
  if (value.type === "subscribed" || value.type === "unsubscribed") {
    if (value.channel !== "quote" || value.symbol !== BTC_USD_SYMBOL) {
      return null;
    }
    return { type: value.type, channel: "quote", symbol: BTC_USD_SYMBOL };
  }
  if (value.type === "error") {
    if (
      !isRecord(value.error) ||
      typeof value.error.code !== "string" ||
      typeof value.error.message !== "string"
    ) {
      return null;
    }
    return {
      type: "error",
      error: { code: value.error.code, message: value.error.message },
    };
  }
  if (value.type === "pong") {
    return { type: "pong" };
  }
  return null;
}

function addOneToDigits(digits: string): string {
  const result = digits.split("");
  let index = result.length - 1;
  while (index >= 0) {
    const digit = result[index] ?? "0";
    if (digit === "9") {
      result[index] = "0";
      index -= 1;
    } else {
      result[index] = String(Number(digit) + 1);
      return result.join("");
    }
  }
  return `1${result.join("")}`;
}

function groupIntegerDigits(integerDigits: string): string {
  return integerDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function formatQuotePrice(
  price: string,
  precision: number,
  currency: string,
): string {
  if (!isPositiveDecimal(price) || !Number.isInteger(precision) || precision < 0 || precision > 18) {
    return price;
  }
  const [intPart = "0", fracPart = ""] = price.split(".");
  let combined = intPart + fracPart.slice(0, precision).padEnd(precision, "0");
  const nextDigit = fracPart[precision];
  if (nextDigit !== undefined && nextDigit >= "5") {
    combined = addOneToDigits(combined);
  }
  const integerLength = combined.length - precision;
  const integerDigits = (
    integerLength > 0 ? combined.slice(0, integerLength) : "0"
  ).replace(/^0+(?=\d)/, "");
  const fractionDigits =
    precision > 0 ? combined.slice(combined.length - precision) : "";
  const formatted =
    groupIntegerDigits(integerDigits) +
    (precision > 0 ? `.${fractionDigits}` : "");
  return currency === "USD" ? `$${formatted}` : `${formatted} ${currency}`;
}

export function formatUtcTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return `${date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "")} UTC`;
}
