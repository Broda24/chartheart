import {
  BTC_USD_SYMBOL,
  evaluateFreshness,
  quoteSnapshotSchema,
  validateQuoteTimestampOrder,
  type ControlStore,
  type Logger,
  type MarketQuote,
  type MarketQuoteError,
  type MarketQuoteSnapshot,
  type QuoteErrorCode,
  type QuoteErrorReason,
  type QuoteSnapshotStatus,
  type QuoteSymbol,
} from "@chartheart/shared";
import {
  CoinbaseQuoteError,
  type CoinbaseQuoteAdapter,
  type CoinbaseQuoteData,
} from "./coinbase.js";

export interface MarketQuoteFeedOptions {
  readonly adapter: CoinbaseQuoteAdapter;
  readonly clock: () => Date;
  readonly pollIntervalMs: number;
  readonly staleAfterMs: number;
  readonly logger: Logger;
  readonly symbol?: QuoteSymbol;
  readonly controlStore?: Pick<ControlStore, "isProviderDisabled">;
}

interface StoredQuote {
  readonly data: CoinbaseQuoteData;
  readonly asOfMs: number;
  readonly asOf: string;
  readonly sequence: number;
}

interface FailureDetail {
  readonly error: MarketQuoteError;
  readonly httpStatus: number | null;
  readonly retryAfterMs: number | null;
}

const MAX_BACKOFF_MS = 60_000;

function safeIso(clock: () => Date): string {
  const now = clock();
  const ms = now.getTime();
  return Number.isFinite(ms) ? now.toISOString() : new Date(0).toISOString();
}

function failureFromError(error: unknown, occurredAt: string): FailureDetail {
  if (error instanceof CoinbaseQuoteError) {
    return {
      error: {
        code: error.code,
        reason: error.reason,
        message: error.message,
        occurredAt,
        retryable: error.retryable,
      },
      httpStatus: error.httpStatus,
      retryAfterMs: error.retryAfterMs,
    };
  }
  return {
    error: {
      code: "network_error",
      reason: "network_error",
      message: "Coinbase could not be reached.",
      occurredAt,
      retryable: true,
    },
    httpStatus: null,
    retryAfterMs: null,
  };
}

function errorFromCode(
  code: QuoteErrorCode,
  reason: QuoteErrorReason,
  message: string,
  occurredAt: string,
  retryable: boolean,
): FailureDetail {
  return {
    error: { code, reason, message, occurredAt, retryable },
    httpStatus: null,
    retryAfterMs: null,
  };
}

export class MarketQuoteFeed {
  readonly #adapter: CoinbaseQuoteAdapter;
  readonly #clock: () => Date;
  readonly #pollIntervalMs: number;
  readonly #staleAfterMs: number;
  readonly #logger: Logger;
  readonly #symbol: QuoteSymbol;
  readonly #controlStore: Pick<ControlStore, "isProviderDisabled"> | undefined;
  readonly #listeners = new Set<(snapshot: MarketQuoteSnapshot) => void>();

  #lastQuote: StoredQuote | null = null;
  #lastAcceptedAsOfMs: number | null = null;
  #lastError: MarketQuoteError | null = null;
  #sequence = 0;
  #consecutiveFailures = 0;
  #started = false;
  #stopped = false;
  #timer: NodeJS.Timeout | null = null;
  #inFlight: AbortController | null = null;
  #lastLoggedStatus: QuoteSnapshotStatus | null = null;
  #lastLoggedErrorKey: string | null = null;

  constructor(options: MarketQuoteFeedOptions) {
    this.#adapter = options.adapter;
    this.#clock = options.clock;
    this.#pollIntervalMs = options.pollIntervalMs;
    this.#staleAfterMs = options.staleAfterMs;
    this.#logger = options.logger;
    this.#symbol = options.symbol ?? BTC_USD_SYMBOL;
    this.#controlStore = options.controlStore;
  }

  get stopped(): boolean {
    return this.#stopped;
  }

