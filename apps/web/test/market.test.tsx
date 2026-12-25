import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarketPulse, MarketPulsePanel } from "../src/MarketPulse";
import {
  formatQuotePrice,
  formatUtcTimestamp,
  parseMarketQuoteSnapshot,
  parseMarketServerMessage,
  type MarketQuote,
  type MarketQuoteSnapshot,
} from "../src/market";

const AS_OF = "2026-12-25T10:00:00.000Z";

const liveQuote: MarketQuote = {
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
  sequence: 3,
};

const liveSnapshot: MarketQuoteSnapshot = {
  symbol: "BTC-USD",
  status: "live",
  quote: liveQuote,
  error: null,
  staleAfterMs: 30_000,
  pollIntervalMs: 5_000,
  serverTime: AS_OF,
};

describe("market display helpers", () => {
  it("formats USD decimals from server strings without floating point errors", () => {
    expect(formatQuotePrice("96123.45", 2, "USD")).toBe("$96,123.45");
    expect(formatQuotePrice("0.5", 2, "USD")).toBe("$0.50");
    expect(formatQuotePrice("1", 2, "USD")).toBe("$1.00");
    expect(formatQuotePrice("123456789012345678.9", 2, "USD")).toBe(
      "$123,456,789,012,345,678.90",
    );
  });

  it("rounds half-up to the configured precision", () => {
    expect(formatQuotePrice("1234.567", 2, "USD")).toBe("$1,234.57");
    expect(formatQuotePrice("999.995", 2, "USD")).toBe("$1,000.00");
    expect(formatQuotePrice("0.005", 2, "USD")).toBe("$0.01");
    expect(formatQuotePrice("1234.5", 0, "USD")).toBe("$1,235");
    expect(formatQuotePrice("1234.4", 0, "USD")).toBe("$1,234");
    expect(formatQuotePrice("100.15", 2, "EUR")).toBe("100.15 EUR");
  });

  it("formats timestamps explicitly in UTC", () => {
    expect(formatUtcTimestamp("2026-12-25T10:00:00.000Z")).toBe(
      "2026-12-25 10:00:00 UTC",
    );
    expect(formatUtcTimestamp("not-a-date")).toBe("not-a-date");
  });
});

describe("market snapshot client parsing", () => {
  it("accepts validated snapshots and server messages", () => {
    expect(parseMarketQuoteSnapshot(liveSnapshot)).toEqual(liveSnapshot);
    expect(
      parseMarketServerMessage({ type: "quote", snapshot: liveSnapshot }),
    ).toEqual({ type: "quote", snapshot: liveSnapshot });
    expect(parseMarketServerMessage({ type: "pong" })).toEqual({ type: "pong" });
  });

  it("rejects malformed snapshots and inconsistent states", () => {
    expect(parseMarketQuoteSnapshot({ ...liveSnapshot, quote: null })).toBeNull();
    expect(
      parseMarketQuoteSnapshot({
        ...liveSnapshot,
        quote: { ...liveQuote, price: "-1" },
      }),
    ).toBeNull();
    expect(
      parseMarketQuoteSnapshot({
        ...liveSnapshot,
        status: "stale",
        quote: liveQuote,
      }),
    ).toBeNull();
    expect(
      parseMarketQuoteSnapshot({
        ...liveSnapshot,
        status: "error",
        quote: null,
        error: {
          code: "timeout",
          reason: "timeout",
          message: "Coinbase timed out",
          occurredAt: AS_OF,
          retryable: true,
        },
      }),
    ).not.toBeNull();
    expect(parseMarketServerMessage({ type: "quote", snapshot: {} })).toBeNull();
  });
});

