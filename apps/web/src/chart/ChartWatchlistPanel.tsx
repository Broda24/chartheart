import {
  useCallback,
  useEffect,
  useState,
  type FormEvent,
  type ReactElement,
} from "react";
import {
  formatDelayTierLabel,
  formatFreshnessLabel,
  formatPercentChange,
  formatPrice,
  tabularNumberClassName,
} from "@chartheart/shared/display";
import {
  addWatchlistSymbol,
  fetchWatchlist,
  removeWatchlistSymbol,
} from "../market-sections-api";
import type {
  WatchlistItem,
  WatchlistResponse,
} from "../market-sections";
import {
  describeMarketError,
  refreshIfUnauthenticated,
} from "../market-ui";

export type ChartWatchlistPanelState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly watchlist: WatchlistResponse };

export interface ChartWatchlistPanelViewProps {
  readonly state: ChartWatchlistPanelState;
  readonly selectedSymbol: string | null;
  readonly addSymbol: string;
  readonly pendingSymbol: string | null;
  readonly actionError: string | null;
  readonly onAddSymbolChange: (symbol: string) => void;
  readonly onAdd: () => void;
  readonly onRemove: (symbol: string) => void;
  readonly onSelect: (symbol: string) => void;
  readonly onRetry: () => void;
}

function WatchlistRow({
  item,
  selected,
  pending,
  onSelect,
  onRemove,
}: {
  readonly item: WatchlistItem;
  readonly selected: boolean;
  readonly pending: boolean;
  readonly onSelect: (symbol: string) => void;
  readonly onRemove: (symbol: string) => void;
}): ReactElement {
  const isGap = item.status === "gap" || item.price === null;
  return (
    <li
      className={
        selected
          ? "charts-watchlist-row charts-watchlist-row-selected"
          : "charts-watchlist-row"
      }
      data-testid={`chart-watchlist-item-${item.symbol}`}
      data-symbol={item.symbol}
      data-status={item.status}
      data-selected={String(selected)}
      data-price={item.price ?? ""}
      data-change-percent={item.changePercent ?? ""}
      data-precision={String(item.precision)}
      data-currency={item.currency}
      data-source={item.source ?? ""}
      data-source-label={item.sourceLabel ?? ""}
      data-delay-tier={item.delayTier ?? ""}
      data-freshness={item.freshness}
      data-as-of={item.asOf ?? ""}
    >
      <div className="charts-watchlist-row-main">
        <button
          type="button"
          className="charts-watchlist-select"
          aria-pressed={selected}
          aria-label={`Open ${item.symbol} chart`}
          data-testid={`chart-watchlist-select-${item.symbol}`}
          onClick={() => onSelect(item.symbol)}
        >
          <span className="charts-watchlist-symbol mono">{item.symbol}</span>
          <span className="small muted">{item.name}</span>
          {isGap ? (
            <span className="badge badge-warn">Gap</span>
          ) : (
            <>
              <span
                className={tabularNumberClassName("mono charts-watchlist-price")}
                data-testid={`chart-watchlist-price-${item.symbol}`}
              >
                {formatPrice(item.price, item.precision, item.currency)}
              </span>
              {item.changePercent === null ? null : (
                <span
                  className={
                    item.changePercent.startsWith("-")
                      ? "small mono mp-down"
                      : "small mono mp-up"
                  }
                  data-testid={`chart-watchlist-change-${item.symbol}`}
                >
                  {formatPercentChange(item.changePercent, 2)}
                </span>
              )}
            </>
          )}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm charts-object-icon-btn"
          aria-label={`Remove ${item.symbol} from Watchlist`}
          data-testid={`chart-watchlist-remove-${item.symbol}`}
          disabled={pending}
          onClick={() => onRemove(item.symbol)}
        >
          Remove
        </button>
      </div>
      {isGap ? (
        <p
          className="mp-gap small"
          role="status"
          data-testid={`chart-watchlist-gap-${item.symbol}`}
        >
          {item.gap ?? "No validated market data is available for this symbol."}
        </p>
      ) : (
        <p className="small muted charts-watchlist-meta">
          {formatFreshnessLabel(item.freshness)}
          {item.delayTier === null
            ? ""
            : ` · ${formatDelayTierLabel(item.delayTier)}`}
          {item.sourceLabel === null
            ? ""
            : ` · ${item.sourceLabel} (${item.source ?? ""})`}
          {item.asOf === null ? "" : ` · as of ${item.asOf}`}
        </p>
      )}
    </li>
  );
}

