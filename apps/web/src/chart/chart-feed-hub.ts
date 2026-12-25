import type {
  ChartHistoryResponse,
  ChartHistoryTimeframe,
  ChartRangePreset,
  ChartStreamMessage,
} from "@chartheart/shared";
import {
  applyChartStreamBars,
  applyChartStreamStatus,
  chartStreamUrl,
  fetchChartHistory,
  parseChartStreamMessage,
} from "./chart-api";

export type ChartStreamConnectionState =
  | "connecting"
  | "live"
  | "reconnecting"
  | "stale"
  | "error";

export interface ChartStreamUiState {
  readonly connection: ChartStreamConnectionState;
  readonly error: string | null;
  readonly protocolError: string | null;
  readonly updateSnapshotId: string | null;
  readonly updatedAt: string | null;
  readonly reconnectAttempt: number;
}

export const INITIAL_CHART_STREAM_STATE: ChartStreamUiState = Object.freeze({
  connection: "connecting",
  error: null,
  protocolError: null,
  updateSnapshotId: null,
  updatedAt: null,
  reconnectAttempt: 0,
});

const HISTORY_CACHE_TTL_MS = 30_000;

function historyKey(
  symbol: string,
  timeframe: ChartHistoryTimeframe,
  rangePreset: ChartRangePreset,
): string {
  return `${symbol}:${timeframe}:${rangePreset}`;
}

function streamKey(symbol: string, timeframe: ChartHistoryTimeframe): string {
  return `${symbol}:${timeframe}`;
}

export interface ChartFeedStreamListener {
  readonly onMessage: (
    eventType: "status" | "bars",
    message: ChartStreamMessage,
  ) => void;
  readonly onTransportError: (message: string) => void;
  readonly onStreamState: (state: ChartStreamUiState) => void;
}

interface CachedHistoryEntry {
  readonly snapshot: ChartHistoryResponse;
  readonly cachedAtMs: number;
}

class SharedChartStream {
  readonly #hub: ChartFeedHub;
  readonly #symbol: string;
  readonly #timeframe: ChartHistoryTimeframe;
  readonly #listeners = new Set<ChartFeedStreamListener>();
  #source: EventSource | null = null;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #reconnectAttempt = 0;
  #stale = false;
  #disconnected = false;
  #state: ChartStreamUiState = {
    ...INITIAL_CHART_STREAM_STATE,
    connection: "connecting",
  };
  #disposed = false;

  constructor(
    hub: ChartFeedHub,
    symbol: string,
    timeframe: ChartHistoryTimeframe,
  ) {
    this.#hub = hub;
    this.#symbol = symbol;
    this.#timeframe = timeframe;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  addListener(listener: ChartFeedStreamListener): () => void {
    this.#listeners.add(listener);
    listener.onStreamState(this.#state);
    if (this.#source === null && this.#reconnectTimer === null) {
      this.#connect();
    }
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size === 0) {
        this.dispose();
      }
    };
  }

  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    if (this.#reconnectTimer !== null) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    if (this.#source !== null) {
      try {
        this.#source.close();
      } catch {
        // The connection is already closed.
      }
      this.#source = null;
    }
    this.#listeners.clear();
  }

  #emitState(patch: Partial<ChartStreamUiState>): void {
    this.#state = { ...this.#state, ...patch };
    const snapshot = this.#state;
    for (const listener of this.#listeners) {
      listener.onStreamState(snapshot);
    }
  }

  #emitMessage(
    eventType: "status" | "bars",
    message: ChartStreamMessage,
  ): void {
    this.#hub.updateCacheFromMessage(message);
    for (const listener of this.#listeners) {
      listener.onMessage(eventType, message);
    }
  }

  #emitTransportError(message: string): void {
    for (const listener of this.#listeners) {
      listener.onTransportError(message);
    }
  }

  #scheduleReconnect(): void {
    if (this.#disposed || this.#reconnectTimer !== null) {
      return;
    }
    this.#reconnectAttempt += 1;
    const delay = Math.min(
      500 * 2 ** Math.min(this.#reconnectAttempt - 1, 4),
      8_000,
    );
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      this.#connect();
    }, delay);
  }

  #handleEvent(eventType: string, rawData: unknown): void {
    if (this.#disposed || typeof rawData !== "string") {
      return;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawData) as unknown;
    } catch {
      this.#emitState({
        connection: "error",
        protocolError: "Stream message was not valid JSON and was rejected.",
      });
      return;
    }
    const message = parseChartStreamMessage(parsedJson);
    if (message === null) {
      this.#emitState({
        connection: "error",
        protocolError: `Rejected invalid ${eventType} stream message.`,
      });
      return;
    }
    if (
      message.symbol !== this.#symbol ||
      message.timeframe !== this.#timeframe
    ) {
      this.#emitState({
        connection: "error",
        protocolError: "Stream message did not match the active chart series.",
      });
      return;
    }
    if (message.type === "status") {
      if (message.state === "stale") {
        this.#stale = true;
        this.#emitMessage("status", message);
        this.#emitState({
          connection: "stale",
          error: message.error?.message ?? "Provider error.",
          protocolError: null,
          updatedAt: message.occurredAt,
        });
        return;
      }
      this.#stale = false;
      this.#disconnected = false;
      this.#reconnectAttempt = 0;
      this.#emitMessage("status", message);
      this.#emitState({
        connection: "live",
        error: null,
        protocolError: null,
        updatedAt: message.fetchedAt ?? null,
        reconnectAttempt: 0,
      });
      return;
    }
    this.#stale = false;
    this.#disconnected = false;
    this.#reconnectAttempt = 0;
    this.#emitMessage("bars", message);
    this.#emitState({
      connection: "live",
      error: null,
      protocolError: null,
      updateSnapshotId: message.updateSnapshotId,
      updatedAt: message.fetchedAt,
      reconnectAttempt: 0,
    });
  }

  #connect(): void {
    if (
      this.#disposed ||
      this.#listeners.size === 0 ||
      this.#source !== null
    ) {
      return;
    }
    this.#emitState({
      connection: this.#disconnected || this.#stale ? "reconnecting" : "connecting",
      reconnectAttempt: this.#reconnectAttempt,
    });
    let eventSource: EventSource;
    try {
      eventSource = new EventSource(
        chartStreamUrl(this.#symbol, this.#timeframe),
      );
    } catch {
      this.#disconnected = true;
      this.#emitTransportError(
        "Chart stream could not be opened; reconnecting.",
      );
      this.#emitState({
        connection: "reconnecting",
        error: "Chart stream could not be opened; reconnecting.",
      });
      this.#scheduleReconnect();
      return;
    }
    this.#source = eventSource;
    const listener =
      (eventType: string) =>
      (event: Event): void => {
        if (this.#source !== eventSource) {
          return;
        }
        const messageEvent = event as MessageEvent<unknown>;
        this.#handleEvent(eventType, messageEvent.data);
      };
    eventSource.addEventListener("status", listener("status"));
    eventSource.addEventListener("bars", listener("bars"));
    eventSource.onerror = () => {
      if (this.#disposed || this.#source !== eventSource) {
        return;
      }
      this.#source = null;
      this.#disconnected = true;
      try {
        eventSource.close();
      } catch {
        // The connection is already closed.
      }
      const message =
        "Chart stream disconnected; reconnecting for live updates.";
      this.#emitTransportError(message);
      this.#emitState({
        connection: "reconnecting",
        error: message,
        updatedAt: new Date().toISOString(),
        reconnectAttempt: this.#reconnectAttempt,
      });
      this.#scheduleReconnect();
    };
  }
}

