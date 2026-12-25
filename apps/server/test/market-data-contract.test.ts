import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  catalogInstrumentFor,
  usIndexProxyInstruments,
  usLargeCapInstruments,
  type MarketInstrumentDefinition,
} from "@chartheart/shared";
import {
  fetchAlpacaBars,
  fetchAlpacaSnapshots,
  parseAlpacaBarsPayload,
  parseAlpacaSnapshotsPayload,
} from "../src/marketdata/alpaca.js";
import {
  fetchCoinbaseCandles,
  parseCoinbaseCandlesPayload,
} from "../src/marketdata/coinbase.js";
import { MarketProviderError } from "../src/marketdata/errors.js";
import {
  fetchFedH10BroadDollar,
  parseFedH10BroadDollarCsv,
} from "../src/marketdata/fed-h10.js";
import {
  fetchTreasuryYield10Y,
  parseTreasuryYieldCsv,
} from "../src/marketdata/treasury.js";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "../src/provider/transport.js";
import {
  ALPACA_TEST_DEFS,
  MARKET_TEST_NOW_MS,
  TEST_FED_H10_CSV,
  TEST_TREASURY_YIELD_CSV,
  createAlpacaBarsPayload,
  createAlpacaSnapshotEntry,
  createAlpacaSnapshotsPayload,
  createCoinbaseCandlesPayload,
} from "./support/market-data-fixtures.js";

function syntheticSecret(label: string): string {
  return [label, randomUUID().replaceAll("-", "")].join("-");
}

function instrument(symbol: string): MarketInstrumentDefinition {
  const entry = catalogInstrumentFor(symbol);
  if (entry === null) {
    throw new Error(`Missing catalog fixture ${symbol}`);
  }
  return entry;
}

