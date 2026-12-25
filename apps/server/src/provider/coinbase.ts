import {
  BTC_USD_SYMBOL,
  COINBASE_SPOT_PATH,
  DEFAULT_COINBASE_BASE_URL,
  coinbaseSpotPriceResponseSchema,
  isValidPositiveDecimalString,
  trimTrailingSlashes,
} from "@chartheart/shared";
import {
  httpFailureForResponse,
  invalidResponseResult,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export interface CoinbaseProbeData {
  readonly source: "coinbase";
  readonly symbol: "BTC-USD";
  readonly base: "BTC";
  readonly currency: "USD";
  readonly price: string;
  readonly delayTier: "real-time";
}

export const coinbaseAdapter: ProviderAdapter<CoinbaseProbeData> = {
  provider: "coinbase",
  buildConnectionTestRequest(input) {
    const baseUrl = input.baseUrl ?? DEFAULT_COINBASE_BASE_URL;
    return {
      request: {
        url: `${trimTrailingSlashes(baseUrl)}${COINBASE_SPOT_PATH}`,
        method: "GET",
        headers: { accept: "application/json" },
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<CoinbaseProbeData> {
    const httpFailure = httpFailureForResponse(response);
    if (httpFailure !== null) {
      return { ok: false, result: httpFailure };
    }
    const parsed = coinbaseSpotPriceResponseSchema.safeParse(response.body);
    if (!parsed.success) {
      return { ok: false, result: invalidResponseResult() };
    }
    const { amount, base, currency } = parsed.data.data;
    if (base !== "BTC" || currency !== "USD") {
      return { ok: false, result: invalidResponseResult() };
    }
    if (!isValidPositiveDecimalString(amount)) {
      return { ok: false, result: invalidResponseResult() };
    }
    return {
      ok: true,
      data: {
        source: "coinbase",
        symbol: BTC_USD_SYMBOL,
        base: "BTC",
        currency: "USD",
        price: amount,
        delayTier: "real-time",
      },
    };
  },
};
