import { describe, expect, it } from "vitest";
import {
  auditEventInputSchema,
  catalogInstrumentFor,
  CRYPTO_MAJOR_SYMBOLS,
  cryptoMajorInstruments,
  formatLevelValue,
  formatPercent,
  marketSnapshotResponseSchema,
  normalizeCatalogSymbol,
  percentChangeDecimalString,
  rangePositionPercentDecimalString,
  ratioPercentDecimalString,
  realizedVolatilityPercent,
  snapshotTileSchema,
  subtractDecimalStrings,
  topMoverGroupSchema,
  topMoversResponseSchema,
  usIndexProxyInstruments,
  usLargeCapInstruments,
  watchlistInstruments,
  watchlistItemSchema,
  watchlistResponseSchema,
} from "@chartheart/shared";

const AS_OF = "2026-12-25T10:00:00.000Z";

const readyTile = {
  id: "us_10y" as const,
  label: "US 10Y yield",
  state: "ready" as const,
  gap: null,
  components: [
    {
      symbol: "US10Y",
      label: "US 10Y Treasury yield",
      raw: "4.15",
      precision: 2,
      unit: "percent" as const,
      currency: "USD",
      changeAbsolute: null,
      changePercent: null,
      source: "treasury",
      sourceLabel: "US Treasury",
      venue: "US Treasury",
      delayTier: "eod" as const,
      freshness: "delayed" as const,
      asOf: AS_OF,
      fetchedAt: AS_OF,
      staleAfterMs: 86_400_000,
      snapshotId: "sha256:treasury10y",
    },
  ],
  detail: "Daily Treasury Par Yield Curve",
  source: "treasury",
  sourceLabel: "US Treasury",
  venue: "US Treasury",
  delayTier: "eod" as const,
  freshness: "delayed" as const,
  asOf: AS_OF,
  fetchedAt: AS_OF,
  staleAfterMs: 86_400_000,
  error: null,
};

const gapTile = {
  id: "us_indices" as const,
  label: "US indices",
  state: "gap" as const,
  gap: "Alpaca credentials are not configured.",
  components: [],
  detail: null,
  source: null,
  sourceLabel: null,
  venue: null,
  delayTier: null,
  freshness: "missing" as const,
  asOf: null,
  fetchedAt: null,
  staleAfterMs: null,
  error: null,
};

const readyWatchlistItem = {
  symbol: "BTC-USD",
  name: "Bitcoin",
  assetClass: "crypto" as const,
  precision: 2,
  currency: "USD" as const,
  tickSize: "0.01",
  status: "ready" as const,
  gap: null,
  error: null,
  price: "96123.45",
  changeAbsolute: "1123.45",
  changePercent: "1.18",
  dayRangeLow: "94500.00",
  dayRangeHigh: "96500.00",
  dayRangePositionPercent: "81.2",
  sparkline: [
    { timestamp: AS_OF, close: "95000.00" },
    { timestamp: AS_OF, close: "96123.45" },
  ],
  source: "coinbase",
  sourceLabel: "Coinbase",
  venue: "Coinbase",
  delayTier: "real-time" as const,
  freshness: "live" as const,
  asOf: AS_OF,
  fetchedAt: AS_OF,
  staleAfterMs: 3_630_000,
  snapshotId: "sha256:btc",
};

const gapWatchlistItem = {
  ...readyWatchlistItem,
  symbol: "AAPL",
  name: "Apple",
  assetClass: "us_equity" as const,
  status: "gap" as const,
  gap: "Alpaca API key ID and API secret are not configured.",
  price: null,
  changeAbsolute: null,
  changePercent: null,
  dayRangeLow: null,
  dayRangeHigh: null,
  dayRangePositionPercent: null,
  sparkline: [],
  source: null,
  sourceLabel: null,
  venue: null,
  delayTier: null,
  freshness: "missing" as const,
  asOf: null,
  fetchedAt: null,
  staleAfterMs: null,
  snapshotId: null,
};

const readyMoversGroup = {
  id: "crypto" as const,
  label: "Crypto movers",
  state: "ready" as const,
  gap: null,
  items: [
    {
      symbol: "SOL-USD",
      name: "Solana",
      assetClass: "crypto" as const,
      precision: 2,
      currency: "USD" as const,
      price: "174.50",
      changeAbsolute: "-5.5",
      changePercent: "-3.06",
      source: "coinbase",
      sourceLabel: "Coinbase",
      venue: "Coinbase",
      delayTier: "real-time" as const,
      freshness: "live" as const,
      asOf: AS_OF,
      fetchedAt: AS_OF,
      staleAfterMs: 3_630_000,
      snapshotId: "sha256:sol",
    },
  ],
  covered: 4,
  universe: 4,
  missingSymbols: [],
  detail: null,
  source: "coinbase",
  sourceLabel: "Coinbase",
  venue: "Coinbase",
  delayTier: "real-time" as const,
  freshness: "live" as const,
  asOf: AS_OF,
  fetchedAt: AS_OF,
  staleAfterMs: 3_630_000,
  error: null,
};

