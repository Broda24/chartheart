/* eslint-disable @typescript-eslint/require-await -- deterministic Promise-returning provider transport stubs */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildProviderConnectionTestRequest,
  createFetchProviderTransport,
  evaluateProviderResponse,
  runProviderConnectionTest,
  type ProviderHttpRequest,
  type ProviderHttpResponse,
  type ProviderTransport,
} from "../src/providers.js";

function syntheticSecret(label: string): string {
  return [label, randomUUID().replaceAll("-", "")].join("-");
}

describe("provider connection contracts", () => {
  it("builds provider requests with decrypted credentials in headers only", () => {
    const apiKey = syntheticSecret("alpaca-key");
    const apiSecret = syntheticSecret("alpaca-secret");
    const alpaca = buildProviderConnectionTestRequest({
      provider: "alpaca",
      secrets: { api_key: apiKey, api_secret: apiSecret },
      baseUrl: null,
    });
    expect(alpaca).toEqual({
      request: {
        url: "https://data.alpaca.markets/v2/stocks/AAPL/bars?timeframe=1Day&limit=1&feed=iex",
        method: "GET",
        headers: {
          accept: "application/json",
          "APCA-API-KEY-ID": apiKey,
          "APCA-API-SECRET-KEY": apiSecret,
        },
      },
    });
    expect(JSON.stringify(alpaca)).not.toContain("password");

    const deepseekKey = syntheticSecret("deepseek-key");
    expect(
      buildProviderConnectionTestRequest({
        provider: "deepseek",
        secrets: { api_key: deepseekKey },
        baseUrl: null,
      }),
    ).toEqual({
      request: {
        url: "https://api.deepseek.com/models",
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${deepseekKey}`,
        },
      },
    });

    const openaiKey = syntheticSecret("openai-key");
    expect(
      buildProviderConnectionTestRequest({
        provider: "openai_compatible",
        secrets: { api_key: openaiKey },
        baseUrl: "https://llm.fixture.test/v1/",
      }),
    ).toEqual({
      request: {
        url: "https://llm.fixture.test/v1/models",
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${openaiKey}`,
        },
      },
    });
  });

  it("returns deterministic validation failures without making an outgoing call", () => {
    expect(
      buildProviderConnectionTestRequest({
        provider: "alpaca",
        secrets: { api_key: "only-key" },
        baseUrl: null,
      }),
    ).toMatchObject({ failure: { outcome: "failed", reason: "missing_credentials" } });
    expect(
      buildProviderConnectionTestRequest({
        provider: "openai_compatible",
        secrets: { api_key: "key" },
        baseUrl: null,
      }),
    ).toMatchObject({ failure: { outcome: "failed", reason: "missing_configuration" } });
    expect(
      buildProviderConnectionTestRequest({
        provider: "coinbase",
        secrets: {},
        baseUrl: null,
      }),
    ).toMatchObject({
      request: {
        url: "https://api.coinbase.com/v2/prices/BTC-USD/spot",
        method: "GET",
      },
    });
    expect(
      buildProviderConnectionTestRequest({
        provider: "ollama",
        secrets: {},
        baseUrl: null,
      }),
    ).toMatchObject({ failure: { outcome: "failed", reason: "missing_configuration" } });
    expect(
      buildProviderConnectionTestRequest({
        provider: "ollama",
        secrets: {},
        baseUrl: "http://localhost:11434/v1/",
      }),
    ).toEqual({
      request: {
        url: "http://localhost:11434/v1/models",
        method: "GET",
        headers: { accept: "application/json" },
      },
    });
  });

  it("maps deterministic Alpaca, DeepSeek and OpenAI-compatible fixtures offline", async () => {
    const requests: ProviderHttpRequest[] = [];
    let nextResponse: ProviderHttpResponse | Error = {
      status: 200,
      body: { bars: [], symbol: "AAPL", next_page_token: null },
    };
    const transport: ProviderTransport = {
      async request(input): Promise<ProviderHttpResponse> {
        requests.push(input);
        if (nextResponse instanceof Error) {
          throw nextResponse;
        }
        return nextResponse;
      },
    };
    const alpacaKey = syntheticSecret("fixture-key");
    const alpacaSecret = syntheticSecret("fixture-secret");
    await expect(
      runProviderConnectionTest(
        {
          provider: "alpaca",
          secrets: { api_key: alpacaKey, api_secret: alpacaSecret },
          baseUrl: null,
        },
        transport,
      ),
    ).resolves.toMatchObject({ outcome: "success", reason: null });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers["APCA-API-KEY-ID"]).toBe(alpacaKey);

    const opencodeKey = syntheticSecret("opencode-key");
    nextResponse = {
      status: 200,
      body: { data: [{ id: "deepseek-v4.1-flash", object: "model" }] },
    };
    const opencodeResult = await runProviderConnectionTest(
      {
        provider: "opencode_go",
        secrets: { api_key: opencodeKey },
        baseUrl: null,
      },
      transport,
    );
    expect(opencodeResult).toMatchObject({
      outcome: "success",
      models: ["deepseek-v4.1-flash"],
    });
    expect(requests.at(-1)).toEqual({
      url: "https://opencode.ai/inference/go/openai/v1/models",
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${opencodeKey}`,
        "x-opencode-session": "ses_chartheart_connection_test",
      },
    });

    const scenarios: Array<{
      readonly response: ProviderHttpResponse | Error;
      readonly outcome: "success" | "failed";
      readonly reason: string | null;
    }> = [
      {
        response: { status: 200, body: { data: [{ id: "deepseek-chat", object: "model" }] } },
        outcome: "success",
        reason: null,
      },
      {
        response: { status: 200, body: { object: "list", data: [{ id: "fixture-model" }] } },
        outcome: "success",
        reason: null,
      },
      { response: { status: 401, body: { error: "unauthorized" } }, outcome: "failed", reason: "invalid_credentials" },
      { response: { status: 403, body: {} }, outcome: "failed", reason: "invalid_credentials" },
      { response: { status: 429, body: {} }, outcome: "failed", reason: "rate_limited" },
      { response: { status: 500, body: {} }, outcome: "failed", reason: "provider_unavailable" },
      { response: { status: 200, body: { not: "a contract" } }, outcome: "failed", reason: "invalid_response" },
      { response: new Error("synthetic network failure"), outcome: "failed", reason: "network_error" },
    ];
    for (const scenario of scenarios) {
      nextResponse = scenario.response;
      const result = await runProviderConnectionTest(
        {
          provider: "deepseek",
          secrets: { api_key: alpacaKey },
          baseUrl: null,
        },
        transport,
      );
      expect(result.outcome).toBe(scenario.outcome);
      expect(result.reason).toBe(scenario.reason);
      expect(result.message).not.toContain(alpacaKey);
      if (scenario.reason === "rate_limited") {
        expect(result.retryable).toBe(true);
        expect(result.retryGuidance).toContain("rate-limited");
      }
      if (scenario.response instanceof Error) {
        expect(result.message).not.toContain("synthetic");
        expect(result.retryGuidance).toContain("network connection");
      }
    }
  });

  it("evaluates provider contracts directly and rejects malformed bodies", () => {
    expect(evaluateProviderResponse("alpaca", { status: 200, body: { bars: [], symbol: "AAPL" } }))
      .toMatchObject({ outcome: "success" });
    expect(evaluateProviderResponse("alpaca", { status: 200, body: { bars: [] } }))
      .toMatchObject({ outcome: "failed", reason: "invalid_response" });
    expect(evaluateProviderResponse("openai_compatible", { status: 200, body: { data: [] } }))
      .toMatchObject({ outcome: "failed", reason: "invalid_response" });
    expect(evaluateProviderResponse("deepseek", { status: 200, body: null }))
      .toMatchObject({ outcome: "failed", reason: "invalid_response" });
    expect(evaluateProviderResponse("deepseek", { status: 204, body: null }))
      .toMatchObject({ outcome: "failed", reason: "invalid_response" });
    expect(evaluateProviderResponse("deepseek", { status: 302, body: {} }))
      .toMatchObject({ outcome: "failed", reason: "provider_unavailable" });
  });

  it("creates a real fetch transport that does not include headers or bodies in results", async () => {
    const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fakeFetch: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      seen.push({ url, init });
      return Promise.resolve({
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ data: [{ id: "fixture" }] })),
      } as Response);
    };
    const transport = createFetchProviderTransport({ fetchImpl: fakeFetch, timeoutMs: 1_000 });
    const secret = syntheticSecret("transport-secret");
    const response = await transport.request({
      url: "https://llm.fixture.test/v1/models",
      method: "GET",
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(response).toEqual({
      status: 200,
      body: { data: [{ id: "fixture" }] },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://llm.fixture.test/v1/models");
    expect(seen[0]?.init?.method).toBe("GET");
    expect(seen[0]?.init?.headers).toEqual({ authorization: `Bearer ${secret}` });
    expect(seen[0]?.init?.redirect).toBe("error");
    expect(JSON.stringify(response)).not.toContain(secret);
  });

  it("maps malformed or oversized response bodies to null for contract validation", async () => {
    const fakeFetch: typeof fetch = () =>
      Promise.resolve({
        status: 200,
        text: () => Promise.resolve("not json"),
      } as Response);
    const transport = createFetchProviderTransport({ fetchImpl: fakeFetch });
    await expect(
      transport.request({
        url: "https://llm.fixture.test/v1/models",
        method: "GET",
        headers: {},
      }),
    ).resolves.toEqual({ status: 200, body: null });
  });

  it("returns text bodies and Retry-After headers without dropping response metadata", async () => {
    const fakeFetch: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      expect(url).toBe("https://www.federalreserve.gov/feeds/press_all.xml");
      expect(init?.method).toBe("GET");
      return Promise.resolve({
        status: 429,
        headers: { get: (name: string) => (name.toLowerCase() === "retry-after" ? "9" : null) },
        text: () => Promise.resolve("<rss><channel><item>fixture</item></channel></rss>"),
      } as unknown as Response);
    };
    const transport = createFetchProviderTransport({ fetchImpl: fakeFetch });
    await expect(
      transport.request({
        url: "https://www.federalreserve.gov/feeds/press_all.xml",
        method: "GET",
        headers: {},
        responseFormat: "text",
      }),
    ).resolves.toEqual({
      status: 429,
      body: "<rss><channel><item>fixture</item></channel></rss>",
      headers: { "retry-after": "9" },
    });
  });
});
