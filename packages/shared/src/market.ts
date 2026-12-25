import { z } from "zod";

export const SUPPORTED_QUOTE_SYMBOLS = ["BTC-USD"] as const;
export type QuoteSymbol = (typeof SUPPORTED_QUOTE_SYMBOLS)[number];

export const BTC_USD_SYMBOL: QuoteSymbol = "BTC-USD";
export const BTC_USD_PRECISION = 2;

export const COINBASE_SOURCE = "coinbase" as const;
export const COINBASE_VENUE = "Coinbase" as const;
export const DEFAULT_COINBASE_BASE_URL = "https://api.coinbase.com";
export const DEFAULT_COINBASE_TIMEOUT_MS = 5_000;
export const DEFAULT_COINBASE_POLL_INTERVAL_MS = 5_000;
export const DEFAULT_COINBASE_STALE_AFTER_MS = 30_000;
export const COINBASE_SPOT_PATH = "/v2/prices/BTC-USD/spot";

export const QUOTE_DELAY_TIERS = ["real-time", "delayed", "eod"] as const;
export type QuoteDelayTier = (typeof QUOTE_DELAY_TIERS)[number];

export const QUOTE_FRESHNESS_STATES = ["live", "stale"] as const;
export type QuoteFreshnessState = (typeof QUOTE_FRESHNESS_STATES)[number];

export const QUOTE_TIMESTAMP_SOURCES = ["provider", "server_fetch"] as const;
export type QuoteTimestampSource = (typeof QUOTE_TIMESTAMP_SOURCES)[number];

export const QUOTE_SNAPSHOT_STATUSES = ["live", "stale", "error", "empty"] as const;
export type QuoteSnapshotStatus = (typeof QUOTE_SNAPSHOT_STATUSES)[number];

export const QUOTE_ERROR_CODES = [
  "provider_http_error",
  "rate_limited",
  "timeout",
  "network_error",
  "invalid_payload",
  "timestamp_regression",
  "duplicate_quote",
] as const;
export type QuoteErrorCode = (typeof QUOTE_ERROR_CODES)[number];

export const QUOTE_ERROR_REASONS = [
  "http_status",
  "rate_limited",
  "timeout",
  "network_error",
  "malformed_json",
  "response_too_large",
  "schema_invalid",
  "symbol_mismatch",
  "invalid_amount",
  "non_positive_amount",
  "unsupported_symbol",
  "invalid_clock",
  "duplicate_timestamp",
  "timestamp_regression",
] as const;
export type QuoteErrorReason = (typeof QUOTE_ERROR_REASONS)[number];

export const MARKET_WS_ERROR_CODES = ["invalid_message", "unsupported_symbol"] as const;
export type MarketWsErrorCode = (typeof MARKET_WS_ERROR_CODES)[number];

const DECIMAL_PATTERN = /^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/;

export function isValidPositiveDecimalString(value: string): boolean {
  return DECIMAL_PATTERN.test(value) && /[1-9]/.test(value);
}

export function isZeroDecimalString(value: string): boolean {
  return /^(?:0+(?:\.0+)?|\.0+)$/.test(value);
}

export const positiveDecimalStringSchema = z
  .string()
  .min(1)
  .max(40)
  .refine(isValidPositiveDecimalString, "Expected a positive finite decimal string");

export const quoteSymbolSchema = z.enum(SUPPORTED_QUOTE_SYMBOLS);

export const coinbaseSpotPriceResponseSchema = z
  .object({
    data: z
      .object({
        amount: z.string().min(1).max(80),
        base: z.string().min(1).max(32),
        currency: z.string().min(1).max(32),
      })
      .strict(),
  })
  .strict();

export type CoinbaseSpotPriceResponse = z.infer<typeof coinbaseSpotPriceResponseSchema>;

export const quoteErrorSchema = z
  .object({
    code: z.enum(QUOTE_ERROR_CODES),
    reason: z.enum(QUOTE_ERROR_REASONS),
    message: z.string().min(1).max(240),
    occurredAt: z.iso.datetime(),
    retryable: z.boolean(),
  })
  .strict();

