import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  CoinbaseQuoteError,
  createCoinbaseQuoteAdapter,
} from "@chartheart/server";

const validPayload = {
  data: { amount: "96123.45", base: "BTC", currency: "USD" },
};

interface FetchCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function mockFetch(
  handler: (url: string, init: RequestInit | undefined) => Promise<Response> | Response,
): { readonly fetchImpl: typeof fetch; readonly calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

async function expectQuoteError(
  promise: Promise<unknown>,
): Promise<CoinbaseQuoteError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(CoinbaseQuoteError);
    return error as CoinbaseQuoteError;
  }
  throw new Error("Expected CoinbaseQuoteError");
}

const servers: Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop();
    if (server === undefined) {
      continue;
    }
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe("Coinbase public quote adapter contract", () => {
  it("fetches BTC-USD from the official keyless public endpoint and validates the payload", async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse(validPayload));
    const adapter = createCoinbaseQuoteAdapter({ fetchImpl });

    const quote = await adapter.fetchQuote("BTC-USD");

    expect(quote).toEqual({
      symbol: "BTC-USD",
      base: "BTC",
      currency: "USD",
      price: "96123.45",
      precision: 2,
      source: "coinbase",
      venue: "Coinbase",
      sourceLabel: "Coinbase",
      delayTier: "real-time",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://api.coinbase.com/v2/prices/BTC-USD/spot",
    );
    expect(calls[0]?.init?.method).toBe("GET");
    expect(calls[0]?.init?.redirect).toBe("error");
    expect(calls[0]?.init?.headers).toEqual({ accept: "application/json" });
    expect(JSON.stringify(calls[0]?.init?.headers)).not.toMatch(/authorization|api[-_]?key/i);
  });

  it("uses a configured fixture base URL without credentials", async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse(validPayload));
    const adapter = createCoinbaseQuoteAdapter({
      baseUrl: "http://coinbase-fixture:8080/",
      fetchImpl,
    });

    await adapter.fetchQuote("BTC-USD");

    expect(calls[0]?.url).toBe(
      "http://coinbase-fixture:8080/v2/prices/BTC-USD/spot",
    );
  });

  it("trims long trailing-slash base URL runs without regular expressions", async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse(validPayload));
    const adapter = createCoinbaseQuoteAdapter({
      baseUrl: `http://coinbase-fixture:8080${"/".repeat(200_000)}`,
      fetchImpl,
    });

    await adapter.fetchQuote("BTC-USD");

    expect(calls[0]?.url).toBe(
      "http://coinbase-fixture:8080/v2/prices/BTC-USD/spot",
    );
  });

  it("rejects requests for symbols other than BTC-USD before any network call", async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse(validPayload));
    const adapter = createCoinbaseQuoteAdapter({ fetchImpl });

    const error = await expectQuoteError(adapter.fetchQuote("ETH-USD"));

    expect(error.code).toBe("invalid_payload");
    expect(error.reason).toBe("unsupported_symbol");
    expect(calls).toHaveLength(0);
  });

  it.each([
    [
      "wrong base symbol",
      { data: { amount: "96123.45", base: "ETH", currency: "USD" } },
      "symbol_mismatch",
    ],
    [
      "wrong quote currency",
      { data: { amount: "96123.45", base: "BTC", currency: "EUR" } },
      "symbol_mismatch",
    ],
    [
      "non-numeric amount",
      { data: { amount: "not-a-number", base: "BTC", currency: "USD" } },
      "invalid_amount",
    ],
    [
      "NaN amount",
      { data: { amount: "NaN", base: "BTC", currency: "USD" } },
      "invalid_amount",
    ],
    [
      "Infinity amount",
      { data: { amount: "Infinity", base: "BTC", currency: "USD" } },
      "invalid_amount",
    ],
    [
      "-Infinity amount",
      { data: { amount: "-Infinity", base: "BTC", currency: "USD" } },
      "invalid_amount",
    ],
    [
      "negative amount",
      { data: { amount: "-96123.45", base: "BTC", currency: "USD" } },
      "invalid_amount",
    ],
    [
      "scientific notation amount",
      { data: { amount: "1e5", base: "BTC", currency: "USD" } },
      "invalid_amount",
    ],
    [
      "zero amount",
      { data: { amount: "0", base: "BTC", currency: "USD" } },
      "non_positive_amount",
    ],
    [
      "zero decimal amount",
      { data: { amount: "0.00", base: "BTC", currency: "USD" } },
      "non_positive_amount",
    ],
    [
      "extra payload field",
      { data: { amount: "96123.45", base: "BTC", currency: "USD", extra: 1 } },
      "schema_invalid",
    ],
    ["missing data", { prices: [] }, "schema_invalid"],
    ["numeric amount", { data: { amount: 96123.45, base: "BTC", currency: "USD" } }, "schema_invalid"],
  ])("rejects %s as an invalid payload", async (_label, payload, reason) => {
    const { fetchImpl } = mockFetch(() => jsonResponse(payload));
    const adapter = createCoinbaseQuoteAdapter({ fetchImpl });

    const error = await expectQuoteError(adapter.fetchQuote("BTC-USD"));

    expect(error.code).toBe("invalid_payload");
    expect(error.reason).toBe(reason);
    expect(error.retryable).toBe(false);
    expect(error.message).not.toContain("96123.45");
  });

  it("rejects fixture or demo markers in provider payloads instead of displaying them as production data", async () => {
    for (const payload of [
      { ...validPayload, fixture: true },
      { ...validPayload, demo: true, demoLabel: "Demo data: Coinbase" },
      { data: { ...validPayload.data, fixture: true } },
    ]) {
      const { fetchImpl } = mockFetch(() => jsonResponse(payload));
      const adapter = createCoinbaseQuoteAdapter({ fetchImpl });
      const error = await expectQuoteError(adapter.fetchQuote("BTC-USD"));
      expect(error.code).toBe("invalid_payload");
      expect(error.reason).toBe("schema_invalid");
      expect(error.retryable).toBe(false);
    }
  });

  it("rejects malformed JSON and oversized payloads", async () => {
    const malformed = createCoinbaseQuoteAdapter({
      fetchImpl: mockFetch(
        () =>
          new Response("{not valid json", {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ).fetchImpl,
    });
    const malformedError = await expectQuoteError(malformed.fetchQuote("BTC-USD"));
    expect(malformedError.code).toBe("invalid_payload");
    expect(malformedError.reason).toBe("malformed_json");

    const oversized = createCoinbaseQuoteAdapter({
      fetchImpl: mockFetch(
        () =>
          new Response(`{"data":{"amount":"${"9".repeat(70_000)}"}}`, {
            status: 200,
          }),
      ).fetchImpl,
    });
    const oversizedError = await expectQuoteError(oversized.fetchQuote("BTC-USD"));
    expect(oversizedError.code).toBe("invalid_payload");
    expect(oversizedError.reason).toBe("response_too_large");
  });

  it("maps HTTP failures and rate limits explicitly", async () => {
    const serverError = createCoinbaseQuoteAdapter({
      fetchImpl: mockFetch(() => jsonResponse({ error: "down" }, 503)).fetchImpl,
    });
    const serverErrorResult = await expectQuoteError(serverError.fetchQuote("BTC-USD"));
    expect(serverErrorResult.code).toBe("provider_http_error");
    expect(serverErrorResult.reason).toBe("http_status");
    expect(serverErrorResult.httpStatus).toBe(503);
    expect(serverErrorResult.retryable).toBe(true);

    const notFound = createCoinbaseQuoteAdapter({
      fetchImpl: mockFetch(() => jsonResponse({ error: "missing" }, 404)).fetchImpl,
    });
    const notFoundResult = await expectQuoteError(notFound.fetchQuote("BTC-USD"));
    expect(notFoundResult.httpStatus).toBe(404);
    expect(notFoundResult.retryable).toBe(false);

    const rateLimited = createCoinbaseQuoteAdapter({
      fetchImpl: mockFetch(() =>
        jsonResponse({ error: "slow down" }, 429, { "retry-after": "7" }),
      ).fetchImpl,
    });
    const rateLimitedResult = await expectQuoteError(rateLimited.fetchQuote("BTC-USD"));
    expect(rateLimitedResult.code).toBe("rate_limited");
    expect(rateLimitedResult.reason).toBe("rate_limited");
    expect(rateLimitedResult.httpStatus).toBe(429);
    expect(rateLimitedResult.retryable).toBe(true);
    expect(rateLimitedResult.retryAfterMs).toBe(7_000);
  });

  it("maps network errors and timeouts without leaking raw error details", async () => {
    const networkSecret = "synthetic-network-detail-must-not-leak";
    const network = createCoinbaseQuoteAdapter({
      fetchImpl: mockFetch(() => {
        throw new TypeError(networkSecret);
      }).fetchImpl,
    });
    const networkError = await expectQuoteError(network.fetchQuote("BTC-USD"));
    expect(networkError.code).toBe("network_error");
    expect(networkError.reason).toBe("network_error");
    expect(networkError.retryable).toBe(true);
    expect(networkError.message).not.toContain(networkSecret);

    const timeout = createCoinbaseQuoteAdapter({
      fetchImpl: mockFetch(() => {
        const error = new Error("synthetic timeout");
        error.name = "TimeoutError";
        throw error;
      }).fetchImpl,
    });
    const timeoutError = await expectQuoteError(timeout.fetchQuote("BTC-USD"));
    expect(timeoutError.code).toBe("timeout");
    expect(timeoutError.reason).toBe("timeout");
    expect(timeoutError.retryable).toBe(true);
  });

  it("performs a real HTTP fixture fetch and enforces the request timeout", async () => {
    const server = createServer((request, response) => {
      if (request.url === "/v2/prices/BTC-USD/spot") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(validPayload));
        return;
      }
      if (request.url === "/slow/v2/prices/BTC-USD/spot") {
        // Intentionally never responds; the adapter timeout must abort.
        return;
      }
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "not found" }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) {
      throw new Error("fixture server did not bind");
    }
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const adapter = createCoinbaseQuoteAdapter({ baseUrl });
    const quote = await adapter.fetchQuote("BTC-USD");
    expect(quote.price).toBe("96123.45");

    const slowAdapter = createCoinbaseQuoteAdapter({
      baseUrl: `${baseUrl}/slow`,
      timeoutMs: 100,
    });
    const timeoutError = await expectQuoteError(slowAdapter.fetchQuote("BTC-USD"));
    expect(timeoutError.code).toBe("timeout");
    expect(timeoutError.retryable).toBe(true);
  });
});
