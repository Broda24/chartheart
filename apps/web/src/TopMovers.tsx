import { useEffect, useState, type MouseEvent, type ReactElement } from "react";
import {
  formatDelayTierLabel,
  formatFreshnessLabel,
  formatPercentChange,
  formatPrice,
  formatUtcTimestamp,
  tabularNumberClassName,
} from "@chartheart/shared/display";
import type {
  TopMoverGroup,
  TopMoverItem,
  TopMoversResponse,
} from "./market-sections";
import { fetchTopMovers } from "./market-sections-api";
import {
  describeMarketError,
  refreshIfUnauthenticated,
} from "./market-ui";

export type TopMoversState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly movers: TopMoversResponse };

function MoverRow({
  groupId,
  item,
  onNavigate,
}: {
  readonly groupId: TopMoverGroup["id"];
  readonly item: TopMoverItem;
  readonly onNavigate?: (to: string) => void;
}): ReactElement {
  const handleLink =
    (event: MouseEvent<HTMLAnchorElement>): void => {
      if (onNavigate === undefined) {
        return;
      }
      event.preventDefault();
      onNavigate(`/charts?symbol=${encodeURIComponent(item.symbol)}`);
    };
  const directionClass =
    item.changePercent === "0"
      ? "mp-change"
      : item.changePercent.startsWith("-")
        ? "mp-change mp-down"
        : "mp-change mp-up";
  return (
    <li
      className="mp-mover"
      data-testid={`mover-${groupId}-${item.symbol}`}
      data-symbol={item.symbol}
      data-price={item.price}
      data-change-absolute={item.changeAbsolute}
      data-change-percent={item.changePercent}
      data-source={item.source}
      data-precision={item.precision}
      data-freshness={item.freshness}
      data-delay-tier={item.delayTier}
    >
      <div className="mp-mover-identity">
        <a
          className="mp-symbol-link mono"
          href={`/charts?symbol=${encodeURIComponent(item.symbol)}`}
          onClick={handleLink}
        >
          {item.symbol}
        </a>
        <span className="muted small">{item.name}</span>
      </div>
      <div className="mp-mover-numbers">
        <span
          className={tabularNumberClassName("mono mp-mover-price")}
          data-testid={`mover-price-${groupId}-${item.symbol}`}
        >
          {formatPrice(item.price, item.precision, item.currency)}
        </span>
        <span
          className={tabularNumberClassName(directionClass)}
          data-testid={`mover-change-${groupId}-${item.symbol}`}
        >
          {formatPercentChange(item.changePercent, 2)}
        </span>
        <span className="small mono muted">
          {formatPrice(item.changeAbsolute, item.precision, item.currency)}
        </span>
      </div>
      <p className="small muted mp-mover-meta">
        <span data-testid={`mover-source-${groupId}-${item.symbol}`}>
          {item.sourceLabel} ({item.source})
        </span>{" "}
        · {formatDelayTierLabel(item.delayTier)} ·{" "}
        {formatFreshnessLabel(item.freshness)} · {item.precision} decimals
      </p>
    </li>
  );
}

