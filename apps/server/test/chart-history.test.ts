import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  catalogInstrumentFor,
  chartHistoryResponseSchema,
  chartSymbolSearchResponseSchema,
  createLogger,
  findBarGaps,
  type DestinationStream,
  type MarketInstrumentDefinition,
} from "@chartheart/shared";
import { buildServer } from "@chartheart/server";
import {
  createMemoryAuthStore,
  testAuthConfig,
  TEST_ORIGIN,
} from "./support/auth-fixtures.js";
import {
  createMemoryAuditStore,
  createMemorySecretVaultStore,
  createTestKeyringMaterial,
  keyringReader,
} from "./support/settings-fixtures.js";
import {
  MARKET_TEST_NOW,
  createMarketFixtureTransport,
} from "./support/market-data-fixtures.js";
import { createMemoryWatchlistStore } from "./support/watchlist-fixtures.js";
import { MarketDataService } from "../src/marketdata/service.js";
import type { ProviderTransport } from "../src/provider/transport.js";

const ADMIN_EMAIL = "operator-chart@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};

interface ChartHarness {
  readonly app: FastifyInstance;
  readonly service: MarketDataService;
  readonly fixture: ReturnType<typeof createMarketFixtureTransport>;
  readonly logs: string[];
  readonly cookie: string;
}

const harnesses: ChartHarness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.app.close();
  }
});

async function createHarness(options: {
  readonly wrapTransport?: (base: ProviderTransport) => ProviderTransport;
} = {}): Promise<ChartHarness> {
  const logs: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      logs.push(line);
    },
  };
  const logger = createLogger({ level: "info", destination });
  const clock = () => new Date(MARKET_TEST_NOW);
  const authStore = createMemoryAuthStore();
  const auditStore = createMemoryAuditStore();
  const watchlistStore = createMemoryWatchlistStore();
  const fixture = createMarketFixtureTransport();
  const material = createTestKeyringMaterial(1, [1]);
  const transport =
    options.wrapTransport === undefined
      ? fixture.transport
      : options.wrapTransport(fixture.transport);
  const marketDataService = new MarketDataService({
    clock,
    logger,
    transport,
    vaultStore: createMemorySecretVaultStore(),
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: keyringReader(material.json),
  });
  const app = buildServer({
    authStore,
    authConfig: testAuthConfig(),
    vaultStore: createMemorySecretVaultStore(),
    auditStore,
    clock,
    logger,
    databaseCheck: () => Promise.resolve(true),
    watchlistStore,
    marketDataService,
  });
  const setup = await app.inject({
    method: "POST",
    url: "/api/auth/setup",
    headers: MUTATION_HEADERS,
    payload: {
      setupToken: "test-setup-token-0123456789",
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
    },
  });
  expect(setup.statusCode).toBe(201);
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: MUTATION_HEADERS,
    payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(login.statusCode).toBe(200);
  const cookie = String(login.headers["set-cookie"] ?? "").split(";")[0] ?? "";
  const harness: ChartHarness = {
    app,
    service: marketDataService,
    fixture,
    logs,
    cookie,
  };
  harnesses.push(harness);
  return harness;
}

function instrument(symbol: string): MarketInstrumentDefinition {
  const value = catalogInstrumentFor(symbol);
  if (value === null) {
    throw new Error(`Missing test instrument ${symbol}`);
  }
  return value;
}