export type MarketQuoteError = z.infer<typeof quoteErrorSchema>;

export const marketQuoteSchema = z
  .object({
    symbol: quoteSymbolSchema,
    base: z.literal("BTC"),
    currency: z.literal("USD"),
    price: positiveDecimalStringSchema,
    precision: z.number().int().min(0).max(18),
    source: z.literal(COINBASE_SOURCE),
    venue: z.literal(COINBASE_VENUE),
    sourceLabel: z.literal(COINBASE_VENUE),
    asOf: z.iso.datetime(),
    fetchedAt: z.iso.datetime(),
    timestampSource: z.enum(QUOTE_TIMESTAMP_SOURCES),
    providerTimestamp: z.iso.datetime().nullable(),
    delayTier: z.enum(QUOTE_DELAY_TIERS),
    freshness: z.enum(QUOTE_FRESHNESS_STATES),
    staleAfterMs: z.number().int().positive(),
    ageMs: z.number().int().nonnegative(),
    sequence: z.number().int().positive(),
  })
  .strict();

export type MarketQuote = z.infer<typeof marketQuoteSchema>;

export const quoteSnapshotSchema = z
  .object({
    symbol: quoteSymbolSchema,
    status: z.enum(QUOTE_SNAPSHOT_STATUSES),
    quote: marketQuoteSchema.nullable(),
    error: quoteErrorSchema.nullable(),
    staleAfterMs: z.number().int().positive(),
    pollIntervalMs: z.number().int().positive(),
    serverTime: z.iso.datetime(),
  })
  .strict()
  .superRefine((snapshot, context) => {
    const issue = (message: string): void => {
      context.addIssue({ code: "custom", message, path: ["status"] });
    };
    if (snapshot.status === "live") {
      if (snapshot.quote === null) {
        issue("Live snapshot requires a quote");
      } else if (snapshot.quote.freshness !== "live") {
        issue("Live snapshot requires a live quote");
      }
      if (snapshot.error !== null) {
        issue("Live snapshot must not carry an error");
      }
    } else if (snapshot.status === "stale") {
      if (snapshot.quote === null) {
        issue("Stale snapshot requires the last valid quote");
      } else if (snapshot.quote.freshness !== "stale") {
        issue("Stale snapshot requires a stale quote");
      }
    } else if (snapshot.status === "error") {
      if (snapshot.quote !== null) {
        issue("Error snapshot must not carry a quote");
      }
      if (snapshot.error === null) {
        issue("Error snapshot requires an error");
      }
    } else if (snapshot.status === "empty") {
      if (snapshot.quote !== null || snapshot.error !== null) {
        issue("Empty snapshot must not carry a quote or error");
      }
    }
    if (snapshot.quote !== null) {
      if (snapshot.quote.symbol !== snapshot.symbol) {
        issue("Quote symbol must match snapshot symbol");
      }
      if (snapshot.quote.staleAfterMs !== snapshot.staleAfterMs) {
        issue("Quote stale threshold must match snapshot threshold");
      }
    }
  });

export type MarketQuoteSnapshot = z.infer<typeof quoteSnapshotSchema>;

export const marketClientMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("subscribe"),
      channel: z.literal("quote"),
      symbol: quoteSymbolSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("unsubscribe"),
      channel: z.literal("quote"),
      symbol: quoteSymbolSchema,
    })
    .strict(),
  z.object({ type: z.literal("ping") }).strict(),
]);

export type MarketClientMessage = z.infer<typeof marketClientMessageSchema>;

export const marketWsErrorSchema = z
  .object({
    code: z.enum(MARKET_WS_ERROR_CODES),
    message: z.string().min(1).max(240),
  })
  .strict();

export const marketServerMessageSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("quote"),
      snapshot: quoteSnapshotSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("subscribed"),
      channel: z.literal("quote"),
      symbol: quoteSymbolSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("unsubscribed"),
      channel: z.literal("quote"),
      symbol: quoteSymbolSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("error"),
      error: marketWsErrorSchema,
    })
    .strict(),
  z.object({ type: z.literal("pong") }).strict(),
]);

export type MarketServerMessage = z.infer<typeof marketServerMessageSchema>;