const gapMoversGroup = {
  ...readyMoversGroup,
  id: "us_large_caps" as const,
  label: "US large-cap movers",
  state: "gap" as const,
  gap: "Alpaca API key ID and API secret are not configured.",
  items: [],
  covered: 0,
  universe: 20,
  source: null,
  sourceLabel: null,
  venue: null,
  delayTier: null,
  freshness: "missing" as const,
  asOf: null,
  fetchedAt: null,
  staleAfterMs: null,
};

describe("market instrument catalog and decimal metrics", () => {
  it("defines crypto majors, index proxies and large caps with per-symbol precision", () => {
    expect(CRYPTO_MAJOR_SYMBOLS).toEqual([
      "BTC-USD",
      "ETH-USD",
      "SOL-USD",
      "XRP-USD",
    ]);
    expect(cryptoMajorInstruments()).toHaveLength(4);
    expect(usIndexProxyInstruments().map((entry) => entry.symbol)).toEqual([
      "SPY",
      "QQQ",
      "DIA",
    ]);
    expect(usLargeCapInstruments()).toHaveLength(20);
    expect(watchlistInstruments()).toHaveLength(27);
    expect(catalogInstrumentFor("BTC-USD")).toMatchObject({
      precision: 2,
      source: "coinbase",
      currency: "USD",
      sourceLabel: "Coinbase",
    });
    expect(catalogInstrumentFor("XRP-USD")).toMatchObject({
      precision: 4,
      tickSize: "0.0001",
      source: "coinbase",
    });
    expect(catalogInstrumentFor("AAPL")).toMatchObject({
      precision: 2,
      source: "alpaca",
      assetClass: "us_equity",
      moverGroup: "us_large_caps",
    });
    expect(catalogInstrumentFor("SPY")).toMatchObject({
      assetClass: "us_etf",
      indexProxy: true,
      moverGroup: null,
    });
    expect(catalogInstrumentFor("UNKNOWN")).toBeNull();
    expect(normalizeCatalogSymbol(" btc-usd ")).toBe("BTC-USD");
    expect(normalizeCatalogSymbol("../evil")).toBeNull();
    expect(normalizeCatalogSymbol("")).toBeNull();
  });

  it("computes exact signed percentage changes, ratios, ranges and subtraction", () => {
    expect(percentChangeDecimalString("95000.00", "96123.45", 2)).toBe("1.18");
    expect(percentChangeDecimalString("3400.00", "3456.78", 2)).toBe("1.67");
    expect(percentChangeDecimalString("180.00", "174.50", 2)).toBe("-3.06");
    expect(percentChangeDecimalString("2.4000", "2.3456", 2)).toBe("-2.27");
    expect(percentChangeDecimalString("100", "100", 2)).toBe("0.00");
    expect(percentChangeDecimalString("20000", "20001", 2)).toBe("0.01");
    expect(percentChangeDecimalString("20000", "19999", 2)).toBe("-0.01");
    expect(percentChangeDecimalString("0", "100", 2)).toBeNull();
    expect(percentChangeDecimalString("-1", "100", 2)).toBeNull();
    expect(percentChangeDecimalString("100", "NaN", 2)).toBeNull();

    expect(ratioPercentDecimalString(11, 20, 2)).toBe("55.00");
    expect(ratioPercentDecimalString(1, 3, 2)).toBe("33.33");
    expect(ratioPercentDecimalString(0, 20, 2)).toBe("0.00");
    expect(ratioPercentDecimalString(1, 0, 2)).toBeNull();
    expect(ratioPercentDecimalString(-1, 20, 2)).toBeNull();

    expect(
      rangePositionPercentDecimalString("94500.00", "96500.00", "96123.45", 1),
    ).toBe("81.2");
    expect(
      rangePositionPercentDecimalString("100", "200", "90", 1),
    ).toBe("0.0");
    expect(
      rangePositionPercentDecimalString("100", "200", "250", 1),
    ).toBe("100.0");
    expect(
      rangePositionPercentDecimalString("100", "100", "100", 1),
    ).toBeNull();

    expect(subtractDecimalStrings("96123.45", "95000.00")).toBe("1123.45");
    expect(subtractDecimalStrings("174.50", "180.00")).toBe("-5.5");
    expect(subtractDecimalStrings("2.3456", "2.4000")).toBe("-0.0544");
  });

  it("computes deterministic realised volatility from validated closes", () => {
    expect(
      realizedVolatilityPercent(["100.00", "100.00", "100.00"]),
    ).toBe("0.00");
    const moves = ["590.00", "592.10", "589.40", "593.20", "591.80", "594.50"];
    const value = realizedVolatilityPercent(moves);
    expect(value).toMatch(/^\d+\.\d{2}$/);
    expect(Number(value)).toBeGreaterThan(0);
    expect(realizedVolatilityPercent(["100", "101"])).toBeNull();
    expect(realizedVolatilityPercent(["100", "0", "101"])).toBeNull();
    expect(realizedVolatilityPercent(["100", "abc", "101"])).toBeNull();
  });

  it("formats levels with shared display helpers and explicit units", () => {
    expect(formatLevelValue("96123.45", 2, "USD")).toBe("$96,123.45");
    expect(formatLevelValue("4.15", 2, "percent")).toBe("4.15%");
    expect(formatLevelValue("121.35", 2, "index")).toBe("121.35");
    expect(formatPercent("-3.06", 2)).toBe("-3.06%");
    expect(formatPercent("bad", 2)).toBe("bad");
  });
});

