#!/usr/bin/env node
/**
 * Deterministic market-data fixture server for Compose smoke and Playwright
 * E2E tests. It is never used by the production app: the test Compose override
 * points the app only at this service inside the test stack.
 *
 * App-facing endpoints:
 *   GET /v2/prices/BTC-USD/spot
 *   GET /products/{symbol}/candles?granularity=3600
 *   GET /alpaca/v2/stocks/snapshots?symbols=...&feed=iex
 *   GET /alpaca/v2/stocks/{symbol}/bars?timeframe=1Hour&limit=1000&feed=iex&start=...&end=...&page_token=...
 *   GET /treasury/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/...
 *   GET /fed/datadownload/Output.aspx?rel=H10...
 *
 * Test-control endpoints (published on localhost only by compose.e2e.yaml):
 *   GET  /__fixture/state
 *   POST /__fixture/state   { mode?, amount?, base?, currency?, status?, marketMode?, alpacaMode? }
 *   POST /__fixture/reset
 *   GET  /__fixture/market  deterministic validated market dataset summary
 *   GET  /__fixture/chart?symbol=...&timeframe=...&range=...
 *   POST /__fixture/chart/tick
 *   POST /__fixture/chart/append
 */
import { createServer } from "node:http";
import process from "node:process";

const port = Number(process.env.PORT ?? "8080");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  process.stderr.write("invalid PORT for Coinbase fixture server\n");
  process.exit(1);
}

const DEFAULT_STATE = Object.freeze({
  mode: "valid",
  amount: "96123.45",
  base: "BTC",
  currency: "USD",
  status: 500,
  marketMode: "valid",
  alpacaMode: "valid",
});
const MARKET_MODES = ["valid", "error", "sparse", "invalid"];
const ALPACA_MODES = [
  "valid",
  "error",
  "invalid",
  "malformed",
  "unauthorized",
  "rate_limited",
  "sip_forbidden",
  "unsupported_timeframe",
];

let state = { ...DEFAULT_STATE };
let requestCount = 0;
let chartClockOffsetMs = 0;
const chartOverrides = new Map();

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const SUPPORTED_GRANULARITIES = new Set([60, 300, 900, 3600, 21600, 86400]);
const CHART_TIMEFRAME_GRANULARITY = Object.freeze({
  "5m": 300,
  "15m": 900,
  "1h": 3_600,
  "6h": 21_600,
  "1d": 86_400,
});
const CHART_RANGE_DURATION_MS = Object.freeze({
  "1D": DAY_MS,
  "1W": 7 * DAY_MS,
  "1M": 30 * DAY_MS,
  "3M": 90 * DAY_MS,
});
const MAX_CHART_HISTORY_BARS = 5_000;

const CRYPTO_SPECS = Object.freeze({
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
});

const CRYPTO_ORDER = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"];
const PRODUCT_ORDER = [
  "BTC-USD",
  "ETH-USD",
  "SOL-USD",
  "XRP-USD",
  "LTC-USD",
  "LINK-USD",
];

const ALPACA_SPECS = Object.freeze({
  SPY: { name: "SPDR S&P 500 ETF Trust", assetClass: "us_etf", prev: "590.00", last: "594.50", low: "588.00", high: "595.20" },
  QQQ: { name: "Invesco QQQ Trust", assetClass: "us_etf", prev: "510.00", last: "512.25", low: "507.50", high: "513.00" },
  DIA: { name: "SPDR Dow Jones Industrial Average ETF Trust", assetClass: "us_etf", prev: "435.00", last: "433.10", low: "432.00", high: "435.80" },
  AAPL: { name: "Apple", assetClass: "us_equity", prev: "225.00", last: "228.60", low: "223.50", high: "229.10" },
  MSFT: { name: "Microsoft", assetClass: "us_equity", prev: "430.00", last: "421.00", low: "419.00", high: "431.00" },
  NVDA: { name: "NVIDIA", assetClass: "us_equity", prev: "140.00", last: "145.50", low: "139.00", high: "146.20" },
  AMZN: { name: "Amazon", assetClass: "us_equity", prev: "210.00", last: "207.30", low: "205.00", high: "211.00" },
  GOOGL: { name: "Alphabet", assetClass: "us_equity", prev: "175.00", last: "176.25", low: "173.50", high: "177.00" },
  META: { name: "Meta Platforms", assetClass: "us_equity", prev: "580.00", last: "590.10", low: "577.00", high: "591.00" },
  TSLA: { name: "Tesla", assetClass: "us_equity", prev: "420.00", last: "410.40", low: "408.00", high: "421.00" },
  AVGO: { name: "Broadcom", assetClass: "us_equity", prev: "230.00", last: "233.30", low: "228.00", high: "234.00" },
  JPM: { name: "JPMorgan Chase", assetClass: "us_equity", prev: "240.00", last: "241.20", low: "238.50", high: "241.80" },
  ORCL: { name: "Oracle", assetClass: "us_equity", prev: "180.00", last: "178.20", low: "177.00", high: "181.50" },
  UNH: { name: "UnitedHealth Group", assetClass: "us_equity", prev: "510.00", last: "501.00", low: "499.00", high: "512.00" },
  XOM: { name: "Exxon Mobil", assetClass: "us_equity", prev: "110.00", last: "111.10", low: "109.20", high: "111.50" },
  JNJ: { name: "Johnson & Johnson", assetClass: "us_equity", prev: "150.00", last: "149.40", low: "148.50", high: "150.50" },
  WMT: { name: "Walmart", assetClass: "us_equity", prev: "92.00", last: "93.38", low: "91.50", high: "93.60" },
  MA: { name: "Mastercard", assetClass: "us_equity", prev: "520.00", last: "523.40", low: "518.00", high: "524.00" },
  PG: { name: "Procter & Gamble", assetClass: "us_equity", prev: "168.00", last: "167.20", low: "166.50", high: "168.50" },
  HD: { name: "Home Depot", assetClass: "us_equity", prev: "410.00", last: "414.55", low: "408.00", high: "415.00" },
  COST: { name: "Costco Wholesale", assetClass: "us_equity", prev: "920.00", last: "926.00", low: "918.00", high: "927.00" },
  NFLX: { name: "Netflix", assetClass: "us_equity", prev: "900.00", last: "882.00", low: "878.00", high: "901.00" },
  AMD: { name: "Advanced Micro Devices", assetClass: "us_equity", prev: "130.00", last: "128.05", low: "127.00", high: "130.50" },
});