describe("Market Pulse minimal view", () => {
  it("renders validated live quote values, source, UTC timestamp and freshness", () => {
    const html = renderToStaticMarkup(
      <MarketPulsePanel
        state={{
          kind: "ready",
          snapshot: liveSnapshot,
          streamDisconnected: false,
          streamProtocolError: null,
        }}
        onRetry={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="market-pulse-card"');
    expect(html).toContain('data-status="live"');
    expect(html).toContain('data-freshness="live"');
    expect(html).toContain('data-price="96123.45"');
    expect(html).toContain(`data-as-of="${AS_OF}"`);
    expect(html).toContain('data-source="coinbase"');
    expect(html).toContain("$96,123.45");
    expect(html).toContain("tabular-nums");
    expect(html).toContain("Coinbase");
    expect(html).toContain("2026-12-25 10:00:00 UTC");
    expect(html).toContain(">Live<");
    expect(html).toContain("Real-time");
    expect(html).toContain("2 decimals · USD");
    expect(html).toContain("Server fetch time");
    expect(html).toContain(`<time dateTime="${AS_OF}"`);
  });

  it("renders stale quote with provider error and never labels it live", () => {
    const staleSnapshot: MarketQuoteSnapshot = {
      ...liveSnapshot,
      status: "stale",
      quote: { ...liveQuote, freshness: "stale", ageMs: 31_000 },
      error: {
        code: "provider_http_error",
        reason: "http_status",
        message: "Coinbase returned HTTP 503 for the BTC-USD quote.",
        occurredAt: "2026-12-25T10:00:05.000Z",
        retryable: true,
      },
    };
    const html = renderToStaticMarkup(
      <MarketPulsePanel
        state={{
          kind: "ready",
          snapshot: staleSnapshot,
          streamDisconnected: false,
          streamProtocolError: null,
        }}
        onRetry={() => undefined}
      />,
    );

    expect(html).toContain('data-status="stale"');
    expect(html).toContain('data-freshness="stale"');
    expect(html).toContain(">Stale<");
    expect(html).not.toContain(">Live<");
    expect(html).toContain("$96,123.45");
    expect(html).toContain("Coinbase returned HTTP 503");
    expect(html).toContain('role="alert"');
    expect(html).toContain("not live");
    expect(html).toContain('data-error-code="provider_http_error"');
  });

  it("renders stale quote when only the stream disconnected", () => {
    const html = renderToStaticMarkup(
      <MarketPulsePanel
        state={{
          kind: "ready",
          snapshot: liveSnapshot,
          streamDisconnected: true,
          streamProtocolError: null,
        }}
        onRetry={() => undefined}
      />,
    );

    expect(html).toContain('data-status="stale"');
    expect(html).toContain('data-freshness="stale"');
    expect(html).not.toContain(">Live<");
    expect(html).toContain("Stream disconnected");
    expect(html).toContain('role="status"');
    expect(html).toContain('data-stream="disconnected"');
  });

  it("renders accessible loading, empty and error states naming the dependency", () => {
    const loading = renderToStaticMarkup(
      <MarketPulsePanel state={{ kind: "loading" }} onRetry={() => undefined} />,
    );
    expect(loading).toContain('role="status"');
    expect(loading).toContain('aria-live="polite"');
    expect(loading).toContain("Loading Coinbase BTC-USD quote");
    expect(loading).not.toContain("market-pulse-price");

    const empty = renderToStaticMarkup(
      <MarketPulsePanel
        state={{
          kind: "ready",
          snapshot: {
            ...liveSnapshot,
            status: "empty",
            quote: null,
          },
          streamDisconnected: false,
          streamProtocolError: null,
        }}
        onRetry={() => undefined}
      />,
    );
    expect(empty).toContain('data-status="empty"');
    expect(empty).toContain('role="status"');
    expect(empty).toContain("No validated Coinbase quote yet");
    expect(empty).toContain("Coinbase public spot quote endpoint");

    const errorSnapshot: MarketQuoteSnapshot = {
      ...liveSnapshot,
      status: "error",
      quote: null,
      error: {
        code: "invalid_payload",
        reason: "symbol_mismatch",
        message:
          "Coinbase returned a quote for a different symbol; the payload was rejected.",
        occurredAt: AS_OF,
        retryable: false,
      },
    };
    const error = renderToStaticMarkup(
      <MarketPulsePanel
        state={{
          kind: "ready",
          snapshot: errorSnapshot,
          streamDisconnected: false,
          streamProtocolError: null,
        }}
        onRetry={() => undefined}
      />,
    );
    expect(error).toContain('data-status="error"');
    expect(error).toContain('role="alert"');
    expect(error).toContain("Coinbase quote unavailable");
    expect(error).toContain("different symbol");
    expect(error).toContain("invalid_payload");
    expect(error).not.toContain("market-pulse-price");

    const loadError = renderToStaticMarkup(
      <MarketPulsePanel
        state={{
          kind: "load_error",
          message: "Cannot reach the Chartheart API.",
        }}
        onRetry={() => undefined}
      />,
    );
    expect(loadError).toContain('role="alert"');
    expect(loadError).toContain("Cannot reach the Chartheart API");
    expect(loadError).toContain("Retry quote load");
    expect(loadError).not.toContain("market-pulse-price");
  });
});

describe("Market Pulse page shell", () => {
  it("renders the Market Pulse heading and loading state before effects run", () => {
    const html = renderToStaticMarkup(
      <MarketPulse onRefreshSession={() => Promise.resolve()} />,
    );
    expect(html).toContain("Market Pulse");
    expect(html).toContain('id="market-pulse-title"');
    expect(html).toContain("Loading Coinbase BTC-USD quote");
    expect(html).not.toContain("fake");
    expect(html).not.toContain("demo");
  });
});
