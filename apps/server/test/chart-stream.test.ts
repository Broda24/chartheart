import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  chartHistoryResponseSchema,
  chartStreamMessageSchema,
  createLogger,
  type ChartStreamMessage,
  type DestinationStream,
} from "@chartheart/shared";
import { buildServer } from "@chartheart/server";
import {
  createMemoryAuthStore,
  testAuthConfig,
  TEST_ORIGIN,
} from "./support/auth-fixtures.js";
import {
  createMemoryAuditStore,
  createMemorySecretVaultStore,
  createTestKeyringMaterial,
  keyringReader,
} from "./support/settings-fixtures.js";
import {
  MARKET_TEST_NOW,
  createMarketFixtureTransport,
  createTestVaultWithAlpacaCredentials,
  type MarketFixtureTransport,
} from "./support/market-data-fixtures.js";
import { createMemoryWatchlistStore } from "./support/watchlist-fixtures.js";
import { MarketDataService } from "../src/marketdata/service.js";
import type { ProviderTransport } from "../src/provider/transport.js";

const ADMIN_EMAIL = "operator-stream@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};
const HOUR_MS = 3_600_000;
const ALPACA_KEY = "synthetic-alpaca-stream-key";
const ALPACA_SECRET = "synthetic-alpaca-stream-secret";

interface StreamTestHarness {
  readonly app: FastifyInstance;
  readonly cookie: string;
  readonly fixture: MarketFixtureTransport;
  readonly chart: {
    tick: { readonly close: string; readonly high: string; readonly volume: number } | null;
    appended: { readonly timestampMs: number; readonly close: string } | null;
  };
  readonly logs: string[];
  baseUrl: string;
}

const harnesses: StreamTestHarness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    const harness = harnesses.pop();
    if (harness !== undefined) {
      await harness.app.close();
    }
  }
});

async function createStreamHarness(
  options: { readonly withAlpacaCredentials?: boolean } = {},
): Promise<StreamTestHarness> {
  const logs: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      logs.push(line);
    },
  };
  const logger = createLogger({ level: "info", destination });
  const clock = () => new Date(MARKET_TEST_NOW);
  const authStore = createMemoryAuthStore();
  const auditStore = createMemoryAuditStore();
  const watchlistStore = createMemoryWatchlistStore();
  const fixture = createMarketFixtureTransport();
  const chart = {
    tick: null as { readonly close: string; readonly high: string; readonly volume: number } | null,
    appended: null as { readonly timestampMs: number; readonly close: string } | null,
  };
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  const wrapped: ProviderTransport = {
    async request(input) {
      const response = await fixture.transport.request(input);
      if (input.url.includes("/v2/stocks/AAPL/bars")) {
        if (!isRecord(response.body) || !Array.isArray(response.body.bars)) {
          return response;
        }
        const bars = response.body.bars.map((bar) => ({
          ...(isRecord(bar) ? bar : {}),
        }));
        if (chart.appended !== null) {
          const last = bars.at(-1);
          const open = Number(last?.c ?? chart.appended.close);
          const close = Number(chart.appended.close);
          bars.push({
            t: new Date(chart.appended.timestampMs).toISOString(),
            o: open,
            h: Math.max(open, close) + 1,
            l: Math.min(open, close) - 1,
            c: close,
            v: 777,
            n: 10,
            vw: close,
          });
        } else if (chart.tick !== null && bars.length > 0) {
          const last = bars.at(-1);
          if (last !== undefined) {
            const close = Number(chart.tick.close);
            last.c = close;
            last.h = Math.max(Number(last.h), Number(chart.tick.high), close);
            last.l = Math.min(Number(last.l), close);
            last.v = chart.tick.volume;
            last.vw = close;
          }
        }
        return {
          ...response,
          body: { ...response.body, bars, next_page_token: null },
        };
      }
      if (!input.url.includes("/candles")) {
        return response;
      }
      const isUnknownArray = (value: unknown): value is readonly unknown[] =>
        Array.isArray(value);
      const responseBody: unknown = response.body;
      if (!isUnknownArray(responseBody)) {
        return response;
      }
      const rows: unknown[][] = [];
      for (const row of responseBody) {
        rows.push(isUnknownArray(row) ? [...row] : []);
      }
      if (chart.appended !== null) {
        const anchorRow = rows[0];
        if (anchorRow === undefined) {
          return response;
        }
        const open = Number(anchorRow[4]);
        const close = Number(chart.appended.close);
        rows.unshift([
          Math.floor(chart.appended.timestampMs / 1_000),
          Math.min(open, close) - 10,
          Math.max(open, close) + 10,
          open,
          close,
          777,
        ]);
      } else if (chart.tick !== null && rows.length > 0) {
        const row = rows[0];
        if (row !== undefined) {
          row[2] = Math.max(Number(row[2]), Number(chart.tick.high));
          row[4] = Number(chart.tick.close);
          row[5] = chart.tick.volume;
        }
      }
      return { ...response, body: rows };
    },
  };
  const material = createTestKeyringMaterial(1, [1]);
  const vault =
    options.withAlpacaCredentials === true
      ? createTestVaultWithAlpacaCredentials(ALPACA_KEY, ALPACA_SECRET)
      : null;
  const vaultStore =
    vault === null ? createMemorySecretVaultStore() : vault.vaultStore;
  const keyringJson = vault === null ? material.json : vault.keyringJson;
  const service = new MarketDataService({
    clock,
    logger,
    transport: wrapped,
    vaultStore,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: keyringReader(keyringJson),
  });
  const app = buildServer({
    authStore,
    authConfig: testAuthConfig(),
    vaultStore,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: keyringReader(keyringJson),
    auditStore,
    clock,
    logger,
    databaseCheck: () => Promise.resolve(true),
    watchlistStore,
    marketDataService: service,
    chartStreamPollIntervalMs: 25,
    chartStreamLookaheadMs: HOUR_MS,
  });
  const setup = await app.inject({
    method: "POST",
    url: "/api/auth/setup",
    headers: MUTATION_HEADERS,
    payload: {
      setupToken: "test-setup-token-0123456789",
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
    },
  });
  expect(setup.statusCode).toBe(201);
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: MUTATION_HEADERS,
    payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(login.statusCode).toBe(200);
  const cookie = String(login.headers["set-cookie"] ?? "").split(";")[0] ?? "";
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("Stream test server did not bind");
  }
  const harness: StreamTestHarness = {
    app,
    cookie,
    fixture,
    chart,
    logs,
    baseUrl: `http://127.0.0.1:${String(address.port)}`,
  };
  harnesses.push(harness);
  return harness;
}

