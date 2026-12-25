import { useEffect, useState, type ReactElement } from "react";
import {
  formatDelayTierLabel,
  formatFreshnessLabel,
  formatLevelValue,
  formatPercentChange,
  formatUtcTimestamp,
  tabularNumberClassName,
} from "@chartheart/shared/display";
import type {
  MarketSnapshotResponse,
  SnapshotComponent,
  SnapshotTile,
} from "./market-sections";
import { fetchMarketSnapshot } from "./market-sections-api";
import {
  describeMarketError,
  refreshIfUnauthenticated,
} from "./market-ui";

export type SnapshotTilesState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly snapshot: MarketSnapshotResponse };

function unitLabel(unit: SnapshotComponent["unit"]): string {
  switch (unit) {
    case "USD":
      return "USD";
    case "percent":
      return "percent";
    case "index":
      return "index";
  }
}

function freshnessBadgeClass(freshness: SnapshotTile["freshness"]): string {
  if (freshness === "live") {
    return "badge badge-up";
  }
  if (freshness === "stale") {
    return "badge badge-down";
  }
  if (freshness === "delayed" || freshness === "cached") {
    return "badge badge-warn";
  }
  return "badge";
}

function ComponentRow({
  tileId,
  component,
}: {
  readonly tileId: SnapshotTile["id"];
  readonly component: SnapshotComponent;
}): ReactElement {
  const change =
    component.changePercent === null
      ? null
      : formatPercentChange(component.changePercent, 2);
  const changeClass =
    component.changePercent === null || component.changePercent === "0"
      ? "mp-change"
      : component.changePercent.startsWith("-")
        ? "mp-change mp-down"
        : "mp-change mp-up";
  return (
    <div
      className="mp-component-row"
      data-testid={`snapshot-component-${tileId}-${component.symbol}`}
      data-symbol={component.symbol}
      data-value={component.raw}
      data-precision={component.precision}
      data-unit={component.unit}
      data-change-percent={component.changePercent ?? ""}
      data-source={component.source}
      data-freshness={component.freshness}
    >
      <span className="mono mp-component-symbol">{component.symbol}</span>
      <span
        className={tabularNumberClassName("mono mp-component-value")}
        data-testid={`snapshot-component-value-${tileId}-${component.symbol}`}
      >
        {formatLevelValue(component.raw, component.precision, component.unit)}
      </span>
      {change === null ? null : (
        <span
          className={tabularNumberClassName(changeClass)}
          data-testid={`snapshot-component-change-${tileId}-${component.symbol}`}
        >
          {change}
        </span>
      )}
      <span className="mp-component-source small muted">
        {component.sourceLabel}
      </span>
    </div>
  );
}

export function SnapshotTileCard({
  tile,
}: {
  readonly tile: SnapshotTile;
}): ReactElement {
  const primary = tile.components[0];
  return (
    <article
      className={`card mp-tile mp-tile-${tile.state}`}
      data-testid={`snapshot-tile-${tile.id}`}
      data-tile-id={tile.id}
      data-tile-state={tile.state}
      data-freshness={tile.freshness}
      data-delay-tier={tile.delayTier ?? ""}
      data-source={tile.source ?? ""}
      data-source-label={tile.sourceLabel ?? ""}
      data-value={primary?.raw ?? ""}
      data-precision={primary?.precision ?? ""}
      data-unit={primary?.unit ?? ""}
      data-as-of={tile.asOf ?? ""}
      aria-label={tile.label}
    >
      <header className="mp-tile-head">
        <div>
          <h3 className="mp-tile-title">{tile.label}</h3>
          {tile.state === "gap" ? (
            <span className="badge badge-warn" data-testid={`snapshot-tile-state-${tile.id}`}>
              Gap
            </span>
          ) : (
            <span
              className={freshnessBadgeClass(tile.freshness)}
              data-testid={`snapshot-tile-freshness-${tile.id}`}
            >
              {formatFreshnessLabel(tile.freshness)}
            </span>
          )}
        </div>
        {tile.delayTier === null ? null : (
          <span
            className="badge"
            data-testid={`snapshot-tile-delay-${tile.id}`}
          >
            {formatDelayTierLabel(tile.delayTier)}
          </span>
        )}
      </header>
      <div className="mp-tile-body">
        {tile.state === "gap" || primary === undefined ? (
          <>
            <p
              className="mp-gap"
              role="status"
              data-testid={`snapshot-gap-${tile.id}`}
            >
              {tile.gap ?? "No validated value is available for this tile."}
            </p>
            {tile.error === null ? null : (
              <p className="small muted mono">
                {tile.error.code} · {tile.error.reason} ·{" "}
                {formatUtcTimestamp(tile.error.occurredAt)}
              </p>
            )}
          </>
        ) : (
          <>
            <div className="mp-tile-primary">
              <span
                className={tabularNumberClassName("mono mp-tile-value")}
                data-testid={`snapshot-value-${tile.id}`}
              >
                {formatLevelValue(primary.raw, primary.precision, primary.unit)}
              </span>
              {primary.changePercent === null ? null : (
                <span
                  className={tabularNumberClassName(
                    primary.changePercent.startsWith("-")
                      ? "mp-change mp-down"
                      : primary.changePercent === "0"
                        ? "mp-change"
                        : "mp-change mp-up",
                  )}
                  data-testid={`snapshot-change-${tile.id}`}
                >
                  {formatPercentChange(primary.changePercent, 2)}
                </span>
              )}
            </div>
            <p className="mp-tile-meta small muted">
              <span data-testid={`snapshot-source-${tile.id}`}>
                {primary.sourceLabel} ({primary.source})
              </span>{" "}
              · {primary.precision} decimals · {unitLabel(primary.unit)} ·{" "}
              <span data-testid={`snapshot-as-of-${tile.id}`}>
                {formatUtcTimestamp(primary.asOf)}
              </span>
            </p>
            {tile.components.length > 1 ? (
              <div className="mp-component-list">
                {tile.components.map((component) => (
                  <ComponentRow
                    key={component.symbol}
                    tileId={tile.id}
                    component={component}
                  />
                ))}
              </div>
            ) : null}
            {tile.error === null ? null : (
              <p
                className="alert alert-warn small"
                role="status"
                data-testid={`snapshot-error-note-${tile.id}`}
              >
                {tile.freshness === "stale"
                  ? `Provider update failed: ${tile.error.message} Showing the last validated value labelled ${formatFreshnessLabel(tile.freshness)}. Not live.`
                  : `Partial provider issue: ${tile.error.message} Unavailable values are omitted; shown values are validated.`}
              </p>
            )}
            {tile.detail === null ? null : (
              <p className="small muted mp-tile-detail">{tile.detail}</p>
            )}
          </>
        )}
      </div>
    </article>
  );
}

