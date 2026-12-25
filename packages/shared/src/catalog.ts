import type { QuoteDelayTier } from "./market.js";

/**
 * Browser-safe market instrument catalog shared by providers, the server and
 * the SPA. Every watchlist/snapshot surface derives per-symbol precision,
 * currency, source label and delay tier from these entries instead of guessing.
 */
export type MarketAssetClass = "crypto" | "us_equity" | "us_etf";
export type MarketDataSourceId = "coinbase" | "alpaca";

export interface MarketInstrumentDefinition {
  readonly symbol: string;
  readonly name: string;
  readonly assetClass: MarketAssetClass;
  readonly base: string;
  readonly currency: "USD";
  readonly precision: number;
  readonly tickSize: string;
  readonly source: MarketDataSourceId;
  readonly venue: string;
  readonly sourceLabel: string;
  readonly delayTier: QuoteDelayTier;
  readonly watchlist: boolean;
  readonly moverGroup: "crypto" | "us_large_caps" | null;
  readonly indexProxy: boolean;
}

export const CRYPTO_MAJOR_SYMBOLS = [
  "BTC-USD",
  "ETH-USD",
  "SOL-USD",
  "XRP-USD",
] as const;

export const US_INDEX_PROXY_SYMBOLS = ["SPY", "QQQ", "DIA"] as const;

export const US_LARGE_CAP_SYMBOLS = [
  "AAPL",
  "MSFT",
  "NVDA",
  "AMZN",
  "GOOGL",
  "META",
  "TSLA",
  "AVGO",
  "JPM",
  "ORCL",
  "UNH",
  "XOM",
  "JNJ",
  "WMT",
  "MA",
  "PG",
  "HD",
  "COST",
  "NFLX",
  "AMD",
] as const;

function cryptoInstrument(
  symbol: string,
  name: string,
  base: string,
  precision: number,
  tickSize: string,
): MarketInstrumentDefinition {
  return {
    symbol,
    name,
    assetClass: "crypto",
    base,
    currency: "USD",
    precision,
    tickSize,
    source: "coinbase",
    venue: "Coinbase",
    sourceLabel: "Coinbase",
    delayTier: "real-time",
    watchlist: true,
    moverGroup: "crypto",
    indexProxy: false,
  };
}

function equityInstrument(
  symbol: string,
  name: string,
  assetClass: "us_equity" | "us_etf",
  flags: { readonly moverGroup: "us_large_caps" | null; readonly indexProxy: boolean },
): MarketInstrumentDefinition {
  return {
    symbol,
    name,
    assetClass,
    base: symbol,
    currency: "USD",
    precision: 2,
    tickSize: "0.01",
    source: "alpaca",
    venue: "Alpaca",
    sourceLabel: "Alpaca",
    delayTier: "real-time",
    watchlist: true,
    moverGroup: flags.moverGroup,
    indexProxy: flags.indexProxy,
  };
}

export const MARKET_INSTRUMENT_CATALOG: readonly MarketInstrumentDefinition[] =
  Object.freeze([
    cryptoInstrument("BTC-USD", "Bitcoin", "BTC", 2, "0.01"),
    cryptoInstrument("ETH-USD", "Ethereum", "ETH", 2, "0.01"),
    cryptoInstrument("SOL-USD", "Solana", "SOL", 2, "0.01"),
    cryptoInstrument("XRP-USD", "XRP", "XRP", 4, "0.0001"),
    equityInstrument("SPY", "SPDR S&P 500 ETF Trust", "us_etf", {
      moverGroup: null,
      indexProxy: true,
    }),
    equityInstrument("QQQ", "Invesco QQQ Trust", "us_etf", {
      moverGroup: null,
      indexProxy: true,
    }),
    equityInstrument("DIA", "SPDR Dow Jones Industrial Average ETF Trust", "us_etf", {
      moverGroup: null,
      indexProxy: true,
    }),
    equityInstrument("AAPL", "Apple", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("MSFT", "Microsoft", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("NVDA", "NVIDIA", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("AMZN", "Amazon", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("GOOGL", "Alphabet", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("META", "Meta Platforms", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("TSLA", "Tesla", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("AVGO", "Broadcom", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("JPM", "JPMorgan Chase", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("ORCL", "Oracle", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("UNH", "UnitedHealth Group", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("XOM", "Exxon Mobil", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("JNJ", "Johnson & Johnson", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("WMT", "Walmart", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("MA", "Mastercard", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("PG", "Procter & Gamble", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("HD", "Home Depot", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("COST", "Costco Wholesale", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("NFLX", "Netflix", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
    equityInstrument("AMD", "Advanced Micro Devices", "us_equity", {
      moverGroup: "us_large_caps",
      indexProxy: false,
    }),
  ]);

const CATALOG_BY_SYMBOL: ReadonlyMap<string, MarketInstrumentDefinition> = new Map(
  MARKET_INSTRUMENT_CATALOG.map((instrument) => [instrument.symbol, instrument]),
);

export function catalogInstrumentFor(
  symbol: string,
): MarketInstrumentDefinition | null {
  return CATALOG_BY_SYMBOL.get(symbol) ?? null;
}

export function normalizeCatalogSymbol(raw: string): string | null {
  const trimmed = raw.trim().toUpperCase();
  if (trimmed.length === 0 || trimmed.length > 32) {
    return null;
  }
  if (!/^[A-Z0-9][A-Z0-9._/-]*$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function watchlistInstruments(): readonly MarketInstrumentDefinition[] {
  return MARKET_INSTRUMENT_CATALOG.filter((instrument) => instrument.watchlist);
}

export function cryptoMajorInstruments(): readonly MarketInstrumentDefinition[] {
  return CRYPTO_MAJOR_SYMBOLS.map((symbol) => {
    const instrument = CATALOG_BY_SYMBOL.get(symbol);
    if (instrument === undefined) {
      throw new Error(`Catalog is missing crypto major ${symbol}`);
    }
    return instrument;
  });
}

export function usIndexProxyInstruments(): readonly MarketInstrumentDefinition[] {
  return US_INDEX_PROXY_SYMBOLS.map((symbol) => {
    const instrument = CATALOG_BY_SYMBOL.get(symbol);
    if (instrument === undefined) {
      throw new Error(`Catalog is missing index proxy ${symbol}`);
    }
    return instrument;
  });
}

export function usLargeCapInstruments(): readonly MarketInstrumentDefinition[] {
  return US_LARGE_CAP_SYMBOLS.map((symbol) => {
    const instrument = CATALOG_BY_SYMBOL.get(symbol);
    if (instrument === undefined) {
      throw new Error(`Catalog is missing large cap ${symbol}`);
    }
    return instrument;
  });
}

export function alpacaMarketInstruments(): readonly MarketInstrumentDefinition[] {
  return MARKET_INSTRUMENT_CATALOG.filter(
    (instrument) => instrument.source === "alpaca",
  );
}