describe("Chart history route", () => {
  it("requires an Admin session and validates symbol, timeframe, range and limit parameters", async () => {
    const harness = await createHarness();
    const url = "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h";
    const unauthenticated = await harness.app.inject({ method: "GET", url });
    expect(unauthenticated.statusCode).toBe(401);
    expect(unauthenticated.json()).toMatchObject({
      error: { code: "unauthenticated" },
    });

    const missing = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars",
      headers: { cookie: harness.cookie },
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({
      error: { code: "validation_error" },
    });

    const invalid = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=not%20a%20symbol&timeframe=1h",
      headers: { cookie: harness.cookie },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({
      error: { code: "validation_error" },
    });

    const equity = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=SPY&timeframe=1h",
      headers: { cookie: harness.cookie },
    });
    expect(equity.statusCode).toBe(409);
    const equityBody = equity.json<{ error: { message: string } }>();
    expect(equityBody).toMatchObject({
      error: {
        code: "missing_credentials",
        reason: "not_configured",
      },
    });
    expect(equityBody.error.message).toContain(
      "Alpaca API key ID and API secret are not configured",
    );
    expect(equityBody.error.message).toContain("Settings");
    expect(equity.body).not.toContain('"bars":[');

    const timeframe = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1y",
      headers: { cookie: harness.cookie },
    });
    expect(timeframe.statusCode).toBe(400);
    expect(timeframe.json()).toMatchObject({
      error: { code: "unsupported_timeframe" },
    });

    for (const badQuery of [
      "range=2Y",
      "limit=0",
      "limit=5001",
      "limit=abc",
    ]) {
      const response = await harness.app.inject({
        method: "GET",
        url: `/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&${badQuery}`,
        headers: { cookie: harness.cookie },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        error: { code: "validation_error" },
      });
    }
    expect(harness.fixture.requests).toHaveLength(0);
  });

  it("returns validated deep BTC-USD 1h bars well beyond 300 with pagination, contiguous timestamps and snapshot identity", async () => {
    const harness = await createHarness();
    const response = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=1M",
      headers: { cookie: harness.cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = chartHistoryResponseSchema.parse(response.json());
    expect(body).toMatchObject({
      status: "ready",
      symbol: "BTC-USD",
      name: "Bitcoin",
      assetClass: "crypto",
      precision: 2,
      currency: "USD",
      tickSize: "0.01",
      timeframe: "1h",
      source: "coinbase",
      sourceLabel: "Coinbase",
      venue: "Coinbase",
      delayTier: "real-time",
      freshness: "live",
      asOf: "2026-12-25T10:00:00.000Z",
      fetchedAt: "2026-12-25T10:00:00.000Z",
      staleAfterMs: 3_630_000,
      dataOrigin: "provider",
      demoLabel: null,
      error: null,
      aggregation: {
        aggregated: false,
        sourceTimeframe: "1h",
        providerGranularitySeconds: 3_600,
        label: "Coinbase 1h candles",
      },
      coverage: {
        rangePreset: "1M",
        requestedBars: 720,
        returnedBars: 720,
        truncated: false,
      },
    });
    expect(body.bars).toHaveLength(720);
    expect(body.coverage.earliestTimestampMs).toBe(body.bars[0]?.timestampMs);
    expect(body.coverage.latestTimestampMs).toBe(body.bars.at(-1)?.timestampMs);
    expect(findBarGaps(body.bars, "1h")).toEqual([]);
    expect(body.bars.at(-1)).toMatchObject({
      high: "96500.00",
      low: "94500.00",
      close: "96123.45",
    });
    expect(body.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(body.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(JSON.stringify(body)).not.toContain(ADMIN_PASSWORD);

    const candleRequests = harness.fixture.requests.filter((request) =>
      request.url.includes("/candles"),
    );
    expect(candleRequests.length).toBeGreaterThanOrEqual(3);
    for (const request of candleRequests) {
      const parsed = new URL(request.url);
      expect(parsed.searchParams.get("granularity")).toBe("3600");
      expect(parsed.searchParams.get("start")).not.toBeNull();
      expect(parsed.searchParams.get("end")).not.toBeNull();
      const start = Date.parse(parsed.searchParams.get("start") ?? "");
      const end = Date.parse(parsed.searchParams.get("end") ?? "");
      expect(end).toBeGreaterThan(start);
      expect(end - start).toBeLessThanOrEqual(300 * 3_600_000);
    }
    expect(JSON.stringify(harness.logs)).not.toContain(ADMIN_PASSWORD);
  });

  it("loads 3M deep history and remains contiguous when each provider page returns only 299 candles", async () => {
    const trimmedPages: number[] = [];
    const harness = await createHarness({
      wrapTransport: (base) => ({
        async request(input) {
          const response = await base.request(input);
          if (
            input.url.includes("/candles") &&
            Array.isArray(response.body)
          ) {
            const length = response.body.length;
            trimmedPages.push(length);
            if (length > 299) {
              trimmedPages[trimmedPages.length - 1] = 299;
              return { ...response, body: response.body.slice(0, 299) };
            }
          }
          return response;
        },
      }),
    });
    const result = await harness.service.getChartHistory(
      instrument("BTC-USD"),
      "1h",
      { rangePreset: "3M" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.history.bars).toHaveLength(2_160);
    expect(result.history.coverage).toMatchObject({
      rangePreset: "3M",
      requestedBars: 2_160,
      returnedBars: 2_160,
      truncated: false,
    });
    expect(findBarGaps(result.history.bars, "1h")).toEqual([]);
    expect(trimmedPages.length).toBeGreaterThan(4);
    expect(trimmedPages.some((length) => length === 299)).toBe(true);
    expect(result.history.bars.at(-1)?.close).toBe("96123.45");
    expect(result.history.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("returns explicit partial coverage when the provider has no deeper history", async () => {
    let candlePages = 0;
    const harness = await createHarness({
      wrapTransport: (base) => ({
        async request(input) {
          if (input.url.includes("/candles")) {
            candlePages += 1;
            if (candlePages > 1) {
              return { status: 200, body: [] };
            }
          }
          return base.request(input);
        },
      }),
    });
    const result = await harness.service.getChartHistory(
      instrument("BTC-USD"),
      "1h",
      { rangePreset: "1M" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.history.bars).toHaveLength(300);
    expect(result.history.coverage).toMatchObject({
      rangePreset: "1M",
      requestedBars: 720,
      returnedBars: 300,
      truncated: false,
    });
    expect(findBarGaps(result.history.bars, "1h")).toEqual([]);
    expect(result.history.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("supports deterministic aggregation for derived timeframes and provider granularities for direct ones", async () => {
    const harness = await createHarness();
    const oneHourResponse = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=1M",
      headers: { cookie: harness.cookie },
    });
    expect(oneHourResponse.statusCode).toBe(200);
    const oneHour = chartHistoryResponseSchema.parse(oneHourResponse.json());

    const fourHourResponse = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=4h&range=1M",
      headers: { cookie: harness.cookie },
    });
    expect(fourHourResponse.statusCode).toBe(200);
    const fourHour = chartHistoryResponseSchema.parse(fourHourResponse.json());
    expect(fourHour).toMatchObject({
      timeframe: "4h",
      freshness: "live",
      aggregation: {
        aggregated: true,
        sourceTimeframe: "1h",
        providerGranularitySeconds: 3_600,
        label: "Aggregated from Coinbase 1h candles",
      },
      coverage: {
        rangePreset: "1M",
        requestedBars: 180,
        returnedBars: 180,
        truncated: false,
      },
    });
    expect(fourHour.bars).toHaveLength(180);
    const earliestFourHour = fourHour.bars[0]?.timestampMs ?? 0;
    const sourceBars = oneHour.bars.filter(
      (bar) => bar.timestampMs >= earliestFourHour,
    );
    const firstBucket = sourceBars.slice(0, 4);
    expect(fourHour.bars[0]).toEqual({
      timestampMs: fourHour.bars[0]?.timestampMs,
      open: firstBucket[0]?.open,
      high: firstBucket
        .map((bar) => Number(bar.high))
        .reduce((max, value) => Math.max(max, value), 0)
        .toFixed(2),
      low: firstBucket
        .map((bar) => Number(bar.low))
        .reduce((min, value) => Math.min(min, value), Number.POSITIVE_INFINITY)
        .toFixed(2),
      close: firstBucket[3]?.close,
      volume: String(
        firstBucket.reduce((sum, bar) => sum + Number(bar.volume), 0),
      ),
    });
    expect(fourHour.bars.at(-1)?.close).toBe("96123.45");

    const sixHourResponse = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=6h&range=1M",
      headers: { cookie: harness.cookie },
    });
    expect(sixHourResponse.statusCode).toBe(200);
    const sixHour = chartHistoryResponseSchema.parse(sixHourResponse.json());
    expect(sixHour).toMatchObject({
      timeframe: "6h",
      aggregation: {
        aggregated: false,
        sourceTimeframe: "6h",
        providerGranularitySeconds: 21_600,
        label: "Coinbase 6h candles",
      },
    });
    expect(sixHour.bars).toHaveLength(120);
    expect(
      harness.fixture.requests.some(
        (request) =>
          request.url.includes("/candles") &&
          request.url.includes("granularity=21600"),
      ),
    ).toBe(true);

    for (const [timeframe, expectedBars, label] of [
      ["2h", 360, "Aggregated from Coinbase 1h candles"],
      ["12h", 60, "Aggregated from Coinbase 1h candles"],
    ] as const) {
      const response = await harness.app.inject({
        method: "GET",
        url: `/api/market/chart/bars?symbol=BTC-USD&timeframe=${timeframe}&range=1M`,
        headers: { cookie: harness.cookie },
      });
      expect(response.statusCode).toBe(200);
      const parsed = chartHistoryResponseSchema.parse(response.json());
      expect(parsed.bars).toHaveLength(expectedBars);
      expect(parsed.aggregation).toMatchObject({
        aggregated: true,
        sourceTimeframe: "1h",
        label,
      });
    }

    const fiveMinuteResponse = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=5m&range=1W",
      headers: { cookie: harness.cookie },
    });
    expect(fiveMinuteResponse.statusCode).toBe(200);
    const fiveMinute = chartHistoryResponseSchema.parse(fiveMinuteResponse.json());
    expect(fiveMinute.bars).toHaveLength(2_016);
    expect(fiveMinute.aggregation).toMatchObject({
      aggregated: false,
      sourceTimeframe: "5m",
      providerGranularitySeconds: 300,
    });
    expect(
      harness.fixture.requests.some((request) =>
        request.url.includes("granularity=300"),
      ),
    ).toBe(true);
  });

  it("bounds oversized ranges honestly with truncated coverage metadata", async () => {
    const harness = await createHarness();
    const response = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=5m&range=1M",
      headers: { cookie: harness.cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = chartHistoryResponseSchema.parse(response.json());
    expect(body.bars).toHaveLength(5_000);
    expect(body.coverage).toMatchObject({
      rangePreset: "1M",
      requestedBars: 8_640,
      returnedBars: 5_000,
      truncated: true,
    });
    expect(findBarGaps(body.bars, "5m")).toEqual([]);
    expect(body.bars.at(-1)?.close).toBe("96123.45");
  });

  it("searches Coinbase products, rejects corrupt product payloads and charts discovered products", async () => {
    const harness = await createHarness();
    const unauth = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/symbols?query=btc",
    });
    expect(unauth.statusCode).toBe(401);

    const ltc = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/symbols?query=ltc",
      headers: { cookie: harness.cookie },
    });
    expect(ltc.statusCode).toBe(200);
    const ltcBody = chartSymbolSearchResponseSchema.parse(ltc.json());
    expect(ltcBody).toMatchObject({
      query: "ltc",
      source: "coinbase",
      venue: "Coinbase",
      fetchedAt: "2026-12-25T10:00:00.000Z",
      truncated: false,
      error: null,
      providers: [
        { id: "coinbase", venue: "Coinbase", state: "ready", error: null },
        {
          id: "alpaca",
          venue: "Alpaca",
          state: "gap",
          error: {
            code: "missing_credentials",
            reason: "not_configured",
            retryable: false,
          },
        },
      ],
    });
    expect(ltcBody.symbols[0]).toEqual({
      symbol: "LTC-USD",
      name: "Litecoin",
      base: "LTC",
      quote: "USD",
      assetClass: "crypto",
      precision: 2,
      currency: "USD",
      tickSize: "0.01",
      source: "coinbase",
      venue: "Coinbase",
      delayTier: "real-time",
      supportedTimeframes: ["5m", "15m", "1h", "2h", "4h", "6h", "12h", "1d"],
      tradable: true,
    });

    const equitySearch = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/symbols?query=aapl",
      headers: { cookie: harness.cookie },
    });
    expect(equitySearch.statusCode).toBe(200);
    const equityBody = chartSymbolSearchResponseSchema.parse(
      equitySearch.json(),
    );
    expect(equityBody).toMatchObject({
      query: "aapl",
      source: "alpaca",
      venue: "Alpaca",
      error: null,
      providers: [
        { id: "coinbase", venue: "Coinbase", state: "ready", error: null },
        {
          id: "alpaca",
          venue: "Alpaca",
          state: "gap",
          error: { code: "missing_credentials" },
        },
      ],
    });
    expect(equityBody.symbols[0]).toMatchObject({
      symbol: "AAPL",
      name: "Apple",
      base: "AAPL",
      quote: "USD",
      assetClass: "us_equity",
      source: "alpaca",
      venue: "Alpaca",
      delayTier: "real-time",
      precision: 2,
      currency: "USD",
      tickSize: "0.01",
      supportedTimeframes: ["5m", "15m", "1h", "1d"],
    });

    const mixedSearch = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/symbols?query=a&limit=50",
      headers: { cookie: harness.cookie },
    });
    expect(mixedSearch.statusCode).toBe(200);
    const mixedBody = chartSymbolSearchResponseSchema.parse(mixedSearch.json());
    expect(mixedBody.source).toBe("mixed");
    expect(mixedBody.venue).toBe("Multiple venues");
    expect(
      mixedBody.symbols.some((entry) => entry.symbol === "AAPL"),
    ).toBe(true);
    expect(
      mixedBody.symbols.some((entry) => entry.source === "coinbase"),
    ).toBe(true);
    const emptyMixed = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/symbols?limit=50",
      headers: { cookie: harness.cookie },
    });
    const emptyMixedBody = chartSymbolSearchResponseSchema.parse(
      emptyMixed.json(),
    );
    expect(emptyMixedBody.source).toBe("mixed");
    expect(
      emptyMixedBody.symbols.some((entry) => entry.symbol === "AAPL"),
    ).toBe(true);
    expect(
      emptyMixedBody.symbols.some((entry) => entry.symbol === "BTC-USD"),
    ).toBe(true);

    const link = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/symbols?query=LINK&limit=5",
      headers: { cookie: harness.cookie },
    });
    expect(link.statusCode).toBe(200);
    const linkBody = chartSymbolSearchResponseSchema.parse(link.json());
    expect(linkBody.symbols.map((entry) => entry.symbol)).toEqual(["LINK-USD"]);
    expect(linkBody.symbols[0]?.name).toBe("Chainlink");

    const majors = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/symbols?limit=2",
      headers: { cookie: harness.cookie },
    });
    expect(majors.statusCode).toBe(200);
    const majorsBody = chartSymbolSearchResponseSchema.parse(majors.json());
    expect(majorsBody.symbols.map((entry) => entry.symbol)).toEqual([
      "BTC-USD",
      "ETH-USD",
    ]);
    expect(majorsBody.truncated).toBe(true);

    for (const [badUrl, code] of [
      ["/api/market/chart/symbols?query=" + "x".repeat(65), "validation_error"],
      ["/api/market/chart/symbols?limit=0", "validation_error"],
      ["/api/market/chart/symbols?limit=51", "validation_error"],
    ] as const) {
      const bad = await harness.app.inject({
        method: "GET",
        url: badUrl,
        headers: { cookie: harness.cookie },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toMatchObject({ error: { code } });
    }

    const ltcChart = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=LTC-USD&timeframe=1h&range=1W",
      headers: { cookie: harness.cookie },
    });
    expect(ltcChart.statusCode).toBe(200);
    const ltcChartBody = chartHistoryResponseSchema.parse(ltcChart.json());
    expect(ltcChartBody).toMatchObject({
      symbol: "LTC-USD",
      name: "Litecoin",
      timeframe: "1h",
      precision: 2,
      currency: "USD",
      tickSize: "0.01",
      freshness: "live",
      coverage: {
        rangePreset: "1W",
        requestedBars: 168,
        returnedBars: 168,
        truncated: false,
      },
    });
    expect(ltcChartBody.bars.at(-1)?.close).toBe("104.25");
    expect(findBarGaps(ltcChartBody.bars, "1h")).toEqual([]);

    const unknownProduct = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=DOGE-USD&timeframe=1h&range=1W",
      headers: { cookie: harness.cookie },
    });
    expect(unknownProduct.statusCode).toBe(404);
    expect(unknownProduct.json()).toMatchObject({
      error: { code: "unsupported_symbol" },
    });

    const corruptHarness = await createHarness();
    corruptHarness.fixture.setFailure("coinbase", { invalid: true });
    const corrupt = await corruptHarness.app.inject({
      method: "GET",
      url: "/api/market/chart/symbols?query=btc",
      headers: { cookie: corruptHarness.cookie },
    });
    expect(corrupt.statusCode).toBe(502);
    expect(corrupt.json()).toMatchObject({
      error: { code: "invalid_payload", reason: "schema_invalid" },
    });
    expect(corrupt.body).not.toContain("fixture-payload-marker");
    expect(
      corruptHarness.logs.some((line) =>
        line.includes("marketdata.chart.symbol_search_error"),
      ),
    ).toBe(true);
  });

  it("reports explicit provider failures and labels cached bars stale instead of live", async () => {
    const failureHarness = await createHarness();
    failureHarness.fixture.setFailure("coinbase", { status: 503 });
    const failed = await failureHarness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=1M",
      headers: { cookie: failureHarness.cookie },
    });
    expect(failed.statusCode).toBe(503);
    const failedBody = failed.json<{
      error: {
        code: string;
        reason: string;
        message: string;
        retryable: boolean;
      };
    }>();
    expect(failedBody).toMatchObject({
      error: {
        code: "provider_http_error",
        reason: "http_status",
        retryable: true,
      },
    });
    expect(failedBody.error.message).toContain("HTTP 503");
    expect(failedBody.error.message).not.toContain("96123.45");
    expect(failureHarness.fixture.requests).toHaveLength(1);
    expect(
      failureHarness.logs.some((line) =>
        line.includes("marketdata.chart.provider_error"),
      ),
    ).toBe(true);
    expect(failureHarness.logs.join("\n")).not.toContain(ADMIN_PASSWORD);

    failureHarness.fixture.setFailure("coinbase", { invalid: true });
    const invalid = await failureHarness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=1M",
      headers: { cookie: failureHarness.cookie },
    });
    expect(invalid.statusCode).toBe(502);
    const invalidBody = invalid.json<{
      error: { code: string; retryable: boolean };
    }>();
    expect(invalidBody).toMatchObject({
      error: { code: "invalid_payload", retryable: false },
    });
    expect(invalid.body).not.toContain("fixture-payload-marker");

    const harness = await createHarness();
    const live = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=1M",
      headers: { cookie: harness.cookie },
    });
    expect(live.statusCode).toBe(200);
    const liveBody = chartHistoryResponseSchema.parse(live.json());
    expect(liveBody.freshness).toBe("live");
    expect(liveBody.bars).toHaveLength(720);

    harness.fixture.setFailure("coinbase", { status: 503 });
    const stale = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=1M",
      headers: { cookie: harness.cookie },
    });
    expect(stale.statusCode).toBe(200);
    const staleBody = chartHistoryResponseSchema.parse(stale.json());
    expect(staleBody.freshness).toBe("stale");
    expect(staleBody.error).toMatchObject({
      code: "provider_http_error",
      reason: "http_status",
      retryable: true,
    });
    expect(staleBody.bars.at(-1)?.close).toBe("96123.45");
    expect(staleBody.snapshotId).toBe(liveBody.snapshotId);
    expect(staleBody.bars).toHaveLength(720);

    harness.fixture.setFailure("coinbase", null);
    const recovered = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=1M",
      headers: { cookie: harness.cookie },
    });
    expect(recovered.statusCode).toBe(200);
    const recoveredBody = chartHistoryResponseSchema.parse(recovered.json());
    expect(recoveredBody.freshness).toBe("live");
    expect(recoveredBody.error).toBeNull();
    expect(
      harness.logs.some(
        (line) =>
          line.includes("marketdata.provider_error") ||
          line.includes("marketdata.chart.provider_error"),
      ),
    ).toBe(true);
  });

  it("requires Alpaca credentials in Settings for catalog equities and never calls the provider without them", async () => {
    const harness = await createHarness();
    const spy = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=SPY&timeframe=1h&range=1M",
      headers: { cookie: harness.cookie },
    });
    expect(spy.statusCode).toBe(409);
    const spyBody = spy.json<{ error: { message: string } }>();
    expect(spyBody).toMatchObject({
      error: {
        code: "missing_credentials",
        reason: "not_configured",
      },
    });
    expect(spyBody.error.message).toContain("Add them in Settings");
    expect(spy.body).not.toContain('"bars"');
    expect(harness.fixture.requests).toHaveLength(0);

    const aapl = await harness.service.resolveChartInstrument("AAPL");
    expect(aapl.ok).toBe(true);
    if (aapl.ok) {
      expect(aapl.instrument).toMatchObject({
        symbol: "AAPL",
        source: "alpaca",
        assetClass: "us_equity",
      });
    }
  });
});
