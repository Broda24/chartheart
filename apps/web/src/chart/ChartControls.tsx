import {
  useEffect,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import type {
  ChartHistoryResponse,
  ChartHistoryTimeframe,
  ChartRangePreset,
  ChartSymbol,
  ChartSymbolSource,
} from "@chartheart/shared";
import { catalogInstrumentFor } from "@chartheart/shared/catalog";
import { ApiError } from "../api";
import {
  CHART_HISTORY_TIMEFRAMES,
  CHART_RANGE_PRESETS,
  isChartHistoryTimeframe,
  isChartRangePreset,
  searchChartSymbols,
} from "./chart-api";

const COINBASE_TIMEFRAME_LABELS: Readonly<Record<ChartHistoryTimeframe, string>> = {
  "5m": "5m · Coinbase",
  "15m": "15m · Coinbase",
  "1h": "1h · Coinbase",
  "2h": "2h · aggregated from 1h",
  "4h": "4h · aggregated from 1h",
  "6h": "6h · Coinbase",
  "12h": "12h · aggregated from 1h",
  "1d": "1d · Coinbase",
};

const ALPACA_TIMEFRAME_LABELS: Readonly<Record<ChartHistoryTimeframe, string>> = {
  "5m": "5m · Alpaca",
  "15m": "15m · Alpaca",
  "1h": "1h · Alpaca",
  "2h": "2h · not supported by Alpaca",
  "4h": "4h · not supported by Alpaca",
  "6h": "6h · not supported by Alpaca",
  "12h": "12h · not supported by Alpaca",
  "1d": "1d · Alpaca",
};

const ALPACA_TIMEFRAMES: ReadonlySet<ChartHistoryTimeframe> = new Set([
  "5m",
  "15m",
  "1h",
  "1d",
]);

const RANGE_LABELS: Readonly<Record<ChartRangePreset, string>> = {
  "1D": "1D",
  "1W": "1W",
  "1M": "1M",
  "3M": "3M",
};

function sourceForControls(
  symbol: string,
  snapshot: ChartHistoryResponse | null,
): ChartSymbolSource {
  if (snapshot !== null) {
    return snapshot.source === "alpaca" ? "alpaca" : "coinbase";
  }
  return catalogInstrumentFor(symbol.toUpperCase())?.source === "alpaca"
    ? "alpaca"
    : "coinbase";
}

function assetClassLabel(assetClass: ChartSymbol["assetClass"]): string {
  switch (assetClass) {
    case "crypto":
      return "Crypto";
    case "us_etf":
      return "US ETF";
    case "us_equity":
      return "US equity";
  }
}

export interface ChartControlsProps {
  readonly symbol: string;
  readonly timeframe: ChartHistoryTimeframe;
  readonly rangePreset: ChartRangePreset;
  readonly snapshot?: ChartHistoryResponse | null;
  readonly disabled?: boolean;
  readonly idPrefix?: string;
  readonly testIdPrefix?: string;
  readonly compact?: boolean;
  readonly onSelectSymbol: (symbol: string) => void;
  readonly onSelectTimeframe: (timeframe: ChartHistoryTimeframe) => void;
  readonly onSelectRange: (rangePreset: ChartRangePreset) => void;
}

export function ChartControls({
  symbol,
  timeframe,
  rangePreset,
  snapshot = null,
  disabled = false,
  idPrefix = "chart",
  testIdPrefix = "chart",
  compact = false,
  onSelectSymbol,
  onSelectTimeframe,
  onSelectRange,
}: ChartControlsProps): ReactElement {
  const testId = (suffix: string): string =>
    testIdPrefix === "chart" ? `chart-${suffix}` : `${testIdPrefix}-${suffix}`;
  const symbolSearchId = `${idPrefix}-symbol-search`;
  const symbolResultsId = `${idPrefix}-symbol-results`;
  const symbolOptionId = (index: number): string =>
    `${idPrefix}-symbol-option-${String(index)}`;
  const timeframeSelectId = `${idPrefix}-timeframe-select`;
  const rangeLabelId = `${idPrefix}-range-label`;
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<readonly ChartSymbol[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [providerGaps, setProviderGaps] = useState<readonly string[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const source = sourceForControls(symbol, snapshot);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      setResults([]);
      setSearchError(null);
      setProviderGaps([]);
      setTruncated(false);
      setSearching(false);
      setActiveIndex(-1);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(() => {
      void searchChartSymbols(trimmed, { limit: 12, signal: controller.signal })
        .then((response) => {
          if (controller.signal.aborted) {
            return;
          }
          setResults(response.symbols);
          setTruncated(response.truncated);
          setActiveIndex(response.symbols.length > 0 ? 0 : -1);
          setProviderGaps(
            response.providers
              .filter((provider) => provider.state === "gap")
              .map(
                (provider) =>
                  `${provider.venue} unavailable: ${provider.error?.message ?? "provider gap"}`,
              ),
          );
          setSearchError(
            response.error === null
              ? null
              : `Symbol search warning: ${response.error.message}`,
          );
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) {
            return;
          }
          setResults([]);
          setProviderGaps([]);
          setTruncated(false);
          setActiveIndex(-1);
          setSearchError(
            error instanceof ApiError
              ? error.message
              : "Market symbol search failed.",
          );
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setSearching(false);
          }
        });
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const clearSearch = (): void => {
    setQuery("");
    setResults([]);
    setSearchError(null);
    setProviderGaps([]);
    setTruncated(false);
    setActiveIndex(-1);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const selected =
      results[activeIndex] ?? results[0];
    if (selected !== undefined) {
      onSelectSymbol(selected.symbol);
      clearSearch();
    }
  };

  const selectSymbol = (nextSymbol: string): void => {
    onSelectSymbol(nextSymbol);
    clearSearch();
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown" && results.length > 0) {
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % results.length);
    } else if (event.key === "ArrowUp" && results.length > 0) {
      event.preventDefault();
      setActiveIndex((current) =>
        current <= 0 ? results.length - 1 : current - 1,
      );
    } else if (event.key === "Escape") {
      clearSearch();
    }
  };

  const rangeCoverage =
    snapshot === null
      ? null
      : snapshot.coverage.truncated
        ? `${snapshot.coverage.rangePreset ?? "custom"} · ${snapshot.coverage.returnedBars} of ${snapshot.coverage.requestedBars} bars (bounded)`
        : `${snapshot.coverage.rangePreset ?? "custom"} · ${snapshot.coverage.returnedBars} bars`;

  return (
    <div
      className={compact ? "charts-controls charts-controls-compact" : "charts-controls"}
      data-testid={testIdPrefix === "chart" ? "chart-controls" : `${testIdPrefix}-controls`}
      role="group"
      aria-label="Chart symbol, timeframe and range controls"
    >
      <form
        className="charts-symbol-search"
        role="search"
        onSubmit={handleSubmit}
      >
        <label htmlFor={symbolSearchId} className="charts-control-label">
          Search markets and symbols
        </label>
        <div className="charts-symbol-search-row">
          <input
            id={symbolSearchId}
            name="symbol-search"
            type="search"
            className="charts-input"
            placeholder="BTC, AAPL, SPY…"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            role="combobox"
            aria-autocomplete="list"
            aria-controls={symbolResultsId}
            aria-expanded={results.length > 0}
            aria-activedescendant={
              activeIndex >= 0 ? symbolOptionId(activeIndex) : undefined
            }
            aria-busy={searching}
            data-testid={testId("symbol-search-input")}
            disabled={disabled}
          />
          <button
            type="submit"
            className="btn btn-sm"
            data-testid={testId("symbol-search-submit")}
            disabled={disabled || results.length === 0}
          >
            Open
          </button>
        </div>
        {searching ? (
          <p className="charts-search-status small muted" role="status">
            Searching markets…
          </p>
        ) : null}
        {providerGaps.map((gap) => (
          <p
            key={gap}
            className="charts-search-status small"
            role="status"
            data-testid={testId("symbol-search-gap")}
          >
            {gap}
          </p>
        ))}
        {searchError === null ? null : (
          <p
            className="charts-search-error small"
            role="alert"
            data-testid={testId("symbol-search-error")}
          >
            {searchError}
          </p>
        )}
        {results.length > 0 ? (
          <ul
            id={symbolResultsId}
            className="charts-symbol-results"
            role="listbox"
            aria-label="Market symbol results"
          >
            {results.map((result, index) => (
              <li key={result.symbol} role="presentation">
                <button
                  id={symbolOptionId(index)}
                  type="button"
                  role="option"
                  aria-selected={result.symbol === symbol}
                  className={
                    index === activeIndex
                      ? "charts-symbol-option active"
                      : "charts-symbol-option"
                  }
                  data-testid={testId("symbol-result")}
                  data-symbol={result.symbol}
                  data-venue={result.venue}
                  data-source={result.source}
                  data-asset-class={result.assetClass}
                  data-delay-tier={result.delayTier}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => selectSymbol(result.symbol)}
                >
                  <span className="mono">{result.symbol}</span>
                  <span className="charts-symbol-option-name">
                    {result.name}
                  </span>
                  <span className="badge">{result.venue}</span>
                  <span className="charts-symbol-option-kind small muted">
                    {assetClassLabel(result.assetClass)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {!searching &&
        query.trim().length > 0 &&
        results.length === 0 &&
        searchError === null ? (
          <p
            className="charts-search-status small muted"
            role="status"
            data-testid={testId("symbol-search-empty")}
          >
            No validated market symbols match “{query.trim()}”.
          </p>
        ) : null}
        {truncated ? (
          <p className="charts-search-status small muted" role="status">
            Showing the first matching market symbols.
          </p>
        ) : null}
      </form>

      <div className="charts-control-field">
        <label htmlFor={timeframeSelectId} className="charts-control-label">
          Timeframe
        </label>
        <select
          id={timeframeSelectId}
          className="charts-select"
          data-testid={testId("timeframe-select")}
          data-provider={source}
          value={timeframe}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            if (isChartHistoryTimeframe(next)) {
              onSelectTimeframe(next);
            }
          }}
        >
          {CHART_HISTORY_TIMEFRAMES.map((entry) => {
            const unsupported =
              source === "alpaca" && !ALPACA_TIMEFRAMES.has(entry);
            const labels =
              source === "alpaca"
                ? ALPACA_TIMEFRAME_LABELS
                : COINBASE_TIMEFRAME_LABELS;
            return (
              <option key={entry} value={entry} disabled={unsupported}>
                {labels[entry]}
              </option>
            );
          })}
        </select>
      </div>

      <div className="charts-control-field">
        <span id={rangeLabelId} className="charts-control-label">
          Range
        </span>
        <div
          className="charts-range-group"
          role="group"
          aria-labelledby={rangeLabelId}
        >
          {CHART_RANGE_PRESETS.map((entry) => (
            <button
              key={entry}
              type="button"
              className={
                entry === rangePreset
                  ? "btn btn-sm btn-primary charts-range-button"
                  : "btn btn-sm charts-range-button"
              }
              aria-pressed={entry === rangePreset}
              data-testid={testId(`range-${entry}`)}
              disabled={disabled}
              onClick={() => {
                if (isChartRangePreset(entry)) {
                  onSelectRange(entry);
                }
              }}
            >
              {RANGE_LABELS[entry]}
            </button>
          ))}
        </div>
        {snapshot === null ? null : (
          <span
            className="charts-range-coverage small muted mono"
            data-testid={testId("range-coverage")}
          >
            {rangeCoverage}
          </span>
        )}
      </div>
    </div>
  );
}
