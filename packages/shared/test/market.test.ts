import { describe, expect, it } from "vitest";
import {
  coinbaseSpotPriceResponseSchema,
  isValidPositiveDecimalString,
  marketClientMessageSchema,
  marketQuoteSchema,
  marketServerMessageSchema,
  quoteSnapshotSchema,
  type MarketQuote,
  type MarketQuoteSnapshot,
} from "@chartheart/shared";

const AS_OF = "2026-12-25T10:00:00.000Z";

function liveQuote(overrides: Partial<MarketQuote> = {}): MarketQuote {
  return {
    symbol: "BTC-USD",
    base: "BTC",
    currency: "USD",
    price: "96123.45",
    precision: 2,
    source: "coinbase",
    venue: "Coinbase",
    sourceLabel: "Coinbase",
    asOf: AS_OF,
    fetchedAt: AS_OF,
    timestampSource: "server_fetch",
    providerTimestamp: null,
    delayTier: "real-time",
    freshness: "live",
    staleAfterMs: 30_000,
    ageMs: 0,
    sequence: 1,
    ...overrides,
  };
}

function snapshot(overrides: Partial<MarketQuoteSnapshot> = {}): MarketQuoteSnapshot {
  return {
    symbol: "BTC-USD",
    status: "live",
    quote: liveQuote(),
    error: null,
    staleAfterMs: 30_000,
    pollIntervalMs: 5_000,
    serverTime: AS_OF,
    ...overrides,
  };
}

describe("Coinbase spot payload validation", () => {
  it("accepts the official public spot response shape", () => {
    const parsed = coinbaseSpotPriceResponseSchema.parse({
      data: { amount: "96123.45", base: "BTC", currency: "USD" },
    });
    expect(parsed.data.amount).toBe("96123.45");
  });

  it("rejects extra fields, missing fields and non-string amounts", () => {
    expect(() =>
      coinbaseSpotPriceResponseSchema.parse({
        data: { amount: "96123.45", base: "BTC", currency: "USD", extra: true },
      }),
    ).toThrow();
    expect(() =>
      coinbaseSpotPriceResponseSchema.parse({
        data: { amount: 96123.45, base: "BTC", currency: "USD" },
      }),
    ).toThrow();
    expect(() =>
      coinbaseSpotPriceResponseSchema.parse({ data: { amount: "1", base: "BTC" } }),
    ).toThrow();
  });
});

describe("positive decimal string validation", () => {
  it.each(["1", "0.5", "0.00000001", "96123.45", "123456789012345678.123456789"])(
    "accepts %s",
    (value) => {
      expect(isValidPositiveDecimalString(value)).toBe(true);
    },
  );

  it.each([
    "",
    "0",
    "0.0",
    "0.00000000",
    "-1",
    "-0.5",
    "+1",
    "NaN",
    "Infinity",
    "-Infinity",
    "1e5",
    "1,234.56",
    " 1",
    "1 ",
    ".5",
    "1.",
    "abc",
    "01.5",
  ])("rejects %s", (value) => {
    expect(isValidPositiveDecimalString(value)).toBe(false);
  });
});

describe("market quote snapshot contract", () => {
  it("accepts consistent live, stale, error and empty snapshots", () => {
    expect(quoteSnapshotSchema.parse(snapshot()).status).toBe("live");

    const stale = quoteSnapshotSchema.parse(
      snapshot({
        status: "stale",
        quote: liveQuote({ freshness: "stale", ageMs: 31_000 }),
        error: {
          code: "provider_http_error",
          reason: "http_status",
          message: "Coinbase returned HTTP 503 for the BTC-USD quote.",
          occurredAt: AS_OF,
          retryable: true,
        },
      }),
    );
    expect(stale.quote?.freshness).toBe("stale");

    expect(
      quoteSnapshotSchema.parse(snapshot({ status: "empty", quote: null })).status,
    ).toBe("empty");

    const error = quoteSnapshotSchema.parse(
      snapshot({
        status: "error",
        quote: null,
        error: {
          code: "network_error",
          reason: "network_error",
          message: "Coinbase could not be reached.",
          occurredAt: AS_OF,
          retryable: true,
        },
      }),
    );
    expect(error.quote).toBeNull();
  });

  it("rejects inconsistent states and invalid quote fields", () => {
    expect(() => quoteSnapshotSchema.parse(snapshot({ quote: null }))).toThrow();
    expect(() =>
      quoteSnapshotSchema.parse(
        snapshot({ status: "stale", quote: liveQuote({ freshness: "live" }) }),
      ),
    ).toThrow();
    expect(() =>
      quoteSnapshotSchema.parse(
        snapshot({
          status: "live",
          error: {
            code: "timeout",
            reason: "timeout",
            message: "Coinbase did not respond before the request timeout.",
            occurredAt: AS_OF,
            retryable: true,
          },
        }),
      ),
    ).toThrow();
    expect(() =>
      quoteSnapshotSchema.parse(
        snapshot({
          status: "error",
          quote: liveQuote(),
          error: {
            code: "timeout",
            reason: "timeout",
            message: "Coinbase did not respond before the request timeout.",
            occurredAt: AS_OF,
            retryable: true,
          },
        }),
      ),
    ).toThrow();
    expect(() =>
      quoteSnapshotSchema.parse(
        snapshot({ quote: liveQuote({ symbol: "ETH-USD" as "BTC-USD" }) }),
      ),
    ).toThrow();
    expect(() =>
      marketQuoteSchema.parse(liveQuote({ price: "-1" })),
    ).toThrow();
    expect(() =>
      marketQuoteSchema.parse(liveQuote({ currency: "EUR" as "USD" })),
    ).toThrow();
  });
});

describe("market WebSocket message contract", () => {
  it("accepts only read-only quote client messages", () => {
    expect(
      marketClientMessageSchema.parse({
        type: "subscribe",
        channel: "quote",
        symbol: "BTC-USD",
      }),
    ).toMatchObject({ type: "subscribe" });
    expect(
      marketClientMessageSchema.parse({
        type: "unsubscribe",
        channel: "quote",
        symbol: "BTC-USD",
      }),
    ).toMatchObject({ type: "unsubscribe" });
    expect(marketClientMessageSchema.parse({ type: "ping" })).toEqual({ type: "ping" });

    expect(
      marketClientMessageSchema.safeParse({
        type: "subscribe",
        channel: "quote",
        symbol: "ETH-USD",
      }).success,
    ).toBe(false);
    expect(
      marketClientMessageSchema.safeParse({
        type: "order",
        channel: "quote",
        symbol: "BTC-USD",
      }).success,
    ).toBe(false);
    expect(
      marketClientMessageSchema.safeParse({
        type: "subscribe",
        channel: "orders",
        symbol: "BTC-USD",
      }).success,
    ).toBe(false);
  });

  it("accepts server quote and error messages", () => {
    expect(
      marketServerMessageSchema.parse({ type: "quote", snapshot: snapshot() }).type,
    ).toBe("quote");
    expect(
      marketServerMessageSchema.parse({
        type: "error",
        error: { code: "unsupported_symbol", message: "Unsupported quote symbol" },
      }).type,
    ).toBe("error");
    expect(marketServerMessageSchema.parse({ type: "pong" })).toEqual({ type: "pong" });
  });
});
