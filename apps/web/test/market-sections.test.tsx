import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChartsPage } from "../src/ChartsPage";
import { WorkspaceShell } from "../src/App";
import {
  parseMarketSnapshotResponse,
  parseTopMoversResponse,
  parseWatchlistResponse,
  type MarketSnapshotResponse,
  type SnapshotComponent,
  type SnapshotTile,
  type TopMoversResponse,
  type WatchlistItem,
  type WatchlistResponse,
} from "../src/market-sections";
import { SnapshotTilesPanel } from "../src/SnapshotTiles";
import { TopMoversPanel } from "../src/TopMovers";
import { WatchlistPanelView } from "../src/WatchlistPanel";
import type { AuthenticatedSession } from "../src/api";

const AS_OF = "2026-12-25T10:00:00.000Z";

const btcComponent: SnapshotComponent = {
  symbol: "BTC-USD",
  label: "Bitcoin",
  raw: "96123.45",
  precision: 2,
  unit: "USD",
  currency: "USD",
  changeAbsolute: "1123.45",
  changePercent: "1.18",
  source: "coinbase",
  sourceLabel: "Coinbase",
  venue: "Coinbase",
  delayTier: "real-time",
  freshness: "live",
  asOf: AS_OF,
  fetchedAt: AS_OF,
  staleAfterMs: 3_630_000,
  snapshotId: "sha256:btc",
};

const cryptoReadyTile: SnapshotTile = {
  id: "crypto_majors",
  label: "Crypto majors",
  state: "ready",
  gap: null,
  components: [
    btcComponent,
    {
      ...btcComponent,
      symbol: "XRP-USD",
      label: "XRP",
      raw: "2.3456",
      precision: 4,
      changeAbsolute: "-0.0544",
      changePercent: "-2.27",
    },
  ],
  detail: "24h change from validated hourly Coinbase candles.",
  source: "coinbase",
  sourceLabel: "Coinbase",
  venue: "Coinbase",
  delayTier: "real-time",
  freshness: "live",
  asOf: AS_OF,
  fetchedAt: AS_OF,
  staleAfterMs: 3_630_000,
  error: null,
};

const us10yTile: SnapshotTile = {
  id: "us_10y",
  label: "US 10Y yield",
  state: "ready",
  gap: null,
  components: [
    {
      symbol: "US10Y",
      label: "US 10Y Treasury yield",
      raw: "4.15",
      precision: 2,
      unit: "percent",
      currency: "USD",
      changeAbsolute: null,
      changePercent: null,
      source: "treasury",
      sourceLabel: "US Treasury",
      venue: "US Treasury",
      delayTier: "eod",
      freshness: "delayed",
      asOf: "2026-12-24T00:00:00.000Z",
      fetchedAt: AS_OF,
      staleAfterMs: 172_800_000,
      snapshotId: "sha256:us10y",
    },
  ],
  detail: "Daily Treasury Par Yield Curve",
  source: "treasury",
  sourceLabel: "US Treasury",
  venue: "US Treasury",
  delayTier: "eod",
  freshness: "delayed",
  asOf: "2026-12-24T00:00:00.000Z",
  fetchedAt: AS_OF,
  staleAfterMs: 172_800_000,
  error: null,
};

const usIndicesGapTile: SnapshotTile = {
  id: "us_indices",
  label: "US indices",
  state: "gap",
  gap: "Alpaca US index data unavailable: Alpaca API key ID and API secret are not configured.",
  components: [],
  detail: null,
  source: null,
  sourceLabel: null,
  venue: null,
  delayTier: null,
  freshness: "missing",
  asOf: null,
  fetchedAt: null,
  staleAfterMs: null,
  error: {
    code: "missing_credentials",
    reason: "not_configured",
    message: "Alpaca API key ID and API secret are not configured.",
    occurredAt: AS_OF,
    retryable: false,
  },
};

const snapshot: MarketSnapshotResponse = {
  generatedAt: AS_OF,
  tiles: [usIndicesGapTile, cryptoReadyTile, us10yTile],
};