export function ChartWatchlistPanelView({
  state,
  selectedSymbol,
  addSymbol,
  pendingSymbol,
  actionError,
  onAddSymbolChange,
  onAdd,
  onRemove,
  onSelect,
  onRetry,
}: ChartWatchlistPanelViewProps): ReactElement {
  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (addSymbol.length === 0 || pendingSymbol !== null) {
      return;
    }
    onAdd();
  };
  const existing =
    state.kind === "ready"
      ? new Set(state.watchlist.items.map((item) => item.symbol))
      : new Set<string>();
  const options =
    state.kind === "ready"
      ? state.watchlist.availableSymbols.filter(
          (option) => !existing.has(option.symbol),
        )
      : [];
  return (
    <section
      className="charts-panel-card"
      data-testid="chart-watchlist-panel"
      data-state={state.kind}
      aria-label="Watchlist"
    >
      <div className="charts-side-panel-meta">
        <p className="small muted">
          Persisted in Postgres. Selecting a symbol opens its validated chart
          in place without reloading.
        </p>
      </div>

      {state.kind === "loading" ? (
        <div
          className="charts-panel-empty"
          role="status"
          aria-live="polite"
          data-testid="chart-watchlist-loading"
        >
          <span className="spinner" aria-hidden="true" /> Loading Watchlist…
          <p className="small muted">
            Dependency: Chartheart API and Postgres watchlist persistence.
          </p>
        </div>
      ) : state.kind === "error" ? (
        <div
          className="charts-panel-empty"
          role="alert"
          data-testid="chart-watchlist-error"
        >
          <strong>Watchlist unavailable</strong>
          <p>{state.message}</p>
          <p className="small muted">
            Dependency: Chartheart API and Postgres watchlist persistence.
          </p>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="chart-watchlist-retry"
            onClick={onRetry}
          >
            Retry Watchlist
          </button>
        </div>
      ) : (
        <>
          {actionError === null ? null : (
            <p
              className="alert alert-error small"
              role="alert"
              data-testid="chart-watchlist-action-error"
            >
              {actionError}
            </p>
          )}
          {state.watchlist.items.length === 0 ? (
            <p
              className="charts-panel-empty small muted"
              role="status"
              data-testid="chart-watchlist-empty"
            >
              Watchlist is empty. Add a supported crypto or US equity/ETF
              symbol below.
            </p>
          ) : (
            <ul className="charts-watchlist-list">
              {state.watchlist.items.map((item) => (
                <WatchlistRow
                  key={item.symbol}
                  item={item}
                  selected={selectedSymbol === item.symbol}
                  pending={pendingSymbol === item.symbol}
                  onSelect={onSelect}
                  onRemove={onRemove}
                />
              ))}
            </ul>
          )}
          {options.length === 0 ? (
            <p className="small muted" data-testid="chart-watchlist-all-added">
              All supported symbols are in the Watchlist.
            </p>
          ) : (
            <form className="charts-watchlist-add" onSubmit={handleSubmit}>
              <div className="charts-indicator-field">
                <label htmlFor="chart-watchlist-add-symbol">
                  Add symbol to Watchlist
                </label>
                <select
                  id="chart-watchlist-add-symbol"
                  className="charts-select"
                  data-testid="chart-watchlist-add-symbol"
                  value={addSymbol}
                  disabled={pendingSymbol !== null}
                  onChange={(event) => onAddSymbolChange(event.target.value)}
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
                className="btn btn-sm btn-primary"
                data-testid="chart-watchlist-add-submit"
                disabled={addSymbol.length === 0 || pendingSymbol !== null}
              >
                {pendingSymbol !== null ? "Updating Watchlist…" : "Add to Watchlist"}
              </button>
            </form>
          )}
        </>
      )}
    </section>
  );
}

export function ChartWatchlistPanel({
  csrfToken,
  selectedSymbol,
  onSelectedSymbolChange,
  onSelectChartSymbol,
  onRefreshSession,
}: {
  readonly csrfToken?: string;
  readonly selectedSymbol: string | null;
  readonly onSelectedSymbolChange: (symbol: string | null) => void;
  readonly onSelectChartSymbol: (symbol: string) => void;
  readonly onRefreshSession?: () => Promise<void>;
}): ReactElement {
  const [state, setState] = useState<ChartWatchlistPanelState>({
    kind: "loading",
  });
  const [reloadToken, setReloadToken] = useState(0);
  const [addSymbol, setAddSymbol] = useState("");
  const [pendingSymbol, setPendingSymbol] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const retry = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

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

  const handleAdd = (): void => {
    if (addSymbol.length === 0 || pendingSymbol !== null) {
      return;
    }
    if (csrfToken === undefined || csrfToken.length === 0) {
      setActionError("Session CSRF token is unavailable; sign in again.");
      return;
    }
    const symbol = addSymbol;
    setPendingSymbol(symbol);
    setActionError(null);
    void (async () => {
      try {
        const watchlist = await addWatchlistSymbol(symbol, csrfToken);
        setState({ kind: "ready", watchlist });
        setAddSymbol("");
        onSelectedSymbolChange(symbol);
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
    })();
  };

  const handleRemove = (symbol: string): void => {
    if (csrfToken === undefined || csrfToken.length === 0) {
      setActionError("Session CSRF token is unavailable; sign in again.");
      return;
    }
    if (pendingSymbol !== null) {
      return;
    }
    setPendingSymbol(symbol);
    setActionError(null);
    void (async () => {
      try {
        const watchlist = await removeWatchlistSymbol(symbol, csrfToken);
        setState({ kind: "ready", watchlist });
        if (selectedSymbol === symbol) {
          onSelectedSymbolChange(null);
        }
      } catch (error) {
        if (await refreshIfUnauthenticated(error, onRefreshSession)) {
          return;
        }
        setActionError(
          describeMarketError(
            error,
            `Could not remove ${symbol} from Watchlist.`,
          ),
        );
      } finally {
        setPendingSymbol(null);
      }
    })();
  };

  return (
    <ChartWatchlistPanelView
      state={state}
      selectedSymbol={selectedSymbol}
      addSymbol={addSymbol}
      pendingSymbol={pendingSymbol}
      actionError={actionError}
      onAddSymbolChange={setAddSymbol}
      onAdd={handleAdd}
      onRemove={handleRemove}
      onSelect={(symbol) => {
        onSelectedSymbolChange(symbol);
        onSelectChartSymbol(symbol);
      }}
      onRetry={retry}
    />
  );
}
