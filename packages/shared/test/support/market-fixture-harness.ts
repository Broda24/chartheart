import {
  ProviderDataError,
  evaluateFreshness,
  normalizeProviderBars,
  normalizeProviderQuote,
  staleAfterMsForBar,
  staleAfterMsForQuote,
  type BarNormalizationOptions,
  type DataFreshnessState,
  type DataOrigin,
  type DataPolicyOptions,
  type FreshnessAssessment,
  type MarketDataErrorCode,
  type MarketDataErrorReason,
  type QuoteNormalizationOptions,
} from "@chartheart/shared";

export const FIXTURE_FETCHED_AT_MS = Date.parse("2026-12-25T10:02:30.000Z");
export const FIXTURE_QUOTE_FETCHED_AT_MS = Date.parse("2026-12-25T10:00:05.000Z");
export const FIXTURE_QUOTE_TIMESTAMP_MS = Date.parse("2026-12-25T10:00:00.000Z");

export function validBarOptions(): BarNormalizationOptions {
  return {
    source: "coinbase",
    venue: "Coinbase",
    symbol: "BTC-USD",
    timeframe: "1m",
    currency: "USD",
    precision: 2,
    tickSize: "0.01",
    fetchedAtMs: FIXTURE_FETCHED_AT_MS,
    delayTier: "real-time",
  };
}

export function validQuoteOptions(): QuoteNormalizationOptions {
  return {
    source: "coinbase",
    venue: "Coinbase",
    sourceLabel: "Coinbase",
    symbol: "BTC-USD",
    base: "BTC",
    currency: "USD",
    precision: 2,
    tickSize: "0.01",
    fetchedAtMs: FIXTURE_QUOTE_FETCHED_AT_MS,
    delayTier: "real-time",
  };
}

export function validBarPayload(): {
  symbol: string;
  timeframe: string;
  currency: string;
  bars: Array<{
    timestamp: string | number;
    open: string;
    high: string;
    low: string;
    close: string;
    volume: string;
  }>;
} {
  return {
    symbol: "BTC-USD",
    timeframe: "1m",
    currency: "USD",
    bars: [
      {
        timestamp: "2026-12-25T10:00:00.000Z",
        open: "96000.00",
        high: "96100.00",
        low: "95900.00",
        close: "96050.00",
        volume: "12.5",
      },
      {
        timestamp: "2026-12-25T10:01:00.000Z",
        open: "96050.00",
        high: "96200.00",
        low: "96000.00",
        close: "96150.00",
        volume: "8.25",
      },
      {
        timestamp: "2026-12-25T10:02:00.000Z",
        open: "96150.00",
        high: "96180.00",
        low: "96080.00",
        close: "96100.00",
        volume: "4.75",
      },
    ],
  };
}

export function validQuotePayload(): {
  symbol: string;
  base: string;
  currency: string;
  price: string;
  timestamp: string | null;
} {
  return {
    symbol: "BTC-USD",
    base: "BTC",
    currency: "USD",
    price: "96123.45",
    timestamp: "2026-12-25T10:00:00.000Z",
  };
}

export type FixtureExpected =
  | { readonly outcome: "accepted" }
  | {
      readonly outcome: "rejected";
      readonly code: MarketDataErrorCode;
      readonly reason: MarketDataErrorReason;
    };

export interface BarsFixtureCase {
  readonly id: string;
  readonly kind: "bars";
  readonly payload: unknown;
  readonly optionOverrides?: Partial<BarNormalizationOptions>;
  readonly expected: FixtureExpected;
}

export interface QuoteFixtureCase {
  readonly id: string;
  readonly kind: "quote";
  readonly payload: unknown;
  readonly optionOverrides?: Partial<QuoteNormalizationOptions>;
  readonly expected: FixtureExpected;
}

export interface StaleBarsFixtureCase {
  readonly id: string;
  readonly kind: "stale-bars";
  readonly payload: unknown;
  readonly nowMs: number;
  readonly expectedState: DataFreshnessState;
  readonly expectedLabels: readonly string[];
}

export interface StaleQuoteFixtureCase {
  readonly id: string;
  readonly kind: "stale-quote";
  readonly payload: unknown;
  readonly nowMs: number;
  readonly expectedState: DataFreshnessState;
  readonly expectedLabels: readonly string[];
}

export type MarketFixtureCase =
  | BarsFixtureCase
  | QuoteFixtureCase
  | StaleBarsFixtureCase
  | StaleQuoteFixtureCase;

function corruptedBars(
  mutate: (bars: ReturnType<typeof validBarPayload>["bars"]) => void,
): ReturnType<typeof validBarPayload> {
  const payload = validBarPayload();
  mutate(payload.bars);
  return payload;
}