const ALPACA_ORDER = Object.keys(ALPACA_SPECS);
const INDEX_PROXY_ORDER = ["SPY", "QQQ", "DIA"];
const LARGE_CAP_ORDER = ALPACA_ORDER.filter((symbol) => !INDEX_PROXY_ORDER.includes(symbol));
const SPARSE_ALPACA_SYMBOLS = ["AAPL", "MSFT"];
const ALPACA_TIMEFRAME_GRANULARITY = Object.freeze({
  "5m": 300,
  "15m": 900,
  "1h": 3_600,
  "1d": 86_400,
});
const ALPACA_TIMEFRAME_TOKENS = Object.freeze({
  "5Min": 300,
  "15Min": 900,
  "1Hour": 3_600,
  "1Day": 86_400,
});
const ALPACA_PAGE_LIMIT = 1_000;

function alpacaSeriesSpec(symbol) {
  const spec = ALPACA_SPECS[symbol];
  if (spec === undefined) {
    return null;
  }
  return {
    symbol,
    name: spec.name,
    assetClass: spec.assetClass,
    precision: 2,
    prevClose: spec.prev,
    lastClose: spec.last,
    low: spec.low,
    high: spec.high,
  };
}
const ALPACA_SERIES_SPECS = Object.fromEntries(
  ALPACA_ORDER.map((symbol) => [symbol, alpacaSeriesSpec(symbol)]),
);
const SPY_DAILY_CLOSES = [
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
];

function parseScaled(value, precision) {
  const text = String(value).trim();
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const dot = unsigned.indexOf(".");
  const integer = dot === -1 ? unsigned : unsigned.slice(0, dot);
  const fractionRaw = dot === -1 ? "" : unsigned.slice(dot + 1);
  const fraction = `${fractionRaw}${"0".repeat(precision)}`.slice(0, precision);
  const scaled = Number(integer) * 10 ** precision + Number(fraction || "0");
  return negative ? -scaled : scaled;
}

function formatScaledFixed(scaled, precision) {
  const negative = scaled < 0;
  const magnitude = Math.abs(Math.trunc(scaled));
  const factor = 10 ** precision;
  const integer = Math.floor(magnitude / factor);
  const fraction = String(magnitude % factor).padStart(precision, "0");
  const sign = negative && magnitude !== 0 ? "-" : "";
  return precision > 0 ? `${sign}${integer}.${fraction}` : `${sign}${integer}`;
}

function normalizeScaled(scaled, precision) {
  const fixed = formatScaledFixed(scaled, precision);
  if (!fixed.includes(".")) {
    return fixed.replace(/^(-?)0+(?=\d)/, "$1");
  }
  const trimmed = fixed.replace(/0+$/, "").replace(/\.$/, "");
  return trimmed === "-0" ? "0" : trimmed;
}

function scaledToNumber(scaled, precision) {
  return Number(formatScaledFixed(scaled, precision));
}

function percentChangeFixed(prevScaled, currentScaled, precision = 2) {
  const diff = currentScaled - prevScaled;
  const negative = diff < 0;
  const factor = 10 ** precision;
  const rounded = Math.round((Math.abs(diff) * 100 * factor) / prevScaled);
  const formatted = formatScaledFixed(negative ? -rounded : rounded, precision);
  return formatted === "-0.00" ? "0.00" : formatted;
}

function buildSeries(def, precision, endMs) {
  const prev = parseScaled(def.prevClose ?? def.prev, precision);
  const last = parseScaled(def.lastClose ?? def.last, precision);
  const low = parseScaled(def.low, precision);
  const high = parseScaled(def.high, precision);
  const ascending = [];
  let previousClose = prev;
  for (let index = 0; index <= 24; index += 1) {
    const close =
      index === 24
        ? last
        : prev + Math.round(((last - prev) * index) / 24);
    const open = previousClose;
    const highBase = Math.max(open, close);
    const lowBase = Math.min(open, close);
    const barHigh = index === 24 ? high : highBase;
    const barLow = index === 0 ? low : lowBase;
    ascending.push({
      timestampMs: endMs - (24 - index) * HOUR_MS,
      openScaled: open,
      highScaled: barHigh,
      lowScaled: barLow,
      closeScaled: close,
      volume: 100 + index,
    });
    previousClose = close;
  }
  return {
    ascending,
    prev,
    last,
    low,
    high,
    summary: {
      price: formatScaledFixed(last, precision),
      changeAbsolute: normalizeScaled(last - prev, precision),
      changePercent: percentChangeFixed(prev, last, 2),
      dayLow: formatScaledFixed(low, precision),
      dayHigh: formatScaledFixed(high, precision),
    },
  };
}

