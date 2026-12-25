/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory adapter doubles return Promise-returning interfaces */
import { afterEach, describe, expect, it } from "vitest";
import {
  createLogger,
  quoteSnapshotSchema,
  type DestinationStream,
  type MarketQuoteSnapshot,
} from "@chartheart/shared";
import {
  CoinbaseQuoteError,
  MarketQuoteFeed,
  type CoinbaseQuoteAdapter,
  type CoinbaseQuoteData,
} from "@chartheart/server";

const validQuote: CoinbaseQuoteData = {
  symbol: "BTC-USD",
  base: "BTC",
  currency: "USD",
  price: "96123.45",
  precision: 2,
  source: "coinbase",
  venue: "Coinbase",
  sourceLabel: "Coinbase",
  delayTier: "real-time",
};

function captureLogs(): { lines: string[]; destination: DestinationStream } {
  const lines: string[] = [];
  return {
    lines,
    destination: {
      write(line: string): void {
        lines.push(line);
      },
    },
  };
}

function fakeAdapter(
  handler: () => Promise<CoinbaseQuoteData>,
): CoinbaseQuoteAdapter & { calls: number } {
  const adapter = {
    calls: 0,
    async fetchQuote(): Promise<CoinbaseQuoteData> {
      adapter.calls += 1;
      return handler();
    },
  };
  return adapter;
}

function clockAt(iso: string): { (): Date; set(next: string): void } {
  let current = new Date(iso).getTime();
  const clock = (): Date => new Date(current);
  clock.set = (next: string): void => {
    current = new Date(next).getTime();
  };
  return clock;
}

const feeds: MarketQuoteFeed[] = [];

afterEach(() => {
  while (feeds.length > 0) {
    feeds.pop()?.stop();
  }
});

function makeFeed(options: {
  readonly adapter: CoinbaseQuoteAdapter;
  readonly clock: () => Date;
  readonly logs?: ReturnType<typeof captureLogs>;
  readonly pollIntervalMs?: number;
  readonly staleAfterMs?: number;
}): MarketQuoteFeed {
  const feed = new MarketQuoteFeed({
    adapter: options.adapter,
    clock: options.clock,
    pollIntervalMs: options.pollIntervalMs ?? 5_000,
    staleAfterMs: options.staleAfterMs ?? 30_000,
    logger: createLogger({
      level: options.logs === undefined ? "silent" : "debug",
      ...(options.logs === undefined ? {} : { destination: options.logs.destination }),
    }),
  });
  feeds.push(feed);
  return feed;
}

function assertRejectedQuote(
  snapshot: MarketQuoteSnapshot,
  expected: {
    readonly code: string;
    readonly reason: string;
    readonly price: string;
    readonly sequence: number;
  },
): void {
  expect(quoteSnapshotSchema.parse(snapshot).status).toBe("stale");
  expect(snapshot.quote?.price).toBe(expected.price);
  expect(snapshot.quote?.sequence).toBe(expected.sequence);
  expect(snapshot.quote?.freshness).toBe("stale");
  expect(snapshot.error?.code).toBe(expected.code);
  expect(snapshot.error?.reason).toBe(expected.reason);
}

