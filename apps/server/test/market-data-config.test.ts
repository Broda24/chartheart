import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALPACA_BASE_URL,
  DEFAULT_ALPACA_FEED,
  DEFAULT_FED_H10_BASE_URL,
  DEFAULT_MARKET_DATA_ENDPOINTS,
  DEFAULT_TREASURY_YIELD_BASE_URL,
  parseAlpacaFeed,
  parseMarketDataEndpointOverrides,
  resolveMarketDataEndpoints,
} from "@chartheart/server";

describe("market data endpoint overrides", () => {
  it("uses official production hosts by default and accepts safe fixture overrides", () => {
    expect(parseMarketDataEndpointOverrides({})).toEqual({});
    expect(DEFAULT_MARKET_DATA_ENDPOINTS).toEqual({
      coinbaseBaseUrl: "https://api.coinbase.com",
      alpacaBaseUrl: DEFAULT_ALPACA_BASE_URL,
      treasuryYieldBaseUrl: DEFAULT_TREASURY_YIELD_BASE_URL,
      fedH10BaseUrl: DEFAULT_FED_H10_BASE_URL,
    });

    expect(
      parseMarketDataEndpointOverrides({
        CHARTHEART_ALPACA_BASE_URL: " http://coinbase-fixture:8080/alpaca/ ",
        CHARTHEART_TREASURY_YIELD_BASE_URL: "http://coinbase-fixture:8080/treasury",
        CHARTHEART_FED_H10_BASE_URL: "http://coinbase-fixture:8080/fed",
      }),
    ).toEqual({
      alpacaBaseUrl: "http://coinbase-fixture:8080/alpaca",
      treasuryYieldBaseUrl: "http://coinbase-fixture:8080/treasury",
      fedH10BaseUrl: "http://coinbase-fixture:8080/fed",
    });

    expect(
      parseMarketDataEndpointOverrides({
        CHARTHEART_FED_H10_BASE_URL: "http://coinbase-fixture:8080/fed",
      }),
    ).toEqual({
      fedH10BaseUrl: "http://coinbase-fixture:8080/fed",
    });
    expect(
      parseMarketDataEndpointOverrides({
        CHARTHEART_FED_H10_BASE_URL: "http://macro-fixture:8080",
        CHARTHEART_MARKETDATA_FED_H10_BASE_URL: "http://coinbase-fixture:8080/fed",
      }),
    ).toEqual({
      fedH10BaseUrl: "http://coinbase-fixture:8080/fed",
    });
    expect(
      parseMarketDataEndpointOverrides({
        CHARTHEART_ALPACA_BASE_URL: " ",
        CHARTHEART_TREASURY_YIELD_BASE_URL: "",
        CHARTHEART_FED_H10_BASE_URL: undefined,
        CHARTHEART_MARKETDATA_FED_H10_BASE_URL: " ",
      }),
    ).toEqual({});
  });

  it("rejects unsafe endpoint URLs and resolves explicit Coinbase overrides", () => {
    for (const [envName, value] of [
      ["CHARTHEART_ALPACA_BASE_URL", "ftp://data.alpaca.markets"],
      ["CHARTHEART_TREASURY_YIELD_BASE_URL", "https://user:pass@home.treasury.gov"],
      ["CHARTHEART_FED_H10_BASE_URL", "https://www.federalreserve.gov/?query=1"],
      ["CHARTHEART_MARKETDATA_FED_H10_BASE_URL", "ftp://www.federalreserve.gov"],
      ["CHARTHEART_ALPACA_BASE_URL", "https://data.alpaca.markets/#frag"],
      ["CHARTHEART_ALPACA_BASE_URL", "not a url"],
    ] as const) {
      expect(() =>
        parseMarketDataEndpointOverrides({ [envName]: value }),
      ).toThrow(envName);
    }

    expect(
      resolveMarketDataEndpoints({
        coinbaseBaseUrl: " http://coinbase-fixture:8080/ ",
        overrides: {
          alpacaBaseUrl: "http://coinbase-fixture:8080/alpaca",
        },
      }),
    ).toEqual({
      coinbaseBaseUrl: "http://coinbase-fixture:8080",
      alpacaBaseUrl: "http://coinbase-fixture:8080/alpaca",
      treasuryYieldBaseUrl: DEFAULT_TREASURY_YIELD_BASE_URL,
      fedH10BaseUrl: DEFAULT_FED_H10_BASE_URL,
    });
  });

  it("parses explicit Alpaca feed selection and rejects unknown feeds", () => {
    expect(parseAlpacaFeed({})).toBe(DEFAULT_ALPACA_FEED);
    expect(parseAlpacaFeed({ CHARTHEART_ALPACA_FEED: " " })).toBe("iex");
    expect(parseAlpacaFeed({ CHARTHEART_ALPACA_FEED: "IEX" })).toBe("iex");
    expect(parseAlpacaFeed({ CHARTHEART_ALPACA_FEED: "sip" })).toBe("sip");
    expect(parseAlpacaFeed({ CHARTHEART_ALPACA_FEED: "delayed_sip" })).toBe(
      "delayed_sip",
    );
    expect(() =>
      parseAlpacaFeed({ CHARTHEART_ALPACA_FEED: "otc" }),
    ).toThrow("CHARTHEART_ALPACA_FEED");
  });
});