function productPayload(spec) {
  const base = spec.symbol.split("-")[0] ?? spec.symbol;
  return {
    id: spec.symbol,
    base_currency: base,
    quote_currency: "USD",
    display_name: spec.name,
    status: "online",
    trading_disabled: false,
    quote_increment: spec.precision === 4 ? "0.0001" : "0.01",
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
}

function deepCloseScaled(spec, granularityMs, offset) {
  const precision = spec.precision;
  const prev = parseScaled(spec.prevClose, precision);
  const last = parseScaled(spec.lastClose, precision);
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
  let value;
  if (hoursAgo <= 24) {
    value = prev + Math.round((last - prev) * (1 - hoursAgo / 24)) + noise;
  } else {
    const swing =
      Math.sin((hoursAgo - 24) * 0.021) * Math.sin(offset * 0.053);
    value = prev + Math.round(prev * 0.025 * swing) + noise;
  }
  return Math.max(1, value);
}

function applyChartOverrides(symbol, granularitySeconds, bars) {
  let previousCloseScaled = null;
  for (const bar of bars) {
    const override = chartOverrides.get(
      `${symbol}:${granularitySeconds}:${bar.timestampMs}`,
    );
    let open = previousCloseScaled ?? bar.openScaled;
    let close = override?.closeScaled ?? bar.closeScaled;
    if (override?.openScaled !== undefined) {
      open = override.openScaled;
    }
    let high = override?.highScaled ?? bar.highScaled;
    let low = override?.lowScaled ?? bar.lowScaled;
    high = Math.max(high, open, close);
    low = Math.max(1, Math.min(low, open, close));
    const volume =
      override?.volume !== undefined ? String(override.volume) : bar.volume;
    bar.openScaled = open;
    bar.highScaled = high;
    bar.lowScaled = low;
    bar.closeScaled = close;
    bar.volume = volume;
    previousCloseScaled = close;
  }
}

function buildDeepAscendingBars(spec, granularitySeconds, startMs, endMs) {
  if (endMs <= startMs) {
    return [];
  }
  const granularityMs = granularitySeconds * 1_000;
  const latestOpenMs =
    Math.floor((Date.now() + chartClockOffsetMs) / granularityMs) *
    granularityMs;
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
  const base = parseScaled(spec.prevClose, spec.precision);
  const bars = [];
  for (let offset = oldestOffset; offset >= newestOffset; offset -= 1) {
    const timestampMs = latestOpenMs - offset * granularityMs;
    const closeScaled = deepCloseScaled(spec, granularityMs, offset);
    const openScaled = deepCloseScaled(spec, granularityMs, offset + 1);
    let highScaled;
    let lowScaled;
    if (offset === 0) {
      highScaled = parseScaled(spec.high, spec.precision);
      lowScaled = parseScaled(spec.low, spec.precision);
    } else {
      const wick = Math.max(
        1,
        Math.round(base * 0.0006 * (0.5 + Math.abs(Math.sin(offset * 0.41)))),
      );
      highScaled = Math.max(openScaled, closeScaled) + wick;
      lowScaled = Math.max(1, Math.min(openScaled, closeScaled) - wick);
    }
    highScaled = Math.max(highScaled, openScaled, closeScaled);
    lowScaled = Math.max(1, Math.min(lowScaled, openScaled, closeScaled));
    bars.push({
      timestampMs,
      openScaled,
      highScaled,
      lowScaled,
      closeScaled,
      volume: String(100 + ((offset * 7) % 500)),
    });
  }
  applyChartOverrides(spec.symbol, granularitySeconds, bars);
  return bars;
}

function formatDeepBar(spec, bar) {
  return {
    timestampMs: bar.timestampMs,
    open: formatScaledFixed(bar.openScaled, spec.precision),
    high: formatScaledFixed(bar.highScaled, spec.precision),
    low: formatScaledFixed(bar.lowScaled, spec.precision),
    close: formatScaledFixed(bar.closeScaled, spec.precision),
    volume: bar.volume,
  };
}

function cryptoSummary(spec) {
  const series = buildSeries(spec, spec.precision, 0);
  return {
    symbol: spec.symbol,
    name: spec.name,
    precision: spec.precision,
    currency: "USD",
    source: "coinbase",
    sourceLabel: "Coinbase",
    venue: "Coinbase",
    delayTier: "real-time",
    price: series.summary.price,
    changeAbsolute: series.summary.changeAbsolute,
    changePercent: series.summary.changePercent,
    dayLow: series.summary.dayLow,
    dayHigh: series.summary.dayHigh,
  };
}

function alpacaSummary(symbol, spec) {
  const series = buildSeries(
    { prevClose: spec.prev, lastClose: spec.last, low: spec.low, high: spec.high },
    2,
    0,
  );
  return {
    symbol,
    name: spec.name,
    assetClass: spec.assetClass,
    precision: 2,
    currency: "USD",
    source: "alpaca",
    sourceLabel: "Alpaca",
    venue: "Alpaca",
    delayTier: "real-time",
    price: series.summary.price,
    changeAbsolute: series.summary.changeAbsolute,
    changePercent: series.summary.changePercent,
    dayLow: series.summary.dayLow,
    dayHigh: series.summary.dayHigh,
  };
}

function sortMovers(summaries, limit = 3) {
  return [...summaries]
    .sort((left, right) => {
      const magnitude =
        Math.abs(Number(right.changePercent)) -
        Math.abs(Number(left.changePercent));
      if (magnitude !== 0) {
        return magnitude;
      }
      return left.symbol.localeCompare(right.symbol);
    })
    .slice(0, limit);
}

function computeRealizedVol(closes) {
  const numeric = closes.map((entry) => Number(entry));
  const returns = [];
  for (let index = 1; index < numeric.length; index += 1) {
    returns.push(Math.log(numeric[index] / numeric[index - 1]));
  }
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance =
    returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
    (returns.length - 1);
  return (Math.sqrt(variance) * Math.sqrt(252) * 100).toFixed(2);
}

function buildMarketSummary() {
  const crypto = Object.fromEntries(
    CRYPTO_ORDER.map((symbol) => [symbol, cryptoSummary(CRYPTO_SPECS[symbol])]),
  );
  const alpaca = Object.fromEntries(
    ALPACA_ORDER.map((symbol) => [symbol, alpacaSummary(symbol, ALPACA_SPECS[symbol])]),
  );
  const largeCaps = LARGE_CAP_ORDER.map((symbol) => alpaca[symbol]);
  const advancers = largeCaps.filter((entry) => Number(entry.changeAbsolute) > 0).length;
  const decliners = largeCaps.filter((entry) => Number(entry.changeAbsolute) < 0).length;
  const unchanged = largeCaps.length - advancers - decliners;
  const sparseLargeCaps = SPARSE_ALPACA_SYMBOLS.map((symbol) => alpaca[symbol]);
  const sparseAdvancers = sparseLargeCaps.filter(
    (entry) => Number(entry.changeAbsolute) > 0,
  ).length;
  return {
    crypto,
    cryptoMovers: sortMovers(CRYPTO_ORDER.map((symbol) => crypto[symbol])),
    alpaca,
    indexProxies: INDEX_PROXY_ORDER.map((symbol) => alpaca[symbol]),
    usLargeCaps: largeCaps,
    usMovers: sortMovers(largeCaps),
    us10y: {
      raw: "4.15",
      precision: 2,
      unit: "percent",
      source: "treasury",
      sourceLabel: "US Treasury",
      delayTier: "eod",
    },
    dxy: {
      raw: "121.35",
      precision: 2,
      unit: "index",
      source: "fed_h10",
      sourceLabel: "Federal Reserve H.10",
      delayTier: "eod",
    },
    realizedVolatility: {
      raw: computeRealizedVol(SPY_DAILY_CLOSES),
      precision: 2,
      unit: "percent",
      source: "alpaca",
      sourceLabel: "Alpaca",
      delayTier: "eod",
    },
    breadth: {
      raw: ((advancers / largeCaps.length) * 100).toFixed(2),
      precision: 2,
      unit: "percent",
      source: "alpaca",
      sourceLabel: "Alpaca",
      delayTier: "real-time",
      covered: largeCaps.length,
      universe: largeCaps.length,
      advancers,
      decliners,
      unchanged,
    },
    sparse: {
      alpaca: Object.fromEntries(
        SPARSE_ALPACA_SYMBOLS.map((symbol) => [symbol, alpaca[symbol]]),
      ),
      usMovers: sortMovers(sparseLargeCaps),
      breadth: {
        raw: ((sparseAdvancers / SPARSE_ALPACA_SYMBOLS.length) * 100).toFixed(2),
        covered: SPARSE_ALPACA_SYMBOLS.length,
        universe: largeCaps.length,
      },
    },
  };
}

function utcDateString(offsetDays) {
  return new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);
}

