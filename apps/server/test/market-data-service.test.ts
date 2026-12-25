import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { SecretVaultStore } from "@chartheart/db";
import {
  MARKET_SURFACE_ERROR_CODES,
  createLogger,
  type DestinationStream,
  type MarketSnapshotResponse,
  type SnapshotTile,
} from "@chartheart/shared";
import { createMemorySecretVaultStore, createTestKeyringMaterial, keyringReader } from "./support/settings-fixtures.js";
import {
  MARKET_TEST_NOW,
  SPY_DAILY_CLOSES,
  createMarketFixtureTransport,
  createTestVaultWithAlpacaCredentials,
  type MarketFixtureTransport,
} from "./support/market-data-fixtures.js";
import { MarketDataService } from "../src/marketdata/service.js";
import type { ProviderTransport } from "../src/provider/transport.js";

function syntheticSecret(label: string): string {
  return [label, randomUUID().replaceAll("-", "")].join("-");
}

interface MutableClock {
  (): Date;
  set(iso: string): void;
  advance(ms: number): void;
}

function createClock(start = MARKET_TEST_NOW): MutableClock {
  let current = Date.parse(start);
  const clock = ((): Date => new Date(current)) as MutableClock;
  clock.set = (iso: string): void => {
    current = Date.parse(iso);
  };
  clock.advance = (ms: number): void => {
    current += ms;
  };
  return clock;
}

function expectedRealizedVol(closes: readonly string[]): string {
  const numeric = closes.map((entry) => Number(entry));
  const returns: number[] = [];
  for (let index = 1; index < numeric.length; index += 1) {
    returns.push(Math.log((numeric[index] ?? 0) / (numeric[index - 1] ?? 1)));
  }
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance =
    returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
    (returns.length - 1);
  return (Math.sqrt(variance) * Math.sqrt(252) * 100).toFixed(2);
}

interface ServiceHarness {
  readonly service: MarketDataService;
  readonly fixture: MarketFixtureTransport;
  readonly clock: MutableClock;
  readonly logs: string[];
  readonly apiKey: string | null;
  readonly apiSecret: string | null;
}

function createServiceHarness(options: {
  readonly withAlpaca?: boolean;
  readonly wrapTransport?: (base: ProviderTransport) => ProviderTransport;
} = {}): ServiceHarness {
  const fixture = createMarketFixtureTransport();
  const clock = createClock();
  const logs: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      logs.push(line);
    },
  };
  const logger = createLogger({ level: "info", destination });
  const apiKey = syntheticSecret("synthetic-alpaca-key-for-tests");
  const apiSecret = syntheticSecret("synthetic-alpaca-secret-for-tests");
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
  const transport =
    options.wrapTransport === undefined
      ? fixture.transport
      : options.wrapTransport(fixture.transport);
  const service = new MarketDataService({
    clock,
    logger,
    transport,
    vaultStore,
    vaultKeyFile: "/run/secrets/test_vault_keyring",
    readKeyFile,
  });
  return {
    service,
    fixture,
    clock,
    logs,
    apiKey: options.withAlpaca === true ? apiKey : null,
    apiSecret: options.withAlpaca === true ? apiSecret : null,
  };
}

function tileById(
  snapshot: MarketSnapshotResponse,
  id: SnapshotTile["id"],
): SnapshotTile {
  const tile = snapshot.tiles.find((entry) => entry.id === id);
  if (tile === undefined) {
    throw new Error(`Missing snapshot tile ${id}`);
  }
  return tile;
}

