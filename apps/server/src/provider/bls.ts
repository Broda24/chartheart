import {
  isSignedDecimalString,
  normalizeDecimalString,
  trimTrailingSlashes,
} from "@chartheart/shared";
import {
  failureResult,
  httpFailureForResponse,
  invalidResponseResult,
  isRecord,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const BLS_BASE_URL = "https://api.bls.gov";
export const BLS_PUBLIC_API_V1_URL =
  "https://api.bls.gov/publicAPI/v1/timeseries/data/";
export const BLS_PUBLIC_API_V2_URL =
  "https://api.bls.gov/publicAPI/v2/timeseries/data/";
export const BLS_CONNECTION_TEST_SERIES = "LNS14000000";
export const BLS_CPI_SERIES_ID = "CUUR0000SA0";
export const BLS_UNEMPLOYMENT_SERIES_ID = "LNS14000000";

export interface BlsPublicApiRequest {
  readonly seriesid: readonly string[];
  readonly startyear: string;
  readonly endyear: string;
  readonly registrationkey?: string;
}

export function buildBlsPublicApiRequest(input: {
  readonly seriesIds: readonly string[];
  readonly startYear: number;
  readonly endYear: number;
  readonly apiKey?: string;
  readonly baseUrl?: string;
}): {
  readonly url: string;
  readonly body: string;
} {
  const hasKey = input.apiKey !== undefined && input.apiKey.length > 0;
  const base = trimTrailingSlashes(input.baseUrl ?? BLS_BASE_URL);
  const payload: BlsPublicApiRequest = {
    seriesid: input.seriesIds,
    startyear: String(input.startYear),
    endyear: String(input.endYear),
    ...(hasKey ? { registrationkey: input.apiKey } : {}),
  };
  return {
    url: `${base}/publicAPI/${hasKey ? "v2" : "v1"}/timeseries/data/`,
    body: JSON.stringify(payload),
  };
}

export interface BlsSeriesObservation {
  readonly seriesId: string;
  readonly value: string;
  readonly asOf: string;
  readonly periodName: string | null;
}

export type BlsSeriesParseResult =
  | {
      readonly ok: true;
      readonly observations: readonly BlsSeriesObservation[];
      readonly missingSeriesIds: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason:
        | "invalid_credentials"
        | "provider_unavailable"
        | "invalid_response";
    };

function periodEndIso(year: string, period: string): string | null {
  if (!/^\d{4}$/.test(year) || !/^M(0[1-9]|1[0-2])$/.test(period)) {
    return null;
  }
  const month = Number(period.slice(1));
  const end = new Date(Date.UTC(Number(year), month, 0));
  if (!Number.isFinite(end.getTime())) {
    return null;
  }
  return `${end.toISOString().slice(0, 10)}T00:00:00.000Z`;
}

export function parseBlsSeriesResponse(
  body: unknown,
  expectedSeriesIds: readonly string[] = [
    BLS_CPI_SERIES_ID,
    BLS_UNEMPLOYMENT_SERIES_ID,
  ],
): BlsSeriesParseResult {
  if (!isRecord(body) || typeof body.status !== "string") {
    return { ok: false, reason: "invalid_response" };
  }
  if (body.status !== "REQUEST_SUCCEEDED") {
    if (messageMentionsKey(body.message)) {
      return { ok: false, reason: "invalid_credentials" };
    }
    return { ok: false, reason: "provider_unavailable" };
  }
  const results = body.Results;
  if (!isRecord(results) || !Array.isArray(results.series)) {
    return { ok: false, reason: "invalid_response" };
  }
  const seriesById = new Map<string, Record<string, unknown>>();
  for (const entry of results.series) {
    if (
      !isRecord(entry) ||
      typeof entry.seriesID !== "string" ||
      !Array.isArray(entry.data)
    ) {
      return { ok: false, reason: "invalid_response" };
    }
    seriesById.set(entry.seriesID, entry);
  }
  const observations: BlsSeriesObservation[] = [];
  const missingSeriesIds: string[] = [];
  for (const seriesId of expectedSeriesIds) {
    const series = seriesById.get(seriesId);
    if (series === undefined) {
      missingSeriesIds.push(seriesId);
      continue;
    }
    const data = Array.isArray(series.data) ? series.data : [];
    interface Candidate {
      readonly year: number;
      readonly month: number;
      readonly observation: BlsSeriesObservation;
    }
    let latest: Candidate | null = null;
    for (const row of data) {
      if (
        !isRecord(row) ||
        typeof row.year !== "string" ||
        typeof row.period !== "string" ||
        typeof row.value !== "string"
      ) {
        return { ok: false, reason: "invalid_response" };
      }
      if (!/^M(0[1-9]|1[0-2])$/.test(row.period)) {
        if (row.period === "M13") {
          // BLS annual averages are not the latest monthly observation.
          continue;
        }
        return { ok: false, reason: "invalid_response" };
      }
      const value = normalizeDecimalString(row.value);
      const asOf = periodEndIso(row.year, row.period);
      if (value === null || !isSignedDecimalString(value) || value.startsWith("-")) {
        // BLS uses "-" (and similar markers) for unavailable periods; skip
        // until the latest numeric observation. Never interpolate a value.
        if (asOf === null) {
          return { ok: false, reason: "invalid_response" };
        }
        continue;
      }
      if (asOf === null) {
        return { ok: false, reason: "invalid_response" };
      }
      const periodName =
        typeof row.periodName === "string" && row.periodName.length > 0
          ? row.periodName
          : null;
      const candidate: Candidate = {
        year: Number(row.year),
        month: Number(row.period.slice(1)),
        observation: {
          seriesId,
          value,
          asOf,
          periodName,
        },
      };
      if (
        latest === null ||
        candidate.year > latest.year ||
        (candidate.year === latest.year && candidate.month > latest.month)
      ) {
        latest = candidate;
      }
    }
    if (latest === null) {
      missingSeriesIds.push(seriesId);
      continue;
    }
    observations.push(latest.observation);
  }
  return { ok: true, observations, missingSeriesIds };
}

export interface BlsProbeData {
  readonly source: "bls";
  readonly seriesIds: readonly string[];
  readonly observationCount: number;
}

function messageMentionsKey(value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some((entry) => messageMentionsKey(entry));
  }
  return (
    typeof value === "string" && /registration|api\s*key|user\s*key/i.test(value)
  );
}

