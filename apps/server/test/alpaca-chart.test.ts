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
  createTestVaultWithAlpacaCredentials,
} from "./support/market-data-fixtures.js";
import { createMemoryWatchlistStore } from "./support/watchlist-fixtures.js";
import {
  ALPACA_CHART_PAGE_LIMIT,
  alpacaChartAggregationMetadata,
  buildAlpacaChartBarsUrl,
  fetchAlpacaChartHistory,
  parseAlpacaChartBarsPage,
} from "../src/marketdata/alpaca.js";
import { MarketProviderError } from "../src/marketdata/errors.js";
import { MarketDataService } from "../src/marketdata/service.js";
import type { ProviderTransport } from "../src/provider/transport.js";
import type { AlpacaFeed } from "../src/marketdata/config.js";

const ADMIN_EMAIL = "operator-alpaca@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};
const ALPACA_KEY = "synthetic-alpaca-key-for-chart-tests";
const ALPACA_SECRET = "synthetic-alpaca-secret-for-chart-tests";

function instrument(symbol: string): MarketInstrumentDefinition {
  const entry = catalogInstrumentFor(symbol);
  if (entry === null) {
    throw new Error(`Missing test instrument ${symbol}`);
  }
  return entry;
}

const credentials = { apiKey: ALPACA_KEY, apiSecret: ALPACA_SECRET };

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

