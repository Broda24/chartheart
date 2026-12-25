import {
  failureResult,
  httpFailureForResponse,
  invalidResponseResult,
  isRecord,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const BLS_PUBLIC_API_V1_URL =
  "https://api.bls.gov/publicAPI/v1/timeseries/data/";
export const BLS_PUBLIC_API_V2_URL =
  "https://api.bls.gov/publicAPI/v2/timeseries/data/";
export const BLS_CONNECTION_TEST_SERIES = "LNS14000000";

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
