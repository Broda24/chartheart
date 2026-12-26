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

import {
  ChartEmptyPanel,
  ChartLoadingPanel,
} from "./chart/ChartStatePanel";

const LazyChartsWorkspace = lazy(() => import("./chart/ChartsWorkspace"));

const DEFAULT_SYMBOL = "BTC-USD";
const DEFAULT_TIMEFRAME = "1h";
const DEFAULT_RANGE = "1M";
const SUPPORTED_TIMEFRAMES = new Set([
  "5m",
  "15m",
  "1h",
  "2h",
  "4h",
  "6h",
  "12h",
  "1d",
]);
const SUPPORTED_RANGES = new Set(["1D", "1W", "1M", "3M"]);
const COINBASE_PRODUCT_PATTERN = /^[A-Z0-9]{2,16}-[A-Z0-9]{2,16}$/;

type ChartHistoryTimeframe =
  | "5m"
  | "15m"
  | "1h"
  | "2h"
  | "4h"
  | "6h"
  | "12h"
  | "1d";
type ChartRangePreset = "1D" | "1W" | "1M" | "3M";

function resolveTimeframe(raw: string | null | undefined): ChartHistoryTimeframe {
  const trimmed = raw?.trim() ?? "";
  return SUPPORTED_TIMEFRAMES.has(trimmed)
    ? (trimmed as ChartHistoryTimeframe)
    : DEFAULT_TIMEFRAME;
}

function resolveRange(raw: string | null | undefined): ChartRangePreset {
  const trimmed = raw?.trim().toUpperCase() ?? "";
  return SUPPORTED_RANGES.has(trimmed)
    ? (trimmed as ChartRangePreset)
    : DEFAULT_RANGE;
}

function LoadingShell({
  symbol,
  timeframe,
  rangePreset,
  provider,
}: {
  readonly symbol: string;
  readonly timeframe: ChartHistoryTimeframe;
  readonly rangePreset: ChartRangePreset;
  readonly provider: string;
}): ReactElement {
  return (
    <div
      className="charts-workspace-shell"
      data-testid="chart-workspace"
      data-chart-state="loading"
      data-symbol={symbol}
      data-timeframe={timeframe}
      data-range={rangePreset}
    >
      <ChartLoadingPanel
        symbol={symbol}
        timeframe={timeframe}
        rangePreset={rangePreset}
        provider={provider}
      />
    </div>
  );
}

export function ChartsPage({
  symbol,
  timeframe: rawTimeframe = null,
  range: rawRange = null,
  layout: rawLayout = null,
  theme = "dark",
  onNavigate,
  csrfToken,
  onRefreshSession,
  killSwitchPaused = false,
}: {
  readonly symbol: string | null;
  readonly timeframe?: string | null;
  readonly range?: string | null;
  readonly layout?: string | null;
  readonly theme?: ChartTheme;
  readonly onNavigate?: (to: string) => void;
  readonly csrfToken?: string;
  readonly onRefreshSession?: () => Promise<void>;
  readonly killSwitchPaused?: boolean;
}): ReactElement {
  const trimmed = symbol === null ? null : symbol.trim().toUpperCase() || null;
  const requested = trimmed ?? DEFAULT_SYMBOL;
  const normalized = normalizeCatalogSymbol(requested);
  const instrument =
    normalized === null ? null : catalogInstrumentFor(normalized);
  const displaySymbol = normalized ?? trimmed ?? DEFAULT_SYMBOL;
  const timeframe = resolveTimeframe(rawTimeframe);
  const rangePreset = resolveRange(rawRange);
  const initialLayout: "single" | "grid" =
    rawLayout?.trim().toLowerCase() === "grid" ? "grid" : "single";

  const handleBack =
    (to: string) =>
    (event: MouseEvent<HTMLAnchorElement>): void => {
      if (onNavigate === undefined) {
        return;
      }
      event.preventDefault();
      onNavigate(to);
    };

  const providerLabel =
    instrument?.source === "alpaca" ? "Alpaca" : "Coinbase";
  let body: ReactElement;
  if (
    normalized === null ||
    (instrument === null && !COINBASE_PRODUCT_PATTERN.test(normalized))
  ) {
    body = (
      <div
        className="charts-workspace-shell"
        data-testid="chart-workspace"
        data-chart-state="empty"
        data-symbol={displaySymbol}
      >
        <ChartEmptyPanel
          symbol={displaySymbol}
          timeframe={timeframe}
          title={`${displaySymbol} is not in the supported market catalog`}
          message="No chart was requested from a provider because this symbol is not part of the validated Chartheart market catalog."
          dependency="Chartheart market symbol catalog (US equities/ETFs and Coinbase products)"
        />
      </div>
    );
  } else {
    body = (
      <Suspense
        fallback={
          <LoadingShell
            symbol={normalized ?? displaySymbol}
            timeframe={timeframe}
            rangePreset={rangePreset}
            provider={providerLabel}
          />
        }
      >
        <LazyChartsWorkspace
          symbol={normalized ?? displaySymbol}
          timeframe={timeframe}
          rangePreset={rangePreset}
          theme={theme}
          initialLayout={initialLayout}
          preferSavedSelection={
            initialLayout === "grid" ||
            (symbol === null && rawTimeframe === null && rawRange === null)
          }
          {...(onNavigate === undefined ? {} : { onNavigate })}
          {...(csrfToken === undefined ? {} : { csrfToken })}
          {...(onRefreshSession === undefined ? {} : { onRefreshSession })}
          killSwitchPaused={killSwitchPaused}
        />
      </Suspense>
    );
  }

  const description =
    instrument === null
      ? "Coinbase spot product from the validated Chartheart chart catalog."
      : `${instrument.name} · ${instrument.assetClass === "crypto" ? "spot crypto" : "US markets"} · ${instrument.sourceLabel} ${instrument.delayTier} data · ${timeframe} chart · ${rangePreset} range.`;

  return (
    <section
      className="charts-page"
      aria-labelledby="charts-title"
      data-testid="charts-page"
      data-symbol={displaySymbol}
      data-timeframe={timeframe}
      data-range={rangePreset}
      data-layout={initialLayout}
      data-chart-theme={theme}
    >
      <header className="market-head charts-head">
        <div>
          <span className="eyebrow">
            Vela chart workspace · validated market data bridge
          </span>
          <h1 id="charts-title">Charts</h1>
          <p className="muted">{description}</p>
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
