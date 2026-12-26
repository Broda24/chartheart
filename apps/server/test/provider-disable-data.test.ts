/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles */
import { describe, expect, it } from "vitest";
import { catalogInstrumentFor, createLogger } from "@chartheart/shared";
import {
  MarketDataService,
  MarketQuoteFeed,
  MacroRegimeService,
  createInMemoryControlStore,
} from "@chartheart/server";
import { parseMacroConfig } from "../src/macro/config.js";
import { DEFAULT_MACRO_SECRETS } from "../src/macro/types.js";
import {
  MARKET_TEST_NOW,
  createMarketFixtureTransport,
  createTestVaultWithAlpacaCredentials,
} from "./support/market-data-fixtures.js";
import { createMacroFixtureTransport } from "./support/macro-fixtures.js";

const silentLogger = createLogger({ level: "silent" });

function marketService(
  controlStore: ReturnType<typeof createInMemoryControlStore>,
): {
  readonly service: MarketDataService;
  readonly requests: ReturnType<typeof createMarketFixtureTransport>["requests"];
} {
  const fixture = createMarketFixtureTransport();
  const vault = createTestVaultWithAlpacaCredentials("synthetic-alpaca-key", "synthetic-alpaca-secret");
  const service = new MarketDataService({
    clock: () => new Date(MARKET_TEST_NOW),
    logger: silentLogger,
    transport: fixture.transport,
    vaultStore: vault.vaultStore,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: vault.readKeyFile,
    controlStore,
  });
  return { service, requests: fixture.requests };
}

