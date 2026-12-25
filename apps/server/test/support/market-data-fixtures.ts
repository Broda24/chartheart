/* eslint-disable @typescript-eslint/require-await -- deterministic in-memory test double for provider transports and vault stores */
import { VaultKeyring, sealSecret } from "@chartheart/shared";
import type { SecretVaultStore, StoredVaultSecret } from "@chartheart/db";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "../../src/provider/transport.js";
import {
  createMemorySecretVaultStore,
  createTestKeyringMaterial,
  keyringReader,
} from "./settings-fixtures.js";

export const MARKET_TEST_NOW = "2026-12-25T10:00:00.000Z";
export const MARKET_TEST_NOW_MS = Date.parse(MARKET_TEST_NOW);
export const MARKET_TEST_HOUR_END_MS = Date.parse("2026-12-25T09:00:00.000Z");
export const MARKET_TEST_DAY_START_MS = Date.parse("2026-12-25T00:00:00.000Z");
export const MARKET_TEST_PREV_DAY_MS = Date.parse("2026-12-24T00:00:00.000Z");

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export interface SeriesDefinition {
  readonly symbol: string;
  readonly name: string;
  readonly precision: number;
  readonly prevClose: string;
  readonly lastClose: string;
  readonly low: string;
  readonly high: string;
}

export const CRYPTO_TEST_DEFS: Readonly<Record<string, SeriesDefinition>> = {
  "BTC-USD": {
    symbol: "BTC-USD",
    name: "Bitcoin",
    precision: 2,
    prevClose: "95000.00",
    lastClose: "96123.45",
    low: "94500.00",
    high: "96500.00",
  },
  "ETH-USD": {
    symbol: "ETH-USD",
    name: "Ethereum",
    precision: 2,
    prevClose: "3400.00",
    lastClose: "3456.78",
    low: "3350.00",
    high: "3480.00",
  },
  "SOL-USD": {
    symbol: "SOL-USD",
    name: "Solana",
    precision: 2,
    prevClose: "180.00",
    lastClose: "174.50",
    low: "171.00",
    high: "182.50",
  },
  "XRP-USD": {
    symbol: "XRP-USD",
    name: "XRP",
    precision: 4,
    prevClose: "2.4000",
    lastClose: "2.3456",
    low: "2.3000",
    high: "2.4200",
  },
  "LTC-USD": {
    symbol: "LTC-USD",
    name: "Litecoin",
    precision: 2,
    prevClose: "100.00",
    lastClose: "104.25",
    low: "98.50",
    high: "105.00",
  },
  "LINK-USD": {
    symbol: "LINK-USD",
    name: "Chainlink",
    precision: 2,
    prevClose: "21.00",
    lastClose: "22.84",
    low: "20.80",
    high: "23.10",
  },
};

export const COINBASE_TEST_PRODUCT_ORDER = [
  "BTC-USD",
  "ETH-USD",
  "SOL-USD",
  "XRP-USD",
  "LTC-USD",
  "LINK-USD",
] as const;

export interface AlpacaTestDefinition {
  readonly symbol: string;
  readonly name: string;
  readonly assetClass: "us_equity" | "us_etf";
  readonly prev: string;
  readonly last: string;
  readonly low: string;
  readonly high: string;
}

function alpacaDef(
  symbol: string,
  name: string,
  assetClass: "us_equity" | "us_etf",
  prev: string,
  last: string,
  low: string,
  high: string,
): AlpacaTestDefinition {
  return { symbol, name, assetClass, prev, last, low, high };
}

