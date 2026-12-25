/* eslint-disable @typescript-eslint/require-await -- deterministic in-memory adapter doubles return Promise-returning interfaces */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import {
  createLogger,
  marketServerMessageSchema,
  quoteSnapshotSchema,
  type DestinationStream,
  type MarketQuoteSnapshot,
  type MarketServerMessage,
} from "@chartheart/shared";
import {
  CoinbaseQuoteError,
  MarketQuoteFeed,
  buildServer,
  type CoinbaseQuoteAdapter,
  type CoinbaseQuoteData,
} from "@chartheart/server";
import {
  createMemoryAuthStore,
  testAuthConfig,
} from "./support/auth-fixtures.js";
import {
  createMemoryAuditStore,
  createMemorySecretVaultStore,
} from "./support/settings-fixtures.js";

const ADMIN_EMAIL = "market-operator@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";

const baseQuote: CoinbaseQuoteData = {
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

interface Harness {
  readonly app: FastifyInstance;
  readonly feed: MarketQuoteFeed;
  readonly baseUrl: string;
  readonly clock: { (): Date; set(iso: string): void };
  readonly logs: string[];
  readonly adapterState: {
    quote: CoinbaseQuoteData;
    failure: CoinbaseQuoteError | null;
    calls: number;
  };
  cookie: string;
  csrf: string;
}

const harnesses: Harness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    const harness = harnesses.pop();
    if (harness === undefined) {
      continue;
    }
    harness.feed.stop();
    await harness.app.close();
  }
});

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

function makeClock(start = "2026-12-25T10:00:00.000Z"): {
  (): Date;
  set(iso: string): void;
} {
  let current = new Date(start).getTime();
  const clock = (): Date => new Date(current);
  clock.set = (next: string): void => {
    current = new Date(next).getTime();
  };
  return clock;
}

async function login(
  baseUrl: string,
): Promise<{ cookie: string; csrf: string }> {
  const origin = new URL(baseUrl).origin;
  const mutationHeaders = {
    origin,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
  };
  const setup = await fetch(`${baseUrl}/api/auth/setup`, {
    method: "POST",
    headers: mutationHeaders,
    body: JSON.stringify({
      setupToken: "test-setup-token-0123456789",
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
    }),
  });
  expect(setup.status).toBe(201);
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: mutationHeaders,
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  expect(response.status).toBe(200);
  const cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  expect(cookie.startsWith("chartheart_session=")).toBe(true);
  const body = (await response.json()) as { csrfToken?: string };
  if (typeof body.csrfToken !== "string") {
    throw new Error("Login did not return a CSRF token");
  }
  return { cookie, csrf: body.csrfToken };
}

async function makeHarness(
  options: { readonly heartbeatIntervalMs?: number } = {},
): Promise<Harness> {
  const logs = captureLogs();
  const clock = makeClock();
  const authStore = createMemoryAuthStore();
  const adapterState = {
    quote: { ...baseQuote },
    failure: null as CoinbaseQuoteError | null,
    calls: 0,
  };
  const adapter: CoinbaseQuoteAdapter = {
    async fetchQuote(): Promise<CoinbaseQuoteData> {
      adapterState.calls += 1;
      if (adapterState.failure !== null) {
        throw adapterState.failure;
      }
      return { ...adapterState.quote };
    },
  };
  const feed = new MarketQuoteFeed({
    adapter,
    clock,
    pollIntervalMs: 5_000,
    staleAfterMs: 30_000,
    logger: createLogger({ level: "silent", destination: logs.destination }),
  });
  const app = buildServer({
    authStore,
    authConfig: testAuthConfig({ publicOrigin: null }),
    vaultStore: createMemorySecretVaultStore(),
    auditStore: createMemoryAuditStore(),
    databaseCheck: () => Promise.resolve(true),
    clock,
    logger: createLogger({ level: "info", destination: logs.destination }),
    marketFeed: feed,
    ...(options.heartbeatIntervalMs === undefined
      ? {}
      : { marketHeartbeatIntervalMs: options.heartbeatIntervalMs }),
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("Server did not bind a TCP port");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const credentials = await login(baseUrl);
  const harness: Harness = {
    app,
    feed,
    baseUrl,
    clock,
    logs: logs.lines,
    adapterState,
    cookie: credentials.cookie,
    csrf: credentials.csrf,
  };
  harnesses.push(harness);
  return harness;
}

function parseServerMessage(raw: string): MarketServerMessage {
  return marketServerMessageSchema.parse(JSON.parse(raw) as unknown);
}

function nextMessage(
  ws: WebSocket,
  predicate: (message: MarketServerMessage) => boolean,
  timeoutMs = 2_000,
): Promise<MarketServerMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Timed out waiting for WebSocket message"));
    }, timeoutMs);
    const onMessage = (data: WebSocket.RawData): void => {
      const raw = Buffer.isBuffer(data)
        ? data.toString("utf8")
        : Array.isArray(data)
          ? Buffer.concat(data).toString("utf8")
          : Buffer.from(data).toString("utf8");
      const message = parseServerMessage(raw);
      if (predicate(message)) {
        cleanup();
        resolve(message);
      }
    };
    const onClose = (): void => {
      cleanup();
      reject(new Error("WebSocket closed before expected message"));
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      ws.off("message", onMessage);
      ws.off("close", onClose);
    };
    ws.on("message", onMessage);
    ws.on("close", onClose);
  });
}

