export const MARKET_DATA_ERROR_CODES = [
  "invalid_payload",
  "symbol_mismatch",
  "timeframe_mismatch",
  "duplicate_timestamp",
  "non_monotonic_timestamp",
  "invalid_ohlc",
  "negative_volume",
  "invalid_quote",
  "fixture_data_forbidden",
  "invalid_aggregation",
] as const;

export type MarketDataErrorCode = (typeof MARKET_DATA_ERROR_CODES)[number];

export const MARKET_DATA_ERROR_REASONS = [
  "schema_invalid",
  "empty_series",
  "invalid_metadata",
  "symbol_mismatch",
  "base_mismatch",
  "currency_mismatch",
  "unsupported_timeframe",
  "timeframe_mismatch",
  "invalid_precision",
  "invalid_tick_size",
  "invalid_timestamp",
  "unaligned_timestamp",
  "duplicate_timestamp",
  "conflicting_duplicate",
  "non_monotonic_timestamp",
  "non_positive_price",
  "price_precision_exceeded",
  "high_below_open_close",
  "low_above_open_close",
  "negative_volume",
  "unlabelled_fixture",
  "fixture_in_production",
  "demo_in_production",
  "incompatible_metadata",
  "aggregation_not_multiple",
  "aggregation_timeframe_mismatch",
] as const;

export type MarketDataErrorReason = (typeof MARKET_DATA_ERROR_REASONS)[number];

export interface ProviderDataErrorOptions {
  readonly code: MarketDataErrorCode;
  readonly reason: MarketDataErrorReason;
  readonly message: string;
  readonly retryable?: boolean;
}

/** Explicit rejection at a provider boundary; messages never include payload values. */
export class ProviderDataError extends Error {
  readonly code: MarketDataErrorCode;
  readonly reason: MarketDataErrorReason;
  readonly retryable: boolean;

  constructor(options: ProviderDataErrorOptions) {
    super(options.message);
    this.name = "ProviderDataError";
    this.code = options.code;
    this.reason = options.reason;
    this.retryable = options.retryable ?? false;
  }
}

export function isProviderDataError(value: unknown): value is ProviderDataError {
  return value instanceof ProviderDataError;
}
