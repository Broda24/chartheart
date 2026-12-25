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

export const BEA_BASE_URL = "https://apps.bea.gov";
export const BEA_API_DATA_URL = "https://apps.bea.gov/api/data/";

export function buildBeaGdpRequest(input: {
  readonly apiKey: string;
  readonly year: number;
  readonly baseUrl?: string;
}): string {
  const base = trimTrailingSlashes(input.baseUrl ?? BEA_BASE_URL);
  const params = new URLSearchParams({
    method: "GetData",
    datasetname: "NIPA",
    TableName: "T10101",
    Frequency: "Q",
    Year: String(input.year),
    ResultFormat: "JSON",
    UserID: input.apiKey,
  });
  return `${base}/api/data/?${params.toString()}`;
}

export interface BeaGdpObservation {
  readonly timePeriod: string;
  readonly value: string;
  readonly asOf: string;
  readonly lineDescription: string | null;
}

export function parseBeaGdpResponse(
  body: unknown,
): BeaGdpObservation | null {
  if (!isRecord(body) || !isRecord(body.BEAAPI)) {
    return null;
  }
  const beaApi = body.BEAAPI;
  if (beaApi.Error !== undefined || beaApi.APIError !== undefined) {
    return null;
  }
  if (!isRecord(beaApi.Results) || !Array.isArray(beaApi.Results.Data)) {
    return null;
  }
  const rows = beaApi.Results.Data;
  if (rows.length === 0) {
    return null;
  }
  interface Candidate {
    readonly order: number;
    readonly observation: BeaGdpObservation;
  }
  let latest: Candidate | null = null;
  for (const row of rows) {
    if (!isRecord(row)) {
      return null;
    }
    const lineNumber =
      typeof row.LineNumber === "string" ? row.LineNumber : "";
    if (lineNumber !== "1") {
      continue;
    }
    const timePeriod =
      typeof row.TimePeriod === "string" ? row.TimePeriod.trim() : "";
    const match = /^(\d{4})Q([1-4])$/.exec(timePeriod);
    const rawValue = row.DataValue;
    if (match === null || typeof rawValue !== "string") {
      return null;
    }
    const value = normalizeDecimalString(rawValue.trim());
    if (value === null || !isSignedDecimalString(value)) {
      return null;
    }
    const year = Number(match[1]);
    const quarter = Number(match[2]);
    const endMonth = quarter * 3;
    const endDate = new Date(Date.UTC(year, endMonth, 0));
    if (!Number.isFinite(endDate.getTime())) {
      return null;
    }
    const order = year * 10 + quarter;
    const lineDescription =
      typeof row.LineDescription === "string" &&
      row.LineDescription.length > 0
        ? row.LineDescription
        : null;
    if (latest === null || order > latest.order) {
      latest = {
        order,
        observation: {
          timePeriod,
          value,
          asOf: `${endDate.toISOString().slice(0, 10)}T00:00:00.000Z`,
          lineDescription,
        },
      };
    }
  }
  return latest?.observation ?? null;
}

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
