import { afterEach, describe, expect, it, vi } from "vitest";
import { parseChartHistoryResponse } from "../src/chart/chart-api";
import { ChartFeedHub } from "../src/chart/chart-feed-hub";
import { createChartHistoryProvider } from "../src/chart/vela-provider";

const T1 = Date.parse("2026-12-25T09:00:00.000Z");
const T0 = T1 - 3_600_000;
const aggregation = {
  aggregated: false,
  sourceTimeframe: "1h",
  providerGranularitySeconds: 3_600,
  label: "Coinbase 1h candles",
} as const;

const readyResponse = {
  status: "ready",
  generatedAt: "2026-12-25T10:00:00.000Z",
  symbol: "BTC-USD",
  name: "Bitcoin",
  assetClass: "crypto",
  precision: 2,
  currency: "USD",
  tickSize: "0.01",
  timeframe: "1h",
  aggregation,
  coverage: {
    rangePreset: "1M",
    requestedBars: 2,
    returnedBars: 2,
    truncated: false,
    earliestTimestampMs: T0,
    latestTimestampMs: T1,
  },
  source: "coinbase",
  sourceLabel: "Coinbase",
  venue: "Coinbase",
  delayTier: "real-time",
  freshness: "live",
  asOf: "2026-12-25T09:00:00.000Z",
  fetchedAt: "2026-12-25T10:00:00.000Z",
  staleAfterMs: 3_630_000,
  snapshotId: `sha256:${"a".repeat(64)}`,
  snapshotHash: "b".repeat(64),
  dataOrigin: "provider",
  demoLabel: null,
  bars: [
    {
      timestampMs: T0,
      open: "95000.00",
      high: "95000.00",
      low: "94500.00",
      close: "95000.00",
      volume: "100",
    },
    {
      timestampMs: T1,
      open: "95000.00",
      high: "96500.00",
      low: "95000.00",
      close: "96123.45",
      volume: "124",
    },
  ],
  error: null,
} as const;

const liveStatusMessage = {
  type: "status",
  symbol: "BTC-USD",
  timeframe: "1h",
  state: "live",
  freshness: "live",
  error: null,
  asOf: "2026-12-25T09:00:00.000Z",
  fetchedAt: "2026-12-25T10:00:01.000Z",
  occurredAt: "2026-12-25T10:00:01.000Z",
  aggregation,
} as const;

const barsMessage = {
  type: "bars",
  symbol: "BTC-USD",
  timeframe: "1h",
  bars: [
    {
      timestampMs: T1,
      open: "95000.00",
      high: "96600.00",
      low: "95000.00",
      close: "96500.00",
      volume: "150",
    },
  ],
  freshness: "live",
  asOf: new Date(T1).toISOString(),
  fetchedAt: "2026-12-25T10:00:02.000Z",
  updateSnapshotId: `sha256:${"c".repeat(64)}`,
  aggregation,
} as const;