async function createAlpacaHarness(options: {
  readonly withCredentials?: boolean;
  readonly alpacaFeed?: AlpacaFeed;
  readonly wrapTransport?: (base: ProviderTransport) => ProviderTransport;
  readonly fixtureOptions?: Parameters<typeof createMarketFixtureTransport>[0];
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
  const fixture = createMarketFixtureTransport(options.fixtureOptions);
  const transport =
    options.wrapTransport === undefined
      ? fixture.transport
      : options.wrapTransport(fixture.transport);
  const vaultMaterial =
    options.withCredentials === true
      ? createTestVaultWithAlpacaCredentials(ALPACA_KEY, ALPACA_SECRET)
      : null;
  const material = createTestKeyringMaterial(1, [1]);
  const vaultStore =
    vaultMaterial === null
      ? createMemorySecretVaultStore()
      : vaultMaterial.vaultStore;
  const keyringJson =
    vaultMaterial === null ? material.json : vaultMaterial.keyringJson;
  const marketDataService = new MarketDataService({
    clock,
    logger,
    transport,
    vaultStore,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: keyringReader(keyringJson),
    ...(options.alpacaFeed === undefined
      ? {}
      : { alpacaFeed: options.alpacaFeed }),
  });
  const app = buildServer({
    authStore,
    authConfig: testAuthConfig(),
    vaultStore,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: keyringReader(keyringJson),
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

describe("Alpaca chart adapter contract", () => {
  it("paginates validated deep 1h bars beyond the provider page size and builds deterministic aggregation metadata", async () => {
    const fixture = createMarketFixtureTransport({ alpacaPageSize: 299 });
    const result = await fetchAlpacaChartHistory({
      transport: fixture.transport,
      baseUrl: "https://data.alpaca.markets",
      credentials,
      instrument: instrument("AAPL"),
      timeframe: "1h",
      rangePreset: "3M",
      fetchedAtMs: Date.parse(MARKET_TEST_NOW),
    });
    expect(result).toMatchObject({
      timeframe: "1h",
      rangePreset: "3M",
      requestedBars: 2_160,
      returnedBars: 2_160,
      truncated: false,
      feed: "iex",
      aggregation: {
        aggregated: false,
        sourceTimeframe: "1h",
        providerGranularitySeconds: 3_600,
        label: "Alpaca IEX 1h bars",
      },
    });
    expect(result.snapshot).toMatchObject({
      source: "alpaca",
      venue: "Alpaca",
      symbol: "AAPL",
      timeframe: "1h",
      precision: 2,
      tickSize: "0.01",
      delayTier: "real-time",
    });
    expect(result.snapshot.bars).toHaveLength(2_160);
    expect(findBarGaps(result.snapshot.bars, "1h")).toEqual([]);
    expect(result.snapshot.bars.at(-1)?.close).toBe("228.60");
    expect(result.snapshot.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(result.pageCount).toBeGreaterThan(4);
    const barRequests = fixture.requests.filter((request) =>
      request.url.includes("/v2/stocks/AAPL/bars"),
    );
    expect(barRequests.length).toBe(result.pageCount);
    for (const request of barRequests) {
      const parsed = new URL(request.url);
      expect(parsed.searchParams.get("timeframe")).toBe("1Hour");
      expect(parsed.searchParams.get("limit")).toBe(
        String(ALPACA_CHART_PAGE_LIMIT),
      );
      expect(parsed.searchParams.get("feed")).toBe("iex");
      expect(parsed.searchParams.get("start")).not.toBeNull();
      expect(parsed.searchParams.get("end")).not.toBeNull();
      expect(request.headers["APCA-API-KEY-ID"]).toBe(ALPACA_KEY);
      expect(request.headers["APCA-API-SECRET-KEY"]).toBe(ALPACA_SECRET);
    }
    expect(
      barRequests.some(
        (request) => new URL(request.url).searchParams.get("page_token") === "299",
      ),
    ).toBe(true);
  });

  it("supports direct 5m/15m/1d timeframes, daily range history and delayed feed labels", async () => {
    const fixture = createMarketFixtureTransport();
    const daily = await fetchAlpacaChartHistory({
      transport: fixture.transport,
      baseUrl: "https://data.alpaca.markets",
      credentials,
      instrument: instrument("SPY"),
      timeframe: "1d",
      rangePreset: "3M",
      fetchedAtMs: Date.parse(MARKET_TEST_NOW),
    });
    expect(daily.returnedBars).toBe(90);
    expect(daily.snapshot.bars.every((bar) => bar.timestampMs % 86_400_000 === 0)).toBe(
      true,
    );
    expect(daily.snapshot.bars.at(-1)?.close).toBe("594.50");
    expect(daily.aggregation.label).toBe("Alpaca IEX 1d bars");

    const fiveMinute = await fetchAlpacaChartHistory({
      transport: fixture.transport,
      baseUrl: "https://data.alpaca.markets",
      credentials,
      instrument: instrument("MSFT"),
      timeframe: "5m",
      rangePreset: "1D",
      fetchedAtMs: Date.parse(MARKET_TEST_NOW),
    });
    expect(fiveMinute.returnedBars).toBe(288);
    expect(findBarGaps(fiveMinute.snapshot.bars, "5m")).toEqual([]);
    expect(fiveMinute.snapshot.bars.at(-1)?.close).toBe("421.00");

    const fifteenMinute = await fetchAlpacaChartHistory({
      transport: fixture.transport,
      baseUrl: "https://data.alpaca.markets",
      credentials,
      instrument: instrument("NVDA"),
      timeframe: "15m",
      rangePreset: "1D",
      fetchedAtMs: Date.parse(MARKET_TEST_NOW),
    });
    expect(fifteenMinute.returnedBars).toBe(96);
    expect(fifteenMinute.aggregation.label).toBe("Alpaca IEX 15m bars");

    const delayed = await fetchAlpacaChartHistory({
      transport: fixture.transport,
      baseUrl: "https://data.alpaca.markets",
      credentials,
      instrument: instrument("AAPL"),
      timeframe: "1h",
      rangePreset: "1W",
      fetchedAtMs: Date.parse(MARKET_TEST_NOW),
      feed: "delayed_sip",
    });
    expect(delayed.snapshot.delayTier).toBe("delayed");
    expect(delayed.aggregation.label).toBe("Alpaca SIP 15m delayed 1h bars");
    expect(new URL(fixture.requests.at(-1)?.url ?? "").searchParams.get("feed")).toBe(
      "delayed_sip",
    );
  });

  it("bounds oversized ranges honestly with truncated coverage metadata", async () => {
    const fixture = createMarketFixtureTransport();
    const result = await fetchAlpacaChartHistory({
      transport: fixture.transport,
      baseUrl: "https://data.alpaca.markets",
      credentials,
      instrument: instrument("AAPL"),
      timeframe: "5m",
      rangePreset: "1M",
      fetchedAtMs: Date.parse(MARKET_TEST_NOW),
    });
    expect(result.requestedBars).toBe(8_640);
    expect(result.returnedBars).toBe(5_000);
    expect(result.truncated).toBe(true);
    expect(findBarGaps(result.snapshot.bars, "5m")).toEqual([]);
    expect(result.snapshot.bars.at(-1)?.close).toBe("228.60");
  });

  it("rejects unsupported timeframes, malformed pages, repeated tokens and corrupt bars", async () => {
    const fixture = createMarketFixtureTransport();
    await expect(
      fetchAlpacaChartHistory({
        transport: fixture.transport,
        baseUrl: "https://data.alpaca.markets",
        credentials,
        instrument: instrument("AAPL"),
        timeframe: "4h",
        rangePreset: "1M",
        fetchedAtMs: Date.parse(MARKET_TEST_NOW),
      }),
    ).rejects.toMatchObject({
      code: "unsupported_timeframe",
      reason: "unsupported_timeframe",
      retryable: false,
    });
    expect(fixture.requests).toHaveLength(0);

    const parsePage = (payload: unknown) =>
      parseAlpacaChartBarsPage(payload, {
        instrument: instrument("AAPL"),
        timeframe: "1h",
        fetchedAtMs: Date.parse(MARKET_TEST_NOW),
        delayTier: "real-time",
      });
    expect(() => parsePage(null)).toThrow(MarketProviderError);
    expect(() =>
      parsePage({ symbol: "MSFT", bars: [], next_page_token: null }),
    ).toThrowError(expect.objectContaining({ reason: "symbol_mismatch" }));
    expect(() =>
      parsePage({ symbol: "AAPL", bars: [], next_page_token: 123 }),
    ).toThrowError(expect.objectContaining({ reason: "schema_invalid" }));
    expect(() =>
      parsePage({ symbol: "AAPL", bars: "nope", next_page_token: null }),
    ).toThrowError(expect.objectContaining({ reason: "schema_invalid" }));
    expect(parsePage({ symbol: "AAPL", bars: [], next_page_token: null })).toEqual({
      snapshot: null,
      nextPageToken: null,
    });

    const validPage = {
      symbol: "AAPL",
      stage: "valid",
      bars: [
        {
          t: "2026-12-25T08:00:00.000Z",
          o: 225,
          h: 226,
          l: 224,
          c: 225.5,
          v: 100,
        },
        {
          t: "2026-12-25T09:00:00.000Z",
          o: 225.5,
          h: 229.1,
          l: 225,
          c: 228.6,
          v: 120,
        },
      ],
      next_page_token: null,
    };
    const duplicate = structuredClone(validPage);
    duplicate.bars[1]!.t = duplicate.bars[0]!.t;
    expect(() => parsePage(duplicate)).toThrowError(
      expect.objectContaining({ reason: "duplicate_timestamp" }),
    );
    const outOfOrder = structuredClone(validPage);
    outOfOrder.bars.reverse();
    expect(() => parsePage(outOfOrder)).toThrowError(
      expect.objectContaining({ reason: "non_monotonic_timestamp" }),
    );
    const ohlc = structuredClone(validPage);
    ohlc.bars[0]!.h = 1;
    expect(() => parsePage(ohlc)).toThrowError(
      expect.objectContaining({ reason: "high_below_open_close" }),
    );
    const precision = structuredClone(validPage);
    precision.bars[0]!.c = 225.555;
    expect(() => parsePage(precision)).toThrowError(
      expect.objectContaining({ reason: "price_precision_exceeded" }),
    );
    const negativeVolume = structuredClone(validPage);
    negativeVolume.bars[0]!.v = -1;
    expect(() => parsePage(negativeVolume)).toThrowError(
      expect.objectContaining({ reason: "negative_volume" }),
    );

    const emptyFirst = createMarketFixtureTransport();
    await expect(
      fetchAlpacaChartHistory({
        transport: {
          request: () => Promise.resolve({ status: 200, body: { symbol: "AAPL", bars: [], next_page_token: null } }),
        },
        baseUrl: "https://data.alpaca.markets",
        credentials,
        instrument: instrument("AAPL"),
        timeframe: "1h",
        rangePreset: "1M",
        fetchedAtMs: Date.parse(MARKET_TEST_NOW),
      }),
    ).rejects.toMatchObject({ reason: "empty_series" });

    const repeatedToken = await fetchAlpacaChartHistory({
      transport: {
        request: () =>
          Promise.resolve({
            status: 200,
            body: { ...validPage, next_page_token: "same-token" },
          }),
      },
      baseUrl: "https://data.alpaca.markets",
      credentials,
      instrument: instrument("AAPL"),
      timeframe: "1h",
      rangePreset: "1M",
      fetchedAtMs: Date.parse(MARKET_TEST_NOW),
    }).catch((error: unknown) => error);
    expect(repeatedToken).toMatchObject({
      code: "invalid_payload",
      reason: "schema_invalid",
    });

    const emptyContinuation = await fetchAlpacaChartHistory({
      transport: {
        request: (request) => {
          const parsed = new URL(request.url);
          if (parsed.searchParams.get("page_token") === "next") {
            return Promise.resolve({
              status: 200,
              body: { symbol: "AAPL", bars: [], next_page_token: "again" },
            });
          }
          return Promise.resolve({
            status: 200,
            body: { ...validPage, next_page_token: "next" },
          });
        },
      },
      baseUrl: "https://data.alpaca.markets",
      credentials,
      instrument: instrument("AAPL"),
      timeframe: "1h",
      rangePreset: "1M",
      fetchedAtMs: Date.parse(MARKET_TEST_NOW),
    }).catch((error: unknown) => error);
    expect(emptyContinuation).toMatchObject({
      code: "invalid_payload",
      reason: "schema_invalid",
    });
    expect(emptyFirst.requests).toHaveLength(0);

    expect(
      buildAlpacaChartBarsUrl("https://data.alpaca.markets/", "AAPL", {
        timeframe: "1h",
        startMs: Date.parse("2026-12-25T08:00:00.000Z"),
        endMs: Date.parse("2026-12-25T10:00:00.000Z"),
        limit: 10,
        pageToken: "abc",
      }),
    ).toContain("page_token=abc");
    expect(alpacaChartAggregationMetadata("1d", "sip").label).toBe(
      "Alpaca SIP 1d bars",
    );
  });

  it("maps credential, rate-limit, feed-tier and invalid payload failures without leaking secrets", async () => {
    const unauthorized = createMarketFixtureTransport();
    unauthorized.setFailure("alpaca", { status: 401 });
    const unauthorizedError = await fetchAlpacaChartHistory({
      transport: unauthorized.transport,
      baseUrl: "https://data.alpaca.markets",
      credentials,
      instrument: instrument("AAPL"),
      timeframe: "1h",
      rangePreset: "1W",
      fetchedAtMs: Date.parse(MARKET_TEST_NOW),
    }).catch((error: unknown) => error);
    expect(unauthorizedError).toMatchObject({
      code: "invalid_credentials",
      reason: "unauthorized",
      retryable: false,
    });
    expect(String(unauthorizedError)).not.toContain(ALPACA_KEY);
    expect(String(unauthorizedError)).not.toContain(ALPACA_SECRET);

    const rateLimited = createMarketFixtureTransport();
    rateLimited.setFailure("alpaca", {
      status: 429,
      headers: { "retry-after": "7" },
    });
    const rateLimitError = await fetchAlpacaChartHistory({
      transport: rateLimited.transport,
      baseUrl: "https://data.alpaca.markets",
      credentials,
      instrument: instrument("AAPL"),
      timeframe: "1h",
      rangePreset: "1W",
      fetchedAtMs: Date.parse(MARKET_TEST_NOW),
    }).catch((error: unknown) => error);
    expect(rateLimitError).toMatchObject({
      code: "rate_limited",
      reason: "rate_limited",
      retryable: true,
      retryAfterMs: 7_000,
    });

    const sipForbidden = createMarketFixtureTransport();
    sipForbidden.setFailure("alpaca", { status: 403 });
    const feedError = await fetchAlpacaChartHistory({
      transport: sipForbidden.transport,
      baseUrl: "https://data.alpaca.markets",
      credentials,
      instrument: instrument("AAPL"),
      timeframe: "1h",
      rangePreset: "1W",
      fetchedAtMs: Date.parse(MARKET_TEST_NOW),
      feed: "sip",
    }).catch((error: unknown) => error);
    expect(feedError).toMatchObject({
      code: "provider_http_error",
      reason: "feed_unavailable",
      retryable: false,
    });
    expect(String(feedError)).toContain("IEX");

    const invalid = createMarketFixtureTransport();
    invalid.setFailure("alpaca", { invalid: true });
    const invalidError = await fetchAlpacaChartHistory({
      transport: invalid.transport,
      baseUrl: "https://data.alpaca.markets",
      credentials,
      instrument: instrument("AAPL"),
      timeframe: "1h",
      rangePreset: "1W",
      fetchedAtMs: Date.parse(MARKET_TEST_NOW),
    }).catch((error: unknown) => error);
    expect(invalidError).toMatchObject({
      code: "invalid_payload",
      reason: "schema_invalid",
    });
    expect(JSON.stringify(invalidError)).not.toContain("fixture-payload-marker");
  });
});

describe("Alpaca chart routes and service validation", () => {
  it("serves validated Alpaca 1h/1d history with venue, feed, precision and freshness metadata", async () => {
    const harness = await createAlpacaHarness({ withCredentials: true });
    const response = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1M",
      headers: { cookie: harness.cookie },
    });
    expect(response.statusCode).toBe(200);
    const body = chartHistoryResponseSchema.parse(response.json());
    expect(body).toMatchObject({
      status: "ready",
      symbol: "AAPL",
      name: "Apple",
      assetClass: "us_equity",
      precision: 2,
      currency: "USD",
      tickSize: "0.01",
      timeframe: "1h",
      source: "alpaca",
      sourceLabel: "Alpaca IEX",
      venue: "Alpaca",
      delayTier: "real-time",
      freshness: "live",
      asOf: "2026-12-25T10:00:00.000Z",
      fetchedAt: "2026-12-25T10:00:00.000Z",
      staleAfterMs: 3_660_000,
      aggregation: {
        aggregated: false,
        sourceTimeframe: "1h",
        providerGranularitySeconds: 3_600,
        label: "Alpaca IEX 1h bars",
      },
      coverage: {
        rangePreset: "1M",
        requestedBars: 720,
        returnedBars: 720,
        truncated: false,
      },
      error: null,
    });
    expect(body.bars).toHaveLength(720);
    expect(body.bars.at(-1)).toMatchObject({
      close: "228.60",
      high: "229.10",
      low: "223.50",
    });
    expect(findBarGaps(body.bars, "1h")).toEqual([]);
    expect(body.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(response.body).not.toContain(ALPACA_KEY);
    expect(response.body).not.toContain(ALPACA_SECRET);
    expect(harness.logs.join("\n")).not.toContain(ALPACA_KEY);
    expect(harness.logs.join("\n")).not.toContain(ALPACA_SECRET);

    const dailyResponse = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=SPY&timeframe=1d&range=3M",
      headers: { cookie: harness.cookie },
    });
    expect(dailyResponse.statusCode).toBe(200);
    const daily = chartHistoryResponseSchema.parse(dailyResponse.json());
    expect(daily).toMatchObject({
      symbol: "SPY",
      assetClass: "us_etf",
      timeframe: "1d",
      source: "alpaca",
      venue: "Alpaca",
      precision: 2,
      coverage: { requestedBars: 90, returnedBars: 90, truncated: false },
      aggregation: { label: "Alpaca IEX 1d bars" },
    });
    expect(daily.bars.at(-1)?.close).toBe("594.50");
  });

  it("labels delayed-feed history as delayed and keeps cached bars stale after provider errors", async () => {
    const delayedHarness = await createAlpacaHarness({
      withCredentials: true,
      alpacaFeed: "delayed_sip",
    });
    const delayed = await delayedHarness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1W",
      headers: { cookie: delayedHarness.cookie },
    });
    expect(delayed.statusCode).toBe(200);
    expect(chartHistoryResponseSchema.parse(delayed.json())).toMatchObject({
      sourceLabel: "Alpaca SIP 15m delayed",
      delayTier: "delayed",
      freshness: "delayed",
      aggregation: { label: "Alpaca SIP 15m delayed 1h bars" },
    });
    const delayedStreamMetadata = await delayedHarness.service.getChartLatestSnapshot(
      instrument("AAPL"),
      "1h",
    );
    expect(delayedStreamMetadata.snapshot.delayTier).toBe("delayed");

    const harness = await createAlpacaHarness({ withCredentials: true });
    const live = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1W",
      headers: { cookie: harness.cookie },
    });
    expect(live.statusCode).toBe(200);
    const liveBody = chartHistoryResponseSchema.parse(live.json());
    expect(liveBody.freshness).toBe("live");

    harness.fixture.setFailure("alpaca", { status: 503 });
    const stale = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1W",
      headers: { cookie: harness.cookie },
    });
    expect(stale.statusCode).toBe(200);
    const staleBody = chartHistoryResponseSchema.parse(stale.json());
    expect(staleBody).toMatchObject({
      freshness: "stale",
      snapshotId: liveBody.snapshotId,
      error: {
        code: "provider_http_error",
        reason: "http_status",
        retryable: true,
      },
    });
    expect(staleBody.bars).toEqual(liveBody.bars);

    harness.fixture.setFailure("alpaca", null);
    const recovered = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1W",
      headers: { cookie: harness.cookie },
    });
    expect(recovered.statusCode).toBe(200);
    expect(chartHistoryResponseSchema.parse(recovered.json()).freshness).toBe("live");

    const feedGapHarness = await createAlpacaHarness({
      withCredentials: true,
      alpacaFeed: "sip",
      wrapTransport: (base) => ({
        async request(input) {
          if (
            input.url.includes("/v2/stocks/") &&
            new URL(input.url).searchParams.get("feed") === "sip"
          ) {
            return { status: 403, body: { message: "not entitled" } };
          }
          return base.request(input);
        },
      }),
    });
    const feedGap = await feedGapHarness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1W",
      headers: { cookie: feedGapHarness.cookie },
    });
    expect(feedGap.statusCode).toBe(502);
    const feedGapBody = feedGap.json<{ error: { message: string } }>();
    expect(feedGapBody).toMatchObject({
      error: {
        code: "provider_http_error",
        reason: "feed_unavailable",
        retryable: false,
      },
    });
    expect(feedGapBody.error.message).toContain("IEX");
  });

  it("returns explicit settings gaps, unsupported timeframes, rate limits and invalid-payload errors", async () => {
    const harness = await createAlpacaHarness({ withCredentials: true });

    const unsupported = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=AAPL&timeframe=4h&range=1M",
      headers: { cookie: harness.cookie },
    });
    expect(unsupported.statusCode).toBe(400);
    const unsupportedBody = unsupported.json<{ error: { message: string } }>();
    expect(unsupportedBody).toMatchObject({
      error: {
        code: "unsupported_timeframe",
        reason: "unsupported_timeframe",
        retryable: false,
      },
    });
    expect(unsupportedBody.error.message).toContain("5m, 15m, 1h, 1d");
    expect(harness.fixture.requests).toHaveLength(0);

    const unsupportedStream = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/stream?symbol=AAPL&timeframe=4h",
      headers: { cookie: harness.cookie },
    });
    expect(unsupportedStream.statusCode).toBe(400);
    expect(unsupportedStream.json()).toMatchObject({
      error: { code: "unsupported_timeframe" },
    });

    harness.fixture.setFailure("alpaca", {
      status: 429,
      headers: { "retry-after": "7" },
    });
    const limited = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=MSFT&timeframe=1h&range=1W",
      headers: { cookie: harness.cookie },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toBe("7");
    expect(limited.json()).toMatchObject({
      error: {
        code: "rate_limited",
        reason: "rate_limited",
        retryable: true,
        retryAfterSeconds: 7,
      },
    });

    harness.fixture.setFailure("alpaca", { status: 401 });
    const invalidKey = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=MSFT&timeframe=1h&range=1W",
      headers: { cookie: harness.cookie },
    });
    expect(invalidKey.statusCode).toBe(502);
    expect(invalidKey.json()).toMatchObject({
      error: {
        code: "invalid_credentials",
        reason: "unauthorized",
        retryable: false,
      },
    });
    expect(invalidKey.body).not.toContain(ALPACA_KEY);
    expect(invalidKey.body).not.toContain(ALPACA_SECRET);

    harness.fixture.setFailure("alpaca", { invalid: true });
    const invalid = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=MSFT&timeframe=1h&range=1W",
      headers: { cookie: harness.cookie },
    });
    expect(invalid.statusCode).toBe(502);
    expect(invalid.json()).toMatchObject({
      error: { code: "invalid_payload", reason: "schema_invalid", retryable: false },
    });
    expect(invalid.body).not.toContain("fixture-payload-marker");
    expect(harness.logs.join("\n")).not.toContain("fixture-payload-marker");

    const missingKey = await createAlpacaHarness();
    const missing = await missingKey.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1M",
      headers: { cookie: missingKey.cookie },
    });
    expect(missing.statusCode).toBe(409);
    const missingBody = missing.json<{ error: { message: string } }>();
    expect(missingBody).toMatchObject({
      error: {
        code: "missing_credentials",
        reason: "not_configured",
        retryable: false,
      },
    });
    expect(missingBody.error.message).toContain("Settings");
    expect(missingKey.fixture.requests).toHaveLength(0);

    const locked = new MarketDataService({
      clock: () => new Date(MARKET_TEST_NOW),
      logger: createLogger({
        level: "silent",
        destination: { write: () => undefined },
      }),
      transport: missingKey.fixture.transport,
      vaultStore: createMemorySecretVaultStore(),
      vaultKeyFile: "/run/secrets/test_keyring",
      readKeyFile: () => "{invalid-vault-keyring",
    });
    const lockedResult = await locked.getChartHistory(
      instrument("AAPL"),
      "1h",
      { rangePreset: "1W" },
    );
    expect(lockedResult).toMatchObject({
      ok: false,
      error: { code: "vault_locked", retryable: false },
    });
  });

  it("includes US equities/ETFs in symbol search with metadata, provider gaps and partial Coinbase failures", async () => {
    const harness = await createAlpacaHarness({ withCredentials: true });
    const search = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/symbols?query=spy",
      headers: { cookie: harness.cookie },
    });
    expect(search.statusCode).toBe(200);
    const body = chartSymbolSearchResponseSchema.parse(search.json());
    expect(body).toMatchObject({
      query: "spy",
      source: "alpaca",
      venue: "Alpaca",
      error: null,
      providers: [
        { id: "coinbase", venue: "Coinbase", state: "ready", error: null },
        { id: "alpaca", venue: "Alpaca", state: "ready", error: null },
      ],
    });
    expect(body.symbols[0]).toEqual({
      symbol: "SPY",
      name: "SPDR S&P 500 ETF Trust",
      base: "SPY",
      quote: "USD",
      assetClass: "us_etf",
      precision: 2,
      currency: "USD",
      tickSize: "0.01",
      source: "alpaca",
      venue: "Alpaca",
      delayTier: "real-time",
      supportedTimeframes: ["5m", "15m", "1h", "1d"],
      tradable: true,
    });

    const mixed = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/symbols?query=a&limit=50",
      headers: { cookie: harness.cookie },
    });
    const mixedBody = chartSymbolSearchResponseSchema.parse(mixed.json());
    expect(mixedBody.source).toBe("mixed");
    expect(mixedBody.venue).toBe("Multiple venues");
    expect(mixedBody.symbols.some((entry) => entry.source === "coinbase")).toBe(
      true,
    );
    expect(mixedBody.symbols.some((entry) => entry.source === "alpaca")).toBe(
      true,
    );

    harness.fixture.setFailure("coinbase", { invalid: true });
    const partial = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/symbols?query=aapl",
      headers: { cookie: harness.cookie },
    });
    expect(partial.statusCode).toBe(200);
    const partialBody = chartSymbolSearchResponseSchema.parse(partial.json());
    expect(partialBody.symbols[0]?.symbol).toBe("AAPL");
    expect(partialBody.error).toMatchObject({
      code: "invalid_payload",
      reason: "schema_invalid",
    });
    const coinbaseProvider = partialBody.providers.find(
      (provider) => provider.id === "coinbase",
    );
    expect(coinbaseProvider).toMatchObject({
      id: "coinbase",
      venue: "Coinbase",
      state: "gap",
      error: { code: "invalid_payload", reason: "schema_invalid" },
    });
    expect(partialBody.providers).toContainEqual({
      id: "alpaca",
      venue: "Alpaca",
      state: "ready",
      error: null,
    });
    expect(partial.body).not.toContain("fixture-payload-marker");

    const freshFailureHarness = await createAlpacaHarness({ withCredentials: true });
    freshFailureHarness.fixture.setFailure("coinbase", { invalid: true });
    const coinbaseOnlyFailure = await freshFailureHarness.app.inject({
      method: "GET",
      url: "/api/market/chart/symbols?query=btc",
      headers: { cookie: freshFailureHarness.cookie },
    });
    expect(coinbaseOnlyFailure.statusCode).toBe(502);
    expect(coinbaseOnlyFailure.json()).toMatchObject({
      error: { code: "invalid_payload", reason: "schema_invalid" },
    });
  });
});
