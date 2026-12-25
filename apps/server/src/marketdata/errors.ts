import {
  ProviderDataError,
  type MarketSurfaceError,
  type MarketSurfaceErrorCode,
} from "@chartheart/shared";
import { marketSurfaceError } from "./config.js";

export interface MarketProviderErrorOptions {
  readonly code: MarketSurfaceErrorCode;
  readonly reason: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;
}

/** Normalized provider failure for snapshot/watchlist/movers surfaces. */
export class MarketProviderError extends Error {
  readonly code: MarketSurfaceErrorCode;
  readonly reason: string;
  readonly retryable: boolean;
  readonly httpStatus: number | null;
  readonly retryAfterMs: number | null;

  constructor(options: MarketProviderErrorOptions) {
    super(options.message.slice(0, 240));
    this.name = "MarketProviderError";
    this.code = options.code;
    this.reason = options.reason;
    this.retryable = options.retryable;
    this.httpStatus = options.httpStatus ?? null;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }
}

export function errorFromTransportThrow(error: unknown): MarketProviderError {
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError" || name === "AbortError") {
    return new MarketProviderError({
      code: "timeout",
      reason: "timeout",
      message: "The market data provider did not respond before the request timeout.",
      retryable: true,
    });
  }
  return new MarketProviderError({
    code: "network_error",
    reason: "network_error",
    message: "The market data provider could not be reached.",
    retryable: true,
  });
}

export function errorFromHttpStatus(
  status: number,
  providerLabel: string,
  resource: string,
  options: { readonly unauthorizedIsInvalidCredentials?: boolean } = {},
): MarketProviderError | null {
  if (status >= 200 && status < 300) {
    return null;
  }
  if (options.unauthorizedIsInvalidCredentials === true && (status === 401 || status === 403)) {
    return new MarketProviderError({
      code: "invalid_credentials",
      reason: "unauthorized",
      message: `${providerLabel} rejected the configured credentials for ${resource}.`,
      retryable: false,
      httpStatus: status,
    });
  }
  if (status === 429) {
    return new MarketProviderError({
      code: "rate_limited",
      reason: "rate_limited",
      message: `${providerLabel} rate-limited the ${resource} request (HTTP 429).`,
      retryable: true,
      httpStatus: status,
    });
  }
  const retryable = status >= 500 || status === 408 || status === 425;
  return new MarketProviderError({
    code: "provider_http_error",
    reason: "http_status",
    message: `${providerLabel} returned HTTP ${status} for ${resource}.`,
    retryable,
    httpStatus: status,
  });
}

export function invalidProviderPayloadError(
  providerLabel: string,
  detail?: unknown,
): MarketProviderError {
  if (detail instanceof ProviderDataError) {
    return new MarketProviderError({
      code: "invalid_payload",
      reason: detail.reason,
      message: detail.message,
      retryable: false,
    });
  }
  return new MarketProviderError({
    code: "invalid_payload",
    reason: "schema_invalid",
    message: `${providerLabel} returned an invalid payload; the payload was rejected.`,
    retryable: false,
  });
}

export function toMarketSurfaceError(
  error: unknown,
  occurredAt: string,
): MarketSurfaceError {
  if (error instanceof MarketProviderError) {
    return marketSurfaceError(
      error.code,
      error.reason,
      error.message,
      occurredAt,
      error.retryable,
    );
  }
  if (error instanceof ProviderDataError) {
    return marketSurfaceError(
      "invalid_payload",
      error.reason,
      error.message,
      occurredAt,
      error.retryable,
    );
  }
  return marketSurfaceError(
    "provider_http_error",
    "unknown_error",
    "The market data provider failed unexpectedly.",
    occurredAt,
    false,
  );
}

export function describeMarketError(error: unknown): {
  readonly code: string;
  readonly reason: string;
  readonly retryable: boolean;
} {
  if (error instanceof MarketProviderError) {
    return {
      code: error.code,
      reason: error.reason,
      retryable: error.retryable,
    };
  }
  if (error instanceof ProviderDataError) {
    return {
      code: error.code,
      reason: error.reason,
      retryable: error.retryable,
    };
  }
  return { code: "unknown_error", reason: "unknown_error", retryable: false };
}