function corruptedQuote(
  patch: Partial<ReturnType<typeof validQuotePayload>> & { extra?: unknown },
): Record<string, unknown> {
  const { extra, ...rest } = patch;
  return { ...validQuotePayload(), ...rest, ...(extra === undefined ? {} : extra as Record<string, unknown>) };
}

export const MARKET_CONTRACT_FIXTURE_CASES: readonly MarketFixtureCase[] = Object.freeze([
  {
    id: "valid-bars",
    kind: "bars",
    payload: validBarPayload(),
    expected: { outcome: "accepted" },
  },
  {
    id: "corrupt-bars-missing-close",
    kind: "bars",
    payload: corruptedBars((bars) => {
      const first = bars[0];
      if (first !== undefined) {
        delete (first as Partial<(typeof bars)[number]>).close;
      }
    }),
    expected: { outcome: "rejected", code: "invalid_payload", reason: "schema_invalid" },
  },
  {
    id: "corrupt-bars-numeric-open",
    kind: "bars",
    payload: {
      ...validBarPayload(),
      bars: [
        {
          ...(validBarPayload().bars[0] ?? {}),
          open: 96000,
        },
      ],
    },
    expected: { outcome: "rejected", code: "invalid_payload", reason: "schema_invalid" },
  },
  {
    id: "corrupt-bars-empty-series",
    kind: "bars",
    payload: { ...validBarPayload(), bars: [] },
    expected: { outcome: "rejected", code: "invalid_payload", reason: "schema_invalid" },
  },
  {
    id: "corrupt-bars-high-below-open",
    kind: "bars",
    payload: corruptedBars((bars) => {
      const first = bars[0];
      if (first !== undefined) {
        first.high = "95999.00";
      }
    }),
    expected: { outcome: "rejected", code: "invalid_ohlc", reason: "high_below_open_close" },
  },
  {
    id: "corrupt-bars-high-below-close",
    kind: "bars",
    payload: corruptedBars((bars) => {
      const first = bars[0];
      if (first !== undefined) {
        first.high = "96010.00";
      }
    }),
    expected: { outcome: "rejected", code: "invalid_ohlc", reason: "high_below_open_close" },
  },
  {
    id: "corrupt-bars-low-above-open",
    kind: "bars",
    payload: corruptedBars((bars) => {
      const first = bars[0];
      if (first !== undefined) {
        first.low = "96020.00";
      }
    }),
    expected: { outcome: "rejected", code: "invalid_ohlc", reason: "low_above_open_close" },
  },
  {
    id: "corrupt-bars-low-above-close",
    kind: "bars",
    payload: corruptedBars((bars) => {
      const first = bars[0];
      if (first !== undefined) {
        first.low = "96060.00";
      }
    }),
    expected: { outcome: "rejected", code: "invalid_ohlc", reason: "low_above_open_close" },
  },
  {
    id: "corrupt-bars-negative-volume",
    kind: "bars",
    payload: corruptedBars((bars) => {
      const first = bars[0];
      if (first !== undefined) {
        first.volume = "-1";
      }
    }),
    expected: { outcome: "rejected", code: "negative_volume", reason: "negative_volume" },
  },
  {
    id: "corrupt-bars-zero-price",
    kind: "bars",
    payload: corruptedBars((bars) => {
      const first = bars[0];
      if (first !== undefined) {
        first.open = "0.00";
      }
    }),
    expected: { outcome: "rejected", code: "invalid_ohlc", reason: "non_positive_price" },
  },
  {
    id: "duplicate-bars",
    kind: "bars",
    payload: corruptedBars((bars) => {
      const second = bars[1];
      if (second !== undefined) {
        second.timestamp = "2026-12-25T10:00:00.000Z";
      }
    }),
    expected: { outcome: "rejected", code: "duplicate_timestamp", reason: "duplicate_timestamp" },
  },
  {
    id: "out-of-order-bars",
    kind: "bars",
    payload: corruptedBars((bars) => {
      const first = bars[0];
      const second = bars[1];
      if (first !== undefined && second !== undefined) {
        const firstTime = first.timestamp;
        first.timestamp = second.timestamp;
        second.timestamp = firstTime;
      }
    }),
    expected: {
      outcome: "rejected",
      code: "non_monotonic_timestamp",
      reason: "non_monotonic_timestamp",
    },
  },
  {
    id: "unaligned-bars",
    kind: "bars",
    payload: corruptedBars((bars) => {
      const first = bars[0];
      if (first !== undefined) {
        first.timestamp = "2026-12-25T10:00:30.000Z";
      }
    }),
    expected: { outcome: "rejected", code: "invalid_payload", reason: "unaligned_timestamp" },
  },
  {
    id: "wrong-symbol-bars",
    kind: "bars",
    payload: { ...validBarPayload(), symbol: "ETH-USD" },
    expected: { outcome: "rejected", code: "symbol_mismatch", reason: "symbol_mismatch" },
  },
  {
    id: "wrong-timeframe-bars",
    kind: "bars",
    payload: { ...validBarPayload(), timeframe: "5m" },
    expected: { outcome: "rejected", code: "timeframe_mismatch", reason: "timeframe_mismatch" },
  },
  {
    id: "unsupported-timeframe-bars",
    kind: "bars",
    payload: { ...validBarPayload(), timeframe: "3m" },
    expected: {
      outcome: "rejected",
      code: "timeframe_mismatch",
      reason: "unsupported_timeframe",
    },
  },
  {
    id: "wrong-currency-bars",
    kind: "bars",
    payload: { ...validBarPayload(), currency: "EUR" },
    expected: { outcome: "rejected", code: "invalid_payload", reason: "currency_mismatch" },
  },
  {
    id: "precision-exceeded-bars",
    kind: "bars",
    payload: corruptedBars((bars) => {
      const first = bars[0];
      if (first !== undefined) {
        first.close = "96050.123";
      }
    }),
    expected: { outcome: "rejected", code: "invalid_payload", reason: "price_precision_exceeded" },
  },
  {
    id: "valid-quote",
    kind: "quote",
    payload: validQuotePayload(),
    expected: { outcome: "accepted" },
  },
  {
    id: "corrupt-quote-numeric-price",
    kind: "quote",
    payload: { ...validQuotePayload(), price: 96123.45 },
    expected: { outcome: "rejected", code: "invalid_payload", reason: "schema_invalid" },
  },
  {
    id: "corrupt-quote-extra-field",
    kind: "quote",
    payload: corruptedQuote({ extra: { fixture: true } }),
    expected: { outcome: "rejected", code: "invalid_payload", reason: "schema_invalid" },
  },
  {
    id: "corrupt-quote-negative-price",
    kind: "quote",
    payload: { ...validQuotePayload(), price: "-96123.45" },
    expected: { outcome: "rejected", code: "invalid_quote", reason: "non_positive_price" },
  },
  {
    id: "corrupt-quote-zero-price",
    kind: "quote",
    payload: { ...validQuotePayload(), price: "0.00" },
    expected: { outcome: "rejected", code: "invalid_quote", reason: "non_positive_price" },
  },
  {
    id: "corrupt-quote-precision",
    kind: "quote",
    payload: { ...validQuotePayload(), price: "96123.456" },
    expected: { outcome: "rejected", code: "invalid_quote", reason: "price_precision_exceeded" },
  },
  {
    id: "corrupt-quote-wrong-symbol",
    kind: "quote",
    payload: { ...validQuotePayload(), symbol: "ETH-USD" },
    expected: { outcome: "rejected", code: "symbol_mismatch", reason: "symbol_mismatch" },
  },
  {
    id: "corrupt-quote-wrong-base",
    kind: "quote",
    payload: { ...validQuotePayload(), base: "ETH" },
    expected: { outcome: "rejected", code: "invalid_payload", reason: "base_mismatch" },
  },
  {
    id: "corrupt-quote-wrong-currency",
    kind: "quote",
    payload: { ...validQuotePayload(), currency: "EUR" },
    expected: { outcome: "rejected", code: "invalid_payload", reason: "currency_mismatch" },
  },
  {
    id: "corrupt-quote-invalid-timestamp",
    kind: "quote",
    payload: { ...validQuotePayload(), timestamp: "not-a-timestamp" },
    expected: { outcome: "rejected", code: "invalid_payload", reason: "schema_invalid" },
  },
  {
    id: "stale-bars",
    kind: "stale-bars",
    payload: validBarPayload(),
    nowMs: Date.parse("2026-12-25T10:05:30.000Z"),
    expectedState: "stale",
    expectedLabels: ["Stale"],
  },
  {
    id: "stale-quote",
    kind: "stale-quote",
    payload: validQuotePayload(),
    nowMs: FIXTURE_QUOTE_TIMESTAMP_MS + staleAfterMsForQuote("coinbase") + 1,
    expectedState: "stale",
    expectedLabels: ["Stale"],
  },
]);