class FakeEventSource {
  static readonly instances: FakeEventSource[] = [];
  readonly url: string;
  readonly listeners = new Map<string, Array<(event: Event) => void>>();
  onerror: ((event: Event) => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  emit(type: string, data: unknown): void {
    const event = { data } as MessageEvent;
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  close(): void {
    this.closed = true;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  FakeEventSource.instances.length = 0;
});

describe("shared chart feed hub", () => {
  it("coalesces duplicate history requests and reuses fresh cached snapshots", async () => {
    let fetchCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request) => {
        fetchCount += 1;
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        expect(url).toContain("/api/market/chart/bars?");
        return Promise.resolve(
          new Response(JSON.stringify(readyResponse), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }),
    );
    const hub = new ChartFeedHub();
    const [first, second, third] = await Promise.all([
      hub.fetchHistory("BTC-USD", "1h", "1M"),
      hub.fetchHistory("BTC-USD", "1h", "1M"),
      hub.fetchHistory("BTC-USD", "1h", "1M"),
    ]);
    expect(fetchCount).toBe(1);
    expect(first).toEqual(second);
    expect(third.snapshotId).toBe(first.snapshotId);
    await hub.fetchHistory("BTC-USD", "1h", "1M");
    expect(fetchCount).toBe(1);
    await hub.fetchHistory("BTC-USD", "1h", "3M");
    expect(fetchCount).toBe(2);
    await hub.fetchHistory("BTC-USD", "1h", "1M", { force: true });
    expect(fetchCount).toBe(3);
    hub.dispose();
  });

  it("shares one EventSource per symbol/timeframe across listeners and updates the cache", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify(readyResponse), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      ),
    );
    const hub = new ChartFeedHub();
    await hub.fetchHistory("BTC-USD", "1h", "1M");
    const messagesA: unknown[] = [];
    const messagesB: unknown[] = [];
    const statesA: unknown[] = [];
    const statesB: unknown[] = [];
    const unsubscribeA = hub.subscribeStream("BTC-USD", "1h", {
      onMessage: (_type, message) => messagesA.push(message.type),
      onTransportError: () => undefined,
      onStreamState: (state) => statesA.push(state.connection),
    });
    const unsubscribeB = hub.subscribeStream("BTC-USD", "1h", {
      onMessage: (_type, message) => messagesB.push(message.type),
      onTransportError: () => undefined,
      onStreamState: (state) => statesB.push(state.connection),
    });
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0]?.url).toBe(
      "/api/market/chart/stream?symbol=BTC-USD&timeframe=1h",
    );
    expect(hub.activeStreamCount()).toBe(1);
    const source = FakeEventSource.instances[0];
    if (source === undefined) {
      throw new Error("Expected shared EventSource");
    }
    source.emit("status", JSON.stringify(liveStatusMessage));
    source.emit("bars", JSON.stringify(barsMessage));
    expect(messagesA).toEqual(["status", "bars"]);
    expect(messagesB).toEqual(["status", "bars"]);
    expect(statesA).toContain("live");
    expect(statesB).toContain("live");
    const cached = await hub.fetchHistory("BTC-USD", "1h", "1M");
    expect(cached.bars.at(-1)?.close).toBe("96500.00");

    unsubscribeA();
    expect(source.closed).toBe(false);
    unsubscribeB();
    expect(source.closed).toBe(true);
    expect(hub.activeStreamCount()).toBe(0);
    hub.dispose();
  });

  it("providers using the same hub share one live stream and both consume updates", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify(readyResponse), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      ),
    );
    const parsed = parseChartHistoryResponse(readyResponse);
    if (parsed === null) {
      throw new Error("Expected valid chart fixture");
    }
    const hub = new ChartFeedHub();
    const snapshotsA: unknown[] = [];
    const snapshotsB: unknown[] = [];
    const providerA = createChartHistoryProvider({
      initialSnapshot: parsed,
      hub,
      onSnapshot: (snapshot) => snapshotsA.push(snapshot),
      onStreamState: () => undefined,
    });
    const providerB = createChartHistoryProvider({
      initialSnapshot: parsed,
      hub,
      onSnapshot: (snapshot) => snapshotsB.push(snapshot),
      onStreamState: () => undefined,
    });
    const barsA: number[] = [];
    const barsB: number[] = [];
    const unsubscribeA = providerA.subscribe?.("BTC-USD", "1h", (bar) => {
      barsA.push(bar.time);
    });
    const unsubscribeB = providerB.subscribe?.("BTC-USD", "1h", (bar) => {
      barsB.push(bar.time);
    });
    expect(FakeEventSource.instances).toHaveLength(1);
    const source = FakeEventSource.instances[0];
    if (source === undefined) {
      throw new Error("Expected shared EventSource");
    }
    source.emit("status", JSON.stringify(liveStatusMessage));
    source.emit("bars", JSON.stringify(barsMessage));
    expect(barsA).toEqual([T1]);
    expect(barsB).toEqual([T1]);
    expect(
      (snapshotsA.at(-1) as { bars: { close: string }[] }).bars.at(-1)?.close,
    ).toBe("96500.00");
    expect(
      (snapshotsB.at(-1) as { bars: { close: string }[] }).bars.at(-1)?.close,
    ).toBe("96500.00");
    unsubscribeA?.();
    unsubscribeB?.();
    expect(hub.activeStreamCount()).toBe(0);
    hub.dispose();
  });
});