export const ALPACA_TEST_DEFS: Readonly<Record<string, AlpacaTestDefinition>> = {
  SPY: alpacaDef("SPY", "SPDR S&P 500 ETF Trust", "us_etf", "590.00", "594.50", "588.00", "595.20"),
  QQQ: alpacaDef("QQQ", "Invesco QQQ Trust", "us_etf", "510.00", "512.25", "507.50", "513.00"),
  DIA: alpacaDef("DIA", "SPDR Dow Jones Industrial Average ETF Trust", "us_etf", "435.00", "433.10", "432.00", "435.80"),
  AAPL: alpacaDef("AAPL", "Apple", "us_equity", "225.00", "228.60", "223.50", "229.10"),
  MSFT: alpacaDef("MSFT", "Microsoft", "us_equity", "430.00", "421.00", "419.00", "431.00"),
  NVDA: alpacaDef("NVDA", "NVIDIA", "us_equity", "140.00", "145.50", "139.00", "146.20"),
  AMZN: alpacaDef("AMZN", "Amazon", "us_equity", "210.00", "207.30", "205.00", "211.00"),
  GOOGL: alpacaDef("GOOGL", "Alphabet", "us_equity", "175.00", "176.25", "173.50", "177.00"),
  META: alpacaDef("META", "Meta Platforms", "us_equity", "580.00", "590.10", "577.00", "591.00"),
  TSLA: alpacaDef("TSLA", "Tesla", "us_equity", "420.00", "410.40", "408.00", "421.00"),
  AVGO: alpacaDef("AVGO", "Broadcom", "us_equity", "230.00", "233.30", "228.00", "234.00"),
  JPM: alpacaDef("JPM", "JPMorgan Chase", "us_equity", "240.00", "241.20", "238.50", "241.80"),
  ORCL: alpacaDef("ORCL", "Oracle", "us_equity", "180.00", "178.20", "177.00", "181.50"),
  UNH: alpacaDef("UNH", "UnitedHealth Group", "us_equity", "510.00", "501.00", "499.00", "512.00"),
  XOM: alpacaDef("XOM", "Exxon Mobil", "us_equity", "110.00", "111.10", "109.20", "111.50"),
  JNJ: alpacaDef("JNJ", "Johnson & Johnson", "us_equity", "150.00", "149.40", "148.50", "150.50"),
  WMT: alpacaDef("WMT", "Walmart", "us_equity", "92.00", "93.38", "91.50", "93.60"),
  MA: alpacaDef("MA", "Mastercard", "us_equity", "520.00", "523.40", "518.00", "524.00"),
  PG: alpacaDef("PG", "Procter & Gamble", "us_equity", "168.00", "167.20", "166.50", "168.50"),
  HD: alpacaDef("HD", "Home Depot", "us_equity", "410.00", "414.55", "408.00", "415.00"),
  COST: alpacaDef("COST", "Costco Wholesale", "us_equity", "920.00", "926.00", "918.00", "927.00"),
  NFLX: alpacaDef("NFLX", "Netflix", "us_equity", "900.00", "882.00", "878.00", "901.00"),
  AMD: alpacaDef("AMD", "Advanced Micro Devices", "us_equity", "130.00", "128.05", "127.00", "130.50"),
};

export const SPARSE_ALPACA_SYMBOLS = ["AAPL", "MSFT"] as const;

export const SPY_DAILY_CLOSES = [
  "590.00",
  "592.10",
  "589.40",
  "593.20",
  "591.80",
  "594.50",
  "592.70",
  "595.10",
  "593.60",
  "596.20",
  "594.90",
  "597.30",
  "596.10",
  "598.40",
  "597.20",
  "599.50",
  "598.30",
  "600.70",
  "599.60",
  "601.90",
  "594.50",
] as const;

function parseScaled(value: string, precision: number): number {
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const [integer = "0", rawFraction = ""] = unsigned.split(".");
  const fraction = `${rawFraction}${"0".repeat(precision)}`.slice(0, precision);
  const scaled =
    Number(integer) * 10 ** precision + Number(fraction || "0");
  return negative ? -scaled : scaled;
}

function formatFixed(scaled: number, precision: number): string {
  const negative = scaled < 0;
  const magnitude = Math.abs(Math.trunc(scaled));
  const factor = 10 ** precision;
  const integer = Math.floor(magnitude / factor);
  const fraction = String(magnitude % factor).padStart(precision, "0");
  return `${negative && magnitude !== 0 ? "-" : ""}${integer}.${fraction}`;
}

function toProviderNumber(scaled: number, precision: number): number {
  return Number(formatFixed(scaled, precision));
}

interface GeneratedBar {
  readonly timestampMs: number;
  readonly openScaled: number;
  readonly highScaled: number;
  readonly lowScaled: number;
  readonly closeScaled: number;
  readonly volume: number;
}