class SseReader {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly #decoder = new TextDecoder();
  #buffer = "";
  readonly #queue: Array<{
    readonly event: string;
    readonly data: string;
  }> = [];

  constructor(response: Response) {
    if (response.body === null) {
      throw new Error("SSE response had no body");
    }
    this.#reader = response.body.getReader();
  }

  async next(
    predicate: (event: { readonly event: string; readonly data: string }) => boolean,
    timeoutMs = 4_000,
  ): Promise<{ readonly event: string; readonly data: string }> {
    for (;;) {
      const queuedIndex = this.#queue.findIndex(predicate);
      if (queuedIndex !== -1) {
        const [entry] = this.#queue.splice(queuedIndex, 1);
        if (entry !== undefined) {
          return entry;
        }
      }
      const read = await Promise.race([
        this.#reader.read(),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(
            () => reject(new Error("Timed out waiting for SSE event")),
            timeoutMs,
          );
          timer.unref?.();
        }),
      ]);
      if (read.done) {
        throw new Error("SSE stream ended unexpectedly");
      }
      this.#buffer += this.#decoder.decode(read.value, { stream: true });
      let boundary = this.#buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const block = this.#buffer.slice(0, boundary);
        this.#buffer = this.#buffer.slice(boundary + 2);
        let event = "message";
        const dataLines: string[] = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) {
            event = line.slice("event:".length).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice("data:".length).trim());
          }
        }
        if (dataLines.length > 0) {
          this.#queue.push({ event, data: dataLines.join("\n") });
        }
        boundary = this.#buffer.indexOf("\n\n");
      }
    }
  }

  async close(): Promise<void> {
    try {
      await this.#reader.cancel();
    } catch {
      // Already closed.
    }
  }
}

function parseMessage(raw: string): ChartStreamMessage {
  return chartStreamMessageSchema.parse(JSON.parse(raw) as unknown);
}

