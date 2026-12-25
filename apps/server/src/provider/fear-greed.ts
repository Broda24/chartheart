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

function parseFearGreedValue(value: unknown): number | null {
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

function parseFearGreedTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{9,13}$/.test(value)) {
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

export function parseFearGreedPayload(
  body: unknown,
): FearGreedProbeData | null {
  if (
    !isRecord(body) ||
    !Array.isArray(body.data) ||
    body.data.length === 0
  ) {
    return null;
  }
  const entry: unknown = (body.data as readonly unknown[])[0];
  if (
    !isRecord(entry) ||
    typeof entry.value_classification !== "string" ||
    entry.value_classification.length === 0
  ) {
    return null;
  }
  const value = parseFearGreedValue(entry.value);
  const timestamp = parseFearGreedTimestamp(entry.timestamp);
  if (value === null || timestamp === null) {
    return null;
  }
  return {
    source: "fear_greed",
    value,
    classification: entry.value_classification,
    timestamp,
  };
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
    const data = parseFearGreedPayload(response.body);
    if (data === null) {
      return { ok: false, result: invalidResponseResult() };
    }
    return { ok: true, data };
  },
};
