import {
  BTC_USD_PRECISION,
  BTC_USD_SYMBOL,
  COINBASE_SOURCE,
  COINBASE_SPOT_PATH,
  COINBASE_VENUE,
  DEFAULT_COINBASE_BASE_URL,
  DEFAULT_COINBASE_TIMEOUT_MS,
  coinbaseSpotPriceResponseSchema,
  isZeroDecimalString,
  isValidPositiveDecimalString,
  trimTrailingSlashes,
  type QuoteErrorCode,
  type QuoteErrorReason,
} from "@chartheart/shared";

const MAX_RESPONSE_CHARS = 64 * 1024;

export interface CoinbaseQuoteData {
  readonly symbol: "BTC-USD";
  readonly base: "BTC";
  readonly currency: "USD";
  readonly price: string;
  readonly precision: number;
  readonly source: "coinbase";
  readonly venue: "Coinbase";
  readonly sourceLabel: "Coinbase";
  readonly delayTier: "real-time";
}

export interface CoinbaseQuoteErrorOptions {
  readonly code: QuoteErrorCode;
  readonly reason: QuoteErrorReason;
  readonly message: string;
  readonly retryable: boolean;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;
}

export class CoinbaseQuoteError extends Error {
  readonly code: QuoteErrorCode;
  readonly reason: QuoteErrorReason;
  readonly retryable: boolean;
  readonly httpStatus: number | null;
  readonly retryAfterMs: number | null;

  constructor(options: CoinbaseQuoteErrorOptions) {
    super(options.message);
    this.name = "CoinbaseQuoteError";
    this.code = options.code;
    this.reason = options.reason;
    this.retryable = options.retryable;
    this.httpStatus = options.httpStatus ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }
}

export interface CoinbaseQuoteFetchOptions {
  readonly signal?: AbortSignal;
}

export interface CoinbaseQuoteAdapter {
  fetchQuote(symbol: string, options?: CoinbaseQuoteFetchOptions): Promise<CoinbaseQuoteData>;
}

export interface CoinbaseQuoteAdapterOptions {
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

function parseRetryAfterMs(header: string | null): number | null {
  if (header === null) {
    return null;
  }
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds)) {
      return Math.min(seconds * 1_000, 3_600_000);
    }
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(dateMs - Date.now(), 3_600_000));
  }
  return null;
}

function invalidPayload(
  reason: QuoteErrorReason,
  message: string,
): CoinbaseQuoteError {
  return new CoinbaseQuoteError({
    code: "invalid_payload",
    reason,
    message,
    retryable: false,
  });
}

function buildTimeoutSignal(timeoutMs: number, external?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return external === undefined
    ? timeoutSignal
    : AbortSignal.any([external, timeoutSignal]);
}

function joinEndpoint(baseUrl: string): string {
  return `${trimTrailingSlashes(baseUrl)}${COINBASE_SPOT_PATH}`;
}

export function createCoinbaseQuoteAdapter(
  options: CoinbaseQuoteAdapterOptions = {},
): CoinbaseQuoteAdapter {
  const baseUrl = options.baseUrl ?? DEFAULT_COINBASE_BASE_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_COINBASE_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  return {
    async fetchQuote(symbol, fetchOptions = {}): Promise<CoinbaseQuoteData> {
      if (symbol !== BTC_USD_SYMBOL) {
        throw new CoinbaseQuoteError({
          code: "invalid_payload",
          reason: "unsupported_symbol",
          message: "Unsupported quote symbol; only BTC-USD is available.",
          retryable: false,
        });
      }

      const signal = buildTimeoutSignal(timeoutMs, fetchOptions.signal);
      let response: Response;
      try {
        response = await fetchImpl(joinEndpoint(baseUrl), {
          method: "GET",
          headers: { accept: "application/json" },
          redirect: "error",
          signal,
        });
      } catch (error) {
        const errorName = error instanceof Error ? error.name : "";
        if (errorName === "TimeoutError" || errorName === "AbortError") {
          throw new CoinbaseQuoteError({
            code: "timeout",
            reason: "timeout",
            message: "Coinbase did not respond before the request timeout.",
            retryable: true,
          });
        }
        throw new CoinbaseQuoteError({
          code: "network_error",
          reason: "network_error",
          message: "Coinbase could not be reached.",
          retryable: true,
        });
      }

      if (response.status === 429) {
        const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
        throw new CoinbaseQuoteError({
          code: "rate_limited",
          reason: "rate_limited",
          message: "Coinbase rate-limited the BTC-USD quote request (HTTP 429).",
          retryable: true,
          httpStatus: 429,
          ...(retryAfterMs === null ? {} : { retryAfterMs }),
        });
      }
      if (response.status < 200 || response.status >= 300) {
        const retryable =
          response.status >= 500 || response.status === 408 || response.status === 425;
        throw new CoinbaseQuoteError({
          code: "provider_http_error",
          reason: "http_status",
          message: `Coinbase returned HTTP ${response.status} for the BTC-USD quote.`,
          retryable,
          httpStatus: response.status,
        });
      }

      let text: string;
      try {
        text = await response.text();
      } catch {
        throw new CoinbaseQuoteError({
          code: "network_error",
          reason: "network_error",
          message: "Coinbase could not be reached while reading the quote response.",
          retryable: true,
        });
      }
      if (text.length > MAX_RESPONSE_CHARS) {
        throw invalidPayload(
          "response_too_large",
          "Coinbase returned an oversized quote payload; the payload was rejected.",
        );
      }
      if (text.length === 0) {
        throw invalidPayload(
          "malformed_json",
          "Coinbase returned an empty quote payload; the payload was rejected.",
        );
      }

      let body: unknown;
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        throw invalidPayload(
          "malformed_json",
          "Coinbase returned malformed JSON; the payload was rejected.",
        );
      }

      const parsed = coinbaseSpotPriceResponseSchema.safeParse(body);
      if (!parsed.success) {
        throw invalidPayload(
          "schema_invalid",
          "Coinbase returned an unexpected quote payload shape; the payload was rejected.",
        );
      }

      const { amount, base, currency } = parsed.data.data;
      if (base !== "BTC" || currency !== "USD") {
        throw invalidPayload(
          "symbol_mismatch",
          "Coinbase returned a quote for a different symbol; the payload was rejected.",
        );
      }
      if (!isValidPositiveDecimalString(amount)) {
        if (isZeroDecimalString(amount)) {
          throw invalidPayload(
            "non_positive_amount",
            "Coinbase returned a zero price; the payload was rejected.",
          );
        }
        throw invalidPayload(
          "invalid_amount",
          "Coinbase returned a non-numeric or negative price; the payload was rejected.",
        );
      }

      return {
        symbol: BTC_USD_SYMBOL,
        base: "BTC",
        currency: "USD",
        price: amount,
        precision: BTC_USD_PRECISION,
        source: COINBASE_SOURCE,
        venue: COINBASE_VENUE,
        sourceLabel: COINBASE_VENUE,
        delayTier: "real-time",
      };
    },
  };
}
