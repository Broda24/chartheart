import {
  lazy,
  Suspense,
  type MouseEvent,
  type ReactElement,
} from "react";
import {
  catalogInstrumentFor,
  normalizeCatalogSymbol,
} from "@chartheart/shared/catalog";
import type { ChartTheme } from "./chart/chart-theme";
import { ChartEmptyPanel, ChartLoadingPanel } from "./chart/ChartStatePanel";

const LazyChartsWorkspace = lazy(() => import("./chart/ChartsWorkspace"));

const DEFAULT_SYMBOL = "BTC-USD";

function LoadingShell({ symbol }: { readonly symbol: string }): ReactElement {
  return (
    <div
      className="charts-workspace-shell"
      data-testid="chart-workspace"
      data-chart-state="loading"
      data-symbol={symbol}
    >
      <ChartLoadingPanel symbol={symbol} />
    </div>
  );
}

export function ChartsPage({
  symbol,
  theme = "dark",
  onNavigate,
}: {
  readonly symbol: string | null;
  readonly theme?: ChartTheme;
  readonly onNavigate?: (to: string) => void;
}): ReactElement {
  const trimmed = symbol === null ? null : symbol.trim().toUpperCase() || null;
  const requested = trimmed ?? DEFAULT_SYMBOL;
  const normalized = normalizeCatalogSymbol(requested);
  const instrument =
    normalized === null ? null : catalogInstrumentFor(normalized);
  const displaySymbol = normalized ?? trimmed ?? DEFAULT_SYMBOL;

  const handleBack =
    (to: string) =>
    (event: MouseEvent<HTMLAnchorElement>): void => {
      if (onNavigate === undefined) {
        return;
      }
      event.preventDefault();
      onNavigate(to);
    };

  let body: ReactElement;
  if (normalized === null || instrument === null) {
    body = (
      <div
        className="charts-workspace-shell"
        data-testid="chart-workspace"
        data-chart-state="empty"
        data-symbol={displaySymbol}
      >
        <ChartEmptyPanel
          symbol={displaySymbol}
          title={`${displaySymbol} is not in the supported Coinbase chart catalog`}
          message="No chart was requested from a provider because this symbol is not part of the validated Chartheart market catalog."
          dependency="Coinbase chart catalog for a supported crypto symbol"
        />
      </div>
    );
  } else if (instrument.source !== "coinbase") {
    body = (
      <div
        className="charts-workspace-shell"
        data-testid="chart-workspace"
        data-chart-state="empty"
        data-symbol={displaySymbol}
      >
        <ChartEmptyPanel
          symbol={displaySymbol}
          title={`${displaySymbol} requires Alpaca market data`}
          message="US equity and ETF chart history through Alpaca BYOK is not connected to the Chartheart chart bridge in this release."
          dependency="Alpaca market data provider (BYOK) and US equity chart adapter"
        />
      </div>
    );
  } else {
    body = (
      <Suspense fallback={<LoadingShell symbol={normalized} />}>
        <LazyChartsWorkspace symbol={normalized} theme={theme} />
      </Suspense>
    );
  }

  return (
    <section
      className="charts-page"
      aria-labelledby="charts-title"
      data-testid="charts-page"
      data-symbol={displaySymbol}
      data-chart-theme={theme}
    >
      <header className="market-head charts-head">
        <div>
          <span className="eyebrow">
            Vela chart workspace · validated market data bridge
          </span>
          <h1 id="charts-title">Charts</h1>
          <p className="muted">
            {instrument === null
              ? "Symbol context from Market Pulse and the Watchlist opens here."
              : `${instrument.name} · ${instrument.assetClass === "crypto" ? "spot crypto" : "US markets"} · ${instrument.sourceLabel} ${instrument.delayTier} data · 1h chart.`}
          </p>
        </div>
        <div className="market-actions charts-head-actions">
          <a
            className="btn btn-sm"
            href="/"
            onClick={handleBack("/")}
            data-testid="charts-back-market-pulse"
          >
            Back to Market Pulse
          </a>
        </div>
      </header>
      {body}
    </section>
  );
}
