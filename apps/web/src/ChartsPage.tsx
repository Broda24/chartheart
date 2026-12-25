import type { MouseEvent, ReactElement } from "react";
import { catalogInstrumentFor } from "@chartheart/shared/catalog";

export function ChartsPage({
  symbol,
  onNavigate,
}: {
  readonly symbol: string | null;
  readonly onNavigate?: (to: string) => void;
}): ReactElement {
  const normalized =
    symbol === null ? null : symbol.trim().toUpperCase() || null;
  const instrument =
    normalized === null ? null : catalogInstrumentFor(normalized);
  const displaySymbol = normalized;
  const handleBack =
    (to: string) =>
    (event: MouseEvent<HTMLAnchorElement>): void => {
      if (onNavigate === undefined) {
        return;
      }
      event.preventDefault();
      onNavigate(to);
    };

  return (
    <section
      className="charts-page"
      aria-labelledby="charts-title"
      data-testid="charts-page"
      data-symbol={displaySymbol ?? ""}
    >
      <div className="market-head">
        <span className="eyebrow">Chart workspace</span>
        <h1 id="charts-title">Charts</h1>
        <p className="muted">
          Symbol context from the Watchlist and Market Pulse opens here.
        </p>
      </div>
      <article
        className="card charts-placeholder"
        data-testid="chart-placeholder"
        data-symbol={displaySymbol ?? ""}
        data-chart-state="m2-placeholder"
        role="status"
      >
        <div className="card-head">
          <h2 className="card-title">
            {displaySymbol === null
              ? "No symbol selected"
              : `${displaySymbol} chart`}
          </h2>
          <span className="badge badge-warn">M2 · Chart core pending</span>
        </div>
        <div className="mp-tile-body">
          {displaySymbol === null ? (
            <p>
              No symbol was supplied. Select a symbol from the Watchlist on
              Market Pulse to open its chart route.
            </p>
          ) : (
            <>
              <p className="mp-chart-symbol mono" data-testid="chart-symbol">
                {displaySymbol}
              </p>
              <p>
                {instrument === null
                  ? `${displaySymbol} is not in the supported market catalog yet.`
                  : `${instrument.name} · ${instrument.assetClass.replace("_", " ")} · ${instrument.sourceLabel} ${instrument.delayTier} data.`}
              </p>
              <p className="muted">
                The interactive Vela chart workspace (candles, indicators,
                drawings and live tick panels) arrives in Milestone M2. This
                route preserves the selected symbol and shows no fabricated
                chart data.
              </p>
            </>
          )}
          <p className="small muted">
            Dependency: Vela chart core and market-data history adapter (M2).
          </p>
          <div className="market-actions">
            <a
              className="btn btn-sm"
              href="/"
              onClick={handleBack("/")}
              data-testid="charts-back-market-pulse"
            >
              Back to Market Pulse
            </a>
          </div>
        </div>
      </article>
    </section>
  );
}