const btcWatchlistItem: WatchlistItem = {
  symbol: "BTC-USD",
  name: "Bitcoin",
  assetClass: "crypto",
  precision: 2,
  currency: "USD",
  tickSize: "0.01",
  status: "ready",
  gap: null,
  error: null,
  price: "96123.45",
  changeAbsolute: "1123.45",
  changePercent: "1.18",
  dayRangeLow: "94500.00",
  dayRangeHigh: "96500.00",
  dayRangePositionPercent: "81.2",
  sparkline: [
    { timestamp: "2026-12-24T09:00:00.000Z", close: "95000.00" },
    { timestamp: AS_OF, close: "96123.45" },
  ],
  source: "coinbase",
  sourceLabel: "Coinbase",
  venue: "Coinbase",
  delayTier: "real-time",
  freshness: "live",
  asOf: AS_OF,
  fetchedAt: AS_OF,
  staleAfterMs: 3_630_000,
  snapshotId: "sha256:btc",
};

const xrpWatchlistItem: WatchlistItem = {
  ...btcWatchlistItem,
  symbol: "XRP-USD",
  name: "XRP",
  precision: 4,
  price: "2.3456",
  changeAbsolute: "-0.0544",
  changePercent: "-2.27",
  dayRangeLow: "2.3000",
  dayRangeHigh: "2.4200",
  dayRangePositionPercent: "37.9",
  sparkline: [
    { timestamp: "2026-12-24T09:00:00.000Z", close: "2.4000" },
    { timestamp: AS_OF, close: "2.3456" },
  ],
  freshness: "live",
  snapshotId: "sha256:xrp",
};

const aaplGapItem: WatchlistItem = {
  symbol: "AAPL",
  name: "Apple",
  assetClass: "us_equity",
  precision: 2,
  currency: "USD",
  tickSize: "0.01",
  status: "gap",
  gap: "Alpaca API key ID and API secret are not configured. Add them in Settings to load US equities.",
  error: {
    code: "missing_credentials",
    reason: "not_configured",
    message: "Alpaca API key ID and API secret are not configured.",
    occurredAt: AS_OF,
    retryable: false,
  },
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
  freshness: "missing",
  asOf: null,
  fetchedAt: null,
  staleAfterMs: null,
  snapshotId: null,
};

const watchlist: WatchlistResponse = {
  generatedAt: AS_OF,
  items: [btcWatchlistItem, xrpWatchlistItem, aaplGapItem],
  availableSymbols: [
    {
      symbol: "AAPL",
      name: "Apple",
      assetClass: "us_equity",
      precision: 2,
      currency: "USD",
    },
    {
      symbol: "ETH-USD",
      name: "Ethereum",
      assetClass: "crypto",
      precision: 2,
      currency: "USD",
    },
  ],
};

const cryptoMoverItem = {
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
};

const movers: TopMoversResponse = {
  generatedAt: AS_OF,
  crypto: {
    id: "crypto",
    label: "Crypto movers",
    state: "ready",
    gap: null,
    items: [cryptoMoverItem],
    covered: 4,
    universe: 4,
    missingSymbols: [],
    detail: null,
    source: "coinbase",
    sourceLabel: "Coinbase",
    venue: "Coinbase",
    delayTier: "real-time",
    freshness: "live",
    asOf: AS_OF,
    fetchedAt: AS_OF,
    staleAfterMs: 3_630_000,
    error: null,
  },
  usLargeCaps: {
    id: "us_large_caps",
    label: "US large-cap movers",
    state: "gap",
    gap: "Alpaca API key ID and API secret are not configured. Add them in Settings to load US equities.",
    items: [],
    covered: 0,
    universe: 20,
    missingSymbols: [],
    detail: null,
    source: null,
    sourceLabel: null,
    venue: null,
    delayTier: null,
    freshness: "missing",
    asOf: null,
    fetchedAt: null,
    staleAfterMs: null,
    error: {
      code: "missing_credentials",
      reason: "not_configured",
      message: "Alpaca API key ID and API secret are not configured.",
      occurredAt: AS_OF,
      retryable: false,
    },
  },
};

const session: AuthenticatedSession = {
  authenticated: true,
  setupRequired: false,
  admin: { email: "operator@example.test" },
  csrfToken: "synthetic-csrf-token",
  expiresAt: "2027-01-01T10:00:00.000Z",
  idleExpiresAt: "2026-12-25T22:00:00.000Z",
};

