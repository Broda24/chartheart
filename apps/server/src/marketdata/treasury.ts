import {
  createSnapshotIdentity,
  isSignedDecimalString,
  normalizeDecimalString,
  trimTrailingSlashes,
} from "@chartheart/shared";
import { parseCsvRows } from "./csv.js";
import {
  errorFromHttpStatus,
  errorFromTransportThrow,
  MarketProviderError,
} from "./errors.js";
import type {
  ProviderHttpRequest,
  ProviderTransport,
} from "../provider/transport.js";

export interface TreasuryYieldValue {
  readonly raw: string;
  readonly recordDate: string;
  readonly asOfMs: number;
  readonly snapshotId: string;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL_PATTERN = /^-?\d+(?:\.\d+)?$/;
const MAX_CSV_CHARS = 256 * 1024;

function parseRecordDateMs(value: string): number | null {
  if (!DATE_PATTERN.test(value)) {
    return null;
  }
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) {
    return null;
  }
  return new Date(ms).toISOString().slice(0, 10) === value ? ms : null;
}

function isTenYearHeader(cell: string): boolean {
  const normalized = cell.trim().toLowerCase();
  return /^10\s*(?:yr|year|y)$/.test(normalized) || normalized === "10-year";
}

export function buildTreasuryYieldUrl(baseUrl: string, year: number): string {
  const trimmed = trimTrailingSlashes(baseUrl);
  const yearToken = String(year);
  return `${trimmed}/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${yearToken}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${yearToken}&page&_format=csv`;
}

/**
 * Strictly validates the official Daily Treasury Par Yield Curve CSV and
 * selects the latest validated 10-year yield record. Any malformed row is
 * rejected instead of being skipped or repaired.
 */
export function parseTreasuryYieldCsv(payload: unknown): TreasuryYieldValue {
  if (
    typeof payload !== "string" ||
    payload.trim().length === 0 ||
    payload.length > MAX_CSV_CHARS
  ) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "US Treasury returned an empty or oversized yield curve CSV; the payload was rejected.",
      retryable: false,
    });
  }
  const rows = parseCsvRows(payload);
  const header = rows[0];
  if (header === undefined) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "empty_series",
      message: "US Treasury returned no yield curve rows; the payload was rejected.",
      retryable: false,
    });
  }
  const dateIndex = header.findIndex(
    (cell) => cell.trim().toLowerCase() === "date",
  );
  const yieldIndex = header.findIndex(isTenYearHeader);
  if (dateIndex === -1 || yieldIndex === -1) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "US Treasury yield curve CSV is missing the Date or 10 Yr column; the payload was rejected.",
      retryable: false,
    });
  }
  const dataRows = rows.slice(1);
  if (dataRows.length === 0) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "empty_series",
      message: "US Treasury yield curve CSV contained no data rows; the payload was rejected.",
      retryable: false,
    });
  }
  let latest: { readonly date: string; readonly raw: string; readonly asOfMs: number } | null =
    null;
  const seenDates = new Set<string>();
  const requiredLength = Math.max(dateIndex, yieldIndex) + 1;
  for (const row of dataRows) {
    if (row.length < requiredLength) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "schema_invalid",
        message: "US Treasury yield curve CSV row is malformed; the payload was rejected.",
        retryable: false,
      });
    }
    const date = row[dateIndex]?.trim() ?? "";
    const asOfMs = parseRecordDateMs(date);
    if (asOfMs === null) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "invalid_timestamp",
        message: "US Treasury yield curve CSV contains an invalid record date; the payload was rejected.",
        retryable: false,
      });
    }
    if (seenDates.has(date)) {
      throw new MarketProviderError({
        code: "duplicate_timestamp",
        reason: "duplicate_timestamp",
        message: "US Treasury yield curve CSV contains duplicate record dates; the payload was rejected.",
        retryable: false,
      });
    }
    seenDates.add(date);
    const rawCell = row[yieldIndex]?.trim() ?? "";
    if (!DECIMAL_PATTERN.test(rawCell) || !isSignedDecimalString(rawCell)) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "schema_invalid",
        message: "US Treasury yield curve CSV contains a non-numeric 10 Yr value; the payload was rejected.",
        retryable: false,
      });
    }
    const normalized = normalizeDecimalString(rawCell);
    if (normalized === null) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "schema_invalid",
        message: "US Treasury yield curve CSV contains an invalid 10 Yr value; the payload was rejected.",
        retryable: false,
      });
    }
    if (latest === null || asOfMs > latest.asOfMs) {
      latest = { date, raw: normalized, asOfMs };
    }
  }
  if (latest === null) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "empty_series",
      message: "US Treasury yield curve CSV contained no 10 Yr observations; the payload was rejected.",
      retryable: false,
    });
  }
  const identity = createSnapshotIdentity({
    kind: "treasury_10y" as const,
    recordDate: latest.date,
    raw: latest.raw,
  });
  return {
    raw: latest.raw,
    recordDate: latest.date,
    asOfMs: latest.asOfMs,
    snapshotId: identity.snapshotId,
  };
}

export interface FetchTreasuryYieldOptions {
  readonly transport: ProviderTransport;
  readonly baseUrl: string;
  readonly fetchedAtMs: number;
}

export async function fetchTreasuryYield10Y(
  options: FetchTreasuryYieldOptions,
): Promise<TreasuryYieldValue> {
  const { transport, baseUrl, fetchedAtMs } = options;
  const year = new Date(fetchedAtMs).getUTCFullYear();
  const request: ProviderHttpRequest = {
    url: buildTreasuryYieldUrl(baseUrl, year),
    method: "GET",
    headers: {
      accept: "text/csv, text/plain;q=0.9, */*;q=0.1",
    },
    responseFormat: "text",
  };
  let response;
  try {
    response = await transport.request(request);
  } catch (error) {
    throw errorFromTransportThrow(error);
  }
  const httpError = errorFromHttpStatus(
    response.status,
    "US Treasury",
    "10-year yield curve",
  );
  if (httpError !== null) {
    throw httpError;
  }
  return parseTreasuryYieldCsv(response.body);
}