export const blsAdapter: ProviderAdapter<BlsProbeData> = {
  provider: "bls",
  buildConnectionTestRequest(input) {
    const apiKey = input.secrets.api_key;
    const hasKey = apiKey !== undefined && apiKey.length > 0;
    const payload = {
      seriesid: [BLS_CONNECTION_TEST_SERIES],
      startyear: "2025",
      endyear: "2025",
      ...(hasKey ? { registrationkey: apiKey } : {}),
    };
    return {
      request: {
        url: hasKey ? BLS_PUBLIC_API_V2_URL : BLS_PUBLIC_API_V1_URL,
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<BlsProbeData> {
    const httpFailure = httpFailureForResponse(response);
    if (httpFailure !== null) {
      return { ok: false, result: httpFailure };
    }
    if (!isRecord(response.body) || typeof response.body.status !== "string") {
      return { ok: false, result: invalidResponseResult() };
    }
    if (response.body.status !== "REQUEST_SUCCEEDED") {
      if (messageMentionsKey(response.body.message)) {
        return { ok: false, result: failureResult("invalid_credentials") };
      }
      return { ok: false, result: failureResult("provider_unavailable") };
    }
    const results = response.body.Results;
    if (!isRecord(results) || !Array.isArray(results.series)) {
      return { ok: false, result: invalidResponseResult() };
    }
    const seriesIds: string[] = [];
    let observationCount = 0;
    for (const series of results.series) {
      if (
        !isRecord(series) ||
        typeof series.seriesID !== "string" ||
        series.seriesID.length === 0 ||
        !Array.isArray(series.data)
      ) {
        return { ok: false, result: invalidResponseResult() };
      }
      seriesIds.push(series.seriesID);
      observationCount += series.data.length;
    }
    if (seriesIds.length === 0) {
      return { ok: false, result: invalidResponseResult() };
    }
    return {
      ok: true,
      data: {
        source: "bls",
        seriesIds,
        observationCount,
      },
    };
  },
};
