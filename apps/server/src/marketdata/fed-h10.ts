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

export interface FedH10BroadDollarValue {
  readonly raw: string;
  readonly recordDate: string;
  readonly asOfMs: number;
  readonly seriesLabel: string;
  readonly snapshotId: string;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL_PATTERN = /^-?\d+(?:\.\d+)?$/;
const MAX_CSV_CHARS = 256 * 1024;
const BROAD_DOLLAR_PATTERN =
  /(?:nominal\s+)?broad\s+(?:u\.?s\.?\s+)?dollar(?:\s+index)?|dollar\s+index/i;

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

export function buildFedH10Url(baseUrl: string): string {
  const trimmed = trimTrailingSlashes(baseUrl);
  return `${trimmed}/datadownload/Output.aspx?rel=H10&filetype=csv&label=include&layout=seriescolumn&lastobs=5`;
}

/**
 * Parses a Fed H.10 data-download CSV and extracts the latest validated
 * nominal broad U.S. dollar index observation. Missing series, malformed rows
 * and non-numeric values are rejected explicitly (never interpolated).
 */
export function parseFedH10BroadDollarCsv(
  payload: unknown,
): FedH10BroadDollarValue {
  if (
    typeof payload !== "string" ||
    payload.trim().length === 0 ||
    payload.length > MAX_CSV_CHARS
  ) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Federal Reserve H.10 returned an empty or oversized CSV; the payload was rejected.",
      retryable: false,
    });
  }
  const rows = parseCsvRows(payload);
  let seriesIndex = -1;
  let seriesLabel = "";
  for (const row of rows) {
    const found = row.findIndex((cell) => BROAD_DOLLAR_PATTERN.test(cell));
    if (found !== -1) {
      seriesIndex = found;
      seriesLabel = row[found]?.trim() ?? "";
      break;
    }
  }
  if (seriesIndex === -1 || seriesLabel.length === 0) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "schema_invalid",
      message: "Federal Reserve H.10 response did not include a broad dollar index series; the payload was rejected.",
      retryable: false,
    });
  }

  let latest: { readonly date: string; readonly raw: string; readonly asOfMs: number } | null =
    null;
  const seenDates = new Set<string>();
  for (const row of rows) {
    const dateCell = row[0]?.trim() ?? "";
    if (!DATE_PATTERN.test(dateCell)) {
      continue;
    }
    const asOfMs = parseRecordDateMs(dateCell);
    if (asOfMs === null) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "invalid_timestamp",
        message: "Federal Reserve H.10 CSV contains an invalid observation date; the payload was rejected.",
        retryable: false,
      });
    }
    if (seenDates.has(dateCell)) {
      throw new MarketProviderError({
        code: "duplicate_timestamp",
        reason: "duplicate_timestamp",
        message: "Federal Reserve H.10 CSV contains duplicate observation dates; the payload was rejected.",
        retryable: false,
      });
    }
    seenDates.add(dateCell);
    const rawCell = row[seriesIndex]?.trim() ?? "";
    if (!DECIMAL_PATTERN.test(rawCell) || !isSignedDecimalString(rawCell)) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "schema_invalid",
        message: "Federal Reserve H.10 CSV contains a non-numeric broad dollar index value; the payload was rejected.",
        retryable: false,
      });
    }
    const normalized = normalizeDecimalString(rawCell);
    if (normalized === null) {
      throw new MarketProviderError({
        code: "invalid_payload",
        reason: "schema_invalid",
        message: "Federal Reserve H.10 CSV contains an invalid broad dollar index value; the payload was rejected.",
        retryable: false,
      });
    }
    if (latest === null || asOfMs > latest.asOfMs) {
      latest = { date: dateCell, raw: normalized, asOfMs };
    }
  }
  if (latest === null) {
    throw new MarketProviderError({
      code: "invalid_payload",
      reason: "empty_series",
      message: "Federal Reserve H.10 CSV contained no broad dollar index observations; the payload was rejected.",
      retryable: false,
    });
  }
  const identity = createSnapshotIdentity({
    kind: "fed_h10_broad_dollar" as const,
    recordDate: latest.date,
    raw: latest.raw,
    seriesLabel,
  });
  return {
    raw: latest.raw,
    recordDate: latest.date,
    asOfMs: latest.asOfMs,
    seriesLabel,
    snapshotId: identity.snapshotId,
  };
}

export interface FetchFedH10Options {
  readonly transport: ProviderTransport;
  readonly baseUrl: string;
}

export async function fetchFedH10BroadDollar(
  options: FetchFedH10Options,
): Promise<FedH10BroadDollarValue> {
  const { transport, baseUrl } = options;
  const request: ProviderHttpRequest = {
    url: buildFedH10Url(baseUrl),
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
    "Federal Reserve H.10",
    "broad dollar index",
  );
  if (httpError !== null) {
    throw httpError;
  }
  return parseFedH10BroadDollarCsv(response.body);
}
