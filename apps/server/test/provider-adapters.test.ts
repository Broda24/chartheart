/* eslint-disable @typescript-eslint/require-await -- deterministic Promise-returning provider transport stubs */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ProviderId } from "@chartheart/shared";
import {
  providerAdapterFor,
  type ProviderAdapterConnectionInput,
} from "../src/provider/index.js";
import { buildDeribitDvolRequest, parseDeribitDvolResponse } from "../src/provider/deribit.js";
import type {
  ProviderAdapter,
  ProviderAdapterParseResult,
} from "../src/provider/types.js";
import { runAdapterConnectionTest } from "../src/provider/types.js";
import {
  BLS_PROBE_FIXTURE,
  BEA_PROBE_FIXTURE,
  COINBASE_PROBE_FIXTURE,
  DERIBIT_DVOL_FIXTURE,
  DERIBIT_TICKER_FIXTURE,
  FEAR_GREED_PROBE_FIXTURE,
  FED_H10_CSV_FIXTURE,
  RSS_FEED_FIXTURE,
  TREASURY_PROBE_FIXTURE,
  ALPACA_PROBE_FIXTURE,
} from "./support/provider-fixtures.js";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "../src/provider/transport.js";

function syntheticSecret(label: string): string {
  return [label, randomUUID().replaceAll("-", "")].join("-");
}

function adapterFor(provider: ProviderId): ProviderAdapter<unknown> {
  const adapter = providerAdapterFor(provider);
  if (adapter === null) {
    throw new Error(`Missing adapter for ${provider}`);
  }
  return adapter;
}

function parseData(
  adapter: ProviderAdapter<unknown>,
  response: ProviderHttpResponse,
): unknown {
  const parsed: ProviderAdapterParseResult<unknown> =
    adapter.parseConnectionTestResponse(response);
  if (!parsed.ok) {
    throw new Error(
      `Expected successful parse, got ${parsed.result.outcome}:${String(parsed.result.reason)}`,
    );
  }
  return parsed.data;
}

function buildRequest(
  adapter: ProviderAdapter<unknown>,
  input: Partial<ProviderAdapterConnectionInput> = {},
): ProviderHttpRequest {
  const built = adapter.buildConnectionTestRequest({
    secrets: input.secrets ?? {},
    baseUrl: input.baseUrl ?? null,
  });
  if ("failure" in built) {
    throw new Error(
      `Expected request, got failure ${String(built.failure.reason)}`,
    );
  }
  return built.request;
}

function parseFailureReason(
  adapter: ProviderAdapter<unknown>,
  response: ProviderHttpResponse,
): { reason: string | null; retryable: boolean; retryAfterSeconds: number | null; retryGuidance: string | null; message: string } {
  const parsed = adapter.parseConnectionTestResponse(response);
  if (parsed.ok) {
    throw new Error("Expected parse failure");
  }
  return {
    reason: parsed.result.reason,
    retryable: parsed.result.retryable,
    retryAfterSeconds: parsed.result.retryAfterSeconds,
    retryGuidance: parsed.result.retryGuidance,
    message: parsed.result.message,
  };
}