function buildSeriesBars(
  definition: {
    readonly prevClose: string;
    readonly lastClose: string;
    readonly low: string;
    readonly high: string;
  },
  precision: number,
  endMs: number,
  spacingMs: number,
  count = 25,
): GeneratedBar[] {
  const prev = parseScaled(definition.prevClose, precision);
  const last = parseScaled(definition.lastClose, precision);
  const low = parseScaled(definition.low, precision);
  const high = parseScaled(definition.high, precision);
  const bars: GeneratedBar[] = [];
  let previousClose = prev;
  for (let index = 0; index < count; index += 1) {
    const isLast = index === count - 1;
    const close = isLast
      ? last
      : prev + Math.round(((last - prev) * index) / Math.max(count - 1, 1));
    const open = previousClose;
    const barHigh = isLast ? high : Math.max(open, close);
    const barLow = index === 0 ? low : Math.min(open, close);
    bars.push({
      timestampMs: endMs - (count - 1 - index) * spacingMs,
      openScaled: open,
      highScaled: barHigh,
      lowScaled: barLow,
      closeScaled: close,
      volume: 100 + index,
    });
    previousClose = close;
  }
  return bars;
}

export function createCoinbaseCandlesPayload(
  symbol: string,
  endMs = MARKET_TEST_HOUR_END_MS,
): unknown {
  const def = CRYPTO_TEST_DEFS[symbol];
  if (def === undefined) {
    throw new Error(`Unknown crypto fixture ${symbol}`);
  }
  const bars = buildSeriesBars(def, def.precision, endMs, HOUR_MS);
  return [...bars].reverse().map((bar) => [
    Math.floor(bar.timestampMs / 1_000),
    toProviderNumber(bar.lowScaled, def.precision),
    toProviderNumber(bar.highScaled, def.precision),
    toProviderNumber(bar.openScaled, def.precision),
    toProviderNumber(bar.closeScaled, def.precision),
    bar.volume,
  ]);
}

function deepCloseScaled(
  def: SeriesDefinition,
  granularityMs: number,
  offset: number,
): number {
  const precision = def.precision;
  const prev = parseScaled(def.prevClose, precision);
  const last = parseScaled(def.lastClose, precision);
  if (offset === 0) {
    return last;
  }
  const hoursAgo = offset * (granularityMs / HOUR_MS);
  const noise = Math.round(
    prev *
      0.0005 *
      Math.sin(offset * 0.37) *
      Math.sin(offset * 0.11 + 0.4),
  );
  let value: number;
  if (hoursAgo <= 24) {
    const ratio = 1 - hoursAgo / 24;
    value = prev + Math.round((last - prev) * ratio) + noise;
  } else {
    const swing =
      Math.sin((hoursAgo - 24) * 0.021) * Math.sin(offset * 0.053);
    value = prev + Math.round(prev * 0.025 * swing) + noise;
  }
  return Math.max(1, value);
}

