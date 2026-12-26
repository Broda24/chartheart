export class QuantHttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "QuantHttpError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export type QuantProviderErrorCode =
  | "invalid_credentials"
  | "rate_limited"
  | "provider_unavailable"
  | "model_not_found"
  | "timeout"
  | "aborted"
  | "provider_error";

export interface SanitizedQuantProviderError {
  readonly code: QuantProviderErrorCode;
  readonly message: string;
  readonly statusCode: number | null;
  readonly errorName: string;
}

function numericStatus(value: unknown): number | null {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 400 &&
    value <= 599
  ) {
    return value;
  }
  return null;
}

function statusCodeOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }
  const record = error as Record<string, unknown>;
  const direct =
    numericStatus(record.statusCode) ?? numericStatus(record.status);
  if (direct !== null) {
    return direct;
  }
  if (typeof record.cause === "object" && record.cause !== null) {
    return statusCodeOf(record.cause);
  }
  return null;
}

function errorNameOf(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const name = (error as { name?: unknown }).name;
    if (typeof name === "string" && name.length > 0) {
      return name.slice(0, 64);
    }
  }
  return "Error";
}

/**
 * Maps provider/stream failures to fixed, secret-free messages. Raw provider
 * payloads, request bodies, headers and stack traces are never returned,
 * logged or persisted.
 */
export function sanitizeQuantProviderError(
  error: unknown,
  providerLabel: string,
): SanitizedQuantProviderError {
  const safeLabel = providerLabel.slice(0, 80) || "The AI provider";
  const statusCode = statusCodeOf(error);
  const errorName = errorNameOf(error);

  if (
    errorName === "AbortError" ||
    errorName === "ResponseAbortedError" ||
    /aborted/i.test(errorName)
  ) {
    return {
      code: "aborted",
      message: "The response was interrupted before completion.",
      statusCode,
      errorName,
    };
  }
  if (errorName === "TimeoutError" || errorName === "RequestTimeoutError") {
    return {
      code: "timeout",
      message: `${safeLabel} did not respond before the request timeout.`,
      statusCode,
      errorName,
    };
  }
  if (statusCode === 401 || statusCode === 403) {
    return {
      code: "invalid_credentials",
      message: `${safeLabel} rejected the API key. Check the key in Settings and try again.`,
      statusCode,
      errorName,
    };
  }
  if (statusCode === 429) {
    return {
      code: "rate_limited",
      message: `${safeLabel} is rate limiting requests. Try again later.`,
      statusCode,
      errorName,
    };
  }
  if (statusCode === 404) {
    return {
      code: "model_not_found",
      message: `${safeLabel} did not find the selected model. Refresh models with Test connection in Settings.`,
      statusCode,
      errorName,
    };
  }
  if (statusCode !== null) {
    return {
      code: "provider_unavailable",
      message: `${safeLabel} returned an error (HTTP ${String(statusCode)}). Check the provider status and try again.`,
      statusCode,
      errorName,
    };
  }
  return {
    code: "provider_unavailable",
    message: `${safeLabel} could not be reached or returned an unexpected error. Check the provider Base URL, network and credentials in Settings.`,
    statusCode: null,
    errorName,
  };
}