function openSocket(
  url: string,
  options: { readonly cookie?: string; readonly origin?: string } = {},
): Promise<WebSocket> {
  const headers: Record<string, string> = {};
  if (options.cookie !== undefined) {
    headers.cookie = options.cookie;
  }
  if (options.origin !== undefined) {
    headers.origin = options.origin;
  }
  const ws = new WebSocket(url, { headers });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("Timed out opening WebSocket"));
    }, 2_000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    ws.once("unexpected-response", (_request, response) => {
      clearTimeout(timer);
      response.resume();
      const status = response.statusCode ?? 0;
      reject(new Error(`HTTP ${status}`));
    });
  });
}

function rejectSocket(
  url: string,
  options: { readonly cookie?: string; readonly origin?: string } = {},
): Promise<number> {
  const headers: Record<string, string> = {};
  if (options.cookie !== undefined) {
    headers.cookie = options.cookie;
  }
  if (options.origin !== undefined) {
    headers.origin = options.origin;
  }
  const ws = new WebSocket(url, { headers });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("Timed out waiting for rejected WebSocket"));
    }, 2_000);
    ws.once("open", () => {
      clearTimeout(timer);
      ws.close();
      reject(new Error("Expected WebSocket upgrade to be rejected"));
    });
    ws.once("unexpected-response", (_request, response) => {
      clearTimeout(timer);
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    ws.once("error", () => {
      // Some connection failures surface as errors after the HTTP response.
    });
  });
}

async function getSnapshot(
  harness: Harness,
  url = "/api/market/quote/BTC-USD",
): Promise<MarketQuoteSnapshot> {
  const response = await fetch(`${harness.baseUrl}${url}`, {
    headers: { cookie: harness.cookie },
  });
  expect(response.status).toBe(200);
  return quoteSnapshotSchema.parse(await response.json());
}

function streamUrl(harness: Harness): string {
  return `${harness.baseUrl.replace(/^http/, "ws")}/api/market/stream`;
}

describe("Market quote REST snapshot endpoint", () => {
  it("requires the Admin session, keeps /health public and validates the symbol", async () => {
    const harness = await makeHarness();

    const health = await fetch(`${harness.baseUrl}/health`);
    expect(health.status).toBe(200);

    for (const path of ["/api/market/quote", "/api/market/quote/BTC-USD"]) {
      const unauth = await fetch(`${harness.baseUrl}${path}`);
      expect(unauth.status).toBe(401);
      const body = (await unauth.json()) as { error?: { code?: string } };
      expect(body.error?.code).toBe("unauthenticated");
    }

    const unsupported = await fetch(
      `${harness.baseUrl}/api/market/quote/ETH-USD`,
      { headers: { cookie: harness.cookie } },
    );
    expect(unsupported.status).toBe(404);
    expect(await unsupported.json()).toEqual({
      error: {
        code: "unsupported_symbol",
        message: "Unsupported quote symbol; only BTC-USD is available.",
      },
    });
  });

  it("returns the validated feed snapshot and reflects stale/error states", async () => {
    const harness = await makeHarness();

    const empty = await getSnapshot(harness);
    expect(empty.status).toBe("empty");
    expect(empty.quote).toBeNull();
    expect(empty.error).toBeNull();

    await harness.feed.pollOnce();
    const live = await getSnapshot(harness);
    expect(live).toEqual(harness.feed.getSnapshot());
    expect(live).toMatchObject({
      symbol: "BTC-USD",
      status: "live",
      error: null,
      quote: {
        price: "96123.45",
        source: "coinbase",
        venue: "Coinbase",
        currency: "USD",
        precision: 2,
        freshness: "live",
        timestampSource: "server_fetch",
        asOf: "2026-12-25T10:00:00.000Z",
        sequence: 1,
      },
    });

    const alias = await getSnapshot(harness, "/api/market/quote");
    expect(alias.quote?.price).toBe("96123.45");
    expect(alias.status).toBe("live");

    harness.adapterState.failure = new CoinbaseQuoteError({
      code: "invalid_payload",
      reason: "symbol_mismatch",
      message: "Coinbase returned a quote for a different symbol; the payload was rejected.",
      retryable: false,
    });
    harness.clock.set("2026-12-25T10:00:05.000Z");
    await harness.feed.pollOnce();
    const stale = await getSnapshot(harness);
    expect(stale.status).toBe("stale");
    expect(stale.quote).toMatchObject({
      price: "96123.45",
      freshness: "stale",
      sequence: 1,
    });
    expect(stale.error).toMatchObject({
      code: "invalid_payload",
      reason: "symbol_mismatch",
    });
  });
});