export function createDeepCoinbaseCandlesPayload(
  symbol: string,
  granularitySeconds: number,
  startMs: number,
  endMs: number,
  anchorMs = MARKET_TEST_NOW_MS,
): unknown {
  const def = CRYPTO_TEST_DEFS[symbol];
  if (def === undefined) {
    throw new Error(`Unknown crypto fixture ${symbol}`);
  }
  const granularityMs = granularitySeconds * 1_000;
  if (!Number.isFinite(granularityMs) || granularityMs <= 0) {
    throw new Error("Invalid granularity");
  }
  const latestOpenMs = Math.floor(anchorMs / granularityMs) * granularityMs;
  if (endMs <= startMs) {
    return [];
  }
  const firstTimestamp = Math.ceil(startMs / granularityMs) * granularityMs;
  const lastTimestamp = Math.min(
    latestOpenMs,
    Math.floor((endMs - 1) / granularityMs) * granularityMs,
  );
  if (lastTimestamp < firstTimestamp) {
    return [];
  }
  const oldestOffset = (latestOpenMs - firstTimestamp) / granularityMs;
  const newestOffset = (latestOpenMs - lastTimestamp) / granularityMs;
  const ascending: Array<{
    timestampMs: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: string;
  }> = [];
  const base = parseScaled(def.prevClose, def.precision);
  for (let offset = oldestOffset; offset >= newestOffset; offset -= 1) {
    const timestampMs = latestOpenMs - offset * granularityMs;
    const close = deepCloseScaled(def, granularityMs, offset);
    const open = deepCloseScaled(def, granularityMs, offset + 1);
    let high: number;
    let low: number;
    if (offset === 0) {
      high = parseScaled(def.high, def.precision);
      low = parseScaled(def.low, def.precision);
      if (high < Math.max(open, close)) {
        high = Math.max(open, close);
      }
      if (low > Math.min(open, close)) {
        low = Math.min(open, close);
      }
    } else {
      const wick = Math.max(
        1,
        Math.round(
          base * 0.0006 * (0.5 + Math.abs(Math.sin(offset * 0.41))),
        ),
      );
      high = Math.max(open, close) + wick;
      low = Math.max(1, Math.min(open, close) - wick);
    }
    ascending.push({
      timestampMs,
      open,
      high,
      low,
      close,
      volume: String(100 + ((offset * 7) % 500)),
    });
  }
  const trimmed = ascending.slice(Math.max(0, ascending.length - 300));
  return [...trimmed].reverse().map((bar) => [
    Math.floor(bar.timestampMs / 1_000),
    toProviderNumber(bar.low, def.precision),
    toProviderNumber(bar.high, def.precision),
    toProviderNumber(bar.open, def.precision),
    toProviderNumber(bar.close, def.precision),
    Number(bar.volume),
  ]);
}

export function createCoinbaseProductsPayload(): unknown {
  return COINBASE_TEST_PRODUCT_ORDER.map((symbol) => {
    const def = CRYPTO_TEST_DEFS[symbol];
    if (def === undefined) {
      throw new Error(`Missing fixture def ${symbol}`);
    }
    const quoteIncrement = def.precision === 4 ? "0.0001" : "0.01";
    return {
      id: symbol,
      base_currency: def.symbol.split("-")[0] ?? def.symbol,
      quote_currency: "USD",
      display_name: def.name,
      status: "online",
      trading_disabled: false,
      quote_increment: quoteIncrement,
      base_increment: "0.00000001",
      base_min_size: "0.0001",
      base_max_size: "1000000",
      min_market_funds: "1",
      max_market_funds: "1000000",
      margin_enabled: false,
      post_only: false,
      limit_only: false,
      cancel_only: false,
      auction_mode: false,
      fx_stablecoin: false,
    };
  });
}

export function createAlpacaSnapshotEntry(
  definition: AlpacaTestDefinition,
  options: {
    readonly tradeTimestamp?: string;
    readonly dayTimestampMs?: number;
    readonly prevDayTimestampMs?: number;
  } = {},
): Record<string, unknown> {
  const prev = parseScaled(definition.prev, 2);
  return {
    latestTrade: {
      p: Number(definition.last),
      t: options.tradeTimestamp ?? MARKET_TEST_NOW,
      s: definition.symbol,
    },
    dailyBar: {
      t: new Date(options.dayTimestampMs ?? MARKET_TEST_DAY_START_MS).toISOString(),
      o: Number(definition.prev),
      h: Number(definition.high),
      l: Number(definition.low),
      c: Number(definition.last),
      v: 1_000,
    },
    prevDailyBar: {
      t: new Date(options.prevDayTimestampMs ?? MARKET_TEST_PREV_DAY_MS).toISOString(),
      o: Number(definition.prev),
      h: toProviderNumber(prev + 100, 2),
      l: toProviderNumber(prev - 100, 2),
      c: Number(definition.prev),
      v: 900,
    },
  };
}

export function createAlpacaSnapshotsPayload(
  symbols: readonly string[],
  options: {
    readonly tradeTimestamp?: string;
    readonly dayTimestampMs?: number;
    readonly prevDayTimestampMs?: number;
  } = {},
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const symbol of symbols) {
    const def = ALPACA_TEST_DEFS[symbol];
    if (def === undefined) {
      continue;
    }
    payload[symbol] = createAlpacaSnapshotEntry(def, options);
  }
  return payload;
}

