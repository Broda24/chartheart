import {
  failureResult,
  httpFailureForResponse,
  invalidResponseResult,
  isRecord,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const ALPACA_CONNECTION_TEST_URL =
  "https://data.alpaca.markets/v2/stocks/AAPL/bars?timeframe=1Day&limit=1&feed=iex";

export interface AlpacaProbeData {
  readonly source: "alpaca";
  readonly symbol: string;
  readonly barCount: number;
  readonly nextPageToken: string | null;
}

export const alpacaAdapter: ProviderAdapter<AlpacaProbeData> = {
  provider: "alpaca",
  buildConnectionTestRequest(input) {
    const apiKey = input.secrets.api_key;
    const apiSecret = input.secrets.api_secret;
    if (
      apiKey === undefined ||
      apiKey.length === 0 ||
      apiSecret === undefined ||
      apiSecret.length === 0
    ) {
      return { failure: failureResult("missing_credentials") };
    }
    return {
      request: {
        url: ALPACA_CONNECTION_TEST_URL,
        method: "GET",
        headers: {
          accept: "application/json",
          "APCA-API-KEY-ID": apiKey,
          "APCA-API-SECRET-KEY": apiSecret,
        },
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<AlpacaProbeData> {
    const httpFailure = httpFailureForResponse(response);
    if (httpFailure !== null) {
      return { ok: false, result: httpFailure };
    }
    if (
      !isRecord(response.body) ||
      !Array.isArray(response.body.bars) ||
      typeof response.body.symbol !== "string" ||
      response.body.symbol.length === 0
    ) {
      return { ok: false, result: invalidResponseResult() };
    }
    const nextPageToken =
      typeof response.body.next_page_token === "string"
        ? response.body.next_page_token
        : null;
    return {
      ok: true,
      data: {
        source: "alpaca",
        symbol: response.body.symbol,
        barCount: response.body.bars.length,
        nextPageToken,
      },
    };
  },
};