describe("MarketDataService snapshot, watchlist and top movers", () => {
  it("shows crypto and official macro values and explicit Alpaca key gaps when Alpaca is unconfigured", async () => {
    const harness = createServiceHarness();
    const snapshot = await harness.service.getSnapshot();
    expect(snapshot.tiles.map((tile) => tile.id)).toEqual([
      "us_indices",
      "crypto_majors",
      "us_10y",
      "dxy_proxy",
      "realized_volatility",
      "breadth",
    ]);

    for (const id of ["us_indices", "realized_volatility", "breadth"] as const) {
      const tile = tileById(snapshot, id);
      expect(tile).toMatchObject({
        state: "gap",
        components: [],
        source: null,
        freshness: "missing",
        error: { code: "missing_credentials", reason: "not_configured" },
      });
      expect(tile.gap).toContain("Alpaca API key ID and API secret are not configured");
    }

    const crypto = tileById(snapshot, "crypto_majors");
    expect(crypto).toMatchObject({
      state: "ready",
      source: "coinbase",
      sourceLabel: "Coinbase",
      venue: "Coinbase",
      delayTier: "real-time",
      freshness: "live",
      error: null,
    });
    expect(crypto.components).toHaveLength(4);
    expect(crypto.components[0]).toMatchObject({
      symbol: "BTC-USD",
      raw: "96123.45",
      precision: 2,
      unit: "USD",
      currency: "USD",
      changeAbsolute: "1123.45",
      changePercent: "1.18",
      source: "coinbase",
      sourceLabel: "Coinbase",
      delayTier: "real-time",
      freshness: "live",
      asOf: "2026-12-25T09:00:00.000Z",
      staleAfterMs: 3_630_000,
    });
    expect(crypto.components[3]).toMatchObject({
      symbol: "XRP-USD",
      raw: "2.3456",
      precision: 4,
      changeAbsolute: "-0.0544",
      changePercent: "-2.27",
    });

    const us10y = tileById(snapshot, "us_10y");
    expect(us10y).toMatchObject({
      state: "ready",
      source: "treasury",
      sourceLabel: "US Treasury",
      delayTier: "eod",
      freshness: "delayed",
      error: null,
    });
    expect(us10y.components[0]).toMatchObject({
      raw: "4.15",
      precision: 2,
      unit: "percent",
      asOf: "2026-12-24T00:00:00.000Z",
      freshness: "delayed",
    });

    const dxy = tileById(snapshot, "dxy_proxy");
    expect(dxy).toMatchObject({
      state: "ready",
      source: "fed_h10",
      sourceLabel: "Federal Reserve H.10",
      delayTier: "eod",
      freshness: "delayed",
    });
    expect(dxy.components[0]).toMatchObject({
      raw: "121.35",
      precision: 2,
      unit: "index",
      freshness: "delayed",
    });

    const movers = await harness.service.getTopMovers();
    expect(movers.crypto).toMatchObject({
      state: "ready",
      source: "coinbase",
      freshness: "live",
      covered: 4,
      universe: 4,
      error: null,
    });
    expect(movers.crypto.items.map((item) => item.symbol)).toEqual([
      "SOL-USD",
      "XRP-USD",
      "ETH-USD",
    ]);
    expect(movers.crypto.items[0]).toMatchObject({
      symbol: "SOL-USD",
      price: "174.50",
      changeAbsolute: "-5.5",
      changePercent: "-3.06",
      precision: 2,
    });
    expect(movers.usLargeCaps).toMatchObject({
      state: "gap",
      items: [],
      covered: 0,
      universe: 20,
      source: null,
      freshness: "missing",
      error: { code: "missing_credentials", reason: "not_configured" },
    });
    expect(movers.usLargeCaps.gap).toContain(
      "Alpaca API key ID and API secret are not configured",
    );

    const watchlist = await harness.service.getWatchlist([
      "BTC-USD",
      "AAPL",
      "XRP-USD",
    ]);
    expect(watchlist.availableSymbols).toHaveLength(27);
    expect(watchlist.items.map((item) => item.symbol)).toEqual([
      "BTC-USD",
      "AAPL",
      "XRP-USD",
    ]);
    const btc = watchlist.items[0]!;
    expect(btc).toMatchObject({
      status: "ready",
      price: "96123.45",
      precision: 2,
      tickSize: "0.01",
      changeAbsolute: "1123.45",
      changePercent: "1.18",
      dayRangeLow: "94500.00",
      dayRangeHigh: "96500.00",
      dayRangePositionPercent: "81.2",
      source: "coinbase",
      sourceLabel: "Coinbase",
      delayTier: "real-time",
      freshness: "live",
      error: null,
    });
    expect(btc.sparkline).toHaveLength(25);
    expect(btc.sparkline[0]).toEqual({
      timestamp: "2026-12-24T09:00:00.000Z",
      close: "95000.00",
    });
    expect(btc.sparkline.at(-1)?.close).toBe("96123.45");
    const aapl = watchlist.items[1]!;
    expect(aapl).toMatchObject({
      status: "gap",
      gap: "Alpaca API key ID and API secret are not configured. Add them in Settings to load US equities.",
      price: null,
      changePercent: null,
      dayRangeLow: null,
      dayRangeHigh: null,
      sparkline: [],
      source: null,
      freshness: "missing",
      error: { code: "missing_credentials", reason: "not_configured" },
    });
    const xrp = watchlist.items[2]!;
    expect(xrp).toMatchObject({
      status: "ready",
      price: "2.3456",
      precision: 4,
      changeAbsolute: "-0.0544",
      changePercent: "-2.27",
      dayRangeLow: "2.3000",
      dayRangeHigh: "2.4200",
      source: "coinbase",
      freshness: "live",
    });
  });

  it("uses validated Alpaca BYOK data for indices, realised volatility, breadth, watchlist equities and US movers", async () => {
    const harness = createServiceHarness({ withAlpaca: true });
    const snapshot = await harness.service.getSnapshot();
    const indices = tileById(snapshot, "us_indices");
    expect(indices).toMatchObject({
      state: "ready",
      source: "alpaca",
      sourceLabel: "Alpaca",
      delayTier: "real-time",
      freshness: "live",
      error: null,
    });
    expect(
      indices.components.map((component) => [
        component.symbol,
        component.raw,
        component.changePercent,
        component.source,
      ]),
    ).toEqual([
      ["SPY", "594.50", "0.76", "alpaca"],
      ["QQQ", "512.25", "0.44", "alpaca"],
      ["DIA", "433.10", "-0.44", "alpaca"],
    ]);

    const volatility = tileById(snapshot, "realized_volatility");
    expect(volatility).toMatchObject({
      state: "ready",
      source: "alpaca",
      sourceLabel: "Alpaca",
      delayTier: "eod",
      freshness: "delayed",
      error: null,
    });
    expect(volatility.components[0]).toMatchObject({
      symbol: "SPY_RV",
      raw: expectedRealizedVol(SPY_DAILY_CLOSES),
      precision: 2,
      unit: "percent",
    });

    const breadth = tileById(snapshot, "breadth");
    expect(breadth).toMatchObject({
      state: "ready",
      source: "alpaca",
      sourceLabel: "Alpaca",
      delayTier: "real-time",
      freshness: "live",
      detail: "11 advancing / 9 declining / 0 unchanged of 20 US large caps.",
      error: null,
    });
    expect(breadth.components[0]).toMatchObject({
      symbol: "US_LARGE_CAP_BREADTH",
      raw: "55.00",
      precision: 2,
      unit: "percent",
    });

    const movers = await harness.service.getTopMovers();
    expect(movers.usLargeCaps).toMatchObject({
      state: "ready",
      source: "alpaca",
      sourceLabel: "Alpaca",
      covered: 20,
      universe: 20,
      freshness: "live",
      error: null,
    });
    expect(
      movers.usLargeCaps.items.map((item) => [
        item.symbol,
        item.price,
        item.changePercent,
      ]),
    ).toEqual([
      ["NVDA", "145.50", "3.93"],
      ["TSLA", "410.40", "-2.29"],
      ["MSFT", "421.00", "-2.09"],
    ]);
    expect(movers.usLargeCaps.items[0]).toMatchObject({
      price: "145.50",
      changeAbsolute: "5.5",
      precision: 2,
      source: "alpaca",
      sourceLabel: "Alpaca",
      freshness: "live",
      delayTier: "real-time",
    });

    const watchlist = await harness.service.getWatchlist(["AAPL", "SPY"]);
    expect(watchlist.items[0]).toMatchObject({
      status: "ready",
      symbol: "AAPL",
      price: "228.60",
      precision: 2,
      changeAbsolute: "3.6",
      changePercent: "1.60",
      dayRangeLow: "223.50",
      dayRangeHigh: "229.10",
      source: "alpaca",
      sourceLabel: "Alpaca",
      delayTier: "real-time",
      freshness: "live",
      error: null,
    });
    expect(watchlist.items[0]?.sparkline).toHaveLength(25);
    expect(watchlist.items[1]).toMatchObject({
      symbol: "SPY",
      price: "594.50",
      changePercent: "0.76",
      source: "alpaca",
    });

    const haystack = JSON.stringify({ snapshot, movers, watchlist, logs: harness.logs });
    expect(haystack).not.toContain(harness.apiKey ?? "");
    expect(haystack).not.toContain(harness.apiSecret ?? "");
    expect(
      harness.fixture.requests.some(
        (request) =>
          request.url.startsWith("https://data.alpaca.markets/v2/stocks/snapshots") &&
          request.headers["APCA-API-KEY-ID"] === harness.apiKey,
      ),
    ).toBe(true);
  });

  it("handles sparse and completely missing Alpaca snapshots without fabricating movers or breadth", async () => {
    const sparseHarness = createServiceHarness({ withAlpaca: true });
    sparseHarness.fixture.setSparseAlpaca(true);
    const sparseSnapshot = await sparseHarness.service.getSnapshot();
    expect(tileById(sparseSnapshot, "us_indices")).toMatchObject({
      state: "gap",
      components: [],
      freshness: "missing",
      source: null,
    });
    expect(tileById(sparseSnapshot, "us_indices").gap).toContain(
      "Alpaca returned no validated US index proxy snapshots",
    );
    expect(tileById(sparseSnapshot, "breadth")).toMatchObject({
      state: "ready",
      freshness: "live",
    });
    expect(tileById(sparseSnapshot, "breadth").components[0]).toMatchObject({
      raw: "50.00",
    });
    expect(tileById(sparseSnapshot, "breadth").detail).toContain(
      "1 advancing / 1 declining",
    );
    expect(tileById(sparseSnapshot, "breadth").detail).toContain("2 validated");

    const sparseMovers = await sparseHarness.service.getTopMovers();
    expect(sparseMovers.usLargeCaps).toMatchObject({
      state: "ready",
      covered: 2,
      universe: 20,
      freshness: "live",
    });
    expect(sparseMovers.usLargeCaps.items.map((item) => item.symbol)).toEqual([
      "MSFT",
      "AAPL",
    ]);
    expect(sparseMovers.usLargeCaps.missingSymbols).toHaveLength(18);
    expect(sparseMovers.usLargeCaps.detail).toContain(
      "Partial coverage: 2 of 20 US large caps validated",
    );

    const emptyHarness = createServiceHarness({
      withAlpaca: true,
      wrapTransport: (base) => ({
        async request(input) {
          if (new URL(input.url).pathname === "/v2/stocks/snapshots") {
            return { status: 200, body: {} };
          }
          return base.request(input);
        },
      }),
    });
    const emptySnapshot = await emptyHarness.service.getSnapshot();
    expect(tileById(emptySnapshot, "us_indices")).toMatchObject({
      state: "gap",
      components: [],
      freshness: "missing",
    });
    expect(tileById(emptySnapshot, "breadth")).toMatchObject({
      state: "gap",
      components: [],
      freshness: "missing",
    });
    const emptyMovers = await emptyHarness.service.getTopMovers();
    expect(emptyMovers.usLargeCaps).toMatchObject({
      state: "gap",
      items: [],
      covered: 0,
      universe: 20,
      freshness: "missing",
    });
    expect(emptyMovers.usLargeCaps.gap).toContain(
      "Alpaca returned no validated US large-cap snapshots",
    );
  });

  it("labels cached values stale on provider failures, rejects invalid payloads and never fabricates zeros", async () => {
    const harness = createServiceHarness({ withAlpaca: true });
    const initialSnapshot = await harness.service.getSnapshot();
    const initialWatchlist = await harness.service.getWatchlist(["BTC-USD", "AAPL"]);
    const initialMovers = await harness.service.getTopMovers();
    expect(tileById(initialSnapshot, "crypto_majors").freshness).toBe("live");
    expect(initialWatchlist.items[0]?.freshness).toBe("live");
    expect(initialMovers.crypto.freshness).toBe("live");

    harness.fixture.setFailure("coinbase", { invalid: true });
    const staleSnapshot = await harness.service.getSnapshot();
    const staleCrypto = tileById(staleSnapshot, "crypto_majors");
    expect(staleCrypto).toMatchObject({
      state: "ready",
      freshness: "stale",
      error: { code: "invalid_payload", reason: "schema_invalid", retryable: false },
    });
    expect(staleCrypto.components[0]).toMatchObject({
      raw: "96123.45",
      freshness: "stale",
    });
    expect(JSON.stringify(staleSnapshot)).not.toContain("fixture-payload-marker");
    expect(JSON.stringify(staleSnapshot)).not.toContain("fixture-market-payload");

    const staleWatchlist = await harness.service.getWatchlist(["BTC-USD", "AAPL"]);
    expect(staleWatchlist.items[0]).toMatchObject({
      status: "ready",
      price: "96123.45",
      freshness: "stale",
      error: { code: "invalid_payload", reason: "schema_invalid" },
    });
    const staleMovers = await harness.service.getTopMovers();
    expect(staleMovers.crypto).toMatchObject({
      state: "ready",
      freshness: "stale",
      error: { code: "invalid_payload", reason: "schema_invalid" },
    });
    expect(staleMovers.crypto.items[0]?.freshness).toBe("stale");
    expect(staleMovers.crypto.items[0]?.price).toBe("174.50");

    harness.fixture.setFailure("coinbase", null);
    harness.fixture.setFailure("alpaca", { status: 503 });
    const alpacaStale = await harness.service.getSnapshot();
    expect(tileById(alpacaStale, "us_indices")).toMatchObject({
      state: "ready",
      freshness: "stale",
      error: {
        code: "provider_http_error",
        reason: "http_status",
        retryable: true,
      },
    });
    expect(tileById(alpacaStale, "us_indices").components[0]).toMatchObject({
      raw: "594.50",
      freshness: "stale",
    });
    expect(tileById(alpacaStale, "realized_volatility").freshness).toBe("stale");
    expect(tileById(alpacaStale, "breadth").freshness).toBe("stale");
    const alpacaStaleMovers = await harness.service.getTopMovers();
    expect(alpacaStaleMovers.usLargeCaps).toMatchObject({
      state: "ready",
      freshness: "stale",
      error: { code: "provider_http_error", reason: "http_status" },
    });
    expect(alpacaStaleMovers.usLargeCaps.items[0]?.symbol).toBe("NVDA");

    harness.fixture.setFailure("alpaca", null);
    harness.fixture.setFailure("treasury", { status: 503 });
    const treasuryStale = await harness.service.getSnapshot();
    expect(tileById(treasuryStale, "us_10y")).toMatchObject({
      state: "ready",
      freshness: "stale",
      error: { code: "provider_http_error", reason: "http_status" },
    });
    expect(tileById(treasuryStale, "us_10y").components[0]).toMatchObject({
      raw: "4.15",
      freshness: "stale",
    });

    harness.fixture.setFailure("treasury", null);
    harness.clock.advance(16_000);
    const aged = await harness.service.getSnapshot();
    expect(tileById(aged, "us_indices").freshness).toBe("stale");
    expect(tileById(aged, "crypto_majors").freshness).toBe("live");
    expect(tileById(aged, "us_10y").freshness).toBe("delayed");
  });

  it("returns explicit gaps with no values when a provider fails before any validated data exists", async () => {
    const harness = createServiceHarness();
    harness.fixture.setFailure("coinbase", { status: 503 });
    harness.fixture.setFailure("treasury", { status: 429 });
    harness.fixture.setFailure("fed_h10", { status: 503 });

    const snapshot = await harness.service.getSnapshot();
    for (const id of ["crypto_majors", "us_10y", "dxy_proxy"] as const) {
      const tile = tileById(snapshot, id);
      expect(tile).toMatchObject({
        state: "gap",
        components: [],
        freshness: "missing",
      });
      expect(typeof tile.gap).toBe("string");
      expect((tile.gap ?? "").length).toBeGreaterThan(0);
      expect(tile.components).toHaveLength(0);
      expect(tile.error).not.toBeNull();
    }
    expect(tileById(snapshot, "crypto_majors").error?.code).toBe(
      "provider_http_error",
    );
    expect(tileById(snapshot, "us_10y").error?.code).toBe("rate_limited");

    const watchlist = await harness.service.getWatchlist(["BTC-USD", "AAPL"]);
    expect(watchlist.items[0]).toMatchObject({
      status: "gap",
      price: null,
      changePercent: null,
      dayRangeLow: null,
      dayRangeHigh: null,
      sparkline: [],
      freshness: "missing",
    });
    expect(watchlist.items[0]?.error?.code).toBe("provider_http_error");

    const movers = await harness.service.getTopMovers();
    expect(movers.crypto).toMatchObject({
      state: "gap",
      items: [],
      covered: 0,
      freshness: "missing",
    });
    expect(movers.crypto.error?.code).toBe("provider_http_error");

    const snapshotText = JSON.stringify(snapshot);
    expect(snapshotText).not.toContain("nullable");
    for (const marker of MARKET_SURFACE_ERROR_CODES) {
      expect(marker.length).toBeGreaterThan(0);
    }
  });
});
