import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  createLogger,
  marketSnapshotResponseSchema,
  topMoversResponseSchema,
  watchlistResponseSchema,
  type DestinationStream,
} from "@chartheart/shared";
import type { SecretVaultStore } from "@chartheart/db";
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
import { MarketDataService } from "../src/marketdata/service.js";

const ADMIN_EMAIL = "operator-market@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};

function syntheticSecret(label: string): string {
  return [label, randomUUID().replaceAll("-", "")].join("-");
}

interface RouteHarness {
  readonly app: FastifyInstance;
  readonly watchlistStore: ReturnType<typeof createMemoryWatchlistStore>;
  readonly auditStore: ReturnType<typeof createMemoryAuditStore>;
  readonly logs: string[];
  readonly requests: ReturnType<typeof createMarketFixtureTransport>["requests"];
  readonly cookie: string;
  readonly csrf: string;
  readonly apiKey: string | null;
  readonly apiSecret: string | null;
  authHeaders(extra?: Record<string, string>): Record<string, string>;
}

const harnesses: RouteHarness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.app.close();
  }
});

async function createHarness(options: { readonly withAlpaca?: boolean } = {}): Promise<RouteHarness> {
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
  const apiKey = syntheticSecret("synthetic-route-alpaca-key");
  const apiSecret = syntheticSecret("synthetic-route-alpaca-secret");
  let vaultStore: SecretVaultStore;
  let readKeyFile: (path: string) => string;
  if (options.withAlpaca === true) {
    const vault = createTestVaultWithAlpacaCredentials(apiKey, apiSecret);
    vaultStore = vault.vaultStore;
    readKeyFile = vault.readKeyFile;
  } else {
    const material = createTestKeyringMaterial(1, [1]);
    vaultStore = createMemorySecretVaultStore();
    readKeyFile = keyringReader(material.json);
  }
  const marketDataService = new MarketDataService({
    clock,
    logger,
    transport: fixture.transport,
    vaultStore,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile,
  });
  const app = buildServer({
    authStore,
    authConfig: testAuthConfig(),
    vaultStore,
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
  const csrf = login.json<{ csrfToken: string }>().csrfToken;
  auditStore.clear();
  const harness: RouteHarness = {
    app,
    watchlistStore,
    auditStore,
    logs,
    requests: fixture.requests,
    cookie,
    csrf,
    apiKey: options.withAlpaca === true ? apiKey : null,
    apiSecret: options.withAlpaca === true ? apiSecret : null,
    authHeaders(extra = {}) {
      return {
        ...MUTATION_HEADERS,
        cookie,
        "x-csrf-token": csrf,
        ...extra,
      };
    },
  };
  harnesses.push(harness);
  return harness;
}

describe("Market snapshot, movers and watchlist routes", () => {
  it("requires an Admin session and enforces Origin plus CSRF on watchlist mutations", async () => {
    const harness = await createHarness();
    for (const path of [
      "/api/market/snapshot",
      "/api/market/movers",
      "/api/market/watchlist",
    ]) {
      const response = await harness.app.inject({ method: "GET", url: path });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({
        error: { code: "unauthenticated" },
      });
    }
    const unauthMutation = await harness.app.inject({
      method: "POST",
      url: "/api/market/watchlist",
      headers: MUTATION_HEADERS,
      payload: { symbol: "BTC-USD" },
    });
    expect(unauthMutation.statusCode).toBe(401);
    const unauthDelete = await harness.app.inject({
      method: "DELETE",
      url: "/api/market/watchlist/BTC-USD",
      headers: MUTATION_HEADERS,
    });
    expect(unauthDelete.statusCode).toBe(401);

    const missingOrigin = await harness.app.inject({
      method: "POST",
      url: "/api/market/watchlist",
      headers: { cookie: harness.cookie, "x-csrf-token": harness.csrf },
      payload: { symbol: "BTC-USD" },
    });
    expect(missingOrigin.statusCode).toBe(403);
    expect(missingOrigin.json()).toMatchObject({
      error: { code: "forbidden_origin" },
    });

    const missingSecFetch = await harness.app.inject({
      method: "POST",
      url: "/api/market/watchlist",
      headers: {
        origin: TEST_ORIGIN,
        cookie: harness.cookie,
        "x-csrf-token": harness.csrf,
      },
      payload: { symbol: "BTC-USD" },
    });
    expect(missingSecFetch.statusCode).toBe(403);

    const missingCsrf = await harness.app.inject({
      method: "POST",
      url: "/api/market/watchlist",
      headers: { ...MUTATION_HEADERS, cookie: harness.cookie },
      payload: { symbol: "BTC-USD" },
    });
    expect(missingCsrf.statusCode).toBe(403);
    expect(missingCsrf.json()).toMatchObject({
      error: { code: "invalid_csrf_token" },
    });

    const invalidCsrf = await harness.app.inject({
      method: "DELETE",
      url: "/api/market/watchlist/BTC-USD",
      headers: {
        ...MUTATION_HEADERS,
        cookie: harness.cookie,
        "x-csrf-token": "wrong-csrf-token",
      },
    });
    expect(invalidCsrf.statusCode).toBe(403);
    expect(invalidCsrf.json()).toMatchObject({
      error: { code: "invalid_csrf_token" },
    });
    expect(harness.watchlistStore.snapshot()).toEqual([]);
    expect(harness.auditStore.snapshotEvents()).toEqual([]);

    const health = await harness.app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
  });

  it("serves validated snapshot, movers and an empty persisted watchlist", async () => {
    const harness = await createHarness();
    const snapshot = await harness.app.inject({
      method: "GET",
      url: "/api/market/snapshot",
      headers: { cookie: harness.cookie },
    });
    expect(snapshot.statusCode).toBe(200);
    const parsedSnapshot = marketSnapshotResponseSchema.parse(snapshot.json());
    expect(parsedSnapshot.tiles).toHaveLength(6);
    expect(
      parsedSnapshot.tiles.find((tile) => tile.id === "crypto_majors")?.state,
    ).toBe("ready");
    expect(
      parsedSnapshot.tiles.find((tile) => tile.id === "us_indices")?.state,
    ).toBe("gap");

    const movers = await harness.app.inject({
      method: "GET",
      url: "/api/market/movers",
      headers: { cookie: harness.cookie },
    });
    expect(movers.statusCode).toBe(200);
    const parsedMovers = topMoversResponseSchema.parse(movers.json());
    expect(parsedMovers.crypto.items.length).toBe(3);
    expect(parsedMovers.usLargeCaps.state).toBe("gap");
    expect(parsedMovers.usLargeCaps.items).toEqual([]);

    const watchlist = await harness.app.inject({
      method: "GET",
      url: "/api/market/watchlist",
      headers: { cookie: harness.cookie },
    });
    expect(watchlist.statusCode).toBe(200);
    const parsedWatchlist = watchlistResponseSchema.parse(watchlist.json());
    expect(parsedWatchlist.items).toEqual([]);
    expect(parsedWatchlist.availableSymbols).toHaveLength(27);
  });

  it("persists watchlist symbols with normalized symbols, CSRF-protected add/remove and audit records", async () => {
    const harness = await createHarness();
    const addBtc = await harness.app.inject({
      method: "POST",
      url: "/api/market/watchlist",
      headers: harness.authHeaders(),
      payload: { symbol: " btc-usd " },
    });
    expect(addBtc.statusCode).toBe(201);
    const afterBtc = watchlistResponseSchema.parse(addBtc.json());
    expect(afterBtc.items.map((item) => item.symbol)).toEqual(["BTC-USD"]);
    expect(afterBtc.items[0]).toMatchObject({
      symbol: "BTC-USD",
      status: "ready",
      precision: 2,
      price: "96123.45",
      changePercent: "1.18",
      dayRangeLow: "94500.00",
      dayRangeHigh: "96500.00",
      source: "coinbase",
      freshness: "live",
    });
    expect(afterBtc.items[0]?.sparkline.length).toBe(25);
    expect(harness.watchlistStore.snapshot().map((row) => row.symbol)).toEqual([
      "BTC-USD",
    ]);
    expect(harness.auditStore.snapshotEvents()).toMatchObject([
      {
        actor: `admin:${ADMIN_EMAIL}`,
        action: "watchlist.symbol.added",
        provider: null,
        outcome: "created",
        metadata: { symbol: "BTC-USD" },
      },
    ]);

    const duplicate = await harness.app.inject({
      method: "POST",
      url: "/api/market/watchlist",
      headers: harness.authHeaders(),
      payload: { symbol: "BTC-USD" },
    });
    expect(duplicate.statusCode).toBe(200);
    expect(harness.auditStore.snapshotEvents()).toHaveLength(1);

    const addAapl = await harness.app.inject({
      method: "POST",
      url: "/api/market/watchlist",
      headers: harness.authHeaders(),
      payload: { symbol: "AAPL" },
    });
    expect(addAapl.statusCode).toBe(201);
    const afterAapl = watchlistResponseSchema.parse(addAapl.json());
    expect(afterAapl.items.map((item) => item.symbol)).toEqual([
      "BTC-USD",
      "AAPL",
    ]);
    expect(afterAapl.items[1]).toMatchObject({
      symbol: "AAPL",
      status: "gap",
      price: null,
      changePercent: null,
      source: null,
      freshness: "missing",
    });
    expect(afterAapl.items[1]?.gap).toContain(
      "Alpaca API key ID and API secret are not configured",
    );

    for (const [payload, code] of [
      [{ symbol: "DOGE-USD" }, "unsupported_symbol"],
      [{}, "validation_error"],
      [{ symbol: "BTC-USD", extra: true }, "validation_error"],
      [{ symbol: "" }, "validation_error"],
    ] as const) {
      const response = await harness.app.inject({
        method: "POST",
        url: "/api/market/watchlist",
        headers: harness.authHeaders(),
        payload,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code } });
    }
    expect(harness.auditStore.snapshotEvents()).toHaveLength(2);

    const listed = await harness.app.inject({
      method: "GET",
      url: "/api/market/watchlist",
      headers: { cookie: harness.cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(
      watchlistResponseSchema
        .parse(listed.json())
        .items.map((item) => item.symbol),
    ).toEqual(["BTC-USD", "AAPL"]);

    const removed = await harness.app.inject({
      method: "DELETE",
      url: "/api/market/watchlist/btc-usd",
      headers: harness.authHeaders(),
    });
    expect(removed.statusCode).toBe(200);
    const afterRemove = watchlistResponseSchema.parse(removed.json());
    expect(afterRemove.items.map((item) => item.symbol)).toEqual(["AAPL"]);
    expect(harness.watchlistStore.snapshot().map((row) => row.symbol)).toEqual([
      "AAPL",
    ]);
    expect(harness.auditStore.snapshotEvents()).toMatchObject([
      {},
      {},
      {
        actor: `admin:${ADMIN_EMAIL}`,
        action: "watchlist.symbol.removed",
        provider: null,
        outcome: "deleted",
        metadata: { symbol: "BTC-USD" },
      },
    ]);

    const removeAgain = await harness.app.inject({
      method: "DELETE",
      url: "/api/market/watchlist/BTC-USD",
      headers: harness.authHeaders(),
    });
    expect(removeAgain.statusCode).toBe(200);
    expect(harness.auditStore.snapshotEvents()).toHaveLength(3);

    const badDelete = await harness.app.inject({
      method: "DELETE",
      url: "/api/market/watchlist/DOGE-USD",
      headers: harness.authHeaders(),
    });
    expect(badDelete.statusCode).toBe(400);
    expect(badDelete.json()).toMatchObject({
      error: { code: "unsupported_symbol" },
    });
  });

  it("returns validated Alpaca-backed data without leaking stored credentials in responses or logs", async () => {
    const harness = await createHarness({ withAlpaca: true });
    const add = await harness.app.inject({
      method: "POST",
      url: "/api/market/watchlist",
      headers: harness.authHeaders(),
      payload: { symbol: "AAPL" },
    });
    expect(add.statusCode).toBe(201);
    const addBody = watchlistResponseSchema.parse(add.json());
    expect(addBody.items[0]).toMatchObject({
      symbol: "AAPL",
      status: "ready",
      price: "228.60",
      source: "alpaca",
      freshness: "live",
    });

    const responses = await Promise.all([
      harness.app.inject({
        method: "GET",
        url: "/api/market/snapshot",
        headers: { cookie: harness.cookie },
      }),
      harness.app.inject({
        method: "GET",
        url: "/api/market/movers",
        headers: { cookie: harness.cookie },
      }),
      harness.app.inject({
        method: "GET",
        url: "/api/market/watchlist",
        headers: { cookie: harness.cookie },
      }),
    ]);
    for (const response of responses) {
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain(harness.apiKey ?? "");
      expect(response.body).not.toContain(harness.apiSecret ?? "");
    }
    const logs = harness.logs.join("\n");
    expect(logs).not.toContain(harness.apiKey ?? "");
    expect(logs).not.toContain(harness.apiSecret ?? "");
    expect(
      harness.requests.some(
        (request) =>
          request.headers["APCA-API-KEY-ID"] === harness.apiKey &&
          request.headers["APCA-API-SECRET-KEY"] === harness.apiSecret,
      ),
    ).toBe(true);
  });
});
