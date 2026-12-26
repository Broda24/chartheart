import {
  useCallback,
  useEffect,
  useState,
  type MouseEvent,
  type ReactElement,
} from "react";
import {
  formatDelayTierLabel,
  formatFreshnessLabel,
  formatQuotePrice,
  formatStaleThreshold,
  formatUtcTimestamp,
  tabularNumberClassName,
} from "@chartheart/shared/display";
import { ApiError, fetchMarketQuote } from "./api";
import {
  BTC_USD_SYMBOL,
  parseMarketServerMessage,
  type MarketQuoteSnapshot,
} from "./market";
import { RegimeCard } from "./RegimeCard";
import { SnapshotTiles } from "./SnapshotTiles";
import { TopMovers } from "./TopMovers";
import { WatchlistPanel } from "./WatchlistPanel";
import { NewsCalendar } from "./NewsCalendar";
import { DailyBriefCard } from "./DailyBriefCard";

export type MarketPulsePanelState =
  | { readonly kind: "loading" }
  | { readonly kind: "load_error"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly snapshot: MarketQuoteSnapshot;
      readonly streamDisconnected: boolean;
      readonly streamProtocolError: string | null;
    };

function PanelHeader({
  sourceLabel,
  freshness,
  delayTier,
}: {
  readonly sourceLabel: string | null;
  readonly freshness: "live" | "stale" | null;
  readonly delayTier: string | null;
}): ReactElement {
  return (
    <div className="card-head">
      <h2 id="market-quote-title" className="card-title">
        BTC-USD · Bitcoin spot
      </h2>
      <div className="market-badges">
        {sourceLabel === null ? (
          <span className="badge" data-testid="market-pulse-source">
            Coinbase
          </span>
        ) : (
          <span className="badge" data-testid="market-pulse-source" data-source="coinbase">
            {sourceLabel}
          </span>
        )}
        {freshness === null ? null : (
          <span
            className={
              freshness === "live" ? "badge badge-up" : "badge badge-warn"
            }
            data-testid="market-pulse-freshness"
            data-freshness={freshness}
          >
            <span className="dot" aria-hidden="true" />
            {formatFreshnessLabel(freshness)}
          </span>
        )}
        {delayTier === null ? null : (
          <span
            className="badge"
            data-testid="market-pulse-delay"
            data-delay-tier={delayTier}
          >
            {formatDelayTierLabel(delayTier as "real-time" | "delayed" | "eod")}
          </span>
        )}
      </div>
    </div>
  );
}

function RetryButton({
  onRetry,
  label = "Refresh quote",
}: {
  readonly onRetry: () => void;
  readonly label?: string;
}): ReactElement {
  return (
    <div className="market-actions">
      <button
        type="button"
        className="btn btn-sm"
        onClick={onRetry}
        data-testid="market-pulse-retry"
      >
        {label}
      </button>
    </div>
  );
}

export interface MarketPulsePanelProps {
  readonly state: MarketPulsePanelState;
  readonly onRetry: () => void;
}

