import {
  httpFailureForResponse,
  invalidResponseResult,
  isRecord,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const DERIBIT_FUNDING_CONNECTION_TEST_URL =
  "https://www.deribit.com/api/v2/public/ticker?instrument_name=BTC-PERPETUAL";
export const DERIBIT_DVOL_PATH = "/api/v2/public/get_volatility_index_data";

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (
    typeof value === "string" &&
    /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)
  ) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  }
  return null;
}

export interface DeribitFundingProbeData {
  readonly source: "deribit";
  readonly instrumentName: "BTC-PERPETUAL";
  readonly funding8h: string;
  readonly indexPrice: string | null;
  readonly timestampMs: number | null;
}

export interface DeribitDvolSample {
  readonly source: "deribit";
  readonly index: "DVOL";
  readonly timestampMs: number;
  readonly close: string;
}

export const deribitAdapter: ProviderAdapter<DeribitFundingProbeData> = {
  provider: "deribit",
  buildConnectionTestRequest() {
    return {
      request: {
        url: DERIBIT_FUNDING_CONNECTION_TEST_URL,
        method: "GET",
        headers: { accept: "application/json" },
      },
    };
  },
  parseConnectionTestResponse(
    response,
  ): ProviderAdapterParseResult<DeribitFundingProbeData> {
    const httpFailure = httpFailureForResponse(response);
    if (httpFailure !== null) {
      return { ok: false, result: httpFailure };
    }
    if (
      !isRecord(response.body) ||
      response.body.jsonrpc !== "2.0" ||
      !isRecord(response.body.result)
    ) {
      return { ok: false, result: invalidResponseResult() };
    }
    const result = response.body.result;
    if (result.instrument_name !== "BTC-PERPETUAL") {
      return { ok: false, result: invalidResponseResult() };
    }
    const funding = parseFiniteNumber(result.funding_8h);
    if (funding === null) {
      return { ok: false, result: invalidResponseResult() };
    }
    const indexPriceRaw = result.index_price;
    const indexPrice =
      indexPriceRaw === undefined ? null : parseFiniteNumber(indexPriceRaw);
    if (indexPriceRaw !== undefined && indexPrice === null) {
      return { ok: false, result: invalidResponseResult() };
    }
    const timestampRaw = result.timestamp;
    const timestampMs =
      timestampRaw === undefined ? null : parseFiniteNumber(timestampRaw);
    if (timestampRaw !== undefined && timestampMs === null) {
      return { ok: false, result: invalidResponseResult() };
    }
    return {
      ok: true,
      data: {
        source: "deribit",
        instrumentName: "BTC-PERPETUAL",
        funding8h: String(funding),
        indexPrice: indexPrice === null ? null : String(indexPrice),
        timestampMs,
      },
    };
  },
};

export function buildDeribitDvolRequest(input: {
  readonly startTimestampMs: number;
  readonly endTimestampMs: number;
  readonly currency?: "BTC" | "ETH";
}): string {
  const params = new URLSearchParams({
    currency: input.currency ?? "BTC",
    start_timestamp: String(input.startTimestampMs),
    end_timestamp: String(input.endTimestampMs),
    resolution: "3600",
  });
  return `https://www.deribit.com${DERIBIT_DVOL_PATH}?${params.toString()}`;
}

export function parseDeribitDvolResponse(
  body: unknown,
): DeribitDvolSample | null {
  if (
    !isRecord(body) ||
    body.jsonrpc !== "2.0" ||
    !isRecord(body.result) ||
    !Array.isArray(body.result.data) ||
    body.result.data.length === 0
  ) {
    return null;
  }
  const rows: readonly unknown[] = body.result.data;
  const latest: unknown = rows.at(-1);
  if (!Array.isArray(latest) || latest.length < 5) {
    return null;
  }
  const timestampMs = parseFiniteNumber(latest[0]);
  const close = parseFiniteNumber(latest[4]);
  if (
    timestampMs === null ||
    timestampMs <= 0 ||
    close === null ||
    close <= 0
  ) {
    return null;
  }
  return {
    source: "deribit",
    index: "DVOL",
    timestampMs,
    close: String(close),
  };
}
