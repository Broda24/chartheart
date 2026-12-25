import {
  failureResult,
  httpFailureForResponse,
  invalidResponseResult,
  isRecord,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const BEA_API_DATA_URL = "https://apps.bea.gov/api/data/";

export interface BeaProbeData {
  readonly source: "bea";
  readonly parameters: readonly string[];
}

function buildBeaUrl(apiKey: string | undefined): string {
  const params = new URLSearchParams({
    method: "GetParameterValues",
    datasetname: "NIPA",
    ParameterName: "Frequency",
    ResultFormat: "JSON",
  });
  if (apiKey !== undefined && apiKey.length > 0) {
    params.set("UserID", apiKey);
  }
  return `${BEA_API_DATA_URL}?${params.toString()}`;
}

function beaErrorMentionsKey(error: unknown): boolean {
  if (typeof error === "string") {
    return /key|userid|user id|registration/i.test(error);
  }
  if (Array.isArray(error)) {
    return error.some((entry) => beaErrorMentionsKey(entry));
  }
  if (isRecord(error)) {
    return Object.values(error).some((entry) => beaErrorMentionsKey(entry));
  }
  return false;
}

export const beaAdapter: ProviderAdapter<BeaProbeData> = {
  provider: "bea",
  buildConnectionTestRequest(input) {
    return {
      request: {
        url: buildBeaUrl(input.secrets.api_key),
        method: "GET",
        headers: { accept: "application/json" },
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<BeaProbeData> {
    const httpFailure = httpFailureForResponse(response);
    if (httpFailure !== null) {
      return { ok: false, result: httpFailure };
    }
    if (!isRecord(response.body) || !isRecord(response.body.BEAAPI)) {
      return { ok: false, result: invalidResponseResult() };
    }
    const beaApi = response.body.BEAAPI;
    if (beaApi.Error !== undefined || beaApi.APIError !== undefined) {
      const error = beaApi.Error ?? beaApi.APIError;
      return {
        ok: false,
        result: beaErrorMentionsKey(error)
          ? failureResult("invalid_credentials")
          : failureResult("provider_unavailable"),
      };
    }
    const results = beaApi.Results;
    if (!isRecord(results)) {
      return { ok: false, result: invalidResponseResult() };
    }
    const parameters: string[] = [];
    const rawParameter = results.Parameter;
    if (Array.isArray(rawParameter)) {
      for (const entry of rawParameter) {
        if (typeof entry === "string") {
          parameters.push(entry);
          continue;
        }
        if (isRecord(entry)) {
          const label =
            typeof entry.Desc === "string"
              ? entry.Desc
              : typeof entry.Key === "string"
                ? entry.Key
                : null;
          if (label !== null) {
            parameters.push(label);
          }
        }
      }
    }
    return {
      ok: true,
      data: {
        source: "bea",
        parameters,
      },
    };
  },
};
