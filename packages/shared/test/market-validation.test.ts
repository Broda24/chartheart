import { describe, expect, it } from "vitest";
import {
  ProviderDataError,
  aggregateBarSnapshot,
  findBarGaps,
  mergeCanonicalBarSnapshots,
  normalizeProviderBars,
  normalizeProviderQuote,
  type CanonicalBarSnapshot,
} from "@chartheart/shared";
import {
  FIXTURE_FETCHED_AT_MS,
  FIXTURE_QUOTE_FETCHED_AT_MS,
  FIXTURE_QUOTE_TIMESTAMP_MS,
  validBarOptions,
  validBarPayload,
  validQuoteOptions,
  validQuotePayload,
} from "./support/market-fixture-harness.js";

const T0 = Date.parse("2026-12-25T10:00:00.000Z");

function expectProviderError(
  action: () => unknown,
  expected: { readonly code: string; readonly reason: string },
): void {
  let captured: unknown;
  try {
    action();
  } catch (error) {
    captured = error;
  }
  expect(captured).toBeInstanceOf(ProviderDataError);
  const error = captured as ProviderDataError;
  expect(error.code).toBe(expected.code);
  expect(error.reason).toBe(expected.reason);
  expect(error.retryable).toBe(false);
}

function barPayload(
  bars: readonly Record<string, string | number>[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    symbol: "BTC-USD",
    timeframe: "1m",
    currency: "USD",
    bars,
    ...overrides,
  };
}