describe("MarketQuoteFeed validation, ordering and freshness", () => {
  it("starts empty and becomes live with server fetch timestamps and source metadata", async () => {
    const clock = clockAt("2026-12-25T10:00:00.000Z");
    const adapter = fakeAdapter(async () => validQuote);
    const feed = makeFeed({ adapter, clock });

    expect(feed.getSnapshot()).toEqual({
      symbol: "BTC-USD",
      status: "empty",
      quote: null,
      error: null,
      staleAfterMs: 30_000,
      pollIntervalMs: 5_000,
      serverTime: "2026-12-25T10:00:00.000Z",
    });

    await feed.pollOnce();

    const snapshot = quoteSnapshotSchema.parse(feed.getSnapshot());
    expect(snapshot.status).toBe("live");
    expect(snapshot.error).toBeNull();
    expect(snapshot.quote).toMatchObject({
      symbol: "BTC-USD",
      base: "BTC",
      currency: "USD",
      price: "96123.45",
      precision: 2,
      source: "coinbase",
      venue: "Coinbase",
      sourceLabel: "Coinbase",
      asOf: "2026-12-25T10:00:00.000Z",
      fetchedAt: "2026-12-25T10:00:00.000Z",
      timestampSource: "server_fetch",
      providerTimestamp: null,
      delayTier: "real-time",
      freshness: "live",
      staleAfterMs: 30_000,
      ageMs: 0,
      sequence: 1,
    });
  });

  it("rejects duplicate and out-of-order timestamps without replacing the last valid quote", async () => {
    const clock = clockAt("2026-12-25T10:00:00.000Z");
    let nextPrice = "96123.45";
    const adapter = fakeAdapter(async () => ({ ...validQuote, price: nextPrice }));
    const feed = makeFeed({ adapter, clock });

    await feed.pollOnce();
    expect(feed.getSnapshot().quote?.price).toBe("96123.45");

    clock.set("2026-12-25T10:00:00.000Z");
    nextPrice = "50000.00";
    await feed.pollOnce();
    assertRejectedQuote(feed.getSnapshot(), {
      code: "duplicate_quote",
      reason: "duplicate_timestamp",
      price: "96123.45",
      sequence: 1,
    });

    clock.set("2026-12-25T09:59:59.000Z");
    nextPrice = "40000.00";
    await feed.pollOnce();
    assertRejectedQuote(feed.getSnapshot(), {
      code: "timestamp_regression",
      reason: "timestamp_regression",
      price: "96123.45",
      sequence: 1,
    });

    clock.set("2026-12-25T10:00:05.000Z");
    nextPrice = "97000.00";
    await feed.pollOnce();
    const recovered = quoteSnapshotSchema.parse(feed.getSnapshot());
    expect(recovered.status).toBe("live");
    expect(recovered.error).toBeNull();
    expect(recovered.quote).toMatchObject({
      price: "97000.00",
      freshness: "live",
      sequence: 2,
      asOf: "2026-12-25T10:00:05.000Z",
      ageMs: 0,
    });
  });

  it("surfaces invalid payloads as provider errors and never accepts invalid values", async () => {
    const clock = clockAt("2026-12-25T10:00:00.000Z");
    let mode: "valid" | "invalid" = "valid";
    const adapter = fakeAdapter(async () => {
      if (mode === "invalid") {
        throw new CoinbaseQuoteError({
          code: "invalid_payload",
          reason: "symbol_mismatch",
          message: "Coinbase returned a quote for a different symbol; the payload was rejected.",
          retryable: false,
        });
      }
      return validQuote;
    });
    const feed = makeFeed({ adapter, clock });

    await feed.pollOnce();
    mode = "invalid";
    clock.set("2026-12-25T10:00:05.000Z");
    await feed.pollOnce();

    const snapshot = quoteSnapshotSchema.parse(feed.getSnapshot());
    assertRejectedQuote(snapshot, {
      code: "invalid_payload",
      reason: "symbol_mismatch",
      price: "96123.45",
      sequence: 1,
    });
    expect(snapshot.error?.message).toContain("different symbol");
    expect(snapshot.quote?.asOf).toBe("2026-12-25T10:00:00.000Z");
  });

  it("transitions to stale after the freshness threshold without a provider error", async () => {
    const clock = clockAt("2026-12-25T10:00:00.000Z");
    const adapter = fakeAdapter(async () => validQuote);
    const feed = makeFeed({ adapter, clock, staleAfterMs: 30_000 });

    await feed.pollOnce();
    clock.set("2026-12-25T10:00:30.000Z");
    expect(feed.getSnapshot().status).toBe("live");

    clock.set("2026-12-25T10:00:30.001Z");
    const stale = quoteSnapshotSchema.parse(feed.getSnapshot());
    expect(stale.status).toBe("stale");
    expect(stale.error).toBeNull();
    expect(stale.quote).toMatchObject({
      freshness: "stale",
      ageMs: 30_001,
      price: "96123.45",
    });
  });

  it("shows an error state before the first quote and keeps stale data on later failures", async () => {
    const clock = clockAt("2026-12-25T10:00:00.000Z");
    let failing = true;
    const adapter = fakeAdapter(async () => {
      if (failing) {
        throw new CoinbaseQuoteError({
          code: "rate_limited",
          reason: "rate_limited",
          message: "Coinbase rate-limited the BTC-USD quote request (HTTP 429).",
          retryable: true,
          httpStatus: 429,
          retryAfterMs: 7_000,
        });
      }
      return validQuote;
    });
    const feed = makeFeed({ adapter, clock });

    await feed.pollOnce();
    const initialError = quoteSnapshotSchema.parse(feed.getSnapshot());
    expect(initialError.status).toBe("error");
    expect(initialError.quote).toBeNull();
    expect(initialError.error).toMatchObject({
      code: "rate_limited",
      reason: "rate_limited",
      retryable: true,
      occurredAt: "2026-12-25T10:00:00.000Z",
    });

    failing = false;
    clock.set("2026-12-25T10:00:01.000Z");
    await feed.pollOnce();
    expect(feed.getSnapshot().status).toBe("live");

    failing = true;
    clock.set("2026-12-25T10:00:02.000Z");
    let thrown: CoinbaseQuoteError | null = null;
    const timeoutAdapter = fakeAdapter(async () => {
      const error = new CoinbaseQuoteError({
        code: "timeout",
        reason: "timeout",
        message: "Coinbase did not respond before the request timeout.",
        retryable: true,
      });
      thrown = error;
      throw error;
    });
    const timeoutFeed = makeFeed({ adapter: timeoutAdapter, clock });
    await timeoutFeed.pollOnce();
    expect(timeoutFeed.getSnapshot().status).toBe("error");
    expect(thrown).not.toBeNull();

    const multiFeed = makeFeed({
      adapter: fakeAdapter(async () => {
        if (failing) {
          throw new CoinbaseQuoteError({
            code: "provider_http_error",
            reason: "http_status",
            message: "Coinbase returned HTTP 503 for the BTC-USD quote.",
            retryable: true,
            httpStatus: 503,
          });
        }
        return validQuote;
      }),
      clock: clockAt("2026-12-25T10:00:00.000Z"),
    });
    await multiFeed.pollOnce();
    const stale = quoteSnapshotSchema.parse(multiFeed.getSnapshot());
    expect(stale.status).toBe("error");
    expect(stale.quote).toBeNull();
    expect(stale.error?.code).toBe("provider_http_error");
  });

  it("keeps the last valid quote labelled stale across a provider failure and recovers on the next valid quote", async () => {
    const clock = clockAt("2026-12-25T10:00:00.000Z");
    let mode: "valid" | "timeout" = "valid";
    let price = "96123.45";
    const adapter = fakeAdapter(async () => {
      if (mode === "timeout") {
        throw new CoinbaseQuoteError({
          code: "timeout",
          reason: "timeout",
          message: "Coinbase did not respond before the request timeout.",
          retryable: true,
        });
      }
      return { ...validQuote, price };
    });
    const feed = makeFeed({ adapter, clock });

    await feed.pollOnce();
    mode = "timeout";
    clock.set("2026-12-25T10:00:05.000Z");
    await feed.pollOnce();
    const failed = quoteSnapshotSchema.parse(feed.getSnapshot());
    expect(failed.status).toBe("stale");
    expect(failed.quote?.freshness).toBe("stale");
    expect(failed.quote?.price).toBe("96123.45");
    expect(failed.error?.code).toBe("timeout");

    mode = "valid";
    price = "97222.22";
    clock.set("2026-12-25T10:00:10.000Z");
    await feed.pollOnce();
    const recovered = quoteSnapshotSchema.parse(feed.getSnapshot());
    expect(recovered.status).toBe("live");
    expect(recovered.error).toBeNull();
    expect(recovered.quote).toMatchObject({
      price: "97222.22",
      freshness: "live",
      sequence: 2,
    });
  });

  it("logs safe structured failure metadata without provider payloads or secrets", async () => {
    const logs = captureLogs();
    const clock = clockAt("2026-12-25T10:00:00.000Z");
    const payloadMarker = "synthetic-payload-marker-96123";
    const adapter = fakeAdapter(async () => {
      throw new CoinbaseQuoteError({
        code: "invalid_payload",
        reason: "symbol_mismatch",
        message: "Coinbase returned a quote for a different symbol; the payload was rejected.",
        retryable: false,
      });
    });
    const feed = makeFeed({ adapter, clock, logs });

    await feed.pollOnce();

    const output = logs.lines.join("\n");
    expect(output).not.toContain(payloadMarker);
    expect(output).not.toContain("authorization");
    const entries = logs.lines.map(
      (line) => JSON.parse(line) as Record<string, unknown>,
    );
    const failure = entries.find(
      (entry) => entry.event === "market.quote.failure",
    );
    expect(failure).toMatchObject({
      service: "app",
      source: "coinbase",
      symbol: "BTC-USD",
      status: "error",
      code: "invalid_payload",
      reason: "symbol_mismatch",
      retryable: false,
      httpStatus: null,
    });
    expect(failure?.payload).toBeUndefined();
  });

  it("emits validated snapshots to subscribers and honours unsubscribe", async () => {
    const clock = clockAt("2026-12-25T10:00:00.000Z");
    const adapter = fakeAdapter(async () => validQuote);
    const feed = makeFeed({ adapter, clock });
    const received: MarketQuoteSnapshot[] = [];
    const unsubscribe = feed.subscribe((snapshot) => {
      received.push(snapshot);
    });

    await feed.pollOnce();
    expect(received).toHaveLength(1);
    expect(received[0]?.status).toBe("live");

    unsubscribe();
    clock.set("2026-12-25T10:00:05.000Z");
    await feed.pollOnce();
    expect(received).toHaveLength(1);
  });

  it("polls on an interval, stops cleanly and aborts in-flight work", async () => {
    let calls = 0;
    let price = "96123.45";
    const adapter = fakeAdapter(async () => {
      calls += 1;
      return { ...validQuote, price };
    });
    const feed = makeFeed({
      adapter,
      clock: () => new Date(),
      pollIntervalMs: 20,
      staleAfterMs: 500,
    });

    feed.start();
    await waitFor(() => calls >= 1 && feed.getSnapshot().status === "live");
    price = "96500.00";
    await waitFor(() => feed.getSnapshot().quote?.price === "96500.00");
    feed.stop();
    const callsAtStop = calls;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(calls).toBe(callsAtStop);

    const aborted: AbortSignal[] = [];
    const hangingAdapter: CoinbaseQuoteAdapter = {
      fetchQuote(_symbol, options): Promise<CoinbaseQuoteData> {
        if (options?.signal !== undefined) {
          aborted.push(options.signal);
        }
        return new Promise<CoinbaseQuoteData>((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        });
      },
    };
    const hangingFeed = makeFeed({
      adapter: hangingAdapter,
      clock: () => new Date(),
    });
    const poll = hangingFeed.pollOnce();
    hangingFeed.stop();
    await poll;
    expect(aborted.some((signal) => signal.aborted)).toBe(true);
  });
});

async function waitFor(
  check: () => boolean,
  timeoutMs = 1_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