export function createAlpacaBarsPayload(
  symbol: string,
  timeframe: "1Hour" | "1Day",
  options: {
    readonly endMs?: number;
    readonly closes?: readonly string[];
  } = {},
): Record<string, unknown> {
  if (timeframe === "1Day") {
    const closes = options.closes ?? SPY_DAILY_CLOSES;
    const endMs = options.endMs ?? MARKET_TEST_DAY_START_MS;
    const bars = closes.map((close, index) => {
      const closeScaled = parseScaled(close, 2);
      const openScaled =
        index === 0 ? closeScaled : parseScaled(closes[index - 1] ?? close, 2);
      return {
        t: new Date(endMs - (closes.length - 1 - index) * DAY_MS).toISOString(),
        o: toProviderNumber(openScaled, 2),
        h: toProviderNumber(Math.max(openScaled, closeScaled) + 50, 2),
        l: toProviderNumber(Math.min(openScaled, closeScaled) - 50, 2),
        c: toProviderNumber(closeScaled, 2),
        v: 5_000 + index,
      };
    });
    return { bars, symbol, next_page_token: null };
  }
  const def = ALPACA_TEST_DEFS[symbol];
  if (def === undefined) {
    throw new Error(`Unknown Alpaca fixture ${symbol}`);
  }
  const bars = buildSeriesBars(
    {
      prevClose: def.prev,
      lastClose: def.last,
      low: def.low,
      high: def.high,
    },
    2,
    options.endMs ?? MARKET_TEST_HOUR_END_MS,
    HOUR_MS,
  );
  return {
    bars: bars.map((bar) => ({
      t: new Date(bar.timestampMs).toISOString(),
      o: toProviderNumber(bar.openScaled, 2),
      h: toProviderNumber(bar.highScaled, 2),
      l: toProviderNumber(bar.lowScaled, 2),
      c: toProviderNumber(bar.closeScaled, 2),
      v: bar.volume,
    })),
    symbol,
    next_page_token: null,
  };
}

function deepAlpacaCloseScaled(
  definition: AlpacaTestDefinition,
  granularityMs: number,
  offset: number,
): number {
  const precision = 2;
  const prev = parseScaled(definition.prev, precision);
  const last = parseScaled(definition.last, precision);
  if (offset === 0) {
    return last;
  }
  const hoursAgo = offset * (granularityMs / HOUR_MS);
  const noise = Math.round(
    prev *
      0.0005 *
      Math.sin(offset * 0.37) *
      Math.sin(offset * 0.11 + 0.4),
  );
  let value: number;
  if (hoursAgo <= 24) {
    const ratio = 1 - hoursAgo / 24;
    value = prev + Math.round((last - prev) * ratio) + noise;
  } else {
    const swing =
      Math.sin((hoursAgo - 24) * 0.021) * Math.sin(offset * 0.053);
    value = prev + Math.round(prev * 0.025 * swing) + noise;
  }
  return Math.max(1, value);
}

