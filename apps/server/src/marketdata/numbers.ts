import { isSignedDecimalString } from "@chartheart/shared";
import { MarketProviderError } from "./errors.js";

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Converts a JSON provider numeric field to a decimal string without
 * inventing precision. Non-finite, non-number, scientific-notation or
 * non-decimal values are rejected as an invalid provider payload.
 */
export function providerNumberToDecimal(
  value: unknown,
  providerLabel: string,
  field: string,
): string {
  if (typeof value !== "number") {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: `${providerLabel} returned a missing or non-numeric ${field}; the payload was rejected.`,
      retryable: false,
    });
  }
  if (!Number.isFinite(value)) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: `${providerLabel} returned a non-finite ${field}; the payload was rejected.`,
      retryable: false,
    });
  }
  const text = String(value);
  if (!isSignedDecimalString(text)) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: `${providerLabel} returned an invalid ${field}; the payload was rejected.`,
      retryable: false,
    });
  }
  return text;
}

export function parseProviderIsoTimestampMs(
  value: unknown,
  providerLabel: string,
  field: string,
): number {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "invalid_timestamp",
      message: `${providerLabel} returned an invalid ${field} timestamp; the payload was rejected.`,
      retryable: false,
    });
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || !Number.isInteger(ms) || ms < 0) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "invalid_timestamp",
      message: `${providerLabel} returned an invalid ${field} timestamp; the payload was rejected.`,
      retryable: false,
    });
  }
  return ms;
}