export type FixtureExecutionResult =
  | {
      readonly outcome: "accepted";
      readonly snapshotId: string;
      readonly snapshotHash: string;
    }
  | {
      readonly outcome: "rejected";
      readonly code: MarketDataErrorCode;
      readonly reason: MarketDataErrorReason;
      readonly retryable: boolean;
      readonly errorName: string;
    };

function captureProviderError(error: unknown): FixtureExecutionResult {
  if (error instanceof ProviderDataError) {
    return {
      outcome: "rejected",
      code: error.code,
      reason: error.reason,
      retryable: error.retryable,
      errorName: error.name,
    };
  }
  throw error;
}

export function executeBarFixture(
  payload: unknown,
  optionOverrides: Partial<BarNormalizationOptions> = {},
): FixtureExecutionResult {
  try {
    const snapshot = normalizeProviderBars(payload, {
      ...validBarOptions(),
      ...optionOverrides,
    });
    return {
      outcome: "accepted",
      snapshotId: snapshot.snapshotId,
      snapshotHash: snapshot.snapshotHash,
    };
  } catch (error) {
    return captureProviderError(error);
  }
}

export function executeQuoteFixture(
  payload: unknown,
  optionOverrides: Partial<QuoteNormalizationOptions> = {},
): FixtureExecutionResult {
  try {
    const quote = normalizeProviderQuote(payload, {
      ...validQuoteOptions(),
      ...optionOverrides,
    });
    return {
      outcome: "accepted",
      snapshotId: quote.snapshotId,
      snapshotHash: quote.snapshotHash,
    };
  } catch (error) {
    return captureProviderError(error);
  }
}

