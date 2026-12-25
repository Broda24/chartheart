import type { ReactElement } from "react";
import { catalogInstrumentFor } from "@chartheart/shared/catalog";

function resolveProviderLabel(symbol: string, provider?: string): string {
  if (provider !== undefined && provider.length > 0) {
    return provider;
  }
  const instrument = catalogInstrumentFor(symbol.toUpperCase());
  return instrument?.source === "alpaca" ? "Alpaca" : "Coinbase";
}

export function ChartLoadingPanel({
  symbol,
  timeframe = "1h",
  rangePreset = "1M",
  provider,
}: {
  readonly symbol: string;
  readonly timeframe?: string;
  readonly rangePreset?: string;
  readonly provider?: string;
}): ReactElement {
  const providerLabel = resolveProviderLabel(symbol, provider);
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
            Loading validated {providerLabel} bars for {symbol} ({timeframe}{" "}
            timeframe · {rangePreset} range).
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
        Dependencies: Chartheart API · {providerLabel} market data bridge ·
        lazy Vela chart bundle.
      </p>
    </div>
  );
}

export function ChartErrorPanel({
  symbol,
  message,
  dependency,
  provider,
  settingsLink = false,
  onOpenSettings,
  onRetry,
  retrying = false,
}: {
  readonly symbol: string;
  readonly message: string;
  readonly dependency: string;
  readonly provider?: string;
  readonly settingsLink?: boolean;
  readonly onOpenSettings?: () => void;
  readonly onRetry?: () => void;
  readonly retrying?: boolean;
}): ReactElement {
  const providerLabel = resolveProviderLabel(symbol, provider);
  return (
    <div
      className="charts-panel charts-state-panel"
      data-testid="chart-workspace-error"
      role="alert"
    >
      <div className="charts-state-head">
        <div>
          <span className="eyebrow">Chart unavailable</span>
          <h2>{providerLabel} chart history could not be loaded</h2>
          <p className="alert alert-error">{message}</p>
          <p className="charts-dependency small">
            Missing dependency: {dependency}
          </p>
          <p className="small muted">
            No fallback or fabricated candles are shown. Check the provider
            connection in Settings or retry after the {providerLabel} market
            data bridge recovers.
          </p>
        </div>
      </div>
      {onRetry === undefined && !settingsLink ? null : (
        <div className="market-actions">
          {settingsLink ? (
            <a
              className="btn btn-sm"
              href="/settings"
              data-testid="chart-settings-link"
              onClick={
                onOpenSettings === undefined
                  ? undefined
                  : (event) => {
                      event.preventDefault();
                      onOpenSettings();
                    }
              }
            >
              Open Settings
            </a>
          ) : null}
          {onRetry === undefined ? null : (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={onRetry}
              disabled={retrying}
              data-testid="chart-retry"
            >
              {retrying ? "Retrying chart…" : `Retry ${symbol} chart`}
            </button>
          )}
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
  provider,
  venue,
}: {
  readonly symbol: string;
  readonly timeframe?: string;
  readonly title: string;
  readonly message: string;
  readonly dependency: string;
  readonly provider?: string;
  readonly venue?: string;
}): ReactElement {
  const providerLabel = resolveProviderLabel(symbol, provider);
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
        {timeframe} · venue {venue ?? providerLabel}.
      </p>
    </div>
  );
}