describe("client parsers for market sections", () => {
  it("accepts validated snapshot, watchlist and movers responses", () => {
    expect(parseMarketSnapshotResponse(snapshot)).toEqual(snapshot);
    expect(parseWatchlistResponse(watchlist)).toEqual(watchlist);
    expect(parseTopMoversResponse(movers)).toEqual(movers);
  });

  it("rejects malformed or inconsistent responses", () => {
    expect(parseMarketSnapshotResponse({ ...snapshot, tiles: "bad" })).toBeNull();
    expect(
      parseMarketSnapshotResponse({
        ...snapshot,
        tiles: [{ ...cryptoReadyTile, gap: "unexpected gap" }],
      }),
    ).toBeNull();
    expect(
      parseMarketSnapshotResponse({
        ...snapshot,
        tiles: [
          {
            ...usIndicesGapTile,
            components: [btcComponent],
          },
        ],
      }),
    ).toBeNull();
    expect(
      parseWatchlistResponse({
        ...watchlist,
        items: [{ ...btcWatchlistItem, sparkline: [] }],
      }),
    ).toBeNull();
    expect(
      parseWatchlistResponse({
        ...watchlist,
        items: [{ ...aaplGapItem, price: "1.00" }],
      }),
    ).toBeNull();
    expect(
      parseTopMoversResponse({
        ...movers,
        usLargeCaps: { ...movers.usLargeCaps, items: [cryptoMoverItem] },
      }),
    ).toBeNull();
    expect(
      parseTopMoversResponse({
        ...movers,
        crypto: { ...movers.crypto, covered: 5 },
      }),
    ).toBeNull();
  });
});