function expectRejection(
  action: () => unknown,
  expected: {
    readonly code: string;
    readonly reason: string;
    readonly retryable?: boolean;
  },
): void {
  let thrown: unknown;
  try {
    action();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(MarketProviderError);
  expect(thrown).toMatchObject(expected);
}

function stubTransport(
  responseOrHandler:
    | ProviderHttpResponse
    | ((request: ProviderHttpRequest) => Promise<ProviderHttpResponse> | ProviderHttpResponse),
): { readonly transport: ProviderTransport; readonly requests: ProviderHttpRequest[] } {
  const requests: ProviderHttpRequest[] = [];
  return {
    requests,
    transport: {
      async request(input): Promise<ProviderHttpResponse> {
        requests.push(input);
        return typeof responseOrHandler === "function"
          ? responseOrHandler(input)
          : responseOrHandler;
      },
    },
  };
}

describe("Coinbase candle provider validation", () => {
  const btc = instrument("BTC-USD");

  it("validates newest-first candles and normalizes them into a canonical snapshot", () => {
    const snapshot = parseCoinbaseCandlesPayload(
      createCoinbaseCandlesPayload("BTC-USD"),
      { instrument: btc, fetchedAtMs: MARKET_TEST_NOW_MS },
    );
    expect(snapshot).toMatchObject({
      kind: "bars",
      source: "coinbase",
      venue: "Coinbase",
      symbol: "BTC-USD",
      timeframe: "1h",
      currency: "USD",
      precision: 2,
      delayTier: "real-time",
      dataOrigin: "provider",
    });
    expect(snapshot.bars).toHaveLength(25);
    expect(snapshot.bars[0]?.close).toBe("95000.00");
    expect(snapshot.bars.at(-1)?.close).toBe("96123.45");
    expect(snapshot.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("rejects corrupted, duplicate, out-of-order, unaligned and precision-overflow candle payloads", () => {
    const valid = () => createCoinbaseCandlesPayload("BTC-USD") as Array<Array<number>>;
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload([], {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "invalid_payload", reason: "schema_invalid", retryable: false },
    );
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload({ candles: [] }, {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "invalid_payload", reason: "schema_invalid", retryable: false },
    );
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload([[1, 2, 3]], {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "invalid_payload", reason: "schema_invalid", retryable: false },
    );

    const duplicate = valid();
    duplicate[0]![0] = duplicate[1]![0]!;
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload(duplicate, {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "duplicate_timestamp", reason: "duplicate_timestamp" },
    );

    const outOfOrder = valid();
    const first = outOfOrder[0]!;
    outOfOrder[0] = outOfOrder[1]!;
    outOfOrder[1] = first;
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload(outOfOrder, {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "non_monotonic_timestamp", reason: "non_monotonic_timestamp" },
    );

    const unaligned = valid().map((row) => [row[0]! + 1_800, ...row.slice(1)]);
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload(unaligned, {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "invalid_payload", reason: "unaligned_timestamp" },
    );

    const nonPositive = valid();
    nonPositive[0]![4] = 0;
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload(nonPositive, {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "invalid_payload", reason: "non_positive_price" },
    );

    const highBelow = valid();
    highBelow[0]![2] = 1;
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload(highBelow, {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "invalid_payload", reason: "high_below_open_close" },
    );

    const lowAbove = valid();
    lowAbove[0]![1] = 999_999;
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload(lowAbove, {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "invalid_payload", reason: "low_above_open_close" },
    );

    const negativeVolume = valid();
    negativeVolume[0]![5] = -1;
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload(negativeVolume, {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "invalid_payload", reason: "negative_volume" },
    );

    const nonFinite = valid();
    nonFinite[0]![4] = Number.NaN;
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload(nonFinite, {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "invalid_payload", reason: "schema_invalid" },
    );

    const stringPrice = valid();
    stringPrice[0]![4] = "96123.45" as unknown as number;
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload(stringPrice, {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "invalid_payload", reason: "schema_invalid" },
    );

    const precisionOverflow = valid();
    precisionOverflow[0]![4] = 96123.456;
    expectRejection(
      () =>
        parseCoinbaseCandlesPayload(precisionOverflow, {
          instrument: btc,
          fetchedAtMs: MARKET_TEST_NOW_MS,
        }),
      { code: "invalid_payload", reason: "price_precision_exceeded" },
    );

    const xrp = instrument("XRP-USD");
    const xrpPayload = createCoinbaseCandlesPayload("XRP-USD") as Array<Array<number>>;
    expect(
      parseCoinbaseCandlesPayload(xrpPayload, {
        instrument: xrp,
        fetchedAtMs: MARKET_TEST_NOW_MS,
      }).bars.at(-1)?.close,
    ).toBe("2.3456");
  });
});

describe("Alpaca BYOK snapshot and bar provider validation", () => {
  const allAlpaca = [...usIndexProxyInstruments(), ...usLargeCapInstruments()];
  const allSymbols = allAlpaca.map((entry) => entry.symbol);

  it("validates snapshots for all requested symbols and handles sparse symbol sets", () => {
    const parsed = parseAlpacaSnapshotsPayload(
      createAlpacaSnapshotsPayload(allSymbols),
      { instruments: allAlpaca, fetchedAtMs: MARKET_TEST_NOW_MS },
    );
    expect(parsed.missingSymbols).toEqual([]);
    expect(parsed.snapshots.size).toBe(23);
    expect(parsed.snapshots.get("SPY")).toMatchObject({
      previousClose: "590.00",
      changeAbsolute: "4.5",
      changePercent: "0.76",
    });
    expect(parsed.snapshots.get("NVDA")).toMatchObject({
      changeAbsolute: "5.5",
      changePercent: "3.93",
    });
    expect(parsed.snapshots.get("SPY")?.quote).toMatchObject({
      symbol: "SPY",
      price: "594.50",
      source: "alpaca",
      timestampSource: "provider",
    });
    expect(parsed.snapshots.get("SPY")?.snapshotId).toMatch(
      /^sha256:[0-9a-f]{64}$/,
    );

    const sparse = parseAlpacaSnapshotsPayload(
      createAlpacaSnapshotsPayload(["AAPL"]),
      { instruments: [instrument("SPY"), instrument("AAPL")], fetchedAtMs: MARKET_TEST_NOW_MS },
    );
    expect([...sparse.snapshots.keys()]).toEqual(["AAPL"]);
    expect(sparse.missingSymbols).toEqual(["SPY"]);

    const empty = parseAlpacaSnapshotsPayload(
      {},
      { instruments: allAlpaca, fetchedAtMs: MARKET_TEST_NOW_MS },
    );
    expect(empty.snapshots.size).toBe(0);
    expect(empty.missingSymbols).toEqual(allSymbols);
  });

  it("rejects malformed, non-positive, precision-overflow and OHLC-violating snapshots", () => {
    const aapl = instrument("AAPL");
    type SnapshotEntry = {
      latestTrade: { p: unknown; t: unknown; s?: string };
      dailyBar: { v: unknown; l: unknown };
      prevDailyBar: { h: unknown };
    };
    const validEntry = (): SnapshotEntry =>
      createAlpacaSnapshotEntry(ALPACA_TEST_DEFS.AAPL!) as unknown as SnapshotEntry;
    const parse = (payload: unknown) =>
      parseAlpacaSnapshotsPayload(payload, {
        instruments: [aapl],
        fetchedAtMs: MARKET_TEST_NOW_MS,
      });

    expectRejection(() => parse([]), {
      code: "invalid_payload",
      reason: "schema_invalid",
    });
    expectRejection(() => parse({ AAPL: "not-an-object" }), {
      code: "invalid_payload",
      reason: "schema_invalid",
    });

    const missingTrade = validEntry();
    delete (missingTrade as Partial<SnapshotEntry>).latestTrade;
    expectRejection(() => parse({ AAPL: missingTrade }), {
      code: "invalid_payload",
      reason: "schema_invalid",
    });

    const badTimestamp = validEntry();
    badTimestamp.latestTrade.t = "not-a-timestamp";
    expectRejection(() => parse({ AAPL: badTimestamp }), {
      code: "invalid_payload",
      reason: "invalid_timestamp",
    });

    const zeroPrice = validEntry();
    zeroPrice.latestTrade.p = 0;
    expectRejection(() => parse({ AAPL: zeroPrice }), {
      code: "invalid_payload",
      reason: "non_positive_price",
    });

    const negativePrice = validEntry();
    negativePrice.latestTrade.p = -10;
    expectRejection(() => parse({ AAPL: negativePrice }), {
      code: "invalid_payload",
      reason: "non_positive_price",
    });

    const nonFinite = validEntry();
    nonFinite.latestTrade.p = Number.POSITIVE_INFINITY;
    expectRejection(() => parse({ AAPL: nonFinite }), {
      code: "invalid_payload",
      reason: "schema_invalid",
    });

    const stringPrice = validEntry();
    stringPrice.latestTrade.p = "228.60";
    expectRejection(() => parse({ AAPL: stringPrice }), {
      code: "invalid_payload",
      reason: "schema_invalid",
    });

    const precisionOverflow = validEntry();
    precisionOverflow.latestTrade.p = 228.605;
    expectRejection(() => parse({ AAPL: precisionOverflow }), {
      code: "invalid_payload",
      reason: "price_precision_exceeded",
    });

    const missingPrev = validEntry();
    delete (missingPrev as Partial<SnapshotEntry>).prevDailyBar;
    expectRejection(() => parse({ AAPL: missingPrev }), {
      code: "invalid_payload",
      reason: "schema_invalid",
    });

    const badPrev = validEntry();
    badPrev.prevDailyBar.h = 1;
    expectRejection(() => parse({ AAPL: badPrev }), {
      code: "invalid_payload",
      reason: "high_below_open_close",
    });

    const negativeVolume = validEntry();
    negativeVolume.dailyBar.v = -5;
    expectRejection(() => parse({ AAPL: negativeVolume }), {
      code: "invalid_payload",
      reason: "negative_volume",
    });

    const badLow = validEntry();
    badLow.dailyBar.l = 300;
    expectRejection(() => parse({ AAPL: badLow }), {
      code: "invalid_payload",
      reason: "low_above_open_close",
    });
  });

  it("validates hourly and daily bar payloads and rejects corrupted bars", () => {
    const aapl = instrument("AAPL");
    const hourly = parseAlpacaBarsPayload(
      createAlpacaBarsPayload("AAPL", "1Hour"),
      { instrument: aapl, timeframe: "1h", fetchedAtMs: MARKET_TEST_NOW_MS },
    );
    expect(hourly.bars).toHaveLength(25);
    expect(hourly.bars[0]?.close).toBe("225.00");
    expect(hourly.bars.at(-1)?.close).toBe("228.60");

    const spy = instrument("SPY");
    const daily = parseAlpacaBarsPayload(
      createAlpacaBarsPayload("SPY", "1Day"),
      { instrument: spy, timeframe: "1d", fetchedAtMs: MARKET_TEST_NOW_MS },
    );
    expect(daily.bars).toHaveLength(21);
    expect(daily.bars.at(-1)?.close).toBe("594.50");
    expect(daily.bars.every((bar) => bar.timestampMs % 86_400_000 === 0)).toBe(
      true,
    );

    const validHourly = () =>
      createAlpacaBarsPayload("AAPL", "1Hour") as {
        bars: Array<Record<string, unknown>>;
        symbol: string;
      };
    const parse = (payload: unknown) =>
      parseAlpacaBarsPayload(payload, {
        instrument: aapl,
        timeframe: "1h",
        fetchedAtMs: MARKET_TEST_NOW_MS,
      });

    expectRejection(
      () => parse({ ...validHourly(), symbol: "MSFT" }),
      { code: "invalid_payload", reason: "symbol_mismatch" },
    );
    expectRejection(
      () => parse({ ...validHourly(), bars: [] }),
      { code: "invalid_payload", reason: "empty_series" },
    );

    const duplicate = validHourly();
    duplicate.bars[1]!.t = duplicate.bars[0]!.t;
    expectRejection(() => parse(duplicate), {
      code: "duplicate_timestamp",
      reason: "duplicate_timestamp",
    });

    const outOfOrder = validHourly();
    const first = outOfOrder.bars[0]!;
    outOfOrder.bars[0] = outOfOrder.bars[1]!;
    outOfOrder.bars[1] = first;
    expectRejection(() => parse(outOfOrder), {
      code: "non_monotonic_timestamp",
      reason: "non_monotonic_timestamp",
    });

    const unaligned = validHourly();
    for (const bar of unaligned.bars) {
      bar.t = new Date(Date.parse(String(bar.t)) + 1_800_000).toISOString();
    }
    expectRejection(() => parse(unaligned), {
      code: "invalid_payload",
      reason: "unaligned_timestamp",
    });

    const highBelow = validHourly();
    highBelow.bars[0]!.h = 1;
    expectRejection(() => parse(highBelow), {
      code: "invalid_payload",
      reason: "high_below_open_close",
    });

    const negativeVolume = validHourly();
    negativeVolume.bars[0]!.v = -1;
    expectRejection(() => parse(negativeVolume), {
      code: "invalid_payload",
      reason: "negative_volume",
    });

    const precision = validHourly();
    precision.bars[0]!.c = 228.605;
    expectRejection(() => parse(precision), {
      code: "invalid_payload",
      reason: "price_precision_exceeded",
    });
  });

  it("normalizes Alpaca HTTP failures and keeps credentials out of errors and responses", async () => {
    const apiKey = syntheticSecret("fixture-alpaca-key");
    const apiSecret = syntheticSecret("fixture-alpaca-secret");
    const unauthorized = stubTransport({
      status: 401,
      body: { message: `invalid key ${apiKey} ${apiSecret}` },
    });
    await expect(
      fetchAlpacaSnapshots({
        transport: unauthorized.transport,
        baseUrl: "https://data.alpaca.markets",
        credentials: { apiKey, apiSecret },
        instruments: [instrument("SPY")],
        fetchedAtMs: MARKET_TEST_NOW_MS,
      }),
    ).rejects.toMatchObject({
      code: "invalid_credentials",
      reason: "unauthorized",
      retryable: false,
      httpStatus: 401,
    });

    const rateLimited = stubTransport({
      status: 429,
      body: { message: "too many requests" },
    });
    await expect(
      fetchAlpacaBars({
        transport: rateLimited.transport,
        baseUrl: "https://data.alpaca.markets",
        credentials: { apiKey, apiSecret },
        instrument: instrument("AAPL"),
        timeframe: "1h",
        limit: 25,
        fetchedAtMs: MARKET_TEST_NOW_MS,
      }),
    ).rejects.toMatchObject({
      code: "rate_limited",
      reason: "rate_limited",
      retryable: true,
      httpStatus: 429,
    });

    const ok = stubTransport({
      status: 200,
      body: createAlpacaSnapshotsPayload(["SPY"]),
    });
    await expect(
      fetchAlpacaSnapshots({
        transport: ok.transport,
        baseUrl: "https://data.alpaca.markets",
        credentials: { apiKey, apiSecret },
        instruments: [instrument("SPY")],
        fetchedAtMs: MARKET_TEST_NOW_MS,
      }),
    ).resolves.toMatchObject({ missingSymbols: [] });
    expect(ok.requests[0]?.url).toBe(
      "https://data.alpaca.markets/v2/stocks/snapshots?symbols=SPY&feed=iex",
    );
    expect(ok.requests[0]?.headers["APCA-API-KEY-ID"]).toBe(apiKey);
    expect(ok.requests[0]?.headers["APCA-API-SECRET-KEY"]).toBe(apiSecret);
    expect(JSON.stringify(ok.requests[0]?.headers)).not.toBe("");
  });
});

describe("official macro CSV provider validation", () => {
  it("parses the latest validated Treasury 10Y yield and rejects malformed CSVs", () => {
    const value = parseTreasuryYieldCsv(TEST_TREASURY_YIELD_CSV);
    expect(value).toMatchObject({
      raw: "4.15",
      recordDate: "2026-12-24",
      asOfMs: Date.parse("2026-12-24T00:00:00.000Z"),
    });
    expect(value.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);

    const reversed = [
      "Date,1 Mo,10 Yr",
      "2026-12-23,4.10,4.10",
      "2026-12-24,4.20,4.15",
    ].join("\n");
    expect(parseTreasuryYieldCsv(reversed).raw).toBe("4.15");

    const header = "Date,1 Mo,10 Yr";
    expectRejection(() => parseTreasuryYieldCsv(header), {
      code: "invalid_payload",
      reason: "empty_series",
    });
    expectRejection(() => parseTreasuryYieldCsv(""), {
      code: "invalid_payload",
      reason: "schema_invalid",
    });
    expectRejection(() => parseTreasuryYieldCsv(42), {
      code: "invalid_payload",
      reason: "schema_invalid",
    });
    expectRejection(() => parseTreasuryYieldCsv("Date,1 Mo\n2026-12-24,4.2"), {
      code: "invalid_payload",
      reason: "schema_invalid",
    });
    expectRejection(() => parseTreasuryYieldCsv(`${header}\n2026-12-24,4.2,n/a`), {
      code: "invalid_payload",
      reason: "schema_invalid",
    });
    expectRejection(() => parseTreasuryYieldCsv(`${header}\n2026-13-40,4.2,4.15`), {
      code: "invalid_payload",
      reason: "invalid_timestamp",
    });
    expectRejection(
      () => parseTreasuryYieldCsv(`${header}\n2026-12-24,4.2,4.15\n2026-12-24,4.2,4.16`),
      { code: "duplicate_timestamp", reason: "duplicate_timestamp" },
    );
  });

  it("parses the latest Fed H.10 broad dollar index and rejects missing/malformed series", () => {
    const value = parseFedH10BroadDollarCsv(TEST_FED_H10_CSV);
    expect(value).toMatchObject({
      raw: "121.35",
      recordDate: "2026-12-24",
      seriesLabel: "Nominal Broad U.S. Dollar Index",
      asOfMs: Date.parse("2026-12-24T00:00:00.000Z"),
    });
    expect(value.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);

    const reversed = [
      '"Series Description","Nominal Broad U.S. Dollar Index"',
      '"2026-12-23","121.10"',
      '"2026-12-24","121.35"',
    ].join("\n");
    expect(parseFedH10BroadDollarCsv(reversed).raw).toBe("121.35");

    expectRejection(
      () =>
        parseFedH10BroadDollarCsv(
          '"Series Description","H.10 Foreign Exchange Rates"\n"2026-12-24","1.05"',
        ),
      { code: "invalid_payload", reason: "schema_invalid" },
    );
    expectRejection(
      () =>
        parseFedH10BroadDollarCsv(
          '"Series Description","Nominal Broad U.S. Dollar Index"\n"2026-12-24","not-a-number"',
        ),
      { code: "invalid_payload", reason: "schema_invalid" },
    );
    expectRejection(
      () =>
        parseFedH10BroadDollarCsv(
          '"Series Description","Nominal Broad U.S. Dollar Index"\n"2026-13-40","121.35"',
        ),
      { code: "invalid_payload", reason: "invalid_timestamp" },
    );
    expectRejection(
      () =>
        parseFedH10BroadDollarCsv(
          '"Series Description","Nominal Broad U.S. Dollar Index"\n"2026-12-24","121.35"\n"2026-12-24","121.40"',
        ),
      { code: "duplicate_timestamp", reason: "duplicate_timestamp" },
    );
    expectRejection(
      () =>
        parseFedH10BroadDollarCsv(
          '"Series Description","Nominal Broad U.S. Dollar Index"\n',
        ),
      { code: "invalid_payload", reason: "empty_series" },
    );
    expectRejection(() => parseFedH10BroadDollarCsv(null), {
      code: "invalid_payload",
      reason: "schema_invalid",
    });
  });

  it("normalizes Coinbase and official macro HTTP/network failures", async () => {
    const coinbase503 = stubTransport({ status: 503, body: { error: "down" } });
    await expect(
      fetchCoinbaseCandles({
        transport: coinbase503.transport,
        baseUrl: "https://api.coinbase.com",
        instrument: instrument("BTC-USD"),
        fetchedAtMs: MARKET_TEST_NOW_MS,
      }),
    ).rejects.toMatchObject({
      code: "provider_http_error",
      reason: "http_status",
      retryable: true,
      httpStatus: 503,
    });
    expect(coinbase503.requests[0]?.url).toBe(
      "https://api.coinbase.com/products/BTC-USD/candles?granularity=3600",
    );

    const rateLimited = stubTransport({ status: 429, body: {} });
    await expect(
      fetchTreasuryYield10Y({
        transport: rateLimited.transport,
        baseUrl: "https://home.treasury.gov",
        fetchedAtMs: MARKET_TEST_NOW_MS,
      }),
    ).rejects.toMatchObject({
      code: "rate_limited",
      reason: "rate_limited",
      retryable: true,
    });
    expect(rateLimited.requests[0]?.url).toContain(
      "daily-treasury-rates.csv/2026/all?type=daily_treasury_yield_curve",
    );

    const invalidBody = stubTransport({
      status: 200,
      body: { invalid: "fixture-payload-marker" },
    });
    await expect(
      fetchFedH10BroadDollar({
        transport: invalidBody.transport,
        baseUrl: "https://www.federalreserve.gov",
      }),
    ).rejects.toMatchObject({
      code: "invalid_payload",
      reason: "schema_invalid",
      retryable: false,
    });
    expect(invalidBody.requests[0]?.url).toContain(
      "https://www.federalreserve.gov/datadownload/Output.aspx?rel=H10",
    );

    const timeoutError = new Error("timed out");
    timeoutError.name = "TimeoutError";
    const timeout = stubTransport(() => {
      throw timeoutError;
    });
    await expect(
      fetchCoinbaseCandles({
        transport: timeout.transport,
        baseUrl: "https://api.coinbase.com",
        instrument: instrument("BTC-USD"),
        fetchedAtMs: MARKET_TEST_NOW_MS,
      }),
    ).rejects.toMatchObject({ code: "timeout", reason: "timeout", retryable: true });

    const offline = stubTransport(() => {
      throw new Error("socket closed");
    });
    await expect(
      fetchTreasuryYield10Y({
        transport: offline.transport,
        baseUrl: "https://home.treasury.gov",
        fetchedAtMs: MARKET_TEST_NOW_MS,
      }),
    ).rejects.toMatchObject({
      code: "network_error",
      reason: "network_error",
      retryable: true,
    });
  });
});