function sendJson(response, status, body, headers = {}) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    ...headers,
  });
  response.end(text);
}

function sendText(response, status, text, contentType = "text/csv; charset=utf-8") {
  response.writeHead(status, {
    "content-type": contentType,
    "cache-control": "no-store",
  });
  response.end(text);
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 16 * 1024) {
      throw new Error("body too large");
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim().length === 0) {
    return {};
  }
  const parsed = JSON.parse(text);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed)
  ) {
    throw new Error("body must be a JSON object");
  }
  return parsed;
}

function handleQuote(response) {
  requestCount += 1;
  switch (state.mode) {
    case "valid":
      sendJson(response, 200, {
        data: {
          amount: state.amount,
          base: state.base,
          currency: state.currency,
        },
      });
      return;
    case "http_error":
      sendJson(response, Number(state.status) || 500, {
        error: { message: "fixture provider failure" },
      });
      return;
    case "rate_limited":
      sendJson(
        response,
        429,
        { error: { message: "fixture rate limit" } },
        { "retry-after": "1" },
      );
      return;
    case "invalid_symbol":
      sendJson(response, 200, {
        data: {
          amount: state.amount,
          base: "ETH",
          currency: "EUR",
        },
      });
      return;
    case "invalid_amount":
      sendJson(response, 200, {
        data: {
          amount: state.amount,
          base: "BTC",
          currency: "USD",
        },
      });
      return;
    case "malformed_json":
      response.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      response.end("{not-valid-json");
      return;
    default:
      sendJson(response, 500, {
        error: { message: `unknown fixture mode: ${String(state.mode)}` },
      });
  }
}

function marketFailure(response) {
  if (state.marketMode === "error") {
    sendJson(response, 503, { error: { message: "fixture market provider failure" } });
    return true;
  }
  if (state.marketMode === "invalid") {
    sendJson(response, 200, { invalid: "fixture-market-payload", data: null });
    return true;
  }
  return false;
}

function buildFixtureChart(symbol, timeframe, range = "1M") {
  const granularitySeconds = CHART_TIMEFRAME_GRANULARITY[timeframe];
  const rangeDurationMs = CHART_RANGE_DURATION_MS[range];
  if (granularitySeconds === undefined || rangeDurationMs === undefined) {
    return null;
  }
  const cryptoSpec = CRYPTO_SPECS[symbol];
  if (cryptoSpec !== undefined) {
    const granularityMs = granularitySeconds * 1_000;
    const requestedBars = Math.max(1, Math.ceil(rangeDurationMs / granularityMs));
    const targetBars = Math.min(requestedBars, MAX_CHART_HISTORY_BARS);
    const latestOpenMs =
      Math.floor((Date.now() + chartClockOffsetMs) / granularityMs) *
      granularityMs;
    const startMs = latestOpenMs - (targetBars - 1) * granularityMs;
    const bars = buildDeepAscendingBars(
      cryptoSpec,
      granularitySeconds,
      startMs,
      latestOpenMs + granularityMs,
    );
    return {
      symbol,
      name: cryptoSpec.name,
      timeframe,
      range,
      source: "coinbase",
      sourceLabel: "Coinbase",
      venue: "Coinbase",
      delayTier: "real-time",
      precision: cryptoSpec.precision,
      currency: "USD",
      bars: bars.map((bar) => formatDeepBar(cryptoSpec, bar)),
    };
  }
  const alpacaSpec = ALPACA_SERIES_SPECS[symbol];
  if (
    alpacaSpec === undefined ||
    ALPACA_TIMEFRAME_GRANULARITY[timeframe] === undefined
  ) {
    return null;
  }
  const granularityMs = granularitySeconds * 1_000;
  const requestedBars = Math.max(1, Math.ceil(rangeDurationMs / granularityMs));
  const targetBars = Math.min(requestedBars, MAX_CHART_HISTORY_BARS);
  const latestOpenMs =
    Math.floor((Date.now() + chartClockOffsetMs) / granularityMs) *
    granularityMs;
  const startMs = latestOpenMs - (targetBars - 1) * granularityMs;
  const bars = buildDeepAscendingBars(
    alpacaSpec,
    granularitySeconds,
    startMs,
    latestOpenMs + granularityMs,
  );
  return {
    symbol,
    name: alpacaSpec.name,
    timeframe,
    range,
    source: "alpaca",
    sourceLabel: "Alpaca IEX",
    venue: "Alpaca",
    delayTier: "real-time",
    precision: alpacaSpec.precision,
    currency: "USD",
    bars: bars.map((bar) => formatDeepBar(alpacaSpec, bar)),
  };
}