describe("Market quote WebSocket gateway", () => {
  it("rejects upgrades without a valid session or same-origin request", async () => {
    const harness = await makeHarness();
    const url = streamUrl(harness);
    const origin = new URL(harness.baseUrl).origin;

    expect(await rejectSocket(url, { origin })).toBe(401);
    expect(await rejectSocket(url, { cookie: "chartheart_session=invalid-token-value-1234567890", origin })).toBe(401);
    expect(await rejectSocket(url, { cookie: harness.cookie })).toBe(403);
    expect(await rejectSocket(url, { cookie: harness.cookie, origin: "https://evil.example.test" })).toBe(403);
    expect(await rejectSocket(`${harness.baseUrl.replace(/^http/, "ws")}/api/unknown`, { cookie: harness.cookie, origin })).toBe(404);

    const logs = harness.logs.join("\n");
    expect(logs).toContain("market.ws.rejected");
    const cookieToken = harness.cookie.split("=")[1] ?? "";
    expect(cookieToken.length).toBeGreaterThan(0);
    expect(logs).not.toContain(cookieToken);
    expect(logs).not.toContain("evil.example.test");

    const logout = await fetch(`${harness.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: {
        cookie: harness.cookie,
        origin,
        "sec-fetch-site": "same-origin",
        "x-csrf-token": harness.csrf,
        "content-type": "application/json",
      },
      body: "{}",
    });
    expect(logout.status).toBe(200);
    expect(await rejectSocket(url, { cookie: harness.cookie, origin })).toBe(401);
  });

  it("validates read-only subscription messages and broadcasts validated quote updates", async () => {
    const harness = await makeHarness();
    const origin = new URL(harness.baseUrl).origin;
    const ws = await openSocket(streamUrl(harness), {
      cookie: harness.cookie,
      origin,
    });

    const subscribed = nextMessage(ws, (message) => message.type === "subscribed");
    const initial = nextMessage(ws, (message) => message.type === "quote");
    ws.send(JSON.stringify({ type: "subscribe", channel: "quote", symbol: "BTC-USD" }));
    expect(await subscribed).toEqual({
      type: "subscribed",
      channel: "quote",
      symbol: "BTC-USD",
    });
    const initialMessage = await initial;
    expect(initialMessage.type).toBe("quote");
    if (initialMessage.type === "quote") {
      expect(initialMessage.snapshot.status).toBe("empty");
    }

    const pong = nextMessage(ws, (message) => message.type === "pong");
    ws.send(JSON.stringify({ type: "ping" }));
    expect(await pong).toEqual({ type: "pong" });

    const invalid = nextMessage(ws, (message) => message.type === "error");
    ws.send("{not json");
    expect(await invalid).toMatchObject({
      type: "error",
      error: { code: "invalid_message" },
    });

    const unsupported = nextMessage(ws, (message) => message.type === "error");
    ws.send(JSON.stringify({ type: "subscribe", channel: "quote", symbol: "ETH-USD" }));
    expect(await unsupported).toMatchObject({
      type: "error",
      error: { code: "unsupported_symbol" },
    });

    const readOnlyError = nextMessage(ws, (message) => message.type === "error");
    ws.send(JSON.stringify({ type: "order", channel: "quote", symbol: "BTC-USD" }));
    expect(await readOnlyError).toMatchObject({
      type: "error",
      error: { code: "invalid_message" },
    });

    const liveUpdate = nextMessage(ws, (message) => message.type === "quote");
    await harness.feed.pollOnce();
    const liveMessage = await liveUpdate;
    expect(liveMessage.type).toBe("quote");
    if (liveMessage.type === "quote") {
      expect(liveMessage.snapshot).toEqual(harness.feed.getSnapshot());
      expect(liveMessage.snapshot.status).toBe("live");
      expect(liveMessage.snapshot.quote?.price).toBe("96123.45");
    }

    harness.adapterState.quote = { ...baseQuote, price: "97000.00" };
    harness.clock.set("2026-12-25T10:00:05.000Z");
    const nextUpdate = nextMessage(ws, (message) => message.type === "quote");
    await harness.feed.pollOnce();
    const nextMessageValue = await nextUpdate;
    if (nextMessageValue.type === "quote") {
      expect(nextMessageValue.snapshot.quote).toMatchObject({
        price: "97000.00",
        freshness: "live",
        sequence: 2,
      });
    }

    const unsubscribeAck = nextMessage(
      ws,
      (message) => message.type === "unsubscribed",
    );
    ws.send(JSON.stringify({ type: "unsubscribe", channel: "quote", symbol: "BTC-USD" }));
    expect(await unsubscribeAck).toEqual({
      type: "unsubscribed",
      channel: "quote",
      symbol: "BTC-USD",
    });

    harness.adapterState.failure = new CoinbaseQuoteError({
      code: "provider_http_error",
      reason: "http_status",
      message: "Coinbase returned HTTP 503 for the BTC-USD quote.",
      retryable: true,
      httpStatus: 503,
    });
    harness.clock.set("2026-12-25T10:00:10.000Z");
    await harness.feed.pollOnce();
    const afterUnsubscribe = nextMessage(
      ws,
      (message) => message.type === "quote",
      200,
    );
    await expect(afterUnsubscribe).rejects.toThrow(/Timed out/);

    const resubscribed = nextMessage(ws, (message) => message.type === "subscribed");
    const staleSnapshot = nextMessage(ws, (message) => message.type === "quote");
    ws.send(JSON.stringify({ type: "subscribe", channel: "quote", symbol: "BTC-USD" }));
    await resubscribed;
    const staleMessage = await staleSnapshot;
    if (staleMessage.type === "quote") {
      expect(staleMessage.snapshot.status).toBe("stale");
      expect(staleMessage.snapshot.quote).toMatchObject({
        price: "97000.00",
        freshness: "stale",
      });
      expect(staleMessage.snapshot.error?.code).toBe("provider_http_error");
    }

    const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));
    ws.close();
    await closed;
  });

  it("supports reconnects with current snapshot backfill and client isolation", async () => {
    const harness = await makeHarness();
    const origin = new URL(harness.baseUrl).origin;
    await harness.feed.pollOnce();

    const subscribed = await openSocket(streamUrl(harness), {
      cookie: harness.cookie,
      origin,
    });
    const other = await openSocket(streamUrl(harness), {
      cookie: harness.cookie,
      origin,
    });

    const subscribeAck = nextMessage(
      subscribed,
      (message) => message.type === "subscribed",
    );
    const quoteBackfill = nextMessage(
      subscribed,
      (message) => message.type === "quote",
    );
    subscribed.send(JSON.stringify({ type: "subscribe", channel: "quote", symbol: "BTC-USD" }));
    await subscribeAck;
    const backfill = await quoteBackfill;
    expect(backfill.type === "quote" ? backfill.snapshot.quote?.price : null).toBe(
      "96123.45",
    );

    harness.adapterState.quote = { ...baseQuote, price: "97555.25" };
    harness.clock.set("2026-12-25T10:00:05.000Z");
    const broadcast = nextMessage(subscribed, (message) => message.type === "quote");
    const otherMessage = nextMessage(other, (message) => message.type === "quote", 200);
    await harness.feed.pollOnce();
    const broadcastMessage = await broadcast;
    expect(
      broadcastMessage.type === "quote"
        ? broadcastMessage.snapshot.quote?.price
        : null,
    ).toBe("97555.25");
    await expect(otherMessage).rejects.toThrow(/Timed out/);

    const closed = new Promise<void>((resolve) => subscribed.once("close", () => resolve()));
    subscribed.close();
    await closed;

    const reconnected = await openSocket(streamUrl(harness), {
      cookie: harness.cookie,
      origin,
    });
    const reconnectAck = nextMessage(
      reconnected,
      (message) => message.type === "subscribed",
    );
    const reconnectQuote = nextMessage(
      reconnected,
      (message) => message.type === "quote",
    );
    reconnected.send(JSON.stringify({ type: "subscribe", channel: "quote", symbol: "BTC-USD" }));
    await reconnectAck;
    const reconnectedMessage = await reconnectQuote;
    expect(
      reconnectedMessage.type === "quote"
        ? reconnectedMessage.snapshot.quote?.price
        : null,
    ).toBe("97555.25");

    reconnected.close();
    other.close();
  });

  it("keeps connections alive with heartbeats and rejects forged sessions", async () => {
    const harness = await makeHarness({ heartbeatIntervalMs: 40 });
    const origin = new URL(harness.baseUrl).origin;
    const ws = await openSocket(streamUrl(harness), {
      cookie: harness.cookie,
      origin,
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    const pong = nextMessage(ws, (message) => message.type === "pong");
    ws.send(JSON.stringify({ type: "ping" }));
    expect(await pong).toEqual({ type: "pong" });
    ws.close();

    const wrongSession = `chartheart_session=${randomUUID().replaceAll("-", "")}abcdef`;
    expect(await rejectSocket(streamUrl(harness), { cookie: wrongSession, origin })).toBe(401);
  });
});