export function createAlpacaDeepBarsPayload(
  symbol: string,
  timeframeToken: string,
  startMs: number,
  endMs: number,
  anchorMs = MARKET_TEST_NOW_MS,
): Array<Record<string, unknown>> {
  const definition = ALPACA_TEST_DEFS[symbol];
  if (definition === undefined) {
    throw new Error(`Unknown Alpaca fixture ${symbol}`);
  }
  const granularitySeconds =
    timeframeToken === "5Min"
      ? 300
      : timeframeToken === "15Min"
        ? 900
        : timeframeToken === "1Hour"
          ? 3_600
          : timeframeToken === "1Day"
            ? 86_400
            : null;
  if (granularitySeconds === null) {
    throw new Error("Unsupported Alpaca fixture timeframe");
  }
  const granularityMs = granularitySeconds * 1_000;
  const latestOpenMs = Math.floor(anchorMs / granularityMs) * granularityMs;
  if (endMs <= startMs) {
    return [];
  }
  const firstTimestamp = Math.ceil(startMs / granularityMs) * granularityMs;
  const lastTimestamp = Math.min(
    latestOpenMs,
    Math.floor((endMs - 1) / granularityMs) * granularityMs,
  );
  if (lastTimestamp < firstTimestamp) {
    return [];
  }
  const oldestOffset = (latestOpenMs - firstTimestamp) / granularityMs;
  const newestOffset = (latestOpenMs - lastTimestamp) / granularityMs;
  const base = parseScaled(definition.prev, 2);
  const bars: Array<Record<string, unknown>> = [];
  let previousCloseScaled: number | null = null;
  for (let offset = oldestOffset; offset >= newestOffset; offset -= 1) {
    const timestampMs = latestOpenMs - offset * granularityMs;
    const closeScaled = deepAlpacaCloseScaled(definition, granularityMs, offset);
    const generatedOpen =
      offset === 0
        ? parseScaled(definition.prev, 2)
        : deepAlpacaCloseScaled(definition, granularityMs, offset + 1);
    const openScaled = previousCloseScaled ?? generatedOpen;
    let highScaled;
    let lowScaled;
    if (offset === 0) {
      highScaled = parseScaled(definition.high, 2);
      lowScaled = parseScaled(definition.low, 2);
    } else {
      const wick = Math.max(
        1,
        Math.round(
          base * 0.0006 * (0.5 + Math.abs(Math.sin(offset * 0.41))),
        ),
      );
      highScaled = Math.max(openScaled, closeScaled) + wick;
      lowScaled = Math.max(1, Math.min(openScaled, closeScaled) - wick);
    }
    highScaled = Math.max(highScaled, openScaled, closeScaled);
    lowScaled = Math.max(1, Math.min(lowScaled, openScaled, closeScaled));
    bars.push({
      t: new Date(timestampMs).toISOString(),
      o: toProviderNumber(openScaled, 2),
      h: toProviderNumber(highScaled, 2),
      l: toProviderNumber(lowScaled, 2),
      c: toProviderNumber(closeScaled, 2),
      v: 100 + ((offset * 7) % 500),
      n: 10,
      vw: toProviderNumber(closeScaled, 2),
    });
    previousCloseScaled = closeScaled;
  }
  return bars;
}

export interface AlpacaChartBarsFixtureResult {
  readonly status: number;
  readonly body: unknown;
}

export function createAlpacaChartBarsFixtureResponse(
  symbol: string,
  url: URL,
  options: { readonly pageSize?: number; readonly anchorMs?: number } = {},
): AlpacaChartBarsFixtureResult {
  const definition = ALPACA_TEST_DEFS[symbol];
  if (definition === undefined) {
    return { status: 404, body: { error: "unknown fixture symbol" } };
  }
  const timeframeToken = url.searchParams.get("timeframe") ?? "1Hour";
  const startRaw = url.searchParams.get("start");
  const endRaw = url.searchParams.get("end");
  if (startRaw !== null || endRaw !== null) {
    if (startRaw === null || endRaw === null) {
      return { status: 400, body: { error: "incomplete window" } };
    }
    const startMs = Date.parse(startRaw);
    const endMs = Date.parse(endRaw);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return { status: 400, body: { error: "invalid window" } };
    }
    if (!["5Min", "15Min", "1Hour", "1Day"].includes(timeframeToken)) {
      return { status: 400, body: { error: "unsupported timeframe" } };
    }
    const allBars = createAlpacaDeepBarsPayload(
      symbol,
      timeframeToken,
      startMs,
      endMs,
      options.anchorMs,
    );
    const requestedLimit = Number(url.searchParams.get("limit") ?? "1000");
    const pageSize = Math.min(
      Math.max(
        Number.isFinite(requestedLimit) && requestedLimit >= 1
          ? Math.trunc(requestedLimit)
          : 1,
        1,
      ),
      options.pageSize ?? 1_000,
    );
    const rawToken = url.searchParams.get("page_token");
    let offset = 0;
    if (rawToken !== null) {
      if (!/^\d{1,9}$/.test(rawToken)) {
        return { status: 400, body: { error: "invalid page token" } };
      }
      offset = Number(rawToken);
      if (offset < 0 || offset > allBars.length) {
        return { status: 400, body: { error: "invalid page offset" } };
      }
    }
    const page = allBars.slice(offset, offset + pageSize);
    const nextOffset = offset + page.length;
    return {
      status: 200,
      body: {
        bars: page,
        symbol,
        next_page_token: nextOffset < allBars.length ? String(nextOffset) : null,
      },
    };
  }
  if (timeframeToken === "1Day") {
    if (symbol !== "SPY") {
      return { status: 404, body: { error: "unknown fixture symbol" } };
    }
    return { status: 200, body: createAlpacaBarsPayload(symbol, "1Day") };
  }
  if (timeframeToken !== "1Hour") {
    return { status: 400, body: { error: "unsupported timeframe" } };
  }
  return { status: 200, body: createAlpacaBarsPayload(symbol, "1Hour") };
}

