import {
  useEffect,
  useState,
  type FormEvent,
  type ReactElement,
} from "react";
import type {
  ChartHistoryResponse,
  ChartHistoryTimeframe,
  ChartRangePreset,
  ChartSymbol,
} from "@chartheart/shared";
import { ApiError } from "../api";
import {
  CHART_HISTORY_TIMEFRAMES,
  CHART_RANGE_PRESETS,
  isChartHistoryTimeframe,
  isChartRangePreset,
  searchChartSymbols,
} from "./chart-api";

const TIMEFRAME_LABELS: Readonly<Record<ChartHistoryTimeframe, string>> = {
  "5m": "5m · Coinbase",
  "15m": "15m · Coinbase",
  "1h": "1h · Coinbase",
  "2h": "2h · aggregated from 1h",
  "4h": "4h · aggregated from 1h",
  "6h": "6h · Coinbase",
  "12h": "12h · aggregated from 1h",
  "1d": "1d · Coinbase",
};

const RANGE_LABELS: Readonly<Record<ChartRangePreset, string>> = {
  "1D": "1D",
  "1W": "1W",
  "1M": "1M",
  "3M": "3M",
};

export interface ChartControlsProps {
  readonly symbol: string;
  readonly timeframe: ChartHistoryTimeframe;
  readonly rangePreset: ChartRangePreset;
  readonly snapshot?: ChartHistoryResponse | null;
  readonly disabled?: boolean;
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
  onSelectSymbol,
  onSelectTimeframe,
  onSelectRange,
}: ChartControlsProps): ReactElement {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<readonly ChartSymbol[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      setResults([]);
      setSearchError(null);
      setTruncated(false);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(() => {
      void searchChartSymbols(trimmed, { limit: 8, signal: controller.signal })
        .then((response) => {
          if (controller.signal.aborted) {
            return;
          }
          setResults(response.symbols);
          setTruncated(response.truncated);
          setSearchError(
            response.error === null
              ? null
              : `Using cached Coinbase products (${response.error.message}).`,
          );
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) {
            return;
          }
          setResults([]);
          setTruncated(false);
          setSearchError(
            error instanceof ApiError
              ? error.message
              : "Coinbase symbol search failed.",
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

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const first = results[0];
    if (first !== undefined) {
      onSelectSymbol(first.symbol);
      setQuery("");
      setResults([]);
      setSearchError(null);
    }
  };

  const selectSymbol = (nextSymbol: string): void => {
    onSelectSymbol(nextSymbol);
    setQuery("");
    setResults([]);
    setSearchError(null);
  };

  const rangeCoverage =
    snapshot === null
      ? null
      : snapshot.coverage.truncated
        ? `${snapshot.coverage.rangePreset ?? "custom"} · ${snapshot.coverage.returnedBars} of ${snapshot.coverage.requestedBars} bars (bounded)`
        : `${snapshot.coverage.rangePreset ?? "custom"} · ${snapshot.coverage.returnedBars} bars`;

  return (
    <div
      className="charts-controls"
      data-testid="chart-controls"
      role="group"
      aria-label="Chart symbol, timeframe and range controls"
    >
      <form
        className="charts-symbol-search"
        role="search"
        onSubmit={handleSubmit}
      >
        <label htmlFor="chart-symbol-search" className="charts-control-label">
          Search Coinbase symbols
        </label>
        <div className="charts-symbol-search-row">
          <input
            id="chart-symbol-search"
            name="symbol-search"
            type="search"
            className="charts-input"
            placeholder="BTC, LTC, Link…"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-controls="chart-symbol-results"
            aria-expanded={results.length > 0}
            aria-busy={searching}
            data-testid="chart-symbol-search-input"
            disabled={disabled}
          />
          <button
            type="submit"
            className="btn btn-sm"
            data-testid="chart-symbol-search-submit"
            disabled={disabled || results.length === 0}
          >
            Open
          </button>
        </div>
        {searching ? (
          <p className="charts-search-status small muted" role="status">
            Searching Coinbase products…
          </p>
        ) : null}
        {searchError === null ? null : (
          <p
            className="charts-search-error small"
            role="alert"
            data-testid="chart-symbol-search-error"
          >
            {searchError}
          </p>
        )}
        {results.length > 0 ? (
          <ul
            id="chart-symbol-results"
            className="charts-symbol-results"
            role="listbox"
            aria-label="Coinbase symbol results"
          >
            {results.map((result) => (
                <li key={result.symbol} role="presentation">
                  <button
                    type="button"
                    role="option"
                    aria-selected={result.symbol === symbol}
                    className={
                      result.symbol === symbol
                        ? "charts-symbol-option active"
                        : "charts-symbol-option"
                    }
                    data-testid="chart-symbol-result"
                    data-symbol={result.symbol}
                    onClick={() => selectSymbol(result.symbol)}
                  >
                    <span className="mono">{result.symbol}</span>
                    <span className="charts-symbol-option-name">
                      {result.name}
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
            data-testid="chart-symbol-search-empty"
          >
            No validated Coinbase USD products match “{query.trim()}”.
          </p>
        ) : null}
        {truncated ? (
          <p className="charts-search-status small muted" role="status">
            Showing the first matching Coinbase products.
          </p>
        ) : null}
      </form>

      <div className="charts-control-field">
        <label htmlFor="chart-timeframe-select" className="charts-control-label">
          Timeframe
        </label>
        <select
          id="chart-timeframe-select"
          className="charts-select"
          data-testid="chart-timeframe-select"
          value={timeframe}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            if (isChartHistoryTimeframe(next)) {
              onSelectTimeframe(next);
            }
          }}
        >
          {CHART_HISTORY_TIMEFRAMES.map((entry) => (
            <option key={entry} value={entry}>
              {TIMEFRAME_LABELS[entry]}
            </option>
          ))}
        </select>
      </div>

      <div className="charts-control-field">
        <span id="chart-range-label" className="charts-control-label">
          Range
        </span>
        <div
          className="charts-range-group"
          role="group"
          aria-labelledby="chart-range-label"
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
              data-testid={`chart-range-${entry}`}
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
            data-testid="chart-range-coverage"
          >
            {rangeCoverage}
          </span>
        )}
      </div>
    </div>
  );
}