describe("canonical provider bar normalization", () => {
  it("preserves source, venue, symbol, timeframe, currency, precision, tick size, UTC ms timestamps, fetch time, delay tier and snapshot identity", () => {
    const payload = validBarPayload();
    const first = payload.bars[0];
    if (first !== undefined) {
      first.volume = "12.500";
    }
    const snapshot = normalizeProviderBars(payload, validBarOptions());

    expect(snapshot.kind).toBe("bars");
    expect(snapshot).toMatchObject({
      source: "coinbase",
      venue: "Coinbase",
      symbol: "BTC-USD",
      timeframe: "1m",
      currency: "USD",
      precision: 2,
      tickSize: "0.01",
      fetchedAtMs: FIXTURE_FETCHED_AT_MS,
      delayTier: "real-time",
      dataOrigin: "provider",
      demoLabel: null,
    });
    expect(snapshot.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(snapshot.snapshotId).toBe(`sha256:${snapshot.snapshotHash}`);
    expect(snapshot.snapshotHash).toHaveLength(64);
    expect(snapshot.bars).toHaveLength(3);
    expect(snapshot.bars[0]).toEqual({
      source: "coinbase",
      venue: "Coinbase",
      symbol: "BTC-USD",
      timeframe: "1m",
      currency: "USD",
      precision: 2,
      tickSize: "0.01",
      timestampMs: T0,
      open: "96000.00",
      high: "96100.00",
      low: "95900.00",
      close: "96050.00",
      volume: "12.5",
      fetchedAtMs: FIXTURE_FETCHED_AT_MS,
      delayTier: "real-time",
      dataOrigin: "provider",
      demoLabel: null,
      snapshotId: snapshot.snapshotId,
      snapshotHash: snapshot.snapshotHash,
    });
    expect(snapshot.bars.map((bar) => bar.timestampMs)).toEqual([
      T0,
      T0 + 60_000,
      T0 + 120_000,
    ]);
  });

  it("normalizes ISO offsets, epoch milliseconds, trailing decimal zeros and fixed precision", () => {
    const payload = barPayload([
      {
        timestamp: "2026-12-25T11:00:00+01:00",
        open: "100.5",
        high: "101",
        low: "99.50",
        close: "100.25",
        volume: "1.500",
      },
      {
        timestamp: T0 + 60_000,
        open: "100.250",
        high: "100.75",
        low: "100.1",
        close: "100.5",
        volume: "0",
      },
    ]);
    const snapshot = normalizeProviderBars(payload, validBarOptions());
    expect(snapshot.bars[0]).toMatchObject({
      timestampMs: T0,
      open: "100.50",
      high: "101.00",
      low: "99.50",
      close: "100.25",
      volume: "1.5",
    });
    expect(snapshot.bars[1]).toMatchObject({
      timestampMs: T0 + 60_000,
      open: "100.25",
      high: "100.75",
      low: "100.10",
      close: "100.50",
      volume: "0",
    });
  });

  it("stable snapshot identity is deterministic and content-addressed", () => {
    const a = normalizeProviderBars(validBarPayload(), validBarOptions());
    const b = normalizeProviderBars(validBarPayload(), {
      ...validBarOptions(),
      fetchedAtMs: FIXTURE_FETCHED_AT_MS + 12_345,
    });
    expect(a.snapshotHash).toBe(b.snapshotHash);
    expect(a.snapshotId).toBe(b.snapshotId);
    expect(b.fetchedAtMs).toBe(FIXTURE_FETCHED_AT_MS + 12_345);

    const changedPayload = validBarPayload();
    const first = changedPayload.bars[0];
    if (first !== undefined) {
      first.close = "96050.01";
    }
    const changed = normalizeProviderBars(changedPayload, validBarOptions());
    expect(changed.snapshotHash).not.toBe(a.snapshotHash);
    expect(changed.snapshotId).not.toBe(a.snapshotId);
  });

  it("rejects malformed payloads and every OHLC/timestamp/symbol/timeframe invariant as explicit provider errors", () => {
    expectProviderError(
      () =>
        normalizeProviderBars(
          barPayload([
            {
              timestamp: T0,
              open: "100",
              high: "101",
              low: "99",
            },
          ]),
          validBarOptions(),
        ),
      { code: "invalid_payload", reason: "schema_invalid" },
    );

    expectProviderError(
      () =>
        normalizeProviderBars(
          barPayload([
            {
              timestamp: T0,
              open: 100,
              high: "101",
              low: "99",
              close: "100",
              volume: "1",
            },
          ]),
          validBarOptions(),
        ),
      { code: "invalid_payload", reason: "schema_invalid" },
    );

    expectProviderError(
      () =>
        normalizeProviderBars(
          barPayload([
            {
              timestamp: T0,
              open: "100",
              high: "99",
              low: "98",
              close: "100",
              volume: "1",
            },
          ]),
          validBarOptions(),
        ),
      { code: "invalid_ohlc", reason: "high_below_open_close" },
    );

    expectProviderError(
      () =>
        normalizeProviderBars(
          barPayload([
            {
              timestamp: T0,
              open: "100",
              high: "105",
              low: "101",
              close: "104",
              volume: "1",
            },
          ]),
          validBarOptions(),
        ),
      { code: "invalid_ohlc", reason: "low_above_open_close" },
    );

    expectProviderError(
      () =>
        normalizeProviderBars(
          barPayload([
            {
              timestamp: T0,
              open: "100",
              high: "101",
              low: "99",
              close: "100",
              volume: "1",
            },
            {
              timestamp: T0,
              open: "100",
              high: "101",
              low: "99",
              close: "100",
              volume: "1",
            },
          ]),
          validBarOptions(),
        ),
      { code: "duplicate_timestamp", reason: "duplicate_timestamp" },
    );

    expectProviderError(
      () =>
        normalizeProviderBars(
          barPayload([
            {
              timestamp: T0 + 60_000,
              open: "100",
              high: "101",
              low: "99",
              close: "100",
              volume: "1",
            },
            {
              timestamp: T0,
              open: "100",
              high: "101",
              low: "99",
              close: "100",
              volume: "1",
            },
          ]),
          validBarOptions(),
        ),
      { code: "non_monotonic_timestamp", reason: "non_monotonic_timestamp" },
    );

    expectProviderError(
      () =>
        normalizeProviderBars(
          barPayload(
            [
              {
                timestamp: T0,
                open: "100",
                high: "101",
                low: "99",
                close: "100",
                volume: "-0.0001",
              },
            ],
            { symbol: "ETH-USD" },
          ),
          validBarOptions(),
        ),
      { code: "symbol_mismatch", reason: "symbol_mismatch" },
    );

    expectProviderError(
      () =>
        normalizeProviderBars(
          barPayload(
            [
              {
                timestamp: T0,
                open: "100",
                high: "101",
                low: "99",
                close: "100",
                volume: "1",
              },
            ],
            { timeframe: "5m" },
          ),
          validBarOptions(),
        ),
      { code: "timeframe_mismatch", reason: "timeframe_mismatch" },
    );

    let highError: unknown;
    try {
      normalizeProviderBars(
        barPayload([
          {
            timestamp: T0,
            open: "100",
            high: "99.12345",
            low: "98",
            close: "100",
            volume: "1",
          },
        ]),
        validBarOptions(),
      );
    } catch (error) {
      highError = error;
    }
    expect(highError).toBeInstanceOf(ProviderDataError);
    expect((highError as ProviderDataError).message).not.toContain("99.12345");
  });

  it("rejects invalid provider metadata, precision, tick size and fetch time", () => {
    expectProviderError(
      () =>
        normalizeProviderBars(validBarPayload(), {
          ...validBarOptions(),
          precision: -1,
        }),
      { code: "invalid_payload", reason: "invalid_precision" },
    );
    expectProviderError(
      () =>
        normalizeProviderBars(validBarPayload(), {
          ...validBarOptions(),
          tickSize: "0.001",
        }),
      { code: "invalid_payload", reason: "invalid_tick_size" },
    );
    expectProviderError(
      () =>
        normalizeProviderBars(validBarPayload(), {
          ...validBarOptions(),
          tickSize: "-0.01",
        }),
      { code: "invalid_payload", reason: "invalid_tick_size" },
    );
    expectProviderError(
      () =>
        normalizeProviderBars(validBarPayload(), {
          ...validBarOptions(),
          fetchedAtMs: Number.NaN,
        }),
      { code: "invalid_payload", reason: "invalid_timestamp" },
    );
    expectProviderError(
      () =>
        normalizeProviderBars(validBarPayload(), {
          ...validBarOptions(),
          source: " ",
        }),
      { code: "invalid_payload", reason: "invalid_metadata" },
    );
  });
});

describe("canonical provider quote normalization", () => {
  it("returns canonical quote metadata with provider timestamp source", () => {
    const quote = normalizeProviderQuote(validQuotePayload(), validQuoteOptions());
    expect(quote).toEqual({
      kind: "quote",
      source: "coinbase",
      venue: "Coinbase",
      sourceLabel: "Coinbase",
      symbol: "BTC-USD",
      base: "BTC",
      currency: "USD",
      precision: 2,
      tickSize: "0.01",
      price: "96123.45",
      asOfMs: FIXTURE_QUOTE_TIMESTAMP_MS,
      fetchedAtMs: FIXTURE_QUOTE_FETCHED_AT_MS,
      timestampSource: "provider",
      providerTimestampMs: FIXTURE_QUOTE_TIMESTAMP_MS,
      delayTier: "real-time",
      dataOrigin: "provider",
      demoLabel: null,
      snapshotId: quote.snapshotId,
      snapshotHash: quote.snapshotHash,
    });
    expect(quote.snapshotId).toBe(`sha256:${quote.snapshotHash}`);
  });

  it("uses server fetch time when the provider supplies no timestamp and normalizes precision", () => {
    const quote = normalizeProviderQuote(
      { ...validQuotePayload(), price: "96123.4", timestamp: null },
      validQuoteOptions(),
    );
    expect(quote.price).toBe("96123.40");
    expect(quote.timestampSource).toBe("server_fetch");
    expect(quote.providerTimestampMs).toBeNull();
    expect(quote.asOfMs).toBe(FIXTURE_QUOTE_FETCHED_AT_MS);

    const offsetQuote = normalizeProviderQuote(
      { ...validQuotePayload(), timestamp: "2026-12-25T11:00:00+01:00" },
      validQuoteOptions(),
    );
    expect(offsetQuote.asOfMs).toBe(FIXTURE_QUOTE_TIMESTAMP_MS);
  });

  it("rejects malformed and inconsistent quotes explicitly", () => {
    expectProviderError(
      () =>
        normalizeProviderQuote(
          { ...validQuotePayload(), price: 96123.45 },
          validQuoteOptions(),
        ),
      { code: "invalid_payload", reason: "schema_invalid" },
    );
    expectProviderError(
      () =>
        normalizeProviderQuote(
          { ...validQuotePayload(), price: "-1" },
          validQuoteOptions(),
        ),
      { code: "invalid_quote", reason: "non_positive_price" },
    );
    expectProviderError(
      () =>
        normalizeProviderQuote(
          { ...validQuotePayload(), symbol: "ETH-USD" },
          validQuoteOptions(),
        ),
      { code: "symbol_mismatch", reason: "symbol_mismatch" },
    );
    expectProviderError(
      () =>
        normalizeProviderQuote(
          { ...validQuotePayload(), currency: "EUR" },
          validQuoteOptions(),
        ),
      { code: "invalid_payload", reason: "currency_mismatch" },
    );
  });
});

function sixBarsPayload(): ReturnType<typeof barPayload> {
  const values = [
    ["100.00", "101.00", "99.00", "100.50", "0.1"],
    ["100.50", "102.00", "100.00", "101.50", "0.2"],
    ["101.50", "103.00", "101.00", "102.00", "0.3"],
    ["102.00", "102.50", "100.50", "101.00", "0.4"],
    ["101.00", "101.50", "99.50", "100.00", "0.5"],
    ["100.00", "100.50", "99.00", "99.50", "0.6"],
  ] as const;
  return barPayload(
    values.map(([open, high, low, close, volume], index) => ({
      timestamp: T0 + index * 60_000,
      open,
      high,
      low,
      close,
      volume,
    })),
  );
}

describe("bar snapshot merging and deduplication", () => {
  it("deduplicates identical bars, sorts by timestamp and preserves content identity", () => {
    const full = normalizeProviderBars(sixBarsPayload(), validBarOptions());
    const payload = sixBarsPayload();
    const bars = payload.bars as Array<Record<string, string | number>>;
    const left = normalizeProviderBars(
      barPayload(bars.slice(0, 3)),
      { ...validBarOptions(), fetchedAtMs: FIXTURE_FETCHED_AT_MS - 5_000 },
    );
    const right = normalizeProviderBars(
      barPayload(bars.slice(2)),
      { ...validBarOptions(), fetchedAtMs: FIXTURE_FETCHED_AT_MS + 5_000 },
    );

    const merged = mergeCanonicalBarSnapshots([right, left]);
    expect(merged.bars).toHaveLength(6);
    expect(merged.bars.map((bar) => bar.timestampMs)).toEqual(
      full.bars.map((bar) => bar.timestampMs),
    );
    expect(merged.snapshotHash).toBe(full.snapshotHash);
    expect(merged.snapshotId).toBe(full.snapshotId);
    expect(merged.fetchedAtMs).toBe(FIXTURE_FETCHED_AT_MS + 5_000);

    const deduped = mergeCanonicalBarSnapshots([full, full]);
    expect(deduped.bars).toHaveLength(6);
    expect(deduped.snapshotHash).toBe(full.snapshotHash);
  });

  it("rejects conflicting duplicates and incompatible metadata", () => {
    const full = normalizeProviderBars(sixBarsPayload(), validBarOptions());
    const payload = sixBarsPayload();
    const bars = payload.bars as Array<Record<string, string | number>>;
    const conflicting = normalizeProviderBars(
      barPayload(
        bars.map((bar, index) =>
          index === 1 ? { ...bar, close: "101.60" } : bar,
        ),
      ),
      validBarOptions(),
    );
    expectProviderError(
      () => mergeCanonicalBarSnapshots([full, conflicting]),
      { code: "duplicate_timestamp", reason: "conflicting_duplicate" },
    );

    const ethPayload = {
      ...sixBarsPayload(),
      symbol: "ETH-USD",
    };
    const ethSnapshot = normalizeProviderBars(ethPayload, {
      ...validBarOptions(),
      symbol: "ETH-USD",
    });
    expectProviderError(
      () => mergeCanonicalBarSnapshots([full, ethSnapshot]),
      { code: "invalid_payload", reason: "incompatible_metadata" },
    );
    expectProviderError(
      () => mergeCanonicalBarSnapshots([]),
      { code: "invalid_payload", reason: "empty_series" },
    );
  });
});

describe("deterministic bar aggregation and gap detection", () => {
  it("aggregates 1m bars into golden 5m and 15m OHLCV buckets", () => {
    const snapshot = normalizeProviderBars(sixBarsPayload(), validBarOptions());

    const fiveMinute = aggregateBarSnapshot(snapshot, "5m");
    expect(
      fiveMinute.bars.map(({ timestampMs, open, high, low, close, volume }) => ({
        timestampMs,
        open,
        high,
        low,
        close,
        volume,
      })),
    ).toEqual([
      {
        timestampMs: T0,
        open: "100.00",
        high: "103.00",
        low: "99.00",
        close: "100.00",
        volume: "1.5",
      },
      {
        timestampMs: T0 + 300_000,
        open: "100.00",
        high: "100.50",
        low: "99.00",
        close: "99.50",
        volume: "0.6",
      },
    ]);
    expect(fiveMinute.timeframe).toBe("5m");
    expect(fiveMinute.bars[0]).toMatchObject({
      source: "coinbase",
      venue: "Coinbase",
      symbol: "BTC-USD",
      timeframe: "5m",
      currency: "USD",
      precision: 2,
      tickSize: "0.01",
      fetchedAtMs: FIXTURE_FETCHED_AT_MS,
      delayTier: "real-time",
    });
    expect(fiveMinute.snapshotId).not.toBe(snapshot.snapshotId);

    const fifteenMinute = aggregateBarSnapshot(snapshot, "15m");
    expect(fifteenMinute.bars).toHaveLength(1);
    expect(fifteenMinute.bars[0]).toMatchObject({
      timestampMs: T0,
      open: "100.00",
      high: "103.00",
      low: "99.00",
      close: "99.50",
      volume: "2.1",
    });

    expect(aggregateBarSnapshot(snapshot, "1m")).toBe(snapshot);
    expect(aggregateBarSnapshot(fiveMinute, "15m").snapshotHash).toBe(
      fifteenMinute.snapshotHash,
    );
  });

  it("rejects non-multiple or unsupported aggregation targets", () => {
    const snapshot = normalizeProviderBars(sixBarsPayload(), validBarOptions());
    expectProviderError(
      () => aggregateBarSnapshot(snapshot, "3m" as unknown as "1m"),
      { code: "invalid_aggregation", reason: "aggregation_timeframe_mismatch" },
    );

    const hourlyPayload = barPayload(
      [0, 1, 2, 3].map((index) => ({
        timestamp: T0 + index * 3_600_000,
        open: "100",
        high: "101",
        low: "99",
        close: "100",
        volume: "1",
      })),
      { timeframe: "1h" },
    );
    const hourly = normalizeProviderBars(hourlyPayload, {
      ...validBarOptions(),
      timeframe: "1h",
    });
    expectProviderError(
      () => aggregateBarSnapshot(hourly, "30m"),
      { code: "invalid_aggregation", reason: "aggregation_not_multiple" },
    );
  });

  it("records missing-bar windows deterministically", () => {
    const snapshot = normalizeProviderBars(sixBarsPayload(), validBarOptions());
    const withGap: CanonicalBarSnapshot = {
      ...snapshot,
      bars: [
        snapshot.bars[0],
        snapshot.bars[3],
        snapshot.bars[4],
      ].filter((bar) => bar !== undefined),
    };
    expect(findBarGaps(withGap.bars, "1m")).toEqual([
      {
        fromMs: T0 + 60_000,
        toMs: T0 + 120_000,
        missingBars: 2,
      },
    ]);
    expect(findBarGaps(snapshot.bars, "1m")).toEqual([]);
  });

  it("property: aggregation preserves volume, extremes and ordering across seeded series", () => {
    let seed = 123_456_789;
    const next = (): number => {
      seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
      return seed;
    };
    for (let run = 0; run < 25; run += 1) {
      const bars: Record<string, string | number>[] = [];
      let previousClose = 100 + (next() % 500) / 100;
      const count = 12 + (next() % 30);
      for (let index = 0; index < count; index += 1) {
        const open = previousClose;
        const high = Math.round((open + (next() % 300) / 100) * 100) / 100;
        const low = Math.round((open - (next() % 300) / 100) * 100) / 100;
        const close = Math.round(
          (low + (next() % Math.max(1, Math.round((high - low) * 100))) / 100) * 100,
        ) / 100;
        const clampedClose = Math.min(Math.max(close, low), high);
        const volume = ((next() % 10_000) / 100).toFixed(2);
        bars.push({
          timestamp: T0 + index * 60_000,
          open: open.toFixed(2),
          high: Math.max(high, open, clampedClose).toFixed(2),
          low: Math.min(low, open, clampedClose).toFixed(2),
          close: clampedClose.toFixed(2),
          volume,
        });
        previousClose = clampedClose;
      }
      const source = normalizeProviderBars(barPayload(bars), validBarOptions());
      const aggregated = aggregateBarSnapshot(source, "5m");
      expect(aggregated.bars.every((bar, index) => index === 0 || bar.timestampMs > (aggregated.bars[index - 1]?.timestampMs ?? -1))).toBe(true);
      expect(aggregated.bars[0]?.open).toBe(source.bars[0]?.open);
      expect(aggregated.bars.at(-1)?.close).toBe(source.bars.at(-1)?.close);
      const maxHigh = source.bars.reduce(
        (current, bar) => (Number(bar.high) > Number(current) ? bar.high : current),
        "0",
      );
      const minLow = source.bars.reduce(
        (current, bar) => (Number(bar.low) < Number(current) ? bar.low : current),
        "999999999",
      );
      expect(Math.max(...aggregated.bars.map((bar) => Number(bar.high)))).toBe(
        Number(maxHigh),
      );
      expect(Math.min(...aggregated.bars.map((bar) => Number(bar.low)))).toBe(
        Number(minLow),
      );
      const sourceVolume = source.bars.reduce(
        (sum, bar) => sum + Math.round(Number(bar.volume) * 100),
        0,
      );
      const aggregatedVolume = aggregated.bars.reduce(
        (sum, bar) => sum + Math.round(Number(bar.volume) * 100),
        0,
      );
      expect(aggregatedVolume).toBe(sourceVolume);
    }
  });
});