export const TEST_TREASURY_YIELD_CSV = [
  "Date,1 Mo,2 Mo,3 Mo,4 Mo,6 Mo,1 Yr,2 Yr,3 Yr,5 Yr,7 Yr,10 Yr,20 Yr,30 Yr",
  "2026-12-24,4.20,4.22,4.24,4.26,4.28,4.10,4.05,4.08,4.11,4.14,4.15,4.55,4.72",
  "2026-12-23,4.18,4.20,4.22,4.24,4.26,4.08,4.03,4.06,4.09,4.12,4.10,4.52,4.70",
].join("\n");

export const TEST_FED_H10_CSV = [
  '"Series Description","Nominal Broad U.S. Dollar Index"',
  '"Unit","Index"',
  '"2026-12-24","121.35"',
  '"2026-12-23","121.10"',
].join("\n");

export interface MarketFixtureFailure {
  readonly status?: number;
  readonly throwError?: Error;
  readonly invalid?: boolean;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface MarketFixtureTransportOptions {
  readonly sparseAlpaca?: boolean;
  readonly alpacaPageSize?: number;
}

export interface MarketFixtureTransport {
  readonly transport: ProviderTransport;
  readonly requests: ProviderHttpRequest[];
  setFailure(
    source: "coinbase" | "alpaca" | "treasury" | "fed_h10",
    failure: MarketFixtureFailure | null,
  ): void;
  setSparseAlpaca(sparse: boolean): void;
}

export function createMarketFixtureTransport(
  options: MarketFixtureTransportOptions = {},
): MarketFixtureTransport {
  const requests: ProviderHttpRequest[] = [];
  const failures = new Map<string, MarketFixtureFailure>();
  let sparseAlpaca = options.sparseAlpaca === true;
  const alpacaPageSize = options.alpacaPageSize ?? 1_000;

  const transport: ProviderTransport = {
    async request(input): Promise<ProviderHttpResponse> {
      requests.push(input);
      const url = new URL(input.url);
      let source: "coinbase" | "alpaca" | "treasury" | "fed_h10";
      if (url.hostname === "api.coinbase.com") {
        source = "coinbase";
      } else if (url.hostname === "data.alpaca.markets") {
        source = "alpaca";
      } else if (url.hostname === "home.treasury.gov") {
        source = "treasury";
      } else if (url.hostname === "www.federalreserve.gov") {
        source = "fed_h10";
      } else {
        return { status: 404, body: { error: "unknown fixture host" } };
      }
      const failure = failures.get(source);
      if (failure !== undefined) {
        if (failure.throwError !== undefined) {
          throw failure.throwError;
        }
        if (failure.invalid === true) {
          return { status: 200, body: { invalid: "fixture-payload-marker" } };
        }
        return {
          status: failure.status ?? 503,
          body: { error: "fixture market failure" },
          ...(failure.headers === undefined ? {} : { headers: failure.headers }),
        };
      }
      if (source === "coinbase") {
        if (url.pathname === "/products") {
          return { status: 200, body: createCoinbaseProductsPayload() };
        }
        const productMatch = /^\/products\/([^/]+)$/.exec(url.pathname);
        if (productMatch !== null) {
          const symbol = decodeURIComponent(productMatch[1] ?? "");
          const all = createCoinbaseProductsPayload() as Array<
            Record<string, unknown>
          >;
          const product = all.find((entry) => entry.id === symbol);
          return product === undefined
            ? { status: 404, body: { error: "unknown fixture symbol" } }
            : { status: 200, body: product };
        }
        const match = /^\/products\/([^/]+)\/candles$/.exec(url.pathname);
        if (match === null) {
          return { status: 404, body: { error: "unknown fixture path" } };
        }
        const symbol = decodeURIComponent(match[1] ?? "");
        if (CRYPTO_TEST_DEFS[symbol] === undefined) {
          return { status: 404, body: { error: "unknown fixture symbol" } };
        }
        const startRaw = url.searchParams.get("start");
        const endRaw = url.searchParams.get("end");
        if (startRaw === null && endRaw === null) {
          return { status: 200, body: createCoinbaseCandlesPayload(symbol) };
        }
        if (startRaw === null || endRaw === null) {
          return { status: 400, body: { error: "incomplete window" } };
        }
        const granularity = Number(url.searchParams.get("granularity") ?? "");
        if (![300, 900, 3_600, 21_600, 86_400].includes(granularity)) {
          return { status: 400, body: { error: "unsupported granularity" } };
        }
        const startMs = Date.parse(startRaw);
        const endMs = Date.parse(endRaw);
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
          return { status: 400, body: { error: "invalid window" } };
        }
        return {
          status: 200,
          body: createDeepCoinbaseCandlesPayload(
            symbol,
            granularity,
            startMs,
            endMs,
          ),
        };
      }
      if (source === "alpaca") {
        if (url.pathname === "/v2/stocks/snapshots") {
          const requested = (url.searchParams.get("symbols") ?? "")
            .split(",")
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0);
          const symbols = sparseAlpaca
            ? requested.filter((symbol) =>
                (SPARSE_ALPACA_SYMBOLS as readonly string[]).includes(symbol),
              )
            : requested;
          return {
            status: 200,
            body: createAlpacaSnapshotsPayload(symbols),
          };
        }
        const barsMatch = /^\/v2\/stocks\/([^/]+)\/bars$/.exec(url.pathname);
        if (barsMatch !== null) {
          const symbol = decodeURIComponent(barsMatch[1] ?? "");
          const result = createAlpacaChartBarsFixtureResponse(symbol, url, {
            pageSize: alpacaPageSize,
          });
          return { ...result, body: result.body };
        }
        return { status: 404, body: { error: "unknown fixture path" } };
      }
      if (source === "treasury") {
        return { status: 200, body: TEST_TREASURY_YIELD_CSV };
      }
      return { status: 200, body: TEST_FED_H10_CSV };
    },
  };

  return {
    transport,
    requests,
    setFailure(source, failure): void {
      if (failure === null) {
        failures.delete(source);
      } else {
        failures.set(source, failure);
      }
    },
    setSparseAlpaca(sparse): void {
      sparseAlpaca = sparse;
    },
  };
}

export interface AlpacaTestVault {
  readonly vaultStore: SecretVaultStore;
  readonly keyringJson: string;
  readonly readKeyFile: (path: string) => string;
}

export function createTestVaultWithAlpacaCredentials(
  apiKey: string,
  apiSecret: string,
): AlpacaTestVault {
  const material = createTestKeyringMaterial(1, [1]);
  const keyring = VaultKeyring.parse(material.json);
  const rows: StoredVaultSecret[] = ["api_key", "api_secret"].map(
    (secretType) => {
      const sealed = sealSecret({
        keyring,
        provider: "alpaca",
        secretType,
        plaintext: secretType === "api_key" ? apiKey : apiSecret,
      });
      return {
        provider: "alpaca",
        secretType,
        keyVersion: sealed.keyVersion,
        nonce: sealed.nonce,
        ciphertext: sealed.ciphertext,
        authTag: sealed.authTag,
        createdAt: MARKET_TEST_NOW,
        updatedAt: MARKET_TEST_NOW,
      };
    },
  );
  return {
    vaultStore: createMemorySecretVaultStore(rows),
    keyringJson: material.json,
    readKeyFile: keyringReader(material.json),
  };
}