/**
 * One shared validated market feed per browser workspace session. History
 * requests coalesce by symbol/timeframe/range and live SSE connections are
 * shared by symbol/timeframe across every chart cell. No provider data is
 * fetched or synthesized outside the authenticated Chartheart bridge.
 */
export class ChartFeedHub {
  readonly #historyCache = new Map<string, CachedHistoryEntry>();
  readonly #pendingHistory = new Map<
    string,
    Promise<ChartHistoryResponse>
  >();
  readonly #streams = new Map<string, SharedChartStream>();
  #disposed = false;

  async fetchHistory(
    symbol: string,
    timeframe: ChartHistoryTimeframe,
    rangePreset: ChartRangePreset,
    options: { readonly force?: boolean } = {},
  ): Promise<ChartHistoryResponse> {
    if (this.#disposed) {
      throw new Error("Chart feed hub is disposed");
    }
    const key = historyKey(symbol, timeframe, rangePreset);
    const pending = this.#pendingHistory.get(key);
    if (pending !== undefined) {
      return pending;
    }
    if (options.force !== true) {
      const cached = this.#historyCache.get(key);
      if (
        cached !== undefined &&
        (Date.now() - cached.cachedAtMs <= HISTORY_CACHE_TTL_MS ||
          this.#hasActiveStream(symbol, timeframe))
      ) {
        return cached.snapshot;
      }
    }
    const promise = fetchChartHistory(symbol, timeframe, rangePreset)
      .then((snapshot) => {
        if (!this.#disposed) {
          this.#historyCache.set(key, {
            snapshot,
            cachedAtMs: Date.now(),
          });
        }
        return snapshot;
      })
      .finally(() => {
        this.#pendingHistory.delete(key);
      });
    this.#pendingHistory.set(key, promise);
    return promise;
  }

  updateCacheFromMessage(message: ChartStreamMessage): void {
    for (const [key, entry] of this.#historyCache.entries()) {
      if (
        entry.snapshot.symbol !== message.symbol ||
        entry.snapshot.timeframe !== message.timeframe
      ) {
        continue;
      }
      const next =
        message.type === "status"
          ? applyChartStreamStatus(entry.snapshot, message)
          : applyChartStreamBars(entry.snapshot, message);
      if (next !== null) {
        this.#historyCache.set(key, {
          snapshot: next,
          cachedAtMs: Date.now(),
        });
      }
    }
  }

  subscribeStream(
    symbol: string,
    timeframe: ChartHistoryTimeframe,
    listener: ChartFeedStreamListener,
  ): () => void {
    if (this.#disposed) {
      return () => undefined;
    }
    const key = streamKey(symbol, timeframe);
    let stream = this.#streams.get(key);
    if (stream === undefined || stream.disposed) {
      stream = new SharedChartStream(this, symbol, timeframe);
      this.#streams.set(key, stream);
    }
    const unsubscribe = stream.addListener(listener);
    return () => {
      unsubscribe();
      if (this.#streams.get(key) === stream && stream.disposed) {
        this.#streams.delete(key);
      }
    };
  }

  #hasActiveStream(symbol: string, timeframe: ChartHistoryTimeframe): boolean {
    const stream = this.#streams.get(streamKey(symbol, timeframe));
    return stream !== undefined && !stream.disposed;
  }

  activeStreamCount(): number {
    return this.#streams.size;
  }

  dispose(): void {
    this.#disposed = true;
    for (const stream of this.#streams.values()) {
      stream.dispose();
    }
    this.#streams.clear();
    this.#historyCache.clear();
    this.#pendingHistory.clear();
  }
}
