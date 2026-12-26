import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresAuditStore,
  createPostgresAuthStore,
  createPostgresSecretVaultStore,
  createPostgresWatchlistStore,
  runMigrations,
  type DatabaseClient,
  type DatabasePool,
} from "@chartheart/db";
import { buildServer } from "@chartheart/server";
import {
  SESSION_COOKIE_NAME,
  createLogger,
  marketSnapshotResponseSchema,
  watchlistResponseSchema,
  type DestinationStream,
} from "@chartheart/shared";
import { TEST_ORIGIN, testAuthConfig } from "./support/auth-fixtures.js";
import {
  createTestKeyringMaterial,
  keyringReader,
} from "./support/settings-fixtures.js";
import {
  MARKET_TEST_NOW,
  createMarketFixtureTransport,
} from "./support/market-data-fixtures.js";
import { MarketDataService } from "../src/marketdata/service.js";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;
const ADMIN_EMAIL = "operator-market-pg@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};

interface Harness {
  readonly app: FastifyInstance;
  readonly logs: string[];
  readonly cookie: string;
  readonly csrf: string;
}

const harnesses: Harness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.app.close();
  }
});

describe.skipIf(databaseUrl === undefined)("Market snapshot and watchlist against real Postgres", () => {
  let pool: DatabasePool;
  let lockPool: DatabasePool;
  let lockClient: DatabaseClient;

  beforeAll(async () => {
    if (databaseUrl === undefined) {
      return;
    }
    lockPool = createDatabasePool(databaseUrl, { max: 1 });
    lockClient = await lockPool.connect();
    await lockClient.query("SELECT pg_advisory_lock(20261225, 25)");
    pool = createDatabasePool(databaseUrl, { max: 4 });
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool?.end();
    if (lockClient !== undefined) {
      await lockClient.query("SELECT pg_advisory_unlock(20261225, 25)");
      lockClient.release();
    }
    await lockPool?.end();
  });

  beforeEach(async () => {
    if (databaseUrl === undefined) {
      return;
    }
    await pool.query(
      "TRUNCATE sessions, admin_users, login_throttles, vault_secrets, provider_configs, audit_events, watchlist_symbols CASCADE",
    );
  });

  async function createHarness(options: { readonly setupAdmin?: boolean } = {}): Promise<Harness> {
    const logs: string[] = [];
    const destination: DestinationStream = {
      write(line: string): void {
        logs.push(line);
      },
    };
    const logger = createLogger({ level: "info", destination });
    const material = createTestKeyringMaterial(1, [1]);
    const vaultStore = createPostgresSecretVaultStore(pool);
    const readKeyFile = keyringReader(material.json);
    const fixture = createMarketFixtureTransport();
    const marketDataService = new MarketDataService({
      clock: () => new Date(MARKET_TEST_NOW),
      logger,
      transport: fixture.transport,
      vaultStore,
      vaultKeyFile: "/run/secrets/test_keyring",
      readKeyFile,
    });
    const app = buildServer({
      authStore: createPostgresAuthStore(pool),
      authConfig: testAuthConfig(),
      vaultStore,
      auditStore: createPostgresAuditStore(pool),
      watchlistStore: createPostgresWatchlistStore(pool),
      marketDataService,
      vaultKeyFile: "/run/secrets/test_keyring",
      readKeyFile,
      clock: () => new Date(MARKET_TEST_NOW),
      logger,
      databaseCheck: async () => {
        await pool.query("SELECT 1");
        return true;
      },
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
    if (options.setupAdmin !== false) {
      expect(setup.statusCode).toBe(201);
    } else {
      expect(setup.statusCode).toBe(409);
    }
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: MUTATION_HEADERS,
      payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    const cookie = String(login.headers["set-cookie"] ?? "").split(";")[0] ?? "";
    expect(cookie.startsWith(`${SESSION_COOKIE_NAME}=`)).toBe(true);
    const harness: Harness = {
      app,
      logs,
      cookie,
      csrf: login.json<{ csrfToken: string }>().csrfToken,
    };
    harnesses.push(harness);
    return harness;
  }

  function mutationHeaders(harness: Harness): Record<string, string> {
    return {
      ...MUTATION_HEADERS,
      cookie: harness.cookie,
      "x-csrf-token": harness.csrf,
    };
  }

  it("persists watchlist symbols across app instances and records append-only audit events", async () => {
    if (databaseUrl === undefined) {
      return;
    }
    const first = await createHarness();
    const addBtc = await first.app.inject({
      method: "POST",
      url: "/api/market/watchlist",
      headers: mutationHeaders(first),
      payload: { symbol: "BTC-USD" },
    });
    expect(addBtc.statusCode).toBe(201);
    expect(watchlistResponseSchema.parse(addBtc.json()).items[0]).toMatchObject({
      symbol: "BTC-USD",
      price: "96123.45",
      source: "coinbase",
    });
    const addAapl = await first.app.inject({
      method: "POST",
      url: "/api/market/watchlist",
      headers: mutationHeaders(first),
      payload: { symbol: "AAPL" },
    });
    expect(addAapl.statusCode).toBe(201);

    const rows = await pool.query<{
      symbol: string;
      added_at: Date | string;
      added_by: string;
    }>("SELECT symbol, added_at, added_by FROM watchlist_symbols ORDER BY added_at, symbol");
    expect(rows.rows.map((row) => row.symbol)).toEqual(["AAPL", "BTC-USD"]);
    expect(rows.rows.every((row) => row.added_by === `admin:${ADMIN_EMAIL}`)).toBe(true);

    const snapshotResponse = await first.app.inject({
      method: "GET",
      url: "/api/market/snapshot",
      headers: { cookie: first.cookie },
    });
    expect(snapshotResponse.statusCode).toBe(200);
    const snapshot = marketSnapshotResponseSchema.parse(snapshotResponse.json());
    expect(
      snapshot.tiles.find((tile) => tile.id === "crypto_majors")?.components[0]
        ?.raw,
    ).toBe("96123.45");
    expect(
      snapshot.tiles.find((tile) => tile.id === "us_indices")?.gap,
    ).toContain("Alpaca API key ID and API secret are not configured");

    await first.app.close();
    harnesses.pop();

    const second = await createHarness({ setupAdmin: false });
    const persisted = await second.app.inject({
      method: "GET",
      url: "/api/market/watchlist",
      headers: { cookie: second.cookie },
    });
    expect(persisted.statusCode).toBe(200);
    const watchlist = watchlistResponseSchema.parse(persisted.json());
    expect(watchlist.items.map((item) => item.symbol)).toEqual([
      "AAPL",
      "BTC-USD",
    ]);
    expect(watchlist.items.find((item) => item.symbol === "AAPL")).toMatchObject({
      status: "gap",
      price: null,
      freshness: "missing",
    });

    const removed = await second.app.inject({
      method: "DELETE",
      url: "/api/market/watchlist/AAPL",
      headers: mutationHeaders(second),
    });
    expect(removed.statusCode).toBe(200);
    expect(
      watchlistResponseSchema.parse(removed.json()).items.map((item) => item.symbol),
    ).toEqual(["BTC-USD"]);

    const audits = await pool.query<{
      actor: string;
      action: string;
      outcome: string;
      metadata: Record<string, unknown>;
    }>(
      "SELECT actor, action, outcome, metadata FROM audit_events WHERE action NOT LIKE 'auth.%' ORDER BY occurred_at, action, metadata->>'symbol'",
    );
    expect(
      audits.rows.map((row) => [
        row.action,
        row.outcome,
        row.metadata.symbol,
      ]),
    ).toEqual([
      ["watchlist.symbol.added", "created", "AAPL"],
      ["watchlist.symbol.added", "created", "BTC-USD"],
      ["watchlist.symbol.removed", "deleted", "AAPL"],
    ]);
    await expect(
      pool.query("UPDATE audit_events SET outcome = 'tampered'"),
    ).rejects.toThrow(/append-only/i);
    await expect(pool.query("DELETE FROM audit_events")).rejects.toThrow(
      /append-only/i,
    );
    await expect(
      pool.query(
        "INSERT INTO watchlist_symbols (symbol, added_at, added_by) VALUES ('bad symbol', now(), 'x')",
      ),
    ).rejects.toThrow(/watchlist_symbols_symbol_check/);

    const secondMigrate = await runMigrations(pool);
    expect(secondMigrate.applied).toEqual([]);
  });
});
