import type {
  ChartBar,
  ChartHistoryResponse,
  ChartHistoryTimeframe,
} from "@chartheart/shared";
import { ApiError, requestJson } from "../api";

export const CHART_HISTORY_TIMEFRAME: ChartHistoryTimeframe = "1h";

const DECIMAL_PATTERN = /^-?(?:0|[1-9]\d{0,39})(?:\.\d{1,40})?$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const CHART_ERROR_CODES = [
  "provider_http_error",
  "rate_limited",
  "timeout",
  "network_error",
  "invalid_payload",
  "duplicate_timestamp",
  "non_monotonic_timestamp",
  "invalid_credentials",
  "missing_credentials",
  "vault_locked",
] as const;
type ChartErrorCode = (typeof CHART_ERROR_CODES)[number];

function isChartErrorCode(value: unknown): value is ChartErrorCode {
  return (
    typeof value === "string" &&
    (CHART_ERROR_CODES as readonly string[]).includes(value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ISO_TIMESTAMP_PATTERN.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function isPositiveDecimal(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    DECIMAL_PATTERN.test(value) &&
    !value.startsWith("-") &&
    /[1-9]/.test(value)
  );
}

function isNonNegativeDecimal(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    DECIMAL_PATTERN.test(value) &&
    !value.startsWith("-")
  );
}

function parseBar(value: unknown): ChartBar | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    typeof value.timestampMs !== "number" ||
    !Number.isInteger(value.timestampMs) ||
    value.timestampMs < 0 ||
    !isPositiveDecimal(value.open) ||
    !isPositiveDecimal(value.high) ||
    !isPositiveDecimal(value.low) ||
    !isPositiveDecimal(value.close) ||
    !isNonNegativeDecimal(value.volume)
  ) {
    return null;
  }
  return {
    timestampMs: value.timestampMs,
    open: value.open,
    high: value.high,
    low: value.low,
    close: value.close,
    volume: value.volume,
  };
}

export function parseChartHistoryResponse(
  value: unknown,
): ChartHistoryResponse | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    (value.status !== "ready" && value.status !== "empty") ||
    !isTimestamp(value.generatedAt) ||
    typeof value.symbol !== "string" ||
    value.symbol.length === 0 ||
    typeof value.name !== "string" ||
    value.name.length === 0 ||
    (value.assetClass !== "crypto" &&
      value.assetClass !== "us_equity" &&
      value.assetClass !== "us_etf") ||
    typeof value.precision !== "number" ||
    !Number.isInteger(value.precision) ||
    value.precision < 0 ||
    value.precision > 18 ||
    typeof value.currency !== "string" ||
    value.currency.length === 0 ||
    !isPositiveDecimal(value.tickSize) ||
    value.timeframe !== CHART_HISTORY_TIMEFRAME ||
    typeof value.source !== "string" ||
    value.source.length === 0 ||
    typeof value.sourceLabel !== "string" ||
    value.sourceLabel.length === 0 ||
    typeof value.venue !== "string" ||
    value.venue.length === 0 ||
    (value.delayTier !== "real-time" &&
      value.delayTier !== "delayed" &&
      value.delayTier !== "eod") ||
    (value.freshness !== "live" &&
      value.freshness !== "stale" &&
      value.freshness !== "delayed" &&
      value.freshness !== "cached" &&
      value.freshness !== "missing") ||
    (value.asOf !== null && !isTimestamp(value.asOf)) ||
    (value.fetchedAt !== null && !isTimestamp(value.fetchedAt)) ||
    typeof value.staleAfterMs !== "number" ||
    !Number.isInteger(value.staleAfterMs) ||
    value.staleAfterMs <= 0 ||
    (value.snapshotId !== null && typeof value.snapshotId !== "string") ||
    (value.snapshotHash !== null && typeof value.snapshotHash !== "string") ||
    (value.dataOrigin !== "provider" &&
      value.dataOrigin !== "fixture" &&
      value.dataOrigin !== "demo") ||
    (value.demoLabel !== null && typeof value.demoLabel !== "string") ||
    !Array.isArray(value.bars)
  ) {
    return null;
  }
  const bars: ChartBar[] = [];
  for (const entry of value.bars) {
    const bar = parseBar(entry);
    if (bar === null) {
      return null;
    }
    bars.push(bar);
  }
  if (value.error !== null) {
    if (
      !isRecord(value.error) ||
      !isChartErrorCode(value.error.code) ||
      typeof value.error.reason !== "string" ||
      typeof value.error.message !== "string" ||
      value.error.message.length === 0 ||
      !isTimestamp(value.error.occurredAt) ||
      typeof value.error.retryable !== "boolean"
    ) {
      return null;
    }
  }
  if (value.status === "ready") {
    if (
      bars.length === 0 ||
      value.asOf === null ||
      value.fetchedAt === null ||
      value.snapshotId === null ||
      value.snapshotHash === null ||
      value.freshness === "missing"
    ) {
      return null;
    }
  } else if (
    bars.length > 0 ||
    value.asOf !== null ||
    value.snapshotId !== null ||
    value.snapshotHash !== null ||
    value.freshness !== "missing"
  ) {
    return null;
  }
  return {
    status: value.status,
    generatedAt: value.generatedAt,
    symbol: value.symbol,
    name: value.name,
    assetClass: value.assetClass,
    precision: value.precision,
    currency: value.currency,
    tickSize: value.tickSize,
    timeframe: value.timeframe,
    source: value.source,
    sourceLabel: value.sourceLabel,
    venue: value.venue,
    delayTier: value.delayTier,
    freshness: value.freshness,
    asOf: value.asOf,
    fetchedAt: value.fetchedAt,
    staleAfterMs: value.staleAfterMs,
    snapshotId: value.snapshotId,
    snapshotHash: value.snapshotHash,
    dataOrigin: value.dataOrigin,
    demoLabel: value.demoLabel,
    bars,
    error:
      value.error === null
        ? null
        : {
            code: value.error.code as ChartErrorCode,
            reason: value.error.reason as string,
            message: value.error.message as string,
            occurredAt: value.error.occurredAt as string,
            retryable: value.error.retryable as boolean,
          },
  };
}

export async function fetchChartHistory(
  symbol: string,
  timeframe: ChartHistoryTimeframe = CHART_HISTORY_TIMEFRAME,
): Promise<ChartHistoryResponse> {
  const params = new URLSearchParams({ symbol, timeframe });
  const body = await requestJson(`/api/market/chart/bars?${params.toString()}`, {
    method: "GET",
  });
  const parsed = parseChartHistoryResponse(body);
  if (parsed === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected chart history response.",
    );
  }
  return parsed;
}