export function SnapshotTilesPanel({
  state,
  onRetry,
}: {
  readonly state: SnapshotTilesState;
  readonly onRetry: () => void;
}): ReactElement {
  return (
    <section
      className="mp-section"
      aria-labelledby="snapshot-tiles-title"
      data-testid="snapshot-tiles"
      data-state={state.kind}
    >
      <div className="mp-section-head">
        <div>
          <span className="eyebrow">Cross-asset context</span>
          <h2 id="snapshot-tiles-title" className="mp-section-title">
            Market snapshot
          </h2>
          <p className="muted small">
            Validated indices, crypto majors, US 10Y, dollar proxy, realised
            volatility and breadth with source, delay and freshness labels.
          </p>
        </div>
      </div>
      {state.kind === "loading" ? (
        <div className="card mp-section-card">
          <div
            className="state-block"
            role="status"
            aria-live="polite"
            data-testid="snapshot-loading"
          >
            <span className="spinner" aria-hidden="true" />
            <p>Loading validated market snapshot tiles…</p>
            <p className="small muted">
              Dependency: Coinbase candles, Alpaca BYOK (US equities), US
              Treasury and Federal Reserve H.10.
            </p>
          </div>
        </div>
      ) : state.kind === "error" ? (
        <div className="card mp-section-card">
          <div
            className="market-state"
            role="alert"
            data-testid="snapshot-error"
          >
            <h3 className="market-state-title">Market snapshot unavailable</h3>
            <p>{state.message}</p>
            <p className="small muted">
              Dependency: Chartheart API and configured market-data providers.
              No placeholder values are shown.
            </p>
            <div className="market-actions">
              <button
                type="button"
                className="btn btn-sm"
                onClick={onRetry}
                data-testid="snapshot-retry"
              >
                Retry snapshot tiles
              </button>
            </div>
          </div>
        </div>
      ) : state.snapshot.tiles.length === 0 ? (
        <div className="card mp-section-card">
          <div
            className="market-state"
            role="status"
            data-testid="snapshot-empty"
          >
            <h3 className="market-state-title">No snapshot tiles available</h3>
            <p>
              The API returned no validated snapshot tiles. Configure provider
              keys in Settings when a source requires credentials.
            </p>
          </div>
        </div>
      ) : (
        <div className="mp-tile-grid">
          {state.snapshot.tiles.map((tile) => (
            <SnapshotTileCard key={tile.id} tile={tile} />
          ))}
        </div>
      )}
    </section>
  );
}

export function SnapshotTiles({
  onRefreshSession,
}: {
  readonly onRefreshSession?: () => Promise<void>;
}): ReactElement {
  const [state, setState] = useState<SnapshotTilesState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    void (async () => {
      try {
        const snapshot = await fetchMarketSnapshot();
        if (!cancelled) {
          setState({ kind: "ready", snapshot });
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
            "Cannot load the validated market snapshot.",
          ),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [onRefreshSession, reloadToken]);

  return (
    <SnapshotTilesPanel
      state={state}
      onRetry={() => setReloadToken((token) => token + 1)}
    />
  );
}