describe("Chart history live SSE stream", () => {
  it("requires auth, streams validated forming-candle updates and new bars, reports stale errors and recovers", async () => {
    const harness = await createStreamHarness();
    const url = `${harness.baseUrl}/api/market/chart/stream?symbol=BTC-USD&timeframe=1h`;
    const unauth = await fetch(url);
    expect(unauth.status).toBe(401);
    const missing = await fetch(
      `${harness.baseUrl}/api/market/chart/stream?symbol=BTC-USD&timeframe=1y`,
      { headers: { cookie: harness.cookie } },
    );
    expect(missing.status).toBe(400);

    const unsupported = await fetch(
      `${harness.baseUrl}/api/market/chart/stream?symbol=NOPE&timeframe=1h`,
      { headers: { cookie: harness.cookie } },
    );
    expect(unsupported.status).toBe(404);

    const crossOrigin = await fetch(url, {
      headers: { cookie: harness.cookie, origin: "https://evil.example.test" },
    });
    expect(crossOrigin.status).toBe(403);
    expect(await crossOrigin.json()).toMatchObject({
      error: { code: "forbidden_origin" },
    });
    const crossSite = await fetch(url, {
      headers: {
        cookie: harness.cookie,
        origin: TEST_ORIGIN,
        "sec-fetch-site": "cross-site",
      },
    });
    expect(crossSite.status).toBe(403);
    const sameOrigin = await fetch(url, {
      headers: {
        cookie: harness.cookie,
        origin: TEST_ORIGIN,
        "sec-fetch-site": "same-origin",
      },
    });
    expect(sameOrigin.status).toBe(200);
    void sameOrigin.body?.cancel().catch(() => undefined);

    const historyResponse = await fetch(
      `${harness.baseUrl}/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=1M`,
      { headers: { cookie: harness.cookie } },
    );
    expect(historyResponse.status).toBe(200);
    const history = chartHistoryResponseSchema.parse(
      await historyResponse.json(),
    );
    expect(history.bars.length).toBe(720);

    const controller = new AbortController();
    const streamResponse = await fetch(url, {
      headers: { cookie: harness.cookie },
      signal: controller.signal,
    });
    expect(streamResponse.status).toBe(200);
    expect(streamResponse.headers.get("content-type")).toContain(
      "text/event-stream",
    );
    expect(streamResponse.headers.get("cache-control")).toBe("no-store");
    const reader = new SseReader(streamResponse);
    try {
      const statusEvent = await reader.next((event) => event.event === "status");
      const liveStatus = parseMessage(statusEvent.data);
      expect(liveStatus).toMatchObject({
        type: "status",
        symbol: "BTC-USD",
        timeframe: "1h",
        state: "live",
        freshness: "live",
        error: null,
        aggregation: {
          aggregated: false,
          sourceTimeframe: "1h",
          providerGranularitySeconds: 3_600,
        },
      });

      const firstBarsEvent = await reader.next((event) => event.event === "bars");
      const firstBars = parseMessage(firstBarsEvent.data);
      expect(firstBars.type).toBe("bars");
      if (firstBars.type !== "bars") {
        throw new Error("Expected bars event");
      }
      expect(firstBars.bars.length).toBeGreaterThan(0);
      const firstLatest = firstBars.bars[firstBars.bars.length - 1];
      expect(firstLatest?.timestampMs).toBe(Date.parse(MARKET_TEST_NOW));
      expect(firstLatest?.close).toBe("96123.45");
      const firstUpdateSnapshotId = firstBars.updateSnapshotId;
      expect(firstUpdateSnapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);

      // Tick the forming candle: only a validated changed bar is emitted.
      harness.chart.tick = {
        close: "96400.00",
        high: "96500.00",
        volume: 555,
      };
      const tickEvent = await reader.next(
        (event) =>
          event.event === "bars" &&
          event.data.includes("96400.00"),
      );
      const tickMessage = parseMessage(tickEvent.data);
      if (tickMessage.type !== "bars") {
        throw new Error("Expected bars message");
      }
      expect(tickMessage.bars.at(-1)).toMatchObject({
        timestampMs: Date.parse(MARKET_TEST_NOW),
        close: "96400.00",
        volume: "555",
      });
      expect(tickMessage.updateSnapshotId).not.toBe(firstUpdateSnapshotId);
      expect(tickMessage.bars.every((bar, index, bars) =>
        index === 0 || bar.timestampMs > (bars[index - 1]?.timestampMs ?? -1),
      )).toBe(true);

      // Append a new bar: the stream appends it with a newer open timestamp.
      harness.chart.tick = null;
      harness.chart.appended = {
        timestampMs: Date.parse(MARKET_TEST_NOW) + HOUR_MS,
        close: "96900.00",
      };
      const appendEvent = await reader.next(
        (event) =>
          event.event === "bars" &&
          event.data.includes("96900.00"),
      );
      const appendMessage = parseMessage(appendEvent.data);
      if (appendMessage.type !== "bars") {
        throw new Error("Expected bars message");
      }
      expect(appendMessage.bars.at(-1)).toMatchObject({
        timestampMs: Date.parse(MARKET_TEST_NOW) + HOUR_MS,
        close: "96900.00",
      });
      expect(appendMessage.asOf).toBe(
        new Date(Date.parse(MARKET_TEST_NOW) + HOUR_MS).toISOString(),
      );

      // Corrupt provider payload: emit an explicit stale error status, never
      // a fabricated live update.
      harness.fixture.setFailure("coinbase", { invalid: true });
      const staleEvent = await reader.next(
        (event) => event.event === "status" && event.data.includes('"stale"'),
      );
      const staleMessage = parseMessage(staleEvent.data);
      expect(staleMessage).toMatchObject({
        type: "status",
        state: "stale",
        freshness: "stale",
        symbol: "BTC-USD",
        timeframe: "1h",
        error: {
          code: "invalid_payload",
          retryable: false,
        },
      });
      expect(staleEvent.data).not.toContain("fixture-payload-marker");

      harness.fixture.setFailure("coinbase", null);
      const recoverStatusEvent = await reader.next(
        (event) =>
          event.event === "status" && event.data.includes('"live"'),
      );
      expect(parseMessage(recoverStatusEvent.data)).toMatchObject({
        type: "status",
        state: "live",
        freshness: "live",
        error: null,
      });
      const recoverBarsEvent = await reader.next(
        (event) =>
          event.event === "bars" &&
          event.data.includes("96900.00"),
      );
      const recoverBars = parseMessage(recoverBarsEvent.data);
      if (recoverBars.type !== "bars") {
        throw new Error("Expected recovered bars message");
      }
      expect(recoverBars.bars.at(-1)?.timestampMs).toBe(
        Date.parse(MARKET_TEST_NOW) + HOUR_MS,
      );
      expect(
        harness.logs.some((line) =>
          line.includes("marketdata.chart.stream_provider_error"),
        ),
      ).toBe(true);
      expect(harness.logs.join("\n")).not.toContain(ADMIN_PASSWORD);
      expect(harness.logs.join("\n")).not.toContain("fixture-payload-marker");
    } finally {
      controller.abort();
      await reader.close();
    }
  });

  it("streams validated Alpaca forming-candle updates and new bars and reports missing credentials explicitly", async () => {
    const harness = await createStreamHarness({ withAlpacaCredentials: true });
    const historyResponse = await fetch(
      `${harness.baseUrl}/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1M`,
      { headers: { cookie: harness.cookie } },
    );
    expect(historyResponse.status).toBe(200);
    const history = chartHistoryResponseSchema.parse(
      await historyResponse.json(),
    );
    expect(history).toMatchObject({
      source: "alpaca",
      sourceLabel: "Alpaca IEX",
      venue: "Alpaca",
      freshness: "live",
    });
    expect(history.bars).toHaveLength(720);

    const controller = new AbortController();
    const streamResponse = await fetch(
      `${harness.baseUrl}/api/market/chart/stream?symbol=AAPL&timeframe=1h`,
      { headers: { cookie: harness.cookie }, signal: controller.signal },
    );
    expect(streamResponse.status).toBe(200);
    expect(streamResponse.headers.get("content-type")).toContain(
      "text/event-stream",
    );
    const reader = new SseReader(streamResponse);
    try {
      const statusEvent = await reader.next((event) => event.event === "status");
      expect(parseMessage(statusEvent.data)).toMatchObject({
        type: "status",
        symbol: "AAPL",
        timeframe: "1h",
        state: "live",
        freshness: "live",
        error: null,
        aggregation: {
          aggregated: false,
          sourceTimeframe: "1h",
          providerGranularitySeconds: 3_600,
          label: "Alpaca IEX 1h bars",
        },
      });

      const barsEvent = await reader.next((event) => event.event === "bars");
      const firstBars = parseMessage(barsEvent.data);
      if (firstBars.type !== "bars") {
        throw new Error("Expected Alpaca bars message");
      }
      const firstLatest = firstBars.bars.at(-1);
      expect(firstLatest).toMatchObject({
        timestampMs: Date.parse(MARKET_TEST_NOW),
        close: "228.60",
        high: "229.10",
        low: "223.50",
      });
      const firstUpdateId = firstBars.updateSnapshotId;

      harness.chart.tick = {
        close: "231.45",
        high: "232.00",
        volume: 555,
      };
      const tickEvent = await reader.next(
        (event) =>
          event.event === "bars" && event.data.includes("231.45"),
      );
      const tickMessage = parseMessage(tickEvent.data);
      if (tickMessage.type !== "bars") {
        throw new Error("Expected Alpaca tick bars message");
      }
      expect(tickMessage.bars.at(-1)).toMatchObject({
        timestampMs: Date.parse(MARKET_TEST_NOW),
        close: "231.45",
        volume: "555",
      });
      expect(tickMessage.updateSnapshotId).not.toBe(firstUpdateId);

      harness.chart.tick = null;
      harness.chart.appended = {
        timestampMs: Date.parse(MARKET_TEST_NOW) + HOUR_MS,
        close: "232.10",
      };
      const appendEvent = await reader.next(
        (event) =>
          event.event === "bars" && event.data.includes("232.10"),
      );
      const appendMessage = parseMessage(appendEvent.data);
      if (appendMessage.type !== "bars") {
        throw new Error("Expected Alpaca append bars message");
      }
      expect(appendMessage.bars.at(-1)).toMatchObject({
        timestampMs: Date.parse(MARKET_TEST_NOW) + HOUR_MS,
        close: "232.10",
      });

      harness.fixture.setFailure("alpaca", { invalid: true });
      const staleEvent = await reader.next(
        (event) =>
          event.event === "status" && event.data.includes('"stale"'),
      );
      expect(parseMessage(staleEvent.data)).toMatchObject({
        type: "status",
        symbol: "AAPL",
        state: "stale",
        freshness: "stale",
        error: { code: "invalid_payload", retryable: false },
        aggregation: { label: "Alpaca IEX 1h bars" },
      });
      expect(staleEvent.data).not.toContain("fixture-payload-marker");

      harness.fixture.setFailure("alpaca", null);
      const recoveredStatus = await reader.next(
        (event) =>
          event.event === "status" &&
          event.data.includes('"live"') &&
          event.data.includes("error\":null"),
      );
      expect(parseMessage(recoveredStatus.data)).toMatchObject({
        state: "live",
        freshness: "live",
        error: null,
      });
      const recoveredBars = await reader.next(
        (event) =>
          event.event === "bars" && event.data.includes("232.10"),
      );
      const recovered = parseMessage(recoveredBars.data);
      if (recovered.type !== "bars") {
        throw new Error("Expected recovered Alpaca bars message");
      }
      expect(recovered.bars.at(-1)?.timestampMs).toBe(
        Date.parse(MARKET_TEST_NOW) + HOUR_MS,
      );
      expect(harness.logs.join("\n")).not.toContain(ALPACA_KEY);
      expect(harness.logs.join("\n")).not.toContain(ALPACA_SECRET);
    } finally {
      controller.abort();
      await reader.close();
    }

    const missingHarness = await createStreamHarness();
    const missingController = new AbortController();
    const missingStream = await fetch(
      `${missingHarness.baseUrl}/api/market/chart/stream?symbol=AAPL&timeframe=1h`,
      { headers: { cookie: missingHarness.cookie }, signal: missingController.signal },
    );
    expect(missingStream.status).toBe(200);
    const missingReader = new SseReader(missingStream);
    try {
      const staleEvent = await missingReader.next(
        (event) => event.event === "status" && event.data.includes('"stale"'),
      );
      const stale = parseMessage(staleEvent.data);
      expect(stale).toMatchObject({
        type: "status",
        symbol: "AAPL",
        timeframe: "1h",
        state: "stale",
        freshness: "stale",
        error: {
          code: "missing_credentials",
          reason: "not_configured",
          retryable: false,
        },
      });
      if (stale.type === "status" && stale.error !== null) {
        expect(stale.error.message).toContain("Settings");
      }
    } finally {
      missingController.abort();
      await missingReader.close();
    }
  });
});