function handleCryptoCandles(response, symbol, url) {
  requestCount += 1;
  if (marketFailure(response)) {
    return;
  }
  const spec = CRYPTO_SPECS[symbol];
  if (spec === undefined) {
    sendJson(response, 404, { error: { message: "unsupported fixture symbol" } });
    return;
  }
  const startRaw = url.searchParams.get("start");
  const endRaw = url.searchParams.get("end");
  const granularityRaw = url.searchParams.get("granularity");
  if (startRaw === null && endRaw === null) {
    if (granularityRaw !== "3600" && granularityRaw !== null) {
      sendJson(response, 400, { error: { message: "unsupported granularity" } });
      return;
    }
    const nowHourMs = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
    const series = buildSeries(spec, spec.precision, nowHourMs);
    const candles = [...series.ascending].reverse().map((bar) => [
      Math.floor(bar.timestampMs / 1000),
      scaledToNumber(bar.lowScaled, spec.precision),
      scaledToNumber(bar.highScaled, spec.precision),
      scaledToNumber(bar.openScaled, spec.precision),
      scaledToNumber(bar.closeScaled, spec.precision),
      bar.volume,
    ]);
    sendJson(response, 200, candles);
    return;
  }
  if (startRaw === null || endRaw === null) {
    sendJson(response, 400, { error: { message: "incomplete candle window" } });
    return;
  }
  const granularitySeconds = Number(granularityRaw ?? "");
  if (!SUPPORTED_GRANULARITIES.has(granularitySeconds)) {
    sendJson(response, 400, { error: { message: "unsupported granularity" } });
    return;
  }
  const startMs = Date.parse(startRaw);
  const endMs = Date.parse(endRaw);
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    endMs <= startMs
  ) {
    sendJson(response, 400, { error: { message: "invalid candle window" } });
    return;
  }
  const bars = buildDeepAscendingBars(
    spec,
    granularitySeconds,
    startMs,
    endMs,
  );
  const page = bars.slice(Math.max(0, bars.length - 300));
  const candles = [...page].reverse().map((bar) => [
    Math.floor(bar.timestampMs / 1000),
    scaledToNumber(bar.lowScaled, spec.precision),
    scaledToNumber(bar.highScaled, spec.precision),
    scaledToNumber(bar.openScaled, spec.precision),
    scaledToNumber(bar.closeScaled, spec.precision),
    Number(bar.volume),
  ]);
  sendJson(response, 200, candles);
}

function handleProducts(response) {
  requestCount += 1;
  if (marketFailure(response)) {
    return;
  }
  sendJson(
    response,
    200,
    PRODUCT_ORDER.map((symbol) => productPayload(CRYPTO_SPECS[symbol])),
  );
}

function handleProduct(response, symbol) {
  requestCount += 1;
  if (marketFailure(response)) {
    return;
  }
  const spec = CRYPTO_SPECS[symbol];
  if (spec === undefined) {
    sendJson(response, 404, { error: { message: "unsupported fixture product" } });
    return;
  }
  sendJson(response, 200, productPayload(spec));
}