describe("per-provider disable for market data, quote feed and macro refresh", () => {
  it("returns explicit provider_disabled gaps/errors and makes no network calls for disabled market providers", async () => {
    const controlStore = createInMemoryControlStore();
    await controlStore.setProviderDisabled({
      provider: "coinbase",
      disabled: true,
      updatedBy: "cli",
      now: MARKET_TEST_NOW,
    });
    const { service, requests } = marketService(controlStore);
    const snapshot = await service.getSnapshot();
    const crypto = snapshot.tiles.find((tile) => tile.id === "crypto_majors");
    expect(crypto?.state).toBe("gap");
    expect(crypto?.error?.code).toBe("provider_disabled");
    expect(crypto?.error?.reason).toBe("provider_disabled");
    expect(crypto?.gap).toContain("Coinbase is disabled in Settings");
    expect(
      requests.some((request) => new URL(request.url).hostname === "api.coinbase.com"),
    ).toBe(false);
    const us10y = snapshot.tiles.find((tile) => tile.id === "us_10y");
    expect(us10y?.state).toBe("ready");
    expect(
      requests.some((request) => new URL(request.url).hostname === "home.treasury.gov"),
    ).toBe(true);

    const btcInstrument = catalogInstrumentFor("BTC-USD");
    if (btcInstrument === null) {
      throw new Error("BTC-USD catalog instrument missing");
    }
    const history = await service.getChartHistory(
      btcInstrument,
      "1h",
      { rangePreset: "1D" },
    );
    expect(history.ok).toBe(false);
    if (!history.ok) {
      expect(history.error.code).toBe("provider_disabled");
      expect(history.error.reason).toBe("provider_disabled");
    }
    await expect(
      service.getChartLatestSnapshot(btcInstrument, "1h"),
    ).rejects.toMatchObject({ code: "provider_disabled" });

    for (const provider of ["alpaca", "treasury", "fed_h10"] as const) {
      await controlStore.setProviderDisabled({
        provider,
        disabled: true,
        updatedBy: "cli",
        now: MARKET_TEST_NOW,
      });
    }
    const beforeAllDisabled = requests.length;
    const allDisabled = await service.getSnapshot();
    expect(requests.length).toBe(beforeAllDisabled);
    for (const tileId of ["us_indices", "crypto_majors", "us_10y", "dxy_proxy"] as const) {
      const tile = allDisabled.tiles.find((entry) => entry.id === tileId);
      expect(tile?.state).toBe("gap");
      expect(tile?.error?.code).toBe("provider_disabled");
    }
    const movers = await service.getTopMovers();
    expect(movers.crypto.state).toBe("gap");
    expect(movers.crypto.error?.code).toBe("provider_disabled");
    expect(movers.usLargeCaps.state).toBe("gap");
    expect(movers.usLargeCaps.error?.code).toBe("provider_disabled");
    const watchlist = await service.getWatchlist(["BTC-USD", "AAPL"]);
    for (const item of watchlist.items) {
      expect(item.status).toBe("gap");
      expect(item.error?.code).toBe("provider_disabled");
    }
    expect(requests.length).toBe(beforeAllDisabled);
  });

  it("keeps enabled providers working while one data provider is disabled (Alpaca disabled, Coinbase works)", async () => {
    const controlStore = createInMemoryControlStore();
    await controlStore.setProviderDisabled({
      provider: "alpaca",
      disabled: true,
      updatedBy: "cli",
      now: MARKET_TEST_NOW,
    });
    const { service, requests } = marketService(controlStore);
    const watchlist = await service.getWatchlist(["AAPL", "BTC-USD"]);
    const aapl = watchlist.items.find((item) => item.symbol === "AAPL");
    const btc = watchlist.items.find((item) => item.symbol === "BTC-USD");
    expect(aapl?.status).toBe("gap");
    expect(aapl?.error?.code).toBe("provider_disabled");
    expect(btc?.status).toBe("ready");
    expect(
      requests.some((request) => new URL(request.url).hostname === "data.alpaca.markets"),
    ).toBe(false);
    expect(
      requests.some((request) => new URL(request.url).hostname === "api.coinbase.com"),
    ).toBe(true);
  });

  it("stops the background Coinbase quote feed without network calls while the provider is disabled", async () => {
    const controlStore = createInMemoryControlStore();
    await controlStore.setProviderDisabled({
      provider: "coinbase",
      disabled: true,
      updatedBy: "cli",
      now: MARKET_TEST_NOW,
    });
    let calls = 0;
    const feed = new MarketQuoteFeed({
      adapter: {
        async fetchQuote() {
          calls += 1;
          return {
            symbol: "BTC-USD",
            base: "BTC",
            currency: "USD",
            price: "96123.45",
            precision: 2,
            source: "coinbase",
            venue: "Coinbase",
            sourceLabel: "Coinbase",
            delayTier: "real-time",
          };
        },
      },
      clock: () => new Date(MARKET_TEST_NOW),
      pollIntervalMs: 1_000,
      staleAfterMs: 5_000,
      logger: silentLogger,
      controlStore,
    });
    await feed.pollOnce();
    expect(calls).toBe(0);
    const disabledSnapshot = feed.getSnapshot();
    expect(disabledSnapshot.status).toBe("error");
    expect(disabledSnapshot.error?.code).toBe("provider_disabled");
    expect(disabledSnapshot.error?.reason).toBe("provider_disabled");
    await controlStore.setProviderDisabled({
      provider: "coinbase",
      disabled: false,
      updatedBy: "cli",
      now: MARKET_TEST_NOW,
    });
    await feed.pollOnce();
    expect(calls).toBe(1);
    expect(feed.getSnapshot().status).toBe("live");
  });

  it("skips disabled macro sources, surfaces provider_disabled gaps and resumes after re-enable", async () => {
    const controlStore = createInMemoryControlStore();
    for (const provider of ["treasury", "bls"] as const) {
      await controlStore.setProviderDisabled({
        provider,
        disabled: true,
        updatedBy: "cli",
        now: MARKET_TEST_NOW,
      });
    }
    const fixture = createMacroFixtureTransport();
    const service = new MacroRegimeService({
      transport: fixture.transport,
      endpoints: parseMacroConfig({}).endpoints,
      clock: () => new Date("2026-12-24T10:00:00.000Z"),
      logger: silentLogger,
      loadSecrets: async () => DEFAULT_MACRO_SECRETS,
      controlStore,
    });
    const snapshot = await service.refresh();
    expect(
      fixture.requests.some((request) => request.url.includes("daily-treasury-rates.csv")),
    ).toBe(false);
    expect(
      fixture.requests.some((request) => new URL(request.url).pathname.includes("/publicAPI/")),
    ).toBe(false);
    const disabledGaps = snapshot.gaps.filter(
      (gap) => gap.code === "provider_disabled",
    );
    expect(disabledGaps.length).toBeGreaterThanOrEqual(2);
    expect(disabledGaps.some((gap) => gap.sourceId === "treasury")).toBe(true);
    expect(disabledGaps.some((gap) => gap.sourceId === "bls")).toBe(true);
    const yieldCurve = snapshot.inputs.find(
      (input) => input.id === "yield_curve_2s10s",
    );
    expect(yieldCurve?.status).toBe("gap");
    expect(yieldCurve?.gap?.code).toBe("provider_disabled");
    const calendar = await service.getNewsCalendar();
    expect(
      calendar.gaps.some(
        (gap) => gap.code === "provider_disabled" && gap.sourceId === "treasury",
      ),
    ).toBe(true);

    await controlStore.setProviderDisabled({
      provider: "treasury",
      disabled: false,
      updatedBy: "cli",
      now: MARKET_TEST_NOW,
    });
    await controlStore.setProviderDisabled({
      provider: "bls",
      disabled: false,
      updatedBy: "cli",
      now: MARKET_TEST_NOW,
    });
    const nextFixture = createMacroFixtureTransport();
    const resumed = new MacroRegimeService({
      transport: nextFixture.transport,
      endpoints: parseMacroConfig({}).endpoints,
      clock: () => new Date("2026-12-24T10:00:00.000Z"),
      logger: silentLogger,
      loadSecrets: async () => DEFAULT_MACRO_SECRETS,
      controlStore,
    });
    const resumedSnapshot = await resumed.refresh();
    expect(
      nextFixture.requests.some((request) =>
        request.url.includes("daily-treasury-rates.csv"),
      ),
    ).toBe(true);
    expect(
      nextFixture.requests.some((request) =>
        new URL(request.url).pathname.includes("/publicAPI/"),
      ),
    ).toBe(true);
    expect(
      resumedSnapshot.gaps.some((gap) => gap.code === "provider_disabled"),
    ).toBe(false);
  });
});
