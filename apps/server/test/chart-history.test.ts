import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  chartHistoryResponseSchema,
  createLogger,
  type DestinationStream,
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

const ADMIN_EMAIL = "operator-chart@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};

interface ChartHarness {
  readonly app: FastifyInstance;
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

async function createHarness(): Promise<ChartHarness> {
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
  const marketDataService = new MarketDataService({
    clock,
    logger,
    transport: fixture.transport,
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
  const harness = { app, fixture, logs, cookie };
  harnesses.push(harness);
  return harness;
}

describe("Chart history route", () => {
  it("requires an Admin session and validates symbol and timeframe parameters", async () => {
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

    const unknown = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=DOGE-USD&timeframe=1h",
      headers: { cookie: harness.cookie },
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toMatchObject({
      error: { code: "validation_error" },
    });

    const equity = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=SPY&timeframe=1h",
      headers: { cookie: harness.cookie },
    });
    expect(equity.statusCode).toBe(404);
    expect(equity.json()).toMatchObject({
      error: { code: "unsupported_symbol" },
    });

    const timeframe = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1d",
      headers: { cookie: harness.cookie },
    });
    expect(timeframe.statusCode).toBe(400);
    expect(timeframe.json()).toMatchObject({
      error: { code: "unsupported_timeframe" },
    });
    expect(harness.fixture.requests).toHaveLength(0);
  });

  it("returns validated canonical BTC-USD 1h bars with source, venue, timeframe, freshness and snapshot identity", async () => {
    const harness = await createHarness();
    const response = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h",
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
      asOf: "2026-12-25T09:00:00.000Z",
      fetchedAt: "2026-12-25T10:00:00.000Z",
      staleAfterMs: 3_630_000,
      dataOrigin: "provider",
      demoLabel: null,
      error: null,
    });
    expect(body.bars).toHaveLength(25);
    expect(body.bars[0]).toMatchObject({
      open: "95000.00",
      close: "95000.00",
      low: "94500.00",
      volume: "100",
    });
    expect(body.bars.at(-1)).toMatchObject({
      open: "96076.64",
      high: "96500.00",
      low: "96076.64",
      close: "96123.45",
      volume: "124",
    });
    expect(body.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(body.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(JSON.stringify(body)).not.toContain(ADMIN_PASSWORD);
  });

  it("reports explicit provider failures and labels cached bars stale instead of live", async () => {
    const failureHarness = await createHarness();
    failureHarness.fixture.setFailure("coinbase", { status: 503 });
    const failed = await failureHarness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h",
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
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h",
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
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h",
      headers: { cookie: harness.cookie },
    });
    expect(live.statusCode).toBe(200);
    const liveBody = chartHistoryResponseSchema.parse(live.json());
    expect(liveBody.freshness).toBe("live");

    harness.fixture.setFailure("coinbase", { status: 503 });
    const stale = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h",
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

    harness.fixture.setFailure("coinbase", null);
    const recovered = await harness.app.inject({
      method: "GET",
      url: "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h",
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
});