describe("Snapshot tiles view", () => {
  it("renders validated values, units, precision, source, delay and freshness metadata", () => {
    const html = renderToStaticMarkup(
      <SnapshotTilesPanel
        state={{ kind: "ready", snapshot }}
        onRetry={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="snapshot-tile-crypto_majors"');
    expect(html).toContain('data-value="96123.45"');
    expect(html).toContain("$96,123.45");
    expect(html).toContain("+1.18%");
    expect(html).toContain("Coinbase (coinbase)");
    expect(html).toContain("2 decimals · USD");
    expect(html).toContain("Real-time");
    expect(html).toContain("2026-12-25 10:00:00 UTC");
    expect(html).toContain('data-testid="snapshot-component-crypto_majors-XRP-USD"');
    expect(html).toContain("$2.3456");
    expect(html).toContain("-2.27%");
    expect(html).toContain("US Treasury (treasury)");
    expect(html).toContain("4.15%");
    expect(html).toContain("2 decimals · percent");
    expect(html).toContain("End of day");
    expect(html).toContain('data-testid="snapshot-gap-us_indices"');
    expect(html).toContain(
      "Alpaca API key ID and API secret are not configured",
    );
    expect(html).not.toContain("watchlist-price-AAPL");
  });

  it("renders accessible loading, error and empty snapshot states", () => {
    const loading = renderToStaticMarkup(
      <SnapshotTilesPanel state={{ kind: "loading" }} onRetry={() => undefined} />,
    );
    expect(loading).toContain('data-testid="snapshot-loading"');
    expect(loading).toContain('role="status"');
    expect(loading).toContain("Loading validated market snapshot tiles");

    const error = renderToStaticMarkup(
      <SnapshotTilesPanel
        state={{ kind: "error", message: "API unreachable" }}
        onRetry={() => undefined}
      />,
    );
    expect(error).toContain('data-testid="snapshot-error"');
    expect(error).toContain('role="alert"');
    expect(error).toContain("API unreachable");
    expect(error).toContain("Retry snapshot tiles");

    const empty = renderToStaticMarkup(
      <SnapshotTilesPanel
        state={{ kind: "ready", snapshot: { generatedAt: AS_OF, tiles: [] } }}
        onRetry={() => undefined}
      />,
    );
    expect(empty).toContain('data-testid="snapshot-empty"');
    expect(empty).toContain("No snapshot tiles available");
  });
});

describe("Watchlist view", () => {
  it("renders per-symbol precision, price, 1D change, sparkline, day range, source and chart links", () => {
    const html = renderToStaticMarkup(
      <WatchlistPanelView
        state={{ kind: "ready", watchlist }}
        selectedSymbol=""
        pendingSymbol={null}
        actionError={null}
        onSelectSymbol={() => undefined}
        onAddSymbol={() => undefined}
        onRemoveSymbol={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="watchlist-item-BTC-USD"');
    expect(html).toContain('data-price="96123.45"');
    expect(html).toContain('data-change-percent="1.18"');
    expect(html).toContain('data-range-low="94500.00"');
    expect(html).toContain('data-range-high="96500.00"');
    expect(html).toContain('data-source="coinbase"');
    expect(html).toContain("$96,123.45");
    expect(html).toContain("+1.18%");
    expect(html).toContain("$1,123.45");
    expect(html).toContain("$94,500.00");
    expect(html).toContain("$96,500.00");
    expect(html).toContain("81.2% of range");
    expect(html).toContain("2 decimals · USD");
    expect(html).toContain("Coinbase (coinbase)");
    expect(html).toContain("Real-time");
    expect(html).toContain("Live");
    expect(html).toContain('href="/charts?symbol=BTC-USD"');
    expect(html).toContain('data-testid="watchlist-sparkline-BTC-USD"');
    expect(html).toContain('data-point-count="2"');
    expect(html).toContain('data-testid="watchlist-item-XRP-USD"');
    expect(html).toContain("$2.3456");
    expect(html).toContain("-2.27%");
    expect(html).toContain("4 decimals · USD");
    expect(html).toContain('data-testid="watchlist-item-AAPL"');
    expect(html).toContain('data-testid="watchlist-gap-AAPL"');
    expect(html).toContain("Alpaca API key ID and API secret are not configured");
    expect(html).not.toContain('data-testid="watchlist-price-AAPL"');
    expect(html).toContain('<option value="ETH-USD">');
    expect(html).not.toContain('<option value="AAPL">');
  });

  it("renders empty, loading, error and action-error states", () => {
    const empty = renderToStaticMarkup(
      <WatchlistPanelView
        state={{
          kind: "ready",
          watchlist: {
            generatedAt: AS_OF,
            items: [],
            availableSymbols: watchlist.availableSymbols,
          },
        }}
        selectedSymbol=""
        pendingSymbol={null}
        actionError={null}
        onSelectSymbol={() => undefined}
        onAddSymbol={() => undefined}
        onRemoveSymbol={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(empty).toContain('data-testid="watchlist-empty"');
    expect(empty).toContain("Watchlist is empty");
    expect(empty).toContain('data-testid="watchlist-add-symbol"');

    const loading = renderToStaticMarkup(
      <WatchlistPanelView
        state={{ kind: "loading" }}
        selectedSymbol=""
        pendingSymbol={null}
        actionError={null}
        onSelectSymbol={() => undefined}
        onAddSymbol={() => undefined}
        onRemoveSymbol={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(loading).toContain('data-testid="watchlist-loading"');
    expect(loading).toContain('role="status"');

    const error = renderToStaticMarkup(
      <WatchlistPanelView
        state={{ kind: "error", message: "Postgres unavailable" }}
        selectedSymbol=""
        pendingSymbol={null}
        actionError="Could not add AAPL to Watchlist."
        onSelectSymbol={() => undefined}
        onAddSymbol={() => undefined}
        onRemoveSymbol={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(error).toContain('data-testid="watchlist-error"');
    expect(error).toContain('role="alert"');
    expect(error).toContain("Postgres unavailable");
    expect(error).toContain("Retry Watchlist");

    const actionError = renderToStaticMarkup(
      <WatchlistPanelView
        state={{ kind: "ready", watchlist }}
        selectedSymbol=""
        pendingSymbol={null}
        actionError="Could not add ETH-USD to Watchlist."
        onSelectSymbol={() => undefined}
        onAddSymbol={() => undefined}
        onRemoveSymbol={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(actionError).toContain('data-testid="watchlist-action-error"');
    expect(actionError).toContain("Could not add ETH-USD");
  });
});

describe("Top Movers view", () => {
  it("renders ready crypto movers and an explicit US large-cap gap without fabricated values", () => {
    const html = renderToStaticMarkup(
      <TopMoversPanel
        state={{ kind: "ready", movers }}
        onRetry={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="movers-group-crypto"');
    expect(html).toContain('data-testid="mover-crypto-SOL-USD"');
    expect(html).toContain('data-price="174.50"');
    expect(html).toContain('data-change-percent="-3.06"');
    expect(html).toContain("$174.50");
    expect(html).toContain("-3.06%");
    expect(html).toContain("-$5.50");
    expect(html).toContain("Coinbase (coinbase)");
    expect(html).toContain("2 decimals");
    expect(html).toContain('data-testid="movers-gap-us_large_caps"');
    expect(html).toContain("Alpaca API key ID and API secret are not configured");
    expect(html).not.toContain('data-testid="mover-us_large_caps-');
    expect(html).toContain('href="/charts?symbol=SOL-USD"');

    const sparse = renderToStaticMarkup(
      <TopMoversPanel
        state={{
          kind: "ready",
          movers: {
            ...movers,
            usLargeCaps: {
              ...movers.usLargeCaps,
              state: "ready",
              gap: null,
              covered: 2,
              universe: 20,
              missingSymbols: ["MSFT"],
              detail: "Partial coverage: 2 of 20 US large caps validated; unavailable MSFT.",
              items: [
                {
                  ...cryptoMoverItem,
                  symbol: "MSFT",
                  name: "Microsoft",
                  assetClass: "us_equity",
                  price: "421.00",
                  changeAbsolute: "-9",
                  changePercent: "-2.09",
                  source: "alpaca",
                  sourceLabel: "Alpaca",
                },
              ],
              source: "alpaca",
              sourceLabel: "Alpaca",
              venue: "Alpaca",
              delayTier: "real-time",
              freshness: "live",
              asOf: AS_OF,
              fetchedAt: AS_OF,
              staleAfterMs: 15_000,
              error: null,
            },
          },
        }}
        onRetry={() => undefined}
      />,
    );
    expect(sparse).toContain("Partial coverage: 2 of 20 US large caps validated");
    expect(sparse).toContain("$421.00");
    expect(sparse).toContain("-2.09%");
    expect(sparse).toContain("Alpaca (alpaca)");
  });

  it("renders loading and error states for Top Movers", () => {
    const loading = renderToStaticMarkup(
      <TopMoversPanel state={{ kind: "loading" }} onRetry={() => undefined} />,
    );
    expect(loading).toContain('data-testid="top-movers-loading"');
    expect(loading).toContain('role="status"');
    expect(loading).toContain("Loading Top Movers");

    const error = renderToStaticMarkup(
      <TopMoversPanel
        state={{ kind: "error", message: "Coinbase unavailable" }}
        onRetry={() => undefined}
      />,
    );
    expect(error).toContain('data-testid="top-movers-error"');
    expect(error).toContain('role="alert"');
    expect(error).toContain("Coinbase unavailable");
  });
});

describe("Chart route shell", () => {
  it("renders the lazy Vela workspace loading boundary and explicit unsupported-symbol states", () => {
    const html = renderToStaticMarkup(<ChartsPage symbol="BTC-USD" />);
    expect(html).toContain('data-testid="charts-page"');
    expect(html).toContain('data-symbol="BTC-USD"');
    expect(html).toContain('data-testid="chart-workspace-loading"');
    expect(html).toContain("Loading Vela chart workspace");
    expect(html).toContain("lazy Vela chart bundle");
    expect(html).toContain("Coinbase market data bridge");
    expect(html).toContain("Back to Market Pulse");
    expect(html).toContain('href="/"');
    expect(html).not.toContain("Milestone M2");

    const missing = renderToStaticMarkup(<ChartsPage symbol={null} />);
    expect(missing).toContain('data-symbol="BTC-USD"');
    expect(missing).toContain("validated market data bridge");

    const unknown = renderToStaticMarkup(<ChartsPage symbol="NOPE" />);
    expect(unknown).toContain('data-testid="chart-workspace-empty"');
    expect(unknown).toContain(
      "NOPE is not in the supported market catalog",
    );
    expect(unknown).toContain("Chartheart market symbol catalog");

    const product = renderToStaticMarkup(
      <ChartsPage symbol="LTC-USD" timeframe="4h" range="1W" />,
    );
    expect(product).toContain('data-symbol="LTC-USD"');
    expect(product).toContain('data-timeframe="4h"');
    expect(product).toContain('data-range="1W"');
    expect(product).toContain('data-testid="chart-workspace-loading"');

    const equity = renderToStaticMarkup(<ChartsPage symbol="SPY" />);
    expect(equity).toContain('data-testid="chart-workspace-loading"');
    expect(equity).toContain("Loading validated Alpaca bars for SPY");
    expect(equity).toContain("Alpaca market data bridge");
    expect(equity).not.toContain('data-testid="chart-workspace-empty"');
  });

  it("routes /charts?symbol= through the workspace shell with active Charts navigation", () => {
    const html = renderToStaticMarkup(
      <WorkspaceShell
        session={session}
        theme="dark"
        onToggleTheme={() => undefined}
        onLogout={() => Promise.resolve()}
        onLogoutAll={() => Promise.resolve()}
        onRefreshSession={() => Promise.resolve()}
        path="/charts?symbol=BTC-USD"
      />,
    );
    expect(html).toContain('data-testid="charts-page"');
    expect(html).toContain('data-testid="chart-workspace-loading"');
    expect(html).toContain('data-symbol="BTC-USD"');
    expect(html).toContain('data-chart-theme="dark"');
    expect(html).toContain('href="/charts"');
    expect(html).toContain('aria-current="page"');
    expect(html).not.toContain("Loading Coinbase BTC-USD quote");
  });
});