export function executeMarketFixtureCase(
  testCase: MarketFixtureCase,
): FixtureExecutionResult | { readonly outcome: "freshness"; readonly assessment: FreshnessAssessment } {
  switch (testCase.kind) {
    case "bars":
      return executeBarFixture(testCase.payload, testCase.optionOverrides);
    case "quote":
      return executeQuoteFixture(testCase.payload, testCase.optionOverrides);
    case "stale-bars": {
      const snapshot = normalizeProviderBars(testCase.payload, validBarOptions());
      const lastBar = snapshot.bars[snapshot.bars.length - 1];
      if (lastBar === undefined) {
        throw new Error("Valid stale fixture unexpectedly has no bars");
      }
      const assessment = evaluateFreshness({
        asOfMs: lastBar.timestampMs,
        nowMs: testCase.nowMs,
        staleAfterMs: staleAfterMsForBar("coinbase", "1m"),
        delayTier: "real-time",
      });
      return { outcome: "freshness", assessment };
    }
    case "stale-quote": {
      const quote = normalizeProviderQuote(testCase.payload, validQuoteOptions());
      const assessment = evaluateFreshness({
        asOfMs: quote.asOfMs,
        nowMs: testCase.nowMs,
        staleAfterMs: staleAfterMsForQuote("coinbase"),
        delayTier: quote.delayTier,
      });
      return { outcome: "freshness", assessment };
    }
  }
}

export interface ProvenancePolicyCase {
  readonly id: string;
  readonly origin: DataOrigin;
  readonly label: string | null;
  readonly allowNonProductionData?: boolean;
  readonly expected: FixtureExpected;
}

export const MARKET_PROVENANCE_CASES: readonly ProvenancePolicyCase[] = Object.freeze([
  {
    id: "unlabelled-demo",
    origin: "demo",
    label: null,
    allowNonProductionData: true,
    expected: {
      outcome: "rejected",
      code: "fixture_data_forbidden",
      reason: "unlabelled_fixture",
    },
  },
  {
    id: "unlabelled-fixture",
    origin: "fixture",
    label: "   ",
    expected: {
      outcome: "rejected",
      code: "fixture_data_forbidden",
      reason: "unlabelled_fixture",
    },
  },
  {
    id: "labelled-demo-in-production",
    origin: "demo",
    label: "Demo data: synthetic scenario",
    expected: {
      outcome: "rejected",
      code: "fixture_data_forbidden",
      reason: "demo_in_production",
    },
  },
  {
    id: "labelled-fixture-in-production",
    origin: "fixture",
    label: "Fixture: Coinbase bars",
    expected: {
      outcome: "rejected",
      code: "fixture_data_forbidden",
      reason: "fixture_in_production",
    },
  },
  {
    id: "labelled-demo-opt-in",
    origin: "demo",
    label: "Demo data: synthetic scenario",
    allowNonProductionData: true,
    expected: { outcome: "accepted" },
  },
  {
    id: "labelled-fixture-opt-in",
    origin: "fixture",
    label: "Fixture: Coinbase bars",
    allowNonProductionData: true,
    expected: { outcome: "accepted" },
  },
]);

export function executeProvenanceCase(
  testCase: ProvenancePolicyCase,
): FixtureExecutionResult {
  const policy: DataPolicyOptions =
    testCase.allowNonProductionData === undefined
      ? {}
      : { allowNonProductionData: testCase.allowNonProductionData };
  return executeBarFixture(validBarPayload(), {
    dataOrigin: testCase.origin,
    demoLabel: testCase.label,
    ...policy,
  });
}