describe("provider adapter registry and fixture contracts", () => {
  it("resolves adapters for all market, macro, news, sentiment and AI contract providers", () => {
    const expected: readonly ProviderId[] = [
      "coinbase",
      "alpaca",
      "treasury",
      "fed_h10",
      "bls",
      "bea",
      "rss",
      "fear_greed",
      "deribit",
      "deepseek",
      "opencode_go",
      "openai_compatible",
      "ollama",
      "vllm",
    ];
    for (const provider of expected) {
      const adapter = providerAdapterFor(provider);
      expect(adapter?.provider).toBe(provider);
    }
    expect(providerAdapterFor("unknown_provider" as never)).toBeNull();
  });

  it("builds official production endpoints, auth headers and optional-key requests", () => {
    expect(buildRequest(adapterFor("coinbase"))).toEqual({
      url: "https://api.coinbase.com/v2/prices/BTC-USD/spot",
      method: "GET",
      headers: { accept: "application/json" },
    });
    expect(buildRequest(adapterFor("treasury"))).toMatchObject({
      url: "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?sort=-record_date&page[size]=1",
      method: "GET",
    });
    expect(buildRequest(adapterFor("fed_h10"))).toMatchObject({
      url: "https://www.federalreserve.gov/datadownload/Output.aspx?rel=H10&filetype=csv&label=include&layout=seriescolumn&lastobs=5",
      responseFormat: "text",
    });
    expect(buildRequest(adapterFor("rss"))).toMatchObject({
      url: "https://www.federalreserve.gov/feeds/press_all.xml",
      responseFormat: "text",
    });
    expect(buildRequest(adapterFor("fear_greed"))).toMatchObject({
      url: "https://api.alternative.me/fng/?limit=1&format=json",
    });
    expect(buildRequest(adapterFor("deribit"))).toMatchObject({
      url: "https://www.deribit.com/api/v2/public/ticker?instrument_name=BTC-PERPETUAL",
    });

    const alpacaKey = syntheticSecret("alpaca-key");
    const alpacaSecret = syntheticSecret("alpaca-secret");
    const alpacaRequest = buildRequest(adapterFor("alpaca"), {
      secrets: { api_key: alpacaKey, api_secret: alpacaSecret },
    });
    expect(alpacaRequest.url).toBe(
      "https://data.alpaca.markets/v2/stocks/AAPL/bars?timeframe=1Day&limit=1&feed=iex",
    );
    expect(alpacaRequest.headers["APCA-API-KEY-ID"]).toBe(alpacaKey);
    expect(alpacaRequest.headers["APCA-API-SECRET-KEY"]).toBe(alpacaSecret);

    const keylessBls = buildRequest(adapterFor("bls"));
    expect(keylessBls).toMatchObject({
      url: "https://api.bls.gov/publicAPI/v1/timeseries/data/",
      method: "POST",
    });
    const keylessBlsBody = JSON.parse(keylessBls.body ?? "{}") as Record<string, unknown>;
    expect(keylessBlsBody).toMatchObject({
      seriesid: ["LNS14000000"],
      startyear: "2025",
      endyear: "2025",
    });
    expect(keylessBlsBody).not.toHaveProperty("registrationkey");

    const blsKey = syntheticSecret("bls-key");
    const keyedBls = buildRequest(adapterFor("bls"), {
      secrets: { api_key: blsKey },
    });
    expect(keyedBls.url).toBe(
      "https://api.bls.gov/publicAPI/v2/timeseries/data/",
    );
    const keyedBlsBody = JSON.parse(keyedBls.body ?? "{}") as Record<string, unknown>;
    expect(keyedBlsBody.registrationkey).toBe(blsKey);

    const keylessBea = buildRequest(adapterFor("bea"));
    expect(keylessBea.url.startsWith("https://apps.bea.gov/api/data/?")).toBe(true);
    expect(new URL(keylessBea.url).searchParams.has("UserID")).toBe(false);

    const beaKey = syntheticSecret("bea-key");
    const keyedBea = buildRequest(adapterFor("bea"), {
      secrets: { api_key: beaKey },
    });
    expect(new URL(keyedBea.url).searchParams.get("UserID")).toBe(beaKey);
  });

  it("normalizes deterministic success fixtures for every provider contract", () => {
    expect(
      parseData(adapterFor("coinbase"), {
        status: 200,
        body: COINBASE_PROBE_FIXTURE,
      }),
    ).toEqual({
      source: "coinbase",
      symbol: "BTC-USD",
      base: "BTC",
      currency: "USD",
      price: "96123.45",
      delayTier: "real-time",
    });

    expect(
      parseData(adapterFor("alpaca"), {
        status: 200,
        body: ALPACA_PROBE_FIXTURE,
      }),
    ).toEqual({
      source: "alpaca",
      symbol: "AAPL",
      barCount: 1,
      nextPageToken: null,
    });

    expect(
      parseData(adapterFor("treasury"), {
        status: 200,
        body: TREASURY_PROBE_FIXTURE,
      }),
    ).toEqual({
      source: "treasury",
      recordDate: "2026-12-24",
      securityDescription: "Treasury Bonds",
      averageInterestRate: "4.750",
    });

    expect(
      parseData(adapterFor("fed_h10"), {
        status: 200,
        body: FED_H10_CSV_FIXTURE,
      }),
    ).toEqual({
      source: "fed_h10",
      header: '"Series Description","H.10 Foreign Exchange Rates"',
      rowCount: 2,
    });

    expect(
      parseData(adapterFor("bls"), {
        status: 200,
        body: BLS_PROBE_FIXTURE,
      }),
    ).toEqual({
      source: "bls",
      seriesIds: ["LNS14000000"],
      observationCount: 1,
    });

    expect(
      parseData(adapterFor("bea"), {
        status: 200,
        body: BEA_PROBE_FIXTURE,
      }),
    ).toEqual({
      source: "bea",
      parameters: ["Annual", "Quarterly"],
    });

    expect(
      parseData(adapterFor("rss"), {
        status: 200,
        body: RSS_FEED_FIXTURE,
      }),
    ).toEqual({
      source: "rss",
      feedUrl: "https://www.federalreserve.gov/feeds/press_all.xml",
      items: [
        {
          title: "Federal Reserve issues FOMC statement & projections",
          link: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm",
          publishedAt: "2026-12-18T19:00:00.000Z",
        },
      ],
    });

    const decodedRss = parseData(adapterFor("rss"), {
      status: 200,
      body: `<?xml version="1.0"?><rss version="2.0"><channel><item><title>A &amp;lt;b&amp;gt; &amp; C</title><link>https://www.federalreserve.gov/newsevents/pressreleases/test.htm</link><pubDate>Fri, 18 Dec 2026 19:00:00 GMT</pubDate></item></channel></rss>`,
    }) as { readonly items: readonly { readonly title: string }[] };
    expect(decodedRss.items[0]?.title).toBe("A &lt;b&gt; & C");

    expect(
      parseData(adapterFor("fear_greed"), {
        status: 200,
        body: FEAR_GREED_PROBE_FIXTURE,
      }),
    ).toEqual({
      source: "fear_greed",
      value: 57,
      classification: "Greed",
      timestamp: "2026-12-24T00:00:00.000Z",
    });

    expect(
      parseData(adapterFor("deribit"), {
        status: 200,
        body: DERIBIT_TICKER_FIXTURE,
      }),
    ).toEqual({
      source: "deribit",
      instrumentName: "BTC-PERPETUAL",
      funding8h: "0.0000125",
      indexPrice: "96123.45",
      timestampMs: 1798070400000,
    });

    const dvolUrl = buildDeribitDvolRequest({
      startTimestampMs: 1798066800000,
      endTimestampMs: 1798070400000,
    });
    expect(dvolUrl).toContain("currency=BTC");
    expect(dvolUrl).toContain("resolution=3600");
    expect(parseDeribitDvolResponse(DERIBIT_DVOL_FIXTURE)).toEqual({
      source: "deribit",
      index: "DVOL",
      timestampMs: 1798070400000,
      close: "52.75",
    });
  });

  it("rejects malformed or mismatched payloads as invalid_response without accepting fake values", () => {
    const cases: Array<{
      readonly provider: ProviderId;
      readonly response: ProviderHttpResponse;
    }> = [
      {
        provider: "coinbase",
        response: {
          status: 200,
          body: { data: { amount: "1", base: "ETH", currency: "USD" } },
        },
      },
      {
        provider: "coinbase",
        response: {
          status: 200,
          body: { data: { amount: "0.00", base: "BTC", currency: "USD" } },
        },
      },
      {
        provider: "alpaca",
        response: { status: 200, body: { bars: [] } },
      },
      {
        provider: "treasury",
        response: { status: 200, body: { data: [] } },
      },
      {
        provider: "fed_h10",
        response: { status: 200, body: "<html><body>error</body></html>" },
      },
      {
        provider: "bls",
        response: { status: 200, body: { status: "REQUEST_SUCCEEDED", Results: {} } },
      },
      {
        provider: "bea",
        response: { status: 200, body: { BEAAPI: { Request: {} } } },
      },
      {
        provider: "rss",
        response: { status: 200, body: "<rss><channel></channel></rss>" },
      },
      {
        provider: "fear_greed",
        response: {
          status: 200,
          body: { data: [{ value: "101", value_classification: "Greed", timestamp: "1798070400" }] },
        },
      },
      {
        provider: "deribit",
        response: {
          status: 200,
          body: { jsonrpc: "2.0", result: { instrument_name: "ETH-PERPETUAL", funding_8h: 0.1 } },
        },
      },
    ];
    for (const testCase of cases) {
      const adapter = adapterFor(testCase.provider);
      expect(parseFailureReason(adapter, testCase.response)).toMatchObject({
        reason: "invalid_response",
        retryable: false,
      });
    }
    expect(parseDeribitDvolResponse({ jsonrpc: "2.0", result: { data: [] } })).toBeNull();
  });

  it("returns deterministic missing-key and missing-configuration failures without outgoing requests", () => {
    const alpaca = adapterFor("alpaca");
    const missingAlpacaSecret = alpaca.buildConnectionTestRequest({
      secrets: { api_key: "only-key" },
      baseUrl: null,
    });
    expect(missingAlpacaSecret).toMatchObject({
      failure: { outcome: "failed", reason: "missing_credentials" },
    });
    const deepseek = adapterFor("deepseek");
    expect(
      deepseek.buildConnectionTestRequest({ secrets: {}, baseUrl: null }),
    ).toMatchObject({
      failure: { reason: "missing_credentials", retryable: false },
    });
    const openai = adapterFor("openai_compatible");
    expect(
      openai.buildConnectionTestRequest({ secrets: {}, baseUrl: null }),
    ).toMatchObject({ failure: { reason: "missing_credentials" } });
    expect(
      openai.buildConnectionTestRequest({
        secrets: { api_key: "synthetic-key" },
        baseUrl: null,
      }),
    ).toMatchObject({
      failure: {
        reason: "missing_configuration",
        retryable: false,
        retryGuidance:
          "Save the required provider configuration in Settings, then test the connection again.",
      },
    });
  });

  it("normalizes HTTP, rate-limit and network failures with retry guidance and no secret leakage", async () => {
    const coinbase = adapterFor("coinbase");
    expect(
      parseFailureReason(coinbase, {
        status: 401,
        body: { error: "unauthorized" },
      }),
    ).toMatchObject({
      reason: "invalid_credentials",
      retryable: false,
    });
    expect(
      parseFailureReason(coinbase, {
        status: 429,
        body: {},
        headers: { "Retry-After": "7" },
      }),
    ).toMatchObject({
      reason: "rate_limited",
      retryable: true,
      retryAfterSeconds: 7,
      retryGuidance: "Wait 7 seconds before retrying.",
    });
    expect(
      parseFailureReason(coinbase, {
        status: 429,
        body: {},
      }),
    ).toMatchObject({
      reason: "rate_limited",
      retryAfterSeconds: null,
      retryGuidance:
        "Wait before retrying; the provider rate-limited the request.",
    });
    expect(
      parseFailureReason(coinbase, {
        status: 503,
        body: {},
      }),
    ).toMatchObject({
      reason: "provider_unavailable",
      retryable: true,
      retryGuidance:
        "Retry with backoff; the provider returned a temporary error response.",
    });

    const secret = syntheticSecret("bls-secret");
    const bls = adapterFor("bls");
    const blsFailure = parseFailureReason(bls, {
      status: 200,
      body: {
        status: "REQUEST_NOT_PROCESSED",
        message: [`Invalid registrationkey ${secret}`],
      },
    });
    expect(blsFailure).toMatchObject({
      reason: "invalid_credentials",
      retryable: false,
    });
    expect(JSON.stringify(blsFailure)).not.toContain(secret);

    const beaSecret = syntheticSecret("bea-secret");
    const bea = adapterFor("bea");
    const beaFailure = parseFailureReason(bea, {
      status: 200,
      body: {
        BEAAPI: {
          Error: { APIErrorDescription: `Invalid UserID ${beaSecret}` },
        },
      },
    });
    expect(beaFailure).toMatchObject({
      reason: "invalid_credentials",
      retryable: false,
    });
    expect(JSON.stringify(beaFailure)).not.toContain(beaSecret);

    const throwingTransport = (error: Error): ProviderTransport => ({
      async request(): Promise<ProviderHttpResponse> {
        throw error;
      },
    });
    const coinbaseInput: ProviderAdapterConnectionInput = {
      secrets: {},
      baseUrl: null,
    };
    await expect(
      runAdapterConnectionTest(coinbase, coinbaseInput, throwingTransport(new Error("socket reset"))),
    ).resolves.toMatchObject({
      outcome: "failed",
      reason: "network_error",
      retryable: true,
      retryGuidance: "Check the app container network connection and retry.",
    });
    const timeoutError = new Error("timed out");
    timeoutError.name = "TimeoutError";
    await expect(
      runAdapterConnectionTest(coinbase, coinbaseInput, throwingTransport(timeoutError)),
    ).resolves.toMatchObject({
      outcome: "failed",
      reason: "timeout",
      retryable: true,
      retryGuidance:
        "Retry with backoff; the provider did not respond within the request timeout.",
    });
  });
});