  getSnapshot(): MarketQuoteSnapshot {
    const now = this.#clock();
    const nowMs = now.getTime();
    const serverTime = Number.isFinite(nowMs)
      ? now.toISOString()
      : new Date(0).toISOString();

    if (this.#lastQuote === null) {
      return quoteSnapshotSchema.parse({
        symbol: this.#symbol,
        status: this.#lastError === null ? "empty" : "error",
        quote: null,
        error: this.#lastError,
        staleAfterMs: this.#staleAfterMs,
        pollIntervalMs: this.#pollIntervalMs,
        serverTime,
      });
    }

    const assessment = evaluateFreshness({
      asOfMs: this.#lastQuote.asOfMs,
      nowMs: Number.isFinite(nowMs) ? nowMs : this.#lastQuote.asOfMs,
      staleAfterMs: this.#staleAfterMs,
      delayTier: this.#lastQuote.data.delayTier,
      providerError: this.#lastError !== null,
    });
    const ageMs = assessment.ageMs ?? 0;
    const freshness = assessment.isLive ? "live" : "stale";
    const quote: MarketQuote = {
      symbol: this.#symbol,
      base: this.#lastQuote.data.base,
      currency: this.#lastQuote.data.currency,
      price: this.#lastQuote.data.price,
      precision: this.#lastQuote.data.precision,
      source: this.#lastQuote.data.source,
      venue: this.#lastQuote.data.venue,
      sourceLabel: this.#lastQuote.data.sourceLabel,
      asOf: this.#lastQuote.asOf,
      fetchedAt: this.#lastQuote.asOf,
      timestampSource: "server_fetch",
      providerTimestamp: null,
      delayTier: this.#lastQuote.data.delayTier,
      freshness,
      staleAfterMs: this.#staleAfterMs,
      ageMs,
      sequence: this.#lastQuote.sequence,
    };
    return quoteSnapshotSchema.parse({
      symbol: this.#symbol,
      status: freshness,
      quote,
      error: this.#lastError,
      staleAfterMs: this.#staleAfterMs,
      pollIntervalMs: this.#pollIntervalMs,
      serverTime,
    });
  }

