import type { ReactElement } from "react";
import {
  MAX_BACKTEST_CHART_TRADES,
  buildBacktestChartMarkers,
} from "./chart-backtest-markers";
import type { BacktestResult } from "../quant/quant-types";

export interface ChartBacktestBarProps {
  readonly result: BacktestResult;
  readonly onClear: () => void;
}

export function ChartBacktestBar({
  result,
  onClear,
}: ChartBacktestBarProps): ReactElement {
  const document = buildBacktestChartMarkers(result);
  const capped = result.trades.length > MAX_BACKTEST_CHART_TRADES;
  return (
    <section
      className="charts-annotations charts-backtest-markers"
      data-testid="chart-server-backtest-markers"
      aria-label="Server backtest trade markers"
      data-result-id={result.backtestId}
      data-symbol={result.symbol}
      data-timeframe={result.timeframe}
      data-range-preset={result.rangePreset}
      data-marker-count={String(document.markers.length)}
      data-trade-count={String(document.shownTrades)}
      data-total-trades={String(document.totalTrades)}
      data-engine-version={result.engine.version}
    >
      <div className="charts-annotations-head">
        <div className="charts-annotations-title">
          <span className="badge charts-backtest-badge" data-testid="chart-backtest-authoritative-badge">
            Server backtest trades · authoritative
          </span>
          <span className="small muted" data-testid="chart-backtest-not-preview">
            PineTS {result.engine.version} · isolated sandbox · not Pine preview
          </span>
          <span className="small muted" data-testid="chart-backtest-marker-count">
            {document.shownTrades} of {document.totalTrades} trade
            {document.totalTrades === 1 ? "" : "s"} marked ({document.markers.length} marker
            {document.markers.length === 1 ? "" : "s"}) · {result.symbol} {result.timeframe}{" "}
            {result.rangePreset}
            {document.truncated || capped ? " · chart marker cap applied" : ""}
          </span>
        </div>
        <div className="charts-annotations-actions">
          <button
            type="button"
            className="btn btn-sm"
            data-testid="chart-backtest-clear-markers"
            onClick={onClear}
          >
            Clear server markers
          </button>
        </div>
      </div>
      {document.trades.length === 0 ? (
        <p className="charts-annotations-empty small muted" role="status">
          The authoritative backtest produced no closed trades on this snapshot.
        </p>
      ) : (
        <ul
          className="charts-annotations-list"
          data-testid="chart-backtest-trade-list"
          aria-label="Server backtest trade markers"
        >
          {document.trades.map(({ trade, entryMarker, exitMarker }) => (
            <li
              key={trade.id}
              className="charts-annotation-row"
              data-testid="chart-backtest-trade"
              data-trade-id={trade.id}
              data-trade-side={trade.side}
              data-entry-timestamp={String(trade.entryTimestampMs)}
              data-exit-timestamp={String(trade.exitTimestampMs)}
              data-entry-price={trade.entryPrice}
              data-exit-price={trade.exitPrice}
              data-pnl={trade.pnl}
              data-entry-marker={entryMarker.type}
              data-exit-marker={exitMarker.type}
              data-marker-color={entryMarker.color}
            >
              <div className="charts-annotation-main">
                <span className="charts-annotation-kind">
                  {trade.side === "long" ? "Long" : "Short"}
                </span>
                <span className="charts-annotation-label" data-testid="chart-backtest-trade-label">
                  Entry {trade.entryPrice} → exit {trade.exitPrice}
                </span>
                <span className="charts-annotation-prices mono">
                  P&L {trade.pnl}
                </span>
                <span className="charts-annotation-source small muted">
                  Server backtest · PineTS {result.engine.version}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
