import type { ReactElement } from "react";

export function ChartLoadingPanel({
  symbol,
  timeframe = "1h",
  rangePreset = "1M",
}: {
  readonly symbol: string;
  readonly timeframe?: string;
  readonly rangePreset?: string;
}): ReactElement {
  return (
    <div
      className="charts-panel charts-state-panel"
      data-testid="chart-workspace-loading"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="charts-state-head">
        <span className="spinner" aria-hidden="true" />
        <div>
          <h2>Loading Vela chart workspace…</h2>
          <p className="muted">
            Loading validated Coinbase bars for {symbol} ({timeframe} timeframe ·{" "}
            {rangePreset} range).
          </p>
        </div>
      </div>
      <div className="charts-state-skeleton" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
      </div>
      <p className="charts-dependency small muted">
        Dependencies: Chartheart API · Coinbase market data bridge · lazy Vela
        chart bundle.
      </p>
    </div>
  );
}

export function ChartErrorPanel({
  symbol,
  message,
  dependency,
  onRetry,
  retrying = false,
}: {
  readonly symbol: string;
  readonly message: string;
  readonly dependency: string;
  readonly onRetry?: () => void;
  readonly retrying?: boolean;
}): ReactElement {
  return (
    <div
      className="charts-panel charts-state-panel"
      data-testid="chart-workspace-error"
      role="alert"
    >
      <div className="charts-state-head">
        <div>
          <span className="eyebrow">Chart unavailable</span>
          <h2>Coinbase chart history could not be loaded</h2>
          <p className="alert alert-error">{message}</p>
          <p className="charts-dependency small">
            Missing dependency: {dependency}
          </p>
          <p className="small muted">
            No fallback or fabricated candles are shown. Check the provider
            connection or retry after the Coinbase market data bridge recovers.
          </p>
        </div>
      </div>
      {onRetry === undefined ? null : (
        <div className="market-actions">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={onRetry}
            disabled={retrying}
            data-testid="chart-retry"
          >
            {retrying ? "Retrying chart…" : `Retry ${symbol} chart`}
          </button>
        </div>
      )}
    </div>
  );
}

export function ChartEmptyPanel({
  symbol,
  timeframe = "1h",
  title,
  message,
  dependency,
}: {
  readonly symbol: string;
  readonly timeframe?: string;
  readonly title: string;
  readonly message: string;
  readonly dependency: string;
}): ReactElement {
  return (
    <div
      className="charts-panel charts-state-panel"
      data-testid="chart-workspace-empty"
      role="status"
    >
      <div className="charts-state-head">
        <div>
          <span className="eyebrow">No chart data</span>
          <h2>{title}</h2>
          <p>{message}</p>
          <p className="charts-dependency small">
            Missing dependency: {dependency}
          </p>
        </div>
      </div>
      <p className="small muted">
        Chartheart does not render placeholder candles or demo data in
        production paths.
      </p>
      <p className="small muted">
        Requested symbol: <span className="mono">{symbol}</span> · timeframe{" "}
        {timeframe} · venue Coinbase.
      </p>
    </div>
  );
}