function parsePositiveScaledValue(value, precision, label) {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error(`${label} must be a positive number`);
  }
  const text = String(value).trim();
  if (text.length === 0) {
    throw new Error(`${label} must be a positive number`);
  }
  if (typeof value === "string" && !/^\d+(?:\.\d+)?$/.test(text)) {
    throw new Error(`${label} must be a positive decimal number`);
  }
  const parsed =
    typeof value === "string"
      ? parseScaled(text, precision)
      : Math.round(Number(value) * 10 ** precision);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive number`);
  }
  return parsed;
}

async function handleChartTick(request, response) {
  try {
    const body = await readJsonBody(request);
    const allowed = ["symbol", "granularity", "open", "high", "low", "close", "volume"];
    for (const key of Object.keys(body)) {
      if (!allowed.includes(key)) {
        sendJson(response, 400, { error: "unsupported chart tick field" });
        return;
      }
    }
    const symbol = typeof body.symbol === "string" ? body.symbol : "BTC-USD";
    const spec = CRYPTO_SPECS[symbol] ?? ALPACA_SERIES_SPECS[symbol];
    if (spec === undefined) {
      sendJson(response, 400, { error: "unsupported fixture symbol" });
      return;
    }
    const granularitySeconds = Number(body.granularity ?? 3600);
    if (!SUPPORTED_GRANULARITIES.has(granularitySeconds)) {
      sendJson(response, 400, { error: "unsupported granularity" });
      return;
    }
    const update = {};
    for (const field of ["open", "high", "low", "close"]) {
      if (body[field] !== undefined) {
        update[`${field}Scaled`] = parsePositiveScaledValue(
          body[field],
          spec.precision,
          field,
        );
      }
    }
    if (body.volume !== undefined) {
      const volume = Number(body.volume);
      if (!Number.isFinite(volume) || volume < 0) {
        throw new Error("volume must be a non-negative number");
      }
      update.volume = volume;
    }
    if (Object.keys(update).length === 0) {
      sendJson(response, 400, { error: "chart tick requires at least one price field" });
      return;
    }
    const granularityMs = granularitySeconds * 1_000;
    const timestampMs =
      Math.floor((Date.now() + chartClockOffsetMs) / granularityMs) *
      granularityMs;
    const key = `${symbol}:${granularitySeconds}:${timestampMs}`;
    const previous = chartOverrides.get(key) ?? {};
    chartOverrides.set(key, { ...previous, ...update });
    sendJson(response, 200, {
      ok: true,
      symbol,
      granularity: granularitySeconds,
      timestampMs,
      overrides: chartOverrides.size,
    });
  } catch (error) {
    sendJson(response, 400, {
      error: error instanceof Error ? error.message : "invalid chart tick body",
    });
  }
}

async function handleChartAppend(request, response) {
  try {
    const body = await readJsonBody(request);
    const allowed = ["symbol", "granularity"];
    for (const key of Object.keys(body)) {
      if (!allowed.includes(key)) {
        sendJson(response, 400, { error: "unsupported chart append field" });
        return;
      }
    }
    const symbol = typeof body.symbol === "string" ? body.symbol : "BTC-USD";
    const spec = CRYPTO_SPECS[symbol] ?? ALPACA_SERIES_SPECS[symbol];
    if (spec === undefined) {
      sendJson(response, 400, { error: "unsupported fixture symbol" });
      return;
    }
    const granularitySeconds = Number(body.granularity ?? 3600);
    if (!SUPPORTED_GRANULARITIES.has(granularitySeconds)) {
      sendJson(response, 400, { error: "unsupported granularity" });
      return;
    }
    chartClockOffsetMs += granularitySeconds * 1_000;
    sendJson(response, 200, {
      ok: true,
      symbol,
      granularity: granularitySeconds,
      chartClockOffsetMs,
    });
  } catch (error) {
    sendJson(response, 400, {
      error: error instanceof Error ? error.message : "invalid chart append body",
    });
  }
}

function alpacaFailure(response, apiKey, apiSecret, feed, checkFeed) {
  if (
    typeof apiKey !== "string" ||
    apiKey.length === 0 ||
    typeof apiSecret !== "string" ||
    apiSecret.length === 0
  ) {
    sendJson(response, 401, { error: { message: "missing alpaca credentials" } });
    return true;
  }
  if (
    state.alpacaMode === "unauthorized" ||
    apiKey.startsWith("invalid-") ||
    apiSecret.startsWith("invalid-")
  ) {
    sendJson(response, 401, { error: { message: "invalid alpaca credentials" } });
    return true;
  }
  if (
    state.alpacaMode === "sip_forbidden" &&
    checkFeed &&
    feed !== "iex"
  ) {
    sendJson(response, 403, {
      error: { message: "fixture alpaca feed is not included in this plan" },
    });
    return true;
  }
  if (state.alpacaMode === "rate_limited") {
    sendJson(
      response,
      429,
      { error: { message: "fixture alpaca rate limit" } },
      { "retry-after": "5" },
    );
    return true;
  }
  if (state.alpacaMode === "malformed" || state.alpacaMode === "invalid") {
    sendJson(response, 200, { invalid: "fixture-alpaca-payload-marker" });
    return true;
  }
  if (state.alpacaMode === "error") {
    sendJson(response, 503, { error: { message: "fixture alpaca error" } });
    return true;
  }
  if (state.alpacaMode === "unsupported_timeframe") {
    sendJson(response, 400, {
      error: { message: "fixture unsupported alpaca timeframe" },
    });
    return true;
  }
  return false;
}

function formatAlpacaDeepBar(bar) {
  return {
    t: new Date(bar.timestampMs).toISOString(),
    o: scaledToNumber(bar.openScaled, 2),
    h: scaledToNumber(bar.highScaled, 2),
    l: scaledToNumber(bar.lowScaled, 2),
    c: scaledToNumber(bar.closeScaled, 2),
    v: Number(bar.volume),
    n: 10,
    vw: scaledToNumber(bar.closeScaled, 2),
  };
}

function handleAlpacaSnapshots(response, url, apiKey, apiSecret) {
  requestCount += 1;
  if (marketFailure(response)) {
    return;
  }
  const feed = url.searchParams.get("feed") ?? "iex";
  if (alpacaFailure(response, apiKey, apiSecret, feed, true)) {
    return;
  }
  const requested = (url.searchParams.get("symbols") ?? "")
    .split(",")
    .map((symbol) => symbol.trim())
    .filter((symbol) => symbol.length > 0);
  const nowIso = new Date().toISOString();
  const todayStartMs = Math.floor(Date.now() / DAY_MS) * DAY_MS;
  const todayIso = new Date(todayStartMs).toISOString();
  const yesterdayIso = new Date(todayStartMs - DAY_MS).toISOString();
  const snapshots = {};
  for (const symbol of requested) {
    const spec = ALPACA_SPECS[symbol];
    if (spec === undefined) {
      continue;
    }
    if (state.marketMode === "sparse" && !SPARSE_ALPACA_SYMBOLS.includes(symbol)) {
      continue;
    }
    const prev = parseScaled(spec.prev, 2);
    const prevHigh = prev + 100;
    const prevLow = prev - 100;
    snapshots[symbol] = {
      latestTrade: { p: Number(spec.last), t: nowIso, s: symbol },
      dailyBar: {
        t: todayIso,
        o: Number(spec.prev),
        h: Number(spec.high),
        l: Number(spec.low),
        c: Number(spec.last),
        v: 1000,
        n: 10,
        vw: Number(spec.last),
      },
      prevDailyBar: {
        t: yesterdayIso,
        o: Number(spec.prev),
        h: scaledToNumber(prevHigh, 2),
        l: scaledToNumber(prevLow, 2),
        c: Number(spec.prev),
        v: 900,
        n: 9,
        vw: Number(spec.prev),
      },
    };
  }
  sendJson(response, 200, snapshots);
}

function handleAlpacaBars(response, symbol, url, apiKey, apiSecret) {
  requestCount += 1;
  if (marketFailure(response)) {
    return;
  }
  const feed = url.searchParams.get("feed") ?? "iex";
  if (alpacaFailure(response, apiKey, apiSecret, feed, true)) {
    return;
  }
  const seriesSpec = ALPACA_SERIES_SPECS[symbol];
  if (seriesSpec === undefined) {
    sendJson(response, 404, { error: { message: "unsupported fixture symbol" } });
    return;
  }
  const timeframeToken = url.searchParams.get("timeframe") ?? "1Hour";
  const granularitySeconds = ALPACA_TIMEFRAME_TOKENS[timeframeToken];
  if (granularitySeconds === undefined) {
    sendJson(response, 400, { error: { message: "unsupported fixture timeframe" } });
    return;
  }
  const rawLimit = Number(url.searchParams.get("limit") ?? "1000");
  if (!Number.isFinite(rawLimit) || rawLimit < 1) {
    sendJson(response, 400, { error: { message: "invalid fixture limit" } });
    return;
  }
  const startRaw = url.searchParams.get("start");
  const endRaw = url.searchParams.get("end");
  if (startRaw !== null || endRaw !== null) {
    if (startRaw === null || endRaw === null) {
      sendJson(response, 400, { error: { message: "incomplete fixture window" } });
      return;
    }
    const startMs = Date.parse(startRaw);
    const endMs = Date.parse(endRaw);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      sendJson(response, 400, { error: { message: "invalid fixture window" } });
      return;
    }
    const limit = Math.min(Math.trunc(rawLimit), ALPACA_PAGE_LIMIT);
    const allBars = buildDeepAscendingBars(
      seriesSpec,
      granularitySeconds,
      startMs,
      endMs,
    );
    const pageToken = url.searchParams.get("page_token");
    let offset = 0;
    if (pageToken !== null) {
      if (!/^\d{1,9}$/.test(pageToken)) {
        sendJson(response, 400, { error: { message: "invalid fixture page token" } });
        return;
      }
      offset = Number(pageToken);
      if (offset < 0 || offset > allBars.length) {
        sendJson(response, 400, { error: { message: "invalid fixture page offset" } });
        return;
      }
    }
    const page = allBars.slice(offset, offset + limit);
    const nextOffset = offset + page.length;
    sendJson(response, 200, {
      bars: page.map(formatAlpacaDeepBar),
      symbol,
      next_page_token:
        nextOffset < allBars.length ? String(nextOffset) : null,
    });
    return;
  }
  // Legacy no-window requests used by Market Pulse snapshots/watchlist/tests.
  const limit = Math.min(Math.max(Math.trunc(rawLimit) || 25, 1), 300);
  if (timeframeToken === "1Day" && symbol === "SPY") {
    const todayStartMs = Math.floor(Date.now() / DAY_MS) * DAY_MS;
    const bars = [];
    for (let index = 0; index < SPY_DAILY_CLOSES.length; index += 1) {
      const close = parseScaled(SPY_DAILY_CLOSES[index], 2);
      const open = index === 0 ? close : parseScaled(SPY_DAILY_CLOSES[index - 1], 2);
      const high = Math.max(open, close) + 50;
      const low = Math.min(open, close) - 50;
      bars.push({
        t: new Date(todayStartMs - (SPY_DAILY_CLOSES.length - 1 - index) * DAY_MS).toISOString(),
        o: scaledToNumber(open, 2),
        h: scaledToNumber(high, 2),
        l: scaledToNumber(low, 2),
        c: scaledToNumber(close, 2),
        v: 5000 + index,
        n: 100 + index,
        vw: scaledToNumber(close, 2),
      });
    }
    const trimmed = bars.slice(Math.max(0, bars.length - limit));
    sendJson(response, 200, {
      bars: trimmed,
      symbol,
      next_page_token: null,
    });
    return;
  }
  if (timeframeToken === "1Hour") {
    const nowHourMs = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
    const series = buildSeries(seriesSpec, 2, nowHourMs);
    const trimmed = series.ascending.slice(Math.max(0, 25 - limit));
    sendJson(response, 200, {
      bars: trimmed.map((bar) => ({
        t: new Date(bar.timestampMs).toISOString(),
        o: scaledToNumber(bar.openScaled, 2),
        h: scaledToNumber(bar.highScaled, 2),
        l: scaledToNumber(bar.lowScaled, 2),
        c: scaledToNumber(bar.closeScaled, 2),
        v: bar.volume,
        n: 10 + bar.volume,
        vw: scaledToNumber(bar.closeScaled, 2),
      })),
      symbol,
      next_page_token: null,
    });
    return;
  }
  const granularityMs = granularitySeconds * 1_000;
  const latestOpenMs =
    Math.floor((Date.now() + chartClockOffsetMs) / granularityMs) * granularityMs;
  const startMs = latestOpenMs - (limit - 1) * granularityMs;
  const bars = buildDeepAscendingBars(
    seriesSpec,
    granularitySeconds,
    startMs,
    latestOpenMs + granularityMs,
  );
  sendJson(response, 200, {
    bars: bars.map(formatAlpacaDeepBar),
    symbol,
    next_page_token: null,
  });
}

function handleTreasuryYield(response) {
  requestCount += 1;
  if (marketFailure(response)) {
    return;
  }
  const header =
    "Date,1 Mo,2 Mo,3 Mo,4 Mo,6 Mo,1 Yr,2 Yr,3 Yr,5 Yr,7 Yr,10 Yr,20 Yr,30 Yr";
  const latest = utcDateString(-1);
  const previous = utcDateString(-2);
  const row = (date, tenYear) =>
    `${date},4.20,4.22,4.24,4.26,4.28,4.10,4.05,4.08,4.11,4.14,${tenYear},4.55,4.72`;
  sendText(response, 200, `${header}\n${row(latest, "4.15")}\n${row(previous, "4.10")}\n`);
}

function handleFedH10(response) {
  requestCount += 1;
  if (marketFailure(response)) {
    return;
  }
  const latest = utcDateString(-1);
  const previous = utcDateString(-2);
  const lines = [
    '"Series Description","Nominal Broad U.S. Dollar Index"',
    '"Unit","Index"',
    `"${latest}","121.35"`,
    `"${previous}","121.10"`,
    "",
  ];
  sendText(response, 200, lines.join("\n"));
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://fixture.local");
  const handler = async () => {
    if (
      request.method === "GET" &&
      url.pathname === "/v2/prices/BTC-USD/spot"
    ) {
      handleQuote(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/products") {
      handleProducts(response);
      return;
    }
    if (request.method === "GET" && url.pathname.startsWith("/products/")) {
      const segments = url.pathname.split("/").filter(Boolean);
      const product = decodeURIComponent(segments[1] ?? "");
      if (segments.length === 2 && product.length > 0) {
        handleProduct(response, product);
        return;
      }
      if (segments[2] === "candles" && product.endsWith("-USD")) {
        handleCryptoCandles(response, product, url);
        return;
      }
    }
    if (
      request.method === "GET" &&
      url.pathname === "/alpaca/v2/stocks/snapshots"
    ) {
      const apiKey = request.headers["apca-api-key-id"];
      const apiSecret = request.headers["apca-api-secret-key"];
      if (typeof apiKey !== "string" || typeof apiSecret !== "string") {
        sendJson(response, 401, { error: { message: "missing alpaca credentials" } });
        return;
      }
      handleAlpacaSnapshots(response, url, apiKey, apiSecret);
      return;
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith("/alpaca/v2/stocks/") &&
      url.pathname.endsWith("/bars")
    ) {
      const apiKey = request.headers["apca-api-key-id"];
      const apiSecret = request.headers["apca-api-secret-key"];
      if (typeof apiKey !== "string" || typeof apiSecret !== "string") {
        sendJson(response, 401, { error: { message: "missing alpaca credentials" } });
        return;
      }
      const segments = url.pathname.split("/").filter(Boolean);
      const symbol = decodeURIComponent(segments[3] ?? "");
      handleAlpacaBars(response, symbol, url, apiKey, apiSecret);
      return;
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith("/treasury/") &&
      url.pathname.includes("daily-treasury-rates.csv")
    ) {
      handleTreasuryYield(response);
      return;
    }
    if (
      request.method === "GET" &&
      url.pathname.startsWith("/fed/") &&
      url.pathname.includes("Output.aspx")
    ) {
      handleFedH10(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/__fixture/state") {
      sendJson(response, 200, {
        state,
        requestCount,
        chartClockOffsetMs,
        chartOverrideCount: chartOverrides.size,
      });
      return;
    }
    if (request.method === "GET" && url.pathname === "/__fixture/market") {
      sendJson(response, 200, buildMarketSummary());
      return;
    }
    if (request.method === "GET" && url.pathname === "/__fixture/chart") {
      const symbol = url.searchParams.get("symbol") ?? "BTC-USD";
      const timeframe = url.searchParams.get("timeframe") ?? "1h";
      const range = url.searchParams.get("range") ?? "1M";
      const chart = buildFixtureChart(symbol, timeframe, range);
      if (chart === null) {
        sendJson(response, 404, { error: "unsupported fixture chart" });
        return;
      }
      sendJson(response, 200, chart);
      return;
    }
    if (
      request.method === "POST" &&
      url.pathname === "/__fixture/chart/tick"
    ) {
      await handleChartTick(request, response);
      return;
    }
    if (
      request.method === "POST" &&
      url.pathname === "/__fixture/chart/append"
    ) {
      await handleChartAppend(request, response);
      return;
    }
    if (request.method === "POST" && url.pathname === "/__fixture/state") {
      try {
        const patch = await readJsonBody(request);
        const allowed = [
          "mode",
          "amount",
          "base",
          "currency",
          "status",
          "marketMode",
          "alpacaMode",
        ];
        for (const key of Object.keys(patch)) {
          if (!allowed.includes(key)) {
            sendJson(response, 400, { error: "unsupported fixture field" });
            return;
          }
        }
        if (patch.marketMode !== undefined && !MARKET_MODES.includes(patch.marketMode)) {
          sendJson(response, 400, { error: "unsupported fixture marketMode" });
          return;
        }
        if (patch.alpacaMode !== undefined && !ALPACA_MODES.includes(patch.alpacaMode)) {
          sendJson(response, 400, { error: "unsupported fixture alpacaMode" });
          return;
        }
        state = { ...state, ...patch };
        sendJson(response, 200, {
          state,
          requestCount,
          chartClockOffsetMs,
          chartOverrideCount: chartOverrides.size,
        });
      } catch (error) {
        sendJson(response, 400, {
          error: error instanceof Error ? error.message : "invalid body",
        });
      }
      return;
    }
    if (request.method === "POST" && url.pathname === "/__fixture/reset") {
      state = { ...DEFAULT_STATE };
      requestCount = 0;
      chartClockOffsetMs = 0;
      chartOverrides.clear();
      sendJson(response, 200, { state, requestCount });
      return;
    }
    sendJson(response, 404, { error: "not found" });
  };
  void handler().catch((error) => {
    if (!response.headersSent) {
      sendJson(response, 500, { error: "fixture internal error" });
    } else {
      response.end();
    }
    process.stderr.write(
      `coinbase fixture error: ${error instanceof Error ? error.name : "Error"}\n`,
    );
  });
});

server.listen(port, "0.0.0.0", () => {
  process.stdout.write(`coinbase fixture listening on ${String(port)}\n`);
});

function shutdown() {
  server.close(() => process.exit(0));
  server.closeAllConnections();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
