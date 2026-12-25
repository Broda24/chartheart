import { useEffect, useState, type FormEvent, type MouseEvent, type ReactElement } from "react";
import {
  formatDelayTierLabel,
  formatFreshnessLabel,
  formatPercentChange,
  formatPrice,
  formatUtcTimestamp,
  tabularNumberClassName,
} from "@chartheart/shared/display";
import type { WatchlistItem, WatchlistResponse } from "./market-sections";
import {
  addWatchlistSymbol,
  fetchWatchlist,
  removeWatchlistSymbol,
} from "./market-sections-api";
import {
  describeMarketError,
  refreshIfUnauthenticated,
} from "./market-ui";

export type WatchlistState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly watchlist: WatchlistResponse };

export interface WatchlistViewProps {
  readonly state: WatchlistState;
  readonly selectedSymbol: string;
  readonly pendingSymbol: string | null;
  readonly actionError: string | null;
  readonly onSelectSymbol: (symbol: string) => void;
  readonly onAddSymbol: (symbol: string) => void;
  readonly onRemoveSymbol: (symbol: string) => void;
  readonly onRetry: () => void;
  readonly onNavigate?: (to: string) => void;
}

function Sparkline({ item }: { readonly item: WatchlistItem }): ReactElement {
  const width = 120;
  const height = 32;
  const padding = 2;
  const closes = item.sparkline.map((point) => Number(point.close));
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const span = max - min;
  const lastIndex = Math.max(item.sparkline.length - 1, 1);
  const points = item.sparkline
    .map((point, index) => {
      const x =
        item.sparkline.length === 1
          ? width / 2
          : padding + (index / lastIndex) * (width - 2 * padding);
      const value = Number(point.close);
      const y =
        span === 0
          ? height / 2
          : padding + (1 - (value - min) / span) * (height - 2 * padding);
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
  const directionClass =
    item.changePercent === null || item.changePercent === "0"
      ? "mp-sparkline"
      : item.changePercent.startsWith("-")
        ? "mp-sparkline mp-down"
        : "mp-sparkline mp-up";
  return (
    <svg
      className={directionClass}
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      width={width}
      height={height}
      role="img"
      aria-label={`${item.symbol} hourly close sparkline`}
      data-testid={`watchlist-sparkline-${item.symbol}`}
      data-point-count={item.sparkline.length}
    >
      <polyline
        data-testid={`watchlist-sparkline-line-${item.symbol}`}
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

function WatchlistItemCard({
  item,
  pendingSymbol,
  onRemove,
  onNavigate,
}: {
  readonly item: WatchlistItem;
  readonly pendingSymbol: string | null;
  readonly onRemove: (symbol: string) => void;
  readonly onNavigate?: (to: string) => void;
}): ReactElement {
  const handleLink =
    (symbol: string) =>
    (event: MouseEvent<HTMLAnchorElement>): void => {
      if (onNavigate === undefined) {
        return;
      }
      event.preventDefault();
      onNavigate(`/charts?symbol=${encodeURIComponent(symbol)}`);
    };
  const pending = pendingSymbol === item.symbol;
  const isGap = item.status === "gap" || item.price === null;
  const changeClass =
    item.changePercent === null || item.changePercent === "0"
      ? "mp-change"
      : item.changePercent.startsWith("-")
        ? "mp-change mp-down"
        : "mp-change mp-up";
  return (
    <li
      className={`card mp-watchlist-item mp-watchlist-${item.status}`}
      data-testid={`watchlist-item-${item.symbol}`}
      data-symbol={item.symbol}
      data-status={item.status}
      data-precision={item.precision}
      data-price={item.price ?? ""}
      data-change-absolute={item.changeAbsolute ?? ""}
      data-change-percent={item.changePercent ?? ""}
      data-range-low={item.dayRangeLow ?? ""}
      data-range-high={item.dayRangeHigh ?? ""}
      data-day-range-position={item.dayRangePositionPercent ?? ""}
      data-source={item.source ?? ""}
      data-source-label={item.sourceLabel ?? ""}
      data-delay-tier={item.delayTier ?? ""}
      data-freshness={item.freshness}
      data-as-of={item.asOf ?? ""}
    >
      <div className="mp-watchlist-item-head">
        <div className="mp-watchlist-identity">
          <a
            className="mp-symbol-link mono"
            href={`/charts?symbol=${encodeURIComponent(item.symbol)}`}
            onClick={handleLink(item.symbol)}
            data-testid={`watchlist-link-${item.symbol}`}
          >
            {item.symbol}
          </a>
          <span className="muted small">{item.name}</span>
        </div>
        <div className="mp-watchlist-actions">
          {item.freshness === "missing" ? null : (
            <span
              className={
                item.freshness === "live"
                  ? "badge badge-up"
                  : item.freshness === "stale"
                    ? "badge badge-down"
                    : "badge badge-warn"
              }
              data-testid={`watchlist-freshness-badge-${item.symbol}`}
            >
              {formatFreshnessLabel(item.freshness)}
            </span>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => onRemove(item.symbol)}
            disabled={pendingSymbol !== null}
            aria-label={`Remove ${item.symbol} from Watchlist`}
            data-testid={`watchlist-remove-${item.symbol}`}
          >
            {pending ? "Removing…" : "Remove"}
          </button>
        </div>
      </div>
      {isGap ? (
        <p
          className="mp-gap"
          role="status"
          data-testid={`watchlist-gap-${item.symbol}`}
        >
          {item.gap ?? "No validated market data is available for this symbol."}
        </p>
      ) : (
        <div className="mp-watchlist-body">
          <div className="mp-watchlist-quote">
            <span
              className={tabularNumberClassName("mono mp-watchlist-price")}
              data-testid={`watchlist-price-${item.symbol}`}
            >
              {formatPrice(item.price, item.precision, item.currency)}
            </span>
            <div className="mp-watchlist-change">
              {item.changePercent === null ? (
                <span
                  className="small muted"
                  data-testid={`watchlist-change-unavailable-${item.symbol}`}
                >
                  1D change unavailable (fewer than 2 validated bars)
                </span>
              ) : (
                <>
                  <span
                    className={tabularNumberClassName(changeClass)}
                    data-testid={`watchlist-change-percent-${item.symbol}`}
                  >
                    {formatPercentChange(item.changePercent, 2)}
                  </span>
                  {item.changeAbsolute === null ? null : (
                    <span
                      className={tabularNumberClassName("mp-change-absolute small")}
                      data-testid={`watchlist-change-absolute-${item.symbol}`}
                    >
                      {formatPrice(
                        item.changeAbsolute,
                        item.precision,
                        item.currency,
                      )}
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
          {item.dayRangeLow !== null && item.dayRangeHigh !== null ? (
            <p className="small mp-watchlist-range">
              <span className="muted">Day range </span>
              <span
                className="mono"
                data-testid={`watchlist-range-${item.symbol}`}
              >
                {formatPrice(
                  item.dayRangeLow,
                  item.precision,
                  item.currency,
                )}{" "}
                –{" "}
                {formatPrice(item.dayRangeHigh, item.precision, item.currency)}
              </span>
              {item.dayRangePositionPercent === null ? null : (
                <span
                  className="muted"
                  data-testid={`watchlist-range-position-${item.symbol}`}
                >
                  {" "}
                  · {item.dayRangePositionPercent}% of range
                </span>
              )}
            </p>
          ) : null}
          <div className="mp-watchlist-foot">
            <Sparkline item={item} />
            <div className="mp-watchlist-meta small muted">
              <span data-testid={`watchlist-source-${item.symbol}`}>
                {item.sourceLabel} ({item.source})
              </span>
              {item.delayTier === null ? null : (
                <>
                  {" · "}
                  <span data-testid={`watchlist-delay-${item.symbol}`}>
                    {formatDelayTierLabel(item.delayTier)}
                  </span>
                </>
              )}
              {" · "}
              <span data-testid={`watchlist-precision-${item.symbol}`}>
                {item.precision} decimals · {item.currency}
              </span>
              {item.asOf === null ? null : (
                <>
                  {" · as of "}
                  <span data-testid={`watchlist-as-of-${item.symbol}`}>
                    {formatUtcTimestamp(item.asOf)}
                  </span>
                </>
              )}
            </div>
          </div>
          {item.error === null ? null : (
            <p
              className="alert alert-warn small"
              role="status"
              data-testid={`watchlist-error-${item.symbol}`}
            >
              Provider update failed: {item.error.message} Showing the last
              validated value labelled{" "}
              {formatFreshnessLabel(item.freshness)}. Not live.
            </p>
          )}
        </div>
      )}
    </li>
  );
}

export function WatchlistPanelView({
  state,
  selectedSymbol,
  pendingSymbol,
  actionError,
  onSelectSymbol,
  onAddSymbol,
  onRemoveSymbol,
  onRetry,
  onNavigate,
}: WatchlistViewProps): ReactElement {
  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (selectedSymbol.length === 0 || pendingSymbol !== null) {
      return;
    }
    onAddSymbol(selectedSymbol);
  };

  return (
    <section
      className="mp-section"
      aria-labelledby="watchlist-title"
      data-testid="watchlist"
      data-state={state.kind}
    >
      <div className="mp-section-head">
        <div>
          <span className="eyebrow">Persisted in Postgres</span>
          <h2 id="watchlist-title" className="mp-section-title">
            Watchlist
          </h2>
          <p className="muted small">
            Track last price, 1D change, sparkline, day range and source with
            per-symbol precision. Selecting a symbol opens its chart route.
          </p>
        </div>
      </div>
      {state.kind === "loading" ? (
        <div className="card mp-section-card">
          <div
            className="state-block"
            role="status"
            aria-live="polite"
            data-testid="watchlist-loading"
          >
            <span className="spinner" aria-hidden="true" />
            <p>Loading Watchlist…</p>
            <p className="small muted">
              Dependency: Chartheart API and Postgres.
            </p>
          </div>
        </div>
      ) : state.kind === "error" ? (
        <div className="card mp-section-card">
          <div
            className="market-state"
            role="alert"
            data-testid="watchlist-error"
          >
            <h3 className="market-state-title">Watchlist unavailable</h3>
            <p>{state.message}</p>
            <p className="small muted">
              Dependency: Chartheart API and Postgres watchlist persistence.
            </p>
            <div className="market-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={onRetry}
                data-testid="watchlist-retry"
              >
                Retry Watchlist
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="card mp-section-card mp-watchlist-card">
          {actionError === null ? null : (
            <p
              className="alert alert-error"
              role="alert"
              data-testid="watchlist-action-error"
            >
              {actionError}
            </p>
          )}
          {state.watchlist.items.length === 0 ? (
            <div
              className="market-state mp-watchlist-empty"
              role="status"
              data-testid="watchlist-empty"
            >
              <h3 className="market-state-title">Watchlist is empty</h3>
              <p>
                Add a crypto major or US equity/ETF to track validated price, 1D
                change, sparkline, day range and source.
              </p>
            </div>
          ) : (
            <ul className="mp-watchlist-list">
              {state.watchlist.items.map((item) => (
                <WatchlistItemCard
                  key={item.symbol}
                  item={item}
                  pendingSymbol={pendingSymbol}
                  onRemove={onRemoveSymbol}
                  {...(onNavigate === undefined ? {} : { onNavigate })}
                />
              ))}
            </ul>
          )}
          {(() => {
            const existing = new Set(
              state.watchlist.items.map((item) => item.symbol),
            );
            const options = state.watchlist.availableSymbols.filter(
              (option) => !existing.has(option.symbol),
            );
            if (options.length === 0) {
              return (
                <p className="small muted" data-testid="watchlist-all-added">
                  All supported symbols are in your Watchlist.
                </p>
              );
            }
            return (
              <form className="mp-watchlist-add" onSubmit={handleSubmit}>
                <div className="field">
                  <label htmlFor="watchlist-add-symbol">Add symbol</label>
                  <select
                    id="watchlist-add-symbol"
                    data-testid="watchlist-add-symbol"
                    value={selectedSymbol}
                    onChange={(event) => onSelectSymbol(event.target.value)}
                    disabled={pendingSymbol !== null}
                  >
                    <option value="">Select a symbol…</option>
                    {options.map((option) => (
                      <option key={option.symbol} value={option.symbol}>
                        {option.symbol} — {option.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={selectedSymbol.length === 0 || pendingSymbol !== null}
                  data-testid="watchlist-add-submit"
                >
                  {pendingSymbol !== null ? "Adding…" : "Add to Watchlist"}
                </button>
              </form>
            );
          })()}
        </div>
      )}
    </section>
  );
}

export function WatchlistPanel({
  csrfToken,
  onRefreshSession,
  onNavigate,
}: {
  readonly csrfToken?: string;
  readonly onRefreshSession?: () => Promise<void>;
  readonly onNavigate?: (to: string) => void;
}): ReactElement {
  const [state, setState] = useState<WatchlistState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);
  const [selectedSymbol, setSelectedSymbol] = useState("");
  const [pendingSymbol, setPendingSymbol] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    void (async () => {
      try {
        const watchlist = await fetchWatchlist();
        if (!cancelled) {
          setState({ kind: "ready", watchlist });
        }
      } catch (error) {
        if (cancelled) {
          return;
        }
        if (await refreshIfUnauthenticated(error, onRefreshSession)) {
          return;
        }
        setState({
          kind: "error",
          message: describeMarketError(
            error,
            "Cannot load the persisted Watchlist.",
          ),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [onRefreshSession, reloadToken]);

  const handleAdd = async (symbol: string): Promise<void> => {
    if (csrfToken === undefined || csrfToken.length === 0) {
      setActionError("Session CSRF token is unavailable; sign in again.");
      return;
    }
    if (pendingSymbol !== null) {
      return;
    }
    setPendingSymbol(symbol);
    setActionError(null);
    try {
      const watchlist = await addWatchlistSymbol(symbol, csrfToken);
      setState({ kind: "ready", watchlist });
      setSelectedSymbol("");
    } catch (error) {
      if (await refreshIfUnauthenticated(error, onRefreshSession)) {
        return;
      }
      setActionError(
        describeMarketError(error, `Could not add ${symbol} to Watchlist.`),
      );
    } finally {
      setPendingSymbol(null);
    }
  };

  const handleRemove = async (symbol: string): Promise<void> => {
    if (csrfToken === undefined || csrfToken.length === 0) {
      setActionError("Session CSRF token is unavailable; sign in again.");
      return;
    }
    if (pendingSymbol !== null) {
      return;
    }
    setPendingSymbol(symbol);
    setActionError(null);
    try {
      const watchlist = await removeWatchlistSymbol(symbol, csrfToken);
      setState({ kind: "ready", watchlist });
    } catch (error) {
      if (await refreshIfUnauthenticated(error, onRefreshSession)) {
        return;
      }
      setActionError(
        describeMarketError(error, `Could not remove ${symbol} from Watchlist.`),
      );
    } finally {
      setPendingSymbol(null);
    }
  };

  return (
    <WatchlistPanelView
      state={state}
      selectedSymbol={selectedSymbol}
      pendingSymbol={pendingSymbol}
      actionError={actionError}
      onSelectSymbol={setSelectedSymbol}
      onAddSymbol={(symbol) => void handleAdd(symbol)}
      onRemoveSymbol={(symbol) => void handleRemove(symbol)}
      onRetry={() => setReloadToken((token) => token + 1)}
      {...(onNavigate === undefined ? {} : { onNavigate })}
    />
  );
}