  subscribe(listener: (snapshot: MarketQuoteSnapshot) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  start(): void {
    if (this.#started || this.#stopped) {
      return;
    }
    this.#started = true;
    void this.#runLoop();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#inFlight?.abort();
    this.#inFlight = null;
  }

  async pollOnce(): Promise<void> {
    await this.#attemptPoll();
  }

  async #runLoop(): Promise<void> {
    if (this.#stopped) {
      return;
    }
    const failure = await this.#attemptPoll();
    if (this.#stopped) {
      return;
    }
    const delay =
      failure === null ? this.#pollIntervalMs : this.#retryDelayMs(failure);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#runLoop();
    }, delay);
    this.#timer.unref?.();
  }

  #retryDelayMs(failure: FailureDetail): number {
    if (failure.retryAfterMs !== null) {
      return Math.min(
        Math.max(failure.retryAfterMs, this.#pollIntervalMs),
        MAX_BACKOFF_MS,
      );
    }
    const cap = Math.min(
      Math.max(this.#pollIntervalMs * 8, 1_000),
      MAX_BACKOFF_MS,
    );
    const exponent = Math.min(Math.max(this.#consecutiveFailures - 1, 0), 5);
    return Math.min(this.#pollIntervalMs * 2 ** exponent, cap);
  }

  async #attemptPoll(): Promise<FailureDetail | null> {
    if (this.#stopped) {
      return null;
    }
    if (
      this.#controlStore !== undefined &&
      (await this.#controlStore.isProviderDisabled("coinbase"))
    ) {
      const startedMs = this.#clock().getTime();
      return this.#recordFailure(
        errorFromCode(
          "provider_disabled",
          "provider_disabled",
          "Coinbase is disabled in Settings. Re-enable it to resume the BTC-USD quote feed.",
          safeIso(this.#clock),
          false,
        ),
        startedMs,
      );
    }
    const controller = new AbortController();
    this.#inFlight = controller;
    const startedMs = this.#clock().getTime();
    try {
      const data = await this.#adapter.fetchQuote(this.#symbol, {
        signal: controller.signal,
      });
      if (this.#stopped) {
        return null;
      }
      const fetched = this.#clock();
      const asOfMs = fetched.getTime();
      if (!Number.isFinite(asOfMs)) {
        return this.#recordFailure(
          errorFromCode(
            "invalid_payload",
            "invalid_clock",
            "The server clock returned an invalid timestamp; the quote was rejected.",
            new Date(0).toISOString(),
            true,
          ),
          startedMs,
        );
      }
      const timestampOrder = validateQuoteTimestampOrder(
        this.#lastAcceptedAsOfMs,
        asOfMs,
      );
      if (timestampOrder === "duplicate") {
        return this.#recordFailure(
          errorFromCode(
            "duplicate_quote",
            "duplicate_timestamp",
            "Rejected a duplicate Coinbase quote timestamp.",
            fetched.toISOString(),
            true,
          ),
          startedMs,
        );
      }
      if (timestampOrder === "regression") {
        return this.#recordFailure(
          errorFromCode(
            "timestamp_regression",
            "timestamp_regression",
            "Rejected a Coinbase quote timestamp that moved backwards.",
            fetched.toISOString(),
            true,
          ),
          startedMs,
        );
      }
      this.#sequence += 1;
      this.#lastQuote = {
        data,
        asOfMs,
        asOf: fetched.toISOString(),
        sequence: this.#sequence,
      };
      this.#lastAcceptedAsOfMs = asOfMs;
      this.#lastError = null;
      this.#consecutiveFailures = 0;
      this.#lastLoggedErrorKey = null;
      const snapshot = this.getSnapshot();
      this.#logTransition(snapshot, null, startedMs);
      this.#emit(snapshot);
      return null;
    } catch (error) {
      if (this.#stopped) {
        return null;
      }
      const occurredAt = safeIso(this.#clock);
      return this.#recordFailure(
        failureFromError(error, occurredAt),
        startedMs,
      );
    } finally {
      if (this.#inFlight === controller) {
        this.#inFlight = null;
      }
    }
  }

  #recordFailure(failure: FailureDetail, startedMs: number): FailureDetail {
    this.#lastError = failure.error;
    this.#consecutiveFailures += 1;
    const snapshot = this.getSnapshot();
    this.#logTransition(snapshot, failure, startedMs);
    this.#emit(snapshot);
    return failure;
  }

  #logTransition(
    snapshot: MarketQuoteSnapshot,
    failure: FailureDetail | null,
    startedMs: number,
  ): void {
    const durationMs =
      Number.isFinite(startedMs) && Number.isFinite(this.#clock().getTime())
        ? Math.max(0, Math.trunc(this.#clock().getTime() - startedMs))
        : null;
    const base = {
      service: "app" as const,
      event: "market.quote",
      source: snapshot.quote?.source ?? "coinbase",
      symbol: snapshot.symbol,
      status: snapshot.status,
    };
    if (failure !== null) {
      const errorKey = `${failure.error.code}:${failure.error.reason}:${failure.httpStatus ?? ""}`;
      const metadata = {
        ...base,
        event: "market.quote.failure",
        code: failure.error.code,
        reason: failure.error.reason,
        retryable: failure.error.retryable,
        consecutiveFailures: this.#consecutiveFailures,
        durationMs,
        httpStatus: failure.httpStatus,
      };
      if (this.#lastLoggedErrorKey !== errorKey) {
        this.#lastLoggedErrorKey = errorKey;
        this.#logger.warn(metadata, "market quote rejected or unavailable");
      } else {
        this.#logger.debug(metadata, "market quote still unavailable");
      }
      this.#lastLoggedStatus = snapshot.status;
      return;
    }
    if (this.#lastLoggedStatus !== snapshot.status) {
      this.#lastLoggedStatus = snapshot.status;
      this.#logger.info(
        {
          ...base,
          event:
            snapshot.status === "live"
              ? "market.quote.live"
              : "market.quote.status",
          sequence: snapshot.quote?.sequence ?? null,
          ageMs: snapshot.quote?.ageMs ?? null,
          durationMs,
        },
        snapshot.status === "live"
          ? "Coinbase quote feed live"
          : "Coinbase quote feed state changed",
      );
    } else {
      this.#logger.debug(
        {
          ...base,
          event: "market.quote.updated",
          sequence: snapshot.quote?.sequence ?? null,
          durationMs,
        },
        "Coinbase quote updated",
      );
    }
  }

  #emit(snapshot: MarketQuoteSnapshot): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(snapshot);
      } catch (error) {
        this.#logger.warn(
          {
            service: "app",
            event: "market.quote.listener_error",
            errorName: error instanceof Error ? error.name : "Error",
          },
          "market quote listener failed",
        );
      }
    }
  }
}