function MoverGroupCard({
  group,
  onNavigate,
}: {
  readonly group: TopMoverGroup;
  readonly onNavigate?: (to: string) => void;
}): ReactElement {
  return (
    <article
      className="card mp-movers-group"
      data-testid={`movers-group-${group.id}`}
      data-group-id={group.id}
      data-state={group.state}
      data-source={group.source ?? ""}
      data-freshness={group.freshness}
      data-delay-tier={group.delayTier ?? ""}
      data-covered={group.covered}
      data-universe={group.universe}
      aria-label={group.label}
    >
      <header className="mp-tile-head">
        <h3 className="mp-tile-title">{group.label}</h3>
        {group.state === "gap" ? (
          <span className="badge badge-warn">Gap</span>
        ) : (
          <span
            className={
              group.freshness === "live"
                ? "badge badge-up"
                : group.freshness === "stale"
                  ? "badge badge-down"
                  : "badge badge-warn"
            }
          >
            {formatFreshnessLabel(group.freshness)}
          </span>
        )}
      </header>
      <div className="mp-tile-body">
        {group.state === "gap" ? (
          <>
            <p
              className="mp-gap"
              role="status"
              data-testid={`movers-gap-${group.id}`}
            >
              {group.gap ?? "No validated movers are available for this group."}
            </p>
            {group.error === null ? null : (
              <p className="small muted mono">
                {group.error.code} · {group.error.reason} ·{" "}
                {formatUtcTimestamp(group.error.occurredAt)}
              </p>
            )}
          </>
        ) : (
          <>
            <ol className="mp-movers-list">
              {group.items.map((item) => (
                <MoverRow
                  key={item.symbol}
                  groupId={group.id}
                  item={item}
                  {...(onNavigate === undefined ? {} : { onNavigate })}
                />
              ))}
            </ol>
            {group.detail === null ? null : (
              <p
                className="small muted mp-tile-detail"
                data-testid={`movers-detail-${group.id}`}
              >
                {group.detail}
              </p>
            )}
            {group.source === null ? null : (
              <p className="small muted">
                Source: {group.sourceLabel} ({group.source}) ·{" "}
                {group.delayTier === null
                  ? ""
                  : formatDelayTierLabel(group.delayTier)}{" "}
                · {group.covered} of {group.universe} validated
              </p>
            )}
            {group.error === null ? null : (
              <p
                className="alert alert-warn small"
                role="status"
                data-testid={`movers-error-note-${group.id}`}
              >
                {group.freshness === "stale"
                  ? `Provider update failed: ${group.error.message} Showing the last validated movers labelled ${formatFreshnessLabel(group.freshness)}. Not live.`
                  : `Partial provider issue: ${group.error.message} Unavailable symbols are omitted; shown movers are validated.`}
              </p>
            )}
          </>
        )}
      </div>
    </article>
  );
}

export function TopMoversPanel({
  state,
  onRetry,
  onNavigate,
}: {
  readonly state: TopMoversState;
  readonly onRetry: () => void;
  readonly onNavigate?: (to: string) => void;
}): ReactElement {
  return (
    <section
      className="mp-section"
      aria-labelledby="top-movers-title"
      data-testid="top-movers"
      data-state={state.kind}
    >
      <div className="mp-section-head">
        <div>
          <span className="eyebrow">What is moving now</span>
          <h2 id="top-movers-title" className="mp-section-title">
            Top Movers
          </h2>
          <p className="muted small">
            Largest validated 1D moves for crypto majors (Coinbase) and US large
            caps (Alpaca BYOK). Missing inputs are shown as explicit gaps.
          </p>
        </div>
      </div>
      {state.kind === "loading" ? (
        <div className="card mp-section-card">
          <div
            className="state-block"
            role="status"
            aria-live="polite"
            data-testid="top-movers-loading"
          >
            <span className="spinner" aria-hidden="true" />
            <p>Loading Top Movers…</p>
            <p className="small muted">
              Dependency: Coinbase crypto candles and Alpaca BYOK for US large
              caps.
            </p>
          </div>
        </div>
      ) : state.kind === "error" ? (
        <div className="card mp-section-card">
          <div
            className="market-state"
            role="alert"
            data-testid="top-movers-error"
          >
            <h3 className="market-state-title">Top Movers unavailable</h3>
            <p>{state.message}</p>
            <p className="small muted">
              Dependency: Chartheart API and configured market-data providers.
            </p>
            <div className="market-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={onRetry}
                data-testid="top-movers-retry"
              >
                Retry Top Movers
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="mp-movers-grid">
          <MoverGroupCard
            group={state.movers.crypto}
            {...(onNavigate === undefined ? {} : { onNavigate })}
          />
          <MoverGroupCard
            group={state.movers.usLargeCaps}
            {...(onNavigate === undefined ? {} : { onNavigate })}
          />
        </div>
      )}
    </section>
  );
}

export function TopMovers({
  onRefreshSession,
  onNavigate,
}: {
  readonly onRefreshSession?: () => Promise<void>;
  readonly onNavigate?: (to: string) => void;
}): ReactElement {
  const [state, setState] = useState<TopMoversState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    void (async () => {
      try {
        const movers = await fetchTopMovers();
        if (!cancelled) {
          setState({ kind: "ready", movers });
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
          message: describeMarketError(error, "Cannot load Top Movers."),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [onRefreshSession, reloadToken]);

  return (
    <TopMoversPanel
      state={state}
      onRetry={() => setReloadToken((token) => token + 1)}
      {...(onNavigate === undefined ? {} : { onNavigate })}
    />
  );
}