describe("market snapshot, watchlist and top movers contracts", () => {
  it("accepts ready and gap snapshot tiles and rejects fabricated/mislabelled states", () => {
    expect(snapshotTileSchema.parse(readyTile)).toEqual(readyTile);
    expect(snapshotTileSchema.parse(gapTile)).toEqual(gapTile);
    expect(
      marketSnapshotResponseSchema.parse({
        generatedAt: AS_OF,
        tiles: [readyTile, gapTile],
      }).tiles,
    ).toHaveLength(2);

    expect(
      snapshotTileSchema.safeParse({ ...readyTile, gap: "stale gap" }).success,
    ).toBe(false);
    expect(
      snapshotTileSchema.safeParse({ ...readyTile, source: null }).success,
    ).toBe(false);
    expect(
      snapshotTileSchema.safeParse({
        ...gapTile,
        components: readyTile.components,
      }).success,
    ).toBe(false);
    expect(
      snapshotTileSchema.safeParse({ ...gapTile, freshness: "live" }).success,
    ).toBe(false);
    expect(
      snapshotTileSchema.safeParse({
        ...readyTile,
        components: [
          { ...readyTile.components[0], raw: "not-a-number" },
        ],
      }).success,
    ).toBe(false);
  });

  it("accepts ready/gap watchlist items and enforces value/source consistency", () => {
    expect(watchlistItemSchema.parse(readyWatchlistItem)).toEqual(
      readyWatchlistItem,
    );
    expect(watchlistItemSchema.parse(gapWatchlistItem)).toEqual(
      gapWatchlistItem,
    );
    expect(
      watchlistResponseSchema.parse({
        generatedAt: AS_OF,
        items: [readyWatchlistItem, gapWatchlistItem],
        availableSymbols: [
          {
            symbol: "BTC-USD",
            name: "Bitcoin",
            assetClass: "crypto",
            precision: 2,
            currency: "USD",
          },
        ],
      }).items,
    ).toHaveLength(2);
    expect(
      watchlistItemSchema.safeParse({ ...readyWatchlistItem, sparkline: [] })
        .success,
    ).toBe(false);
    expect(
      watchlistItemSchema.safeParse({
        ...gapWatchlistItem,
        price: "96123.45",
      }).success,
    ).toBe(false);
    expect(
      watchlistItemSchema.safeParse({
        ...readyWatchlistItem,
        source: null,
      }).success,
    ).toBe(false);
  });

  it("accepts ready/gap top mover groups and rejects missing coverage or fabricated rows", () => {
    expect(topMoverGroupSchema.parse(readyMoversGroup)).toEqual(
      readyMoversGroup,
    );
    expect(topMoverGroupSchema.parse(gapMoversGroup)).toEqual(gapMoversGroup);
    expect(
      topMoversResponseSchema.parse({
        generatedAt: AS_OF,
        crypto: readyMoversGroup,
        usLargeCaps: gapMoversGroup,
      }),
    ).toMatchObject({
      crypto: { state: "ready" },
      usLargeCaps: { state: "gap", items: [] },
    });

    expect(
      topMoverGroupSchema.safeParse({
        ...readyMoversGroup,
        covered: 5,
      }).success,
    ).toBe(false);
    expect(
      topMoverGroupSchema.safeParse({
        ...gapMoversGroup,
        items: readyMoversGroup.items,
      }).success,
    ).toBe(false);
    expect(
      topMoverGroupSchema.safeParse({
        ...readyMoversGroup,
        missingSymbols: ["BTC-USD"],
        detail: "Partial coverage",
      }).success,
    ).toBe(true);
  });

  it("allows only fixed-shape watchlist audit metadata", () => {
    const base = {
      actor: "admin:operator@example.test",
      action: "watchlist.symbol.added",
      provider: null,
      outcome: "created",
      occurredAt: AS_OF,
      metadata: { symbol: "BTC-USD" },
    };
    expect(auditEventInputSchema.parse(base)).toEqual(base);
    expect(
      auditEventInputSchema.safeParse({
        ...base,
        metadata: { symbol: "btc-usd" },
      }).success,
    ).toBe(false);
    expect(
      auditEventInputSchema.safeParse({
        ...base,
        metadata: { symbol: "BTC-USD", secret: "value" },
      }).success,
    ).toBe(false);
    expect(
      auditEventInputSchema.safeParse({
        ...base,
        action: "watchlist.symbol.removed",
        outcome: "deleted",
      }).success,
    ).toBe(true);
  });
});
