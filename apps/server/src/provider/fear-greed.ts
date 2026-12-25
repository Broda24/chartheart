import {
  httpFailureForResponse,
  invalidResponseResult,
  isRecord,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const FEAR_GREED_CONNECTION_TEST_URL =
  "https://api.alternative.me/fng/?limit=1&format=json";

export interface FearGreedProbeData {
  readonly source: "fear_greed";
  readonly value: number;
  readonly classification: string;
  readonly timestamp: string;
}

function parseIndexValue(value: unknown): number | null {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value)
        ? Number(value)
        : Number.NaN;
  if (!Number.isInteger(numeric) || numeric < 0 || numeric > 100) {
    return null;
  }
  return numeric;
}

function parseTimestamp(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    !/^\d{9,13}$/.test(value)
  ) {
    return null;
  }
  const numeric = Number(value);
  const ms = value.length >= 12 ? numeric : numeric * 1_000;
  const date = new Date(ms);
  if (!Number.isFinite(ms) || Number.isNaN(date.getTime())) {
    return null;
  }
  const year = date.getUTCFullYear();
  if (year < 2000 || year > 2100) {
    return null;
  }
  return date.toISOString();
}

export const fearGreedAdapter: ProviderAdapter<FearGreedProbeData> = {
  provider: "fear_greed",
  buildConnectionTestRequest() {
    return {
      request: {
        url: FEAR_GREED_CONNECTION_TEST_URL,
        method: "GET",
        headers: { accept: "application/json" },
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<FearGreedProbeData> {
    const httpFailure = httpFailureForResponse(response);
    if (httpFailure !== null) {
      return { ok: false, result: httpFailure };
    }
    if (
      !isRecord(response.body) ||
      !Array.isArray(response.body.data) ||
      response.body.data.length === 0
    ) {
      return { ok: false, result: invalidResponseResult() };
    }
    const entry: unknown = (response.body.data as readonly unknown[])[0];
    if (
      !isRecord(entry) ||
      typeof entry.value_classification !== "string" ||
      entry.value_classification.length === 0
    ) {
      return { ok: false, result: invalidResponseResult() };
    }
    const value = parseIndexValue(entry.value);
    const timestamp = parseTimestamp(entry.timestamp);
    if (value === null || timestamp === null) {
      return { ok: false, result: invalidResponseResult() };
    }
    return {
      ok: true,
      data: {
        source: "fear_greed",
        value,
        classification: entry.value_classification,
        timestamp,
      },
    };
  },
};