export function MarketPulsePanel({
  state,
  onRetry,
}: MarketPulsePanelProps): ReactElement {
  if (state.kind === "loading") {
    return (
      <section
        className="card market-pulse-card"
        aria-labelledby="market-quote-title"
        data-testid="market-pulse-card"
        data-status="loading"
      >
        <PanelHeader sourceLabel={null} freshness={null} delayTier={null} />
        <div className="market-pulse-body">
          <div
            className="state-block"
            role="status"
            aria-live="polite"
            data-testid="market-pulse-loading"
          >
            <span className="spinner" aria-hidden="true" />
            <p>Loading Coinbase BTC-USD quote…</p>
            <p className="small muted">
              Waiting for the Chartheart API to return a validated server snapshot.
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (state.kind === "load_error") {
    return (
      <section
        className="card market-pulse-card"
        aria-labelledby="market-quote-title"
        data-testid="market-pulse-card"
        data-status="error"
      >
        <PanelHeader sourceLabel={null} freshness={null} delayTier={null} />
        <div className="market-pulse-body">
          <div className="market-state" role="alert" data-testid="market-pulse-error">
            <h2 className="market-state-title">Market Pulse quote unavailable</h2>
            <p>{state.message}</p>
            <p className="small muted">
              Dependency: Chartheart API / Coinbase BTC-USD quote feed.
            </p>
          </div>
          <RetryButton onRetry={onRetry} label="Retry quote load" />
        </div>
      </section>
    );
  }

  const { snapshot, streamDisconnected, streamProtocolError } = state;

  if (snapshot.status === "empty") {
    return (
      <section
        className="card market-pulse-card"
        aria-labelledby="market-quote-title"
        data-testid="market-pulse-card"
        data-status="empty"
      >
        <PanelHeader sourceLabel={null} freshness={null} delayTier={null} />
        <div className="market-pulse-body">
          <div
            className="market-state"
            role="status"
            aria-live="polite"
            data-testid="market-pulse-empty"
          >
            <h2 className="market-state-title">No validated Coinbase quote yet</h2>
            <p>
              The Market Pulse quote feed is waiting for the first validated
              Coinbase BTC-USD response. No placeholder or mock price is shown.
            </p>
            <p className="small muted">
              Dependency: Coinbase public spot quote endpoint.
            </p>
          </div>
          <RetryButton onRetry={onRetry} />
        </div>
      </section>
    );
  }

  if (snapshot.status === "error" || snapshot.quote === null) {
    const error = snapshot.error;
    return (
      <section
        className="card market-pulse-card"
        aria-labelledby="market-quote-title"
        data-testid="market-pulse-card"
        data-status="error"
        data-error-code={error?.code}
        data-error-reason={error?.reason}
      >
        <PanelHeader sourceLabel={null} freshness={null} delayTier={null} />
        <div className="market-pulse-body">
          <div className="market-state" role="alert" data-testid="market-pulse-error">
            <h2 className="market-state-title">Coinbase quote unavailable</h2>
            <p>
              {error?.message ??
                "Coinbase did not provide a valid BTC-USD quote."}
            </p>
            {error === null ? null : (
              <p className="small muted mono">
                {error.code} · {error.reason} ·{" "}
                {formatUtcTimestamp(error.occurredAt)}
              </p>
            )}
            <p className="small muted">
              Dependency: Coinbase public spot quote endpoint. No old or
              rejected value is shown as live.
            </p>
          </div>
          <RetryButton onRetry={onRetry} />
        </div>
      </section>
    );
  }

  const quote = snapshot.quote;
  const providerError = snapshot.error;
  const streamOnlyStale = streamDisconnected && snapshot.status === "live";
  const isStale = snapshot.status === "stale" || streamOnlyStale;
  const effectiveStatus = isStale ? "stale" : "live";
  const effectiveFreshness = isStale ? "stale" : "live";
  const freshnessLabel = formatFreshnessLabel(effectiveFreshness);
  const delayLabel = formatDelayTierLabel(quote.delayTier);

  return (
    <section
      className={`card market-pulse-card market-pulse-${effectiveStatus}`}
      aria-labelledby="market-quote-title"
      data-testid="market-pulse-card"
      data-status={effectiveStatus}
      data-freshness={effectiveFreshness}
      data-symbol={quote.symbol}
      data-source={quote.source}
      data-price={quote.price}
      data-as-of={quote.asOf}
      data-sequence={quote.sequence}
      data-error-code={providerError?.code}
      data-error-reason={providerError?.reason}
    >
      <PanelHeader
        sourceLabel={quote.sourceLabel}
        freshness={effectiveFreshness}
        delayTier={quote.delayTier}
      />
      <div className="market-pulse-body">
        <div className="market-price-row">
          <span
            className={tabularNumberClassName("market-price mono")}
            data-testid="market-pulse-price"
            data-raw-price={quote.price}
          >
            {formatQuotePrice(quote.price, quote.precision, quote.currency)}
          </span>
          <span className="market-symbol mono muted">{quote.symbol}</span>
        </div>

        {providerError !== null ? (
          <p
            className="alert alert-error"
            role="alert"
            data-testid="market-pulse-error"
          >
            <strong>Coinbase provider error:</strong> {providerError.message}{" "}
            Last validated update: {formatUtcTimestamp(quote.asOf)}. This value
            is stale and is not live.
          </p>
        ) : null}

        {providerError === null && streamDisconnected ? (
          <p
            className="alert alert-warn"
            role="status"
            data-testid="market-pulse-stream-warning"
          >
            Quote stream disconnected; reconnecting. The displayed value is
            stale until a new validated update arrives.
          </p>
        ) : null}

        {providerError === null && !streamDisconnected && snapshot.status === "stale" ? (
          <p
            className="alert alert-warn"
            role="status"
            data-testid="market-pulse-stale-notice"
          >
            Quote is stale: the last validated update is older than the
            freshness threshold ({formatStaleThreshold(snapshot.staleAfterMs)}).
          </p>
        ) : null}

        {streamProtocolError === null ? null : (
          <p className="alert alert-warn" role="status">
            Stream message rejected: {streamProtocolError}
          </p>
        )}

        <dl className="market-meta">
          <div>
            <dt>Source</dt>
            <dd data-testid="market-pulse-source-detail">
              {quote.sourceLabel} ({quote.source})
            </dd>
          </div>
          <div>
            <dt>As-of</dt>
            <dd>
              <time dateTime={quote.asOf} data-testid="market-pulse-as-of">
                {formatUtcTimestamp(quote.asOf)}
              </time>
            </dd>
          </div>
          <div>
            <dt>Fetched</dt>
            <dd data-testid="market-pulse-fetched-at">
              {formatUtcTimestamp(quote.fetchedAt)}
            </dd>
          </div>
          <div>
            <dt>Freshness</dt>
            <dd data-testid="market-pulse-freshness-detail">
              {freshnessLabel}
              {isStale ? " · not live" : ""}
            </dd>
          </div>
          <div>
            <dt>Delay tier</dt>
            <dd data-testid="market-pulse-delay-detail">{delayLabel}</dd>
          </div>
          <div>
            <dt>Timestamp basis</dt>
            <dd data-testid="market-pulse-timestamp-source">
              {quote.timestampSource === "server_fetch"
                ? "Server fetch time (provider supplies no timestamp)"
                : "Provider timestamp"}
            </dd>
          </div>
          <div>
            <dt>Precision / currency</dt>
            <dd data-testid="market-pulse-precision">
              {quote.precision} decimals · {quote.currency}
            </dd>
          </div>
          <div>
            <dt>Sequence</dt>
            <dd className="mono" data-testid="market-pulse-sequence">
              #{quote.sequence}
            </dd>
          </div>
        </dl>

        <div className="market-foot">
          <span
            className="small muted"
            data-testid="market-pulse-stream"
            data-stream={streamDisconnected ? "disconnected" : "connected"}
          >
            {streamDisconnected
              ? "Stream disconnected; reconnecting for live updates."
              : "Stream connected; updates arrive without a page reload."}
          </span>
          <RetryButton onRetry={onRetry} />
        </div>
      </div>
    </section>
  );
}

export function MarketPulse({
  onRefreshSession,
  csrfToken,
  onNavigate,
  killSwitchPaused = false,
}: {
  readonly onRefreshSession: () => Promise<void>;
  readonly csrfToken?: string;
  readonly onNavigate?: (to: string) => void;
  readonly killSwitchPaused?: boolean;
}): ReactElement {
  const [state, setState] = useState<MarketPulsePanelState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let streamReceived = false;
    let streamDown = false;
    let attempt = 0;

    const applySnapshot = (snapshot: MarketQuoteSnapshot): void => {
      if (disposed) {
        return;
      }
      streamReceived = true;
      streamDown = false;
      setState({
        kind: "ready",
        snapshot,
        streamDisconnected: false,
        streamProtocolError: null,
      });
    };

    const markDisconnected = (): void => {
      if (disposed) {
        return;
      }
      streamDown = true;
      setState((current) =>
        current.kind === "ready"
          ? { ...current, streamDisconnected: true }
          : current,
      );
    };

    const scheduleReconnect = (): void => {
      if (disposed || reconnectTimer !== null) {
        return;
      }
      attempt += 1;
      const delay = Math.min(500 * 2 ** Math.min(attempt - 1, 4), 8_000);
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connect();
      }, delay);
    };

    const connect = (): void => {
      if (disposed) {
        return;
      }
      const scheme = window.location.protocol === "https:" ? "wss" : "ws";
      let ws: WebSocket;
      try {
        ws = new WebSocket(`${scheme}://${window.location.host}/api/market/stream`);
      } catch {
        markDisconnected();
        scheduleReconnect();
        return;
      }
      socket = ws;
      ws.onopen = () => {
        if (disposed || socket !== ws) {
          return;
        }
        try {
          ws.send(
            JSON.stringify({
              type: "subscribe",
              channel: "quote",
              symbol: BTC_USD_SYMBOL,
            }),
          );
        } catch {
          ws.close();
        }
      };
      ws.onmessage = (event: MessageEvent<unknown>) => {
        if (disposed || socket !== ws || typeof event.data !== "string") {
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(event.data) as unknown;
        } catch {
          return;
        }
        const message = parseMarketServerMessage(parsed);
        if (message === null) {
          return;
        }
        if (message.type === "quote") {
          attempt = 0;
          applySnapshot(message.snapshot);
        }
      };
      ws.onclose = () => {
        if (socket !== ws) {
          return;
        }
        socket = null;
        if (disposed) {
          return;
        }
        markDisconnected();
        scheduleReconnect();
      };
      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          // onclose handles reconnection.
        }
      };
    };

    const loadInitial = async (): Promise<void> => {
      try {
        const snapshot = await fetchMarketQuote();
        if (disposed || streamReceived) {
          return;
        }
        setState((current) => {
          if (current.kind === "ready") {
            return current;
          }
          return {
            kind: "ready",
            snapshot,
            streamDisconnected: streamDown,
            streamProtocolError: null,
          };
        });
      } catch (error) {
        if (disposed || streamReceived) {
          return;
        }
        if (error instanceof ApiError && error.code === "unauthenticated") {
          await onRefreshSession();
          return;
        }
        const message =
          error instanceof ApiError && error.code === "network_error"
            ? "Cannot reach the Chartheart API to load the Coinbase BTC-USD quote. Check that the app service is running, then retry."
            : error instanceof Error
              ? error.message
              : "Cannot load the Coinbase BTC-USD quote.";
        setState((current) =>
          current.kind === "ready"
            ? current
            : { kind: "load_error", message },
        );
      }
    };

    void loadInitial();
    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (socket !== null) {
        const ws = socket;
        socket = null;
        ws.onopen = null;
        ws.onmessage = null;
        ws.onclose = null;
        ws.onerror = null;
        try {
          ws.close();
        } catch {
          // Already closed.
        }
      }
    };
  }, [onRefreshSession, reloadToken]);

  const retry = useCallback(() => {
    setState({ kind: "loading" });
    setReloadToken((token) => token + 1);
  }, []);

  const handleNavigation =
    (to: string) =>
    (event: MouseEvent<HTMLAnchorElement>): void => {
      if (onNavigate === undefined) {
        return;
      }
      event.preventDefault();
      onNavigate(to);
    };

  return (
    <div
      className="market-page"
      aria-labelledby="market-pulse-title"
      data-testid="market-pulse-page"
    >
      <header className="market-head market-head-row">
        <div>
          <span className="eyebrow">Deterministic market home · works without an LLM</span>
          <h1 id="market-pulse-title">Market Pulse</h1>
          <p className="muted">
            Validated macro-regime score, cross-asset snapshot, Watchlist, Top
            Movers and official news/release calendar with explicit gaps.
          </p>
        </div>
        <nav className="market-head-actions" aria-label="Market Pulse actions">
          <a
            className="btn btn-sm"
            href="/charts"
            onClick={handleNavigation("/charts")}
          >
            Open Charts
          </a>
          <a
            className="btn btn-sm"
            href="/settings"
            onClick={handleNavigation("/settings")}
          >
            Providers &amp; keys
          </a>
        </nav>
      </header>
      <div className="mp-layout">
        <div className="mp-top-grid">
          <div className="mp-top-regime">
            <RegimeCard onRefreshSession={onRefreshSession} />
          </div>
          <div className="mp-top-quote">
            <MarketPulsePanel state={state} onRetry={retry} />
          </div>
        </div>
        <DailyBriefCard
          {...(csrfToken === undefined ? {} : { csrfToken })}
          onRefreshSession={onRefreshSession}
          killSwitchPaused={killSwitchPaused}
          {...(onNavigate === undefined ? {} : { onNavigate })}
        />
        <SnapshotTiles onRefreshSession={onRefreshSession} />
        <div className="mp-activity-grid">
          <WatchlistPanel
            {...(csrfToken === undefined ? {} : { csrfToken })}
            onRefreshSession={onRefreshSession}
            {...(onNavigate === undefined ? {} : { onNavigate })}
          />
          <TopMovers
            onRefreshSession={onRefreshSession}
            {...(onNavigate === undefined ? {} : { onNavigate })}
          />
        </div>
        <NewsCalendar onRefreshSession={onRefreshSession} />
      </div>
    </div>
  );
}
