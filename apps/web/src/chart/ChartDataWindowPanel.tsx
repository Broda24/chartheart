import type { ReactElement } from "react";
import type { DataWindowReadout } from "@luxalgo/vela";
import type { ChartBar, ChartHistoryResponse } from "@chartheart/shared";
import {
  formatDelayTierLabel,
  formatFreshnessLabel,
  formatPrice,
  formatUtcTimestamp,
  tabularNumberClassName,
} from "@chartheart/shared/display";
import { slugifyIdentifier } from "./drawing-utils";

export interface ChartDataWindowPanelProps {
  readonly snapshot: ChartHistoryResponse;
  readonly activeBar: ChartBar;
  readonly readout: DataWindowReadout | null;
  readonly crosshairTime: number | null;
}

export function ChartDataWindowPanel({
  snapshot,
  activeBar,
  readout,
  crosshairTime,
}: ChartDataWindowPanelProps): ReactElement {
  const selected =
    crosshairTime !== null && crosshairTime === activeBar.timestampMs;
  const groups = readout?.groups ?? [];
  return (
    <section
      className="charts-panel-card"
      data-testid="chart-data-window"
      data-symbol={snapshot.symbol}
      data-timeframe={snapshot.timeframe}
      data-source={snapshot.source}
      data-source-label={snapshot.sourceLabel}
      data-venue={snapshot.venue}
      data-precision={String(snapshot.precision)}
      data-currency={snapshot.currency}
      data-freshness={snapshot.freshness}
      data-delay-tier={snapshot.delayTier}
      data-bar-mode={selected ? "selected" : "latest"}
      aria-label="Data Window"
    >
      <div className="charts-side-panel-meta">
        <p className="small muted">
          Validated OHLCV from the active series and indicator values computed
          by Vela at the {selected ? "selected" : "latest"} bar.
        </p>
        <div className="charts-data-window-meta">
          <span className="badge" data-testid="data-window-source">
            {snapshot.sourceLabel} · {snapshot.venue}
          </span>
          <span className="badge" data-testid="data-window-precision">
            {snapshot.precision} decimals · {snapshot.currency}
          </span>
          <span
            className={
              snapshot.freshness === "live"
                ? "badge badge-up"
                : "badge badge-warn"
            }
            data-testid="data-window-freshness"
            data-freshness={snapshot.freshness}
          >
            {formatFreshnessLabel(snapshot.freshness)}
          </span>
          <span
            className="badge"
            data-testid="data-window-delay"
            data-delay-tier={snapshot.delayTier}
          >
            {formatDelayTierLabel(snapshot.delayTier)}
          </span>
        </div>
      </div>

      <div
        className="charts-data-window-bar"
        data-testid="data-window-bar"
        data-bar-mode={selected ? "selected" : "latest"}
        data-timestamp={String(activeBar.timestampMs)}
        data-open={activeBar.open}
        data-high={activeBar.high}
        data-low={activeBar.low}
        data-close={activeBar.close}
        data-volume={activeBar.volume}
      >
        <div className="charts-data-window-time">
          <span className="eyebrow">
            {selected ? "Selected bar" : "Latest bar"}
          </span>
          <time
            className="mono"
            dateTime={new Date(activeBar.timestampMs).toISOString()}
            data-testid="data-window-timestamp"
            data-timestamp={String(activeBar.timestampMs)}
          >
            {formatUtcTimestamp(new Date(activeBar.timestampMs).toISOString())}
          </time>
        </div>
        <dl className="charts-data-window-values">
          <div>
            <dt>Open</dt>
            <dd
              className={tabularNumberClassName("mono")}
              data-testid="data-window-open"
              data-value={activeBar.open}
            >
              {formatPrice(activeBar.open, snapshot.precision, snapshot.currency)}
            </dd>
          </div>
          <div>
            <dt>High</dt>
            <dd
              className={tabularNumberClassName("mono")}
              data-testid="data-window-high"
              data-value={activeBar.high}
            >
              {formatPrice(activeBar.high, snapshot.precision, snapshot.currency)}
            </dd>
          </div>
          <div>
            <dt>Low</dt>
            <dd
              className={tabularNumberClassName("mono")}
              data-testid="data-window-low"
              data-value={activeBar.low}
            >
              {formatPrice(activeBar.low, snapshot.precision, snapshot.currency)}
            </dd>
          </div>
          <div>
            <dt>Close</dt>
            <dd
              className={tabularNumberClassName("mono")}
              data-testid="data-window-close"
              data-value={activeBar.close}
            >
              {formatPrice(activeBar.close, snapshot.precision, snapshot.currency)}
            </dd>
          </div>
          <div>
            <dt>Volume</dt>
            <dd
              className={tabularNumberClassName("mono")}
              data-testid="data-window-volume"
              data-value={activeBar.volume}
            >
              {activeBar.volume}
            </dd>
          </div>
        </dl>
      </div>

      <div className="charts-data-window-indicators">
        {readout === null ? (
          <p
            className="charts-panel-empty small muted"
            role="status"
            data-testid="data-window-readout-unavailable"
          >
            This renderer provides no Data Window readout.
          </p>
        ) : groups.length === 0 ? (
          <p
            className="charts-panel-empty small muted"
            role="status"
            data-testid="data-window-no-indicators"
          >
            No active indicator values at this bar.
          </p>
        ) : (
          groups.map((group, groupIndex) => {
            const groupSlug = slugifyIdentifier(group.name);
            return (
              <section
                key={`${group.name}-${String(groupIndex)}`}
                className="charts-data-window-group"
                data-testid={`data-window-group-${groupSlug}`}
                data-group-name={group.name}
              >
                <h3 className="charts-data-window-group-title">{group.name}</h3>
                <dl className="charts-data-window-indicator-rows">
                  {group.rows.map((row, rowIndex) => (
                    <div
                      key={`${row.label}-${String(rowIndex)}`}
                      className="charts-data-window-indicator-row"
                      data-testid={`data-window-row-${groupSlug}-${String(rowIndex)}`}
                      data-label={row.label}
                      data-value={row.value}
                    >
                      <dt>
                        <span
                          className="charts-data-window-swatch"
                          aria-hidden="true"
                          style={{ backgroundColor: row.color }}
                        />
                        {row.label}
                      </dt>
                      <dd className={tabularNumberClassName("mono")}>
                        {row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            );
          })
        )}
      </div>
    </section>
  );
}
