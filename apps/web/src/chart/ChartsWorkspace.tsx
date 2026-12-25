import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  VelaWorkspace,
} from "@luxalgo/vela/workspace";
import type {
  ChartHistoryResponse,
  ChartHistoryTimeframe,
  ChartRangePreset,
  ChartSymbolSource,
} from "@chartheart/shared";
import { catalogInstrumentFor } from "@chartheart/shared/catalog";
import {
  formatDelayTierLabel,
  formatFreshnessLabel,
  formatPrice,
  formatQuotePrice,
  formatUtcTimestamp,
} from "@chartheart/shared/display";
import { ApiError } from "../api";
import { ChartControls } from "./ChartControls";
import {
  CHART_HISTORY_TIMEFRAMES,
  DEFAULT_CHART_RANGE_PRESET,
  DEFAULT_CHART_TIMEFRAME,
  fetchChartHistory,
  isAlpacaChartTimeframe,
  toVelaTimeframe,
} from "./chart-api";
import type { ChartTheme } from "./chart-theme";
import {
  ChartEmptyPanel,
  ChartErrorPanel,
  ChartLoadingPanel,
} from "./ChartStatePanel";
import {
  INITIAL_CHART_STREAM_STATE,
  createChartHistoryProvider,
  type ChartStreamUiState,
} from "./vela-provider";
import { chartheartVelaTheme } from "./vela-theme";

type ChartState =
  | { readonly kind: "loading" }
  | {
      readonly kind: "ready";
      readonly snapshot: ChartHistoryResponse;
      readonly rangePreset: ChartRangePreset;
    }
  | { readonly kind: "empty"; readonly snapshot: ChartHistoryResponse }
  | {
      readonly kind: "error";
      readonly message: string;
      readonly dependency: string;
      readonly settingsGap: boolean;
    };

function sourceForSymbol(symbol: string): ChartSymbolSource {
  return catalogInstrumentFor(symbol.toUpperCase())?.source === "alpaca"
    ? "alpaca"
    : "coinbase";
}

function providerLabelForSymbol(symbol: string): string {
  return sourceForSymbol(symbol) === "alpaca" ? "Alpaca" : "Coinbase";
}

function velaTimeframesFor(source: ChartSymbolSource): string[] {
  return source === "alpaca"
    ? (["5m", "15m", "1h", "1d"] as const).map(toVelaTimeframe)
    : CHART_HISTORY_TIMEFRAMES.map(toVelaTimeframe);
}

function errorDependency(
  error: unknown,
  symbol: string,
): { message: string; dependency: string; settingsGap: boolean } {
  const source = sourceForSymbol(symbol);
  const provider = source === "alpaca" ? "Alpaca" : "Coinbase";
  if (error instanceof ApiError) {
    if (error.code === "unsupported_symbol") {
      return {
        message: error.message,
        dependency:
          source === "alpaca"
            ? "Alpaca US equities and ETFs catalog"
            : "Coinbase product catalog (symbol is not an available USD spot product)",
        settingsGap: false,
      };
    }
    if (error.code === "validation_error") {
      return {
        message: error.message,
        dependency: "Chartheart chart history contract validation",
        settingsGap: false,
      };
    }
    if (error.code === "unsupported_timeframe") {
      return {
        message: error.message,
        dependency:
          source === "alpaca"
            ? "Alpaca US equities/ETFs timeframe support (5m, 15m, 1h, 1d)"
            : "Coinbase chart timeframe support",
        settingsGap: false,
      };
    }
    if (error.code === "unsupported_range") {
      return {
        message: error.message,
        dependency: "Chartheart chart history contract validation",
        settingsGap: false,
      };
    }
    if (error.code === "network_error" || error.code === "invalid_response") {
      return {
        message: error.message,
        dependency: `Chartheart API and ${provider} market data bridge`,
        settingsGap: false,
      };
    }
    if (error.code === "unauthenticated") {
      return {
        message: error.message,
        dependency: "Chartheart Admin session (sign in again)",
        settingsGap: false,
      };
    }
    if (
      error.code === "missing_credentials" ||
      error.code === "vault_locked" ||
      error.code === "invalid_credentials"
    ) {
      return {
        message: error.message,
        dependency: `${provider} BYOK credentials in Settings`,
        settingsGap: true,
      };
    }
    if (error.code === "rate_limited") {
      const wait =
        error.retryAfterSeconds === undefined
          ? ""
          : ` Try again in ${String(error.retryAfterSeconds)} seconds.`;
      return {
        message: `${error.message}${wait}`,
        dependency: `${provider} provider rate limit via the Chartheart market data bridge`,
        settingsGap: false,
      };
    }
    return {
      message: error.message,
      dependency: `${provider} provider via the Chartheart market data bridge`,
      settingsGap: false,
    };
  }
  return {
    message: `${provider} chart history request failed.`,
    dependency: `${provider} provider via the Chartheart market data bridge`,
    settingsGap: false,
  };
}

type VelaState = "mounting" | "ready" | "error";

interface Selection {
  readonly symbol: string;
  readonly timeframe: ChartHistoryTimeframe;
  readonly rangePreset: ChartRangePreset;
}

function streamStatusLabel(state: ChartStreamUiState): string {
  switch (state.connection) {
    case "live":
      return "Stream live";
    case "connecting":
      return "Connecting stream…";
    case "reconnecting":
      return "Stream reconnecting…";
    case "stale":
      return "Stream stale";
    case "error":
      return "Stream error";
  }
}

function VelaWorkspaceSurface({
  initialSnapshot,
  snapshot,
  rangePreset,
  theme,
  streamState,
  controls,
  onSnapshot,
  onStreamState,
}: {
  readonly initialSnapshot: ChartHistoryResponse;
  readonly snapshot: ChartHistoryResponse;
  readonly rangePreset: ChartRangePreset;
  readonly theme: ChartTheme;
  readonly streamState: ChartStreamUiState;
  readonly controls: ReactNode;
  readonly onSnapshot: (next: ChartHistoryResponse) => void;
  readonly onStreamState: (state: ChartStreamUiState) => void;
}): ReactElement {
  const containerRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<VelaWorkspace | null>(null);
  const themeRef = useRef(theme);
  const onSnapshotRef = useRef(onSnapshot);
  const onStreamStateRef = useRef(onStreamState);
  onSnapshotRef.current = onSnapshot;
  onStreamStateRef.current = onStreamState;
  const [surfaceState, setSurfaceState] = useState<VelaState>("mounting");
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) {
      return;
    }
    let disposed = false;
    let workspace: VelaWorkspace | null = null;
    let offLoadEnd: (() => void) | null = null;
    try {
      const provider = createChartHistoryProvider({
        initialSnapshot,
        rangePreset,
        onSnapshot: (next) => onSnapshotRef.current(next),
        onStreamState: (next) => onStreamStateRef.current(next),
      });
      const source: ChartSymbolSource =
        initialSnapshot.source === "alpaca" ? "alpaca" : "coinbase";
      workspace = new VelaWorkspace(container, {
        layout: false,
        symbol: `${source}:${initialSnapshot.symbol}`,
        timeframe: toVelaTimeframe(initialSnapshot.timeframe),
        bars: Math.max(initialSnapshot.bars.length, 25),
        live: true,
        theme: chartheartVelaTheme(themeRef.current),
        providers: { [source]: () => provider },
        timeframes: velaTimeframesFor(source),
        persist: false,
        autofocus: false,
        layoutMode: "desktop",
        timezone: "Etc/UTC",
      });
      workspaceRef.current = workspace;
      const chart = workspace.chart;
      offLoadEnd = chart.on("load:end", (event) => {
        if (!disposed && event.bars > 0) {
          setSurfaceState("ready");
        }
      });
      void chart
        .ready()
        .then(() => {
          if (!disposed) {
            setSurfaceState("ready");
          }
        })
        .catch(() => {
          if (!disposed) {
            setSurfaceState("error");
            setFailure("The Vela chart workspace could not initialize.");
          }
        });
    } catch {
      setSurfaceState("error");
      setFailure("The Vela chart workspace could not initialize.");
    }
    return () => {
      disposed = true;
      offLoadEnd?.();
      workspaceRef.current = null;
      try {
        workspace?.destroy();
      } catch {
        // Vela cleanup is best-effort during route transitions.
      }
    };
  }, [initialSnapshot, rangePreset]);

  useEffect(() => {
    const workspace = workspaceRef.current;
    if (workspace === null) {
      return;
    }
    try {
      workspace.setTheme(chartheartVelaTheme(theme));
    } catch {
      setSurfaceState("error");
      setFailure("The Vela chart theme could not be applied.");
    }
  }, [theme]);

  const latest = snapshot.bars[snapshot.bars.length - 1];
  const streamProblem =
    streamState.connection === "reconnecting" ||
    streamState.connection === "stale" ||
    streamState.connection === "error";
  const effectiveFreshness = streamProblem ? "stale" : snapshot.freshness;
  const streamErrorMessage =
    streamState.protocolError ??
    streamState.error ??
    snapshot.error?.message ??
    (streamProblem ? "The live chart stream is unavailable." : null);
  const errorMessage =
    snapshot.error?.message ??
    (streamProblem ? streamErrorMessage : null);
  const rangeLabel = snapshot.coverage.rangePreset ?? rangePreset;
  const coverageLabel = snapshot.coverage.truncated
    ? `${snapshot.coverage.returnedBars} of ${snapshot.coverage.requestedBars} bars (bounded)`
    : `${snapshot.coverage.returnedBars} bars`;

  return (
    <div
      className="charts-workspace"
      data-testid="chart-workspace"
      data-chart-state="ready"
      data-chart-theme={theme}
      data-vela-state={surfaceState}
      data-symbol={snapshot.symbol}
      data-timeframe={snapshot.timeframe}
      data-range={rangeLabel}
      data-range-preset={snapshot.coverage.rangePreset ?? ""}
      data-requested-bars={String(snapshot.coverage.requestedBars)}
      data-returned-bars={String(snapshot.coverage.returnedBars)}
      data-truncated={String(snapshot.coverage.truncated)}
      data-aggregated={String(snapshot.aggregation.aggregated)}
      data-aggregation={snapshot.aggregation.label}
      data-source-timeframe={snapshot.aggregation.sourceTimeframe}
      data-provider-granularity-seconds={
        snapshot.aggregation.providerGranularitySeconds === null
          ? ""
          : String(snapshot.aggregation.providerGranularitySeconds)
      }
      data-venue={snapshot.venue}
      data-source={snapshot.source}
      data-source-label={snapshot.sourceLabel}
      data-freshness={effectiveFreshness}
      data-delay-tier={snapshot.delayTier}
      data-bar-count={String(snapshot.bars.length)}
      data-last-price={latest?.close ?? ""}
      data-last-timestamp={
        latest === undefined ? "" : String(latest.timestampMs)
      }
      data-snapshot-id={snapshot.snapshotId ?? ""}
      data-stream-state={streamState.connection}
      data-stream-update-id={streamState.updateSnapshotId ?? ""}
      data-stream-updated-at={streamState.updatedAt ?? ""}
    >
      {controls}
      {latest === undefined ? null : (
        <div
          className="charts-legend"
          data-testid="chart-legend"
          role="status"
          aria-live="polite"
          aria-label={`${snapshot.symbol} chart legend`}
        >
          <div className="charts-legend-main">
            <span
              className="charts-legend-symbol mono"
              data-testid="chart-legend-symbol"
            >
              {snapshot.symbol}
            </span>
            <span
              className="charts-legend-name"
              data-testid="chart-legend-name"
            >
              {snapshot.name}
            </span>
            <span className="badge" data-testid="chart-legend-timeframe">
              {snapshot.timeframe}
            </span>
            <span
              className="badge"
              data-testid="chart-legend-venue"
            >
              {snapshot.venue}
            </span>
            <span className="badge" data-testid="chart-legend-source">
              {snapshot.sourceLabel}
            </span>
            <span
              className="badge"
              data-testid="chart-legend-aggregation"
              data-aggregated={String(snapshot.aggregation.aggregated)}
            >
              {snapshot.aggregation.label}
            </span>
            <span
              className="badge"
              data-testid="chart-legend-range"
              data-range={rangeLabel}
              data-truncated={String(snapshot.coverage.truncated)}
            >
              {rangeLabel} · {coverageLabel}
            </span>
            <span
              className={
                effectiveFreshness === "live"
                  ? "badge badge-up"
                  : "badge badge-warn"
              }
              data-testid="chart-legend-freshness"
              data-freshness={effectiveFreshness}
            >
              <span className="dot" aria-hidden="true" />
              {formatFreshnessLabel(effectiveFreshness)}
            </span>
            <span
              className="badge"
              data-testid="chart-legend-delay"
              data-delay-tier={snapshot.delayTier}
            >
              {formatDelayTierLabel(snapshot.delayTier)}
            </span>
          </div>
          <div className="charts-legend-prices">
            <span
              className="charts-legend-price mono"
              data-testid="chart-legend-price"
              data-price={latest.close}
            >
              {formatQuotePrice(
                latest.close,
                snapshot.precision,
                snapshot.currency,
              )}
            </span>
            <span
              className="charts-legend-ohlc mono"
              data-testid="chart-legend-last-bar"
              data-open={latest.open}
              data-high={latest.high}
              data-low={latest.low}
              data-close={latest.close}
              data-volume={latest.volume}
              data-timestamp={String(latest.timestampMs)}
            >
              O {formatPrice(latest.open, snapshot.precision, snapshot.currency)} ·
              H {formatPrice(latest.high, snapshot.precision, snapshot.currency)} ·
              L {formatPrice(latest.low, snapshot.precision, snapshot.currency)} ·
              C {formatPrice(latest.close, snapshot.precision, snapshot.currency)}
            </span>
            <span
              className="charts-legend-bars mono"
              data-testid="chart-legend-bars"
            >
              {snapshot.bars.length} bars
            </span>
            <span
              className="charts-legend-asof mono"
              data-testid="chart-legend-as-of"
            >
              {formatUtcTimestamp(latest.timestampMs)}
            </span>
          </div>
        </div>
      )}
      <div className="charts-stream-row">
        <span
          className={
            streamProblem
              ? "badge badge-warn"
              : "badge badge-up"
          }
          data-testid="chart-stream-status"
          data-stream-state={streamState.connection}
          data-error={streamState.error ?? ""}
          role="status"
          aria-live="polite"
        >
          <span className="dot" aria-hidden="true" />
          {streamStatusLabel(streamState)}
        </span>
        {streamState.protocolError === null ? null : (
          <span
            className="charts-stream-protocol small"
            role="alert"
            data-testid="chart-stream-protocol-error"
          >
            {streamState.protocolError}
          </span>
        )}
        {streamState.error === null ? null : (
          <span className="charts-stream-detail small muted">
            {streamState.error}
          </span>
        )}
      </div>
      {errorMessage === null ? null : (
        <p
          className="alert alert-warn charts-stale-note"
          role="status"
          data-testid="chart-stale-note"
        >
          Showing the last validated bars labelled{" "}
          {formatFreshnessLabel(effectiveFreshness)} (not live): {errorMessage}
        </p>
      )}
      {failure === null ? null : (
        <p
          className="alert alert-error"
          role="alert"
          data-testid="chart-vela-error"
        >
          {failure}
        </p>
      )}
      <div
        ref={containerRef}
        className="charts-vela-host"
        data-testid="vela-workspace"
        data-vela-state={failure === null ? surfaceState : "error"}
        data-theme={theme}
        aria-label={`Vela chart workspace for ${snapshot.symbol} ${snapshot.timeframe}`}
      />
      <footer className="charts-footer" data-testid="chart-attribution">
        <span data-testid="chart-data-attribution">
          Data: {snapshot.sourceLabel} · {snapshot.venue} venue ·{" "}
          {snapshot.symbol} · {snapshot.timeframe} ·{" "}
          {snapshot.aggregation.label} · {rangeLabel} range ·{" "}
          {formatFreshnessLabel(effectiveFreshness)}
          {latest === undefined
            ? ""
            : ` · last bar ${formatUtcTimestamp(latest.timestampMs)}`}
        </span>
        <span>
          Charts by{" "}
          <a
            href="https://velacharts.dev"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="vela-attribution-link"
          >
            Vela™
          </a>{" "}
          · Apache-2.0 ·{" "}
          <a
            href="/third-party-notices.txt"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="chart-notices-link"
          >
            License &amp; notices
          </a>
        </span>
      </footer>
    </div>
  );
}

function buildChartsUrl(selection: Selection): string {
  const params = new URLSearchParams({
    symbol: selection.symbol,
    timeframe: selection.timeframe,
    range: selection.rangePreset,
  });
  return `/charts?${params.toString()}`;
}

export default function ChartsWorkspace({
  symbol,
  timeframe = DEFAULT_CHART_TIMEFRAME,
  rangePreset = DEFAULT_CHART_RANGE_PRESET,
  theme,
  onNavigate,
}: {
  readonly symbol: string;
  readonly timeframe?: ChartHistoryTimeframe;
  readonly rangePreset?: ChartRangePreset;
  readonly theme: ChartTheme;
  readonly onNavigate?: (to: string) => void;
}): ReactElement {
  const [selection, setSelection] = useState<Selection>({
    symbol,
    timeframe,
    rangePreset,
  });
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const [state, setState] = useState<ChartState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);
  const [displaySnapshot, setDisplaySnapshot] =
    useState<ChartHistoryResponse | null>(null);
  const [streamState, setStreamState] = useState<ChartStreamUiState>(
    INITIAL_CHART_STREAM_STATE,
  );

  useEffect(() => {
    setSelection((current) =>
      current.symbol === symbol &&
      current.timeframe === timeframe &&
      current.rangePreset === rangePreset
        ? current
        : { symbol, timeframe, rangePreset },
    );
  }, [symbol, timeframe, rangePreset]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setState({ kind: "loading" });
    setDisplaySnapshot(null);
    setStreamState(INITIAL_CHART_STREAM_STATE);
    void fetchChartHistory(
      selection.symbol,
      selection.timeframe,
      selection.rangePreset,
      { signal: controller.signal },
    )
      .then((snapshot) => {
        if (cancelled) {
          return;
        }
        setDisplaySnapshot(snapshot);
        if (snapshot.status === "empty" || snapshot.bars.length === 0) {
          setState({ kind: "empty", snapshot });
        } else {
          setState({
            kind: "ready",
            snapshot,
            rangePreset: selection.rangePreset,
          });
        }
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        const detail = errorDependency(error, selection.symbol);
        setState({
          kind: "error",
          message: detail.message,
          dependency: detail.dependency,
          settingsGap: detail.settingsGap,
        });
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [selection.symbol, selection.timeframe, selection.rangePreset, reloadToken]);

  const retry = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  const onSnapshot = useCallback((next: ChartHistoryResponse) => {
    setDisplaySnapshot(next);
  }, []);

  const onStreamState = useCallback((next: ChartStreamUiState) => {
    setStreamState(next);
  }, []);

  const active =
    displaySnapshot ??
    (state.kind === "ready" || state.kind === "empty" ? state.snapshot : null);

  const applySelection = useCallback(
    (next: Selection) => {
      selectionRef.current = next;
      setSelection(next);
      setState({ kind: "loading" });
      setDisplaySnapshot(null);
      setStreamState(INITIAL_CHART_STREAM_STATE);
      onNavigate?.(buildChartsUrl(next));
    },
    [onNavigate],
  );

  const controlsFor = (
    currentSnapshot: ChartHistoryResponse | null,
  ): ReactElement => {
    const displayed = currentSnapshot ?? active;
    const base =
      displayed === null
        ? selectionRef.current
        : {
            symbol: displayed.symbol,
            timeframe: displayed.timeframe,
            rangePreset:
              displayed.coverage.rangePreset ?? selectionRef.current.rangePreset,
          };
    return (
      <ChartControls
        symbol={displayed?.symbol ?? selection.symbol}
        timeframe={displayed?.timeframe ?? selection.timeframe}
        rangePreset={
          displayed?.coverage.rangePreset ?? selection.rangePreset
        }
        snapshot={displayed}
        onSelectSymbol={(nextSymbol) => {
          const normalized = nextSymbol.toUpperCase();
          const nextInstrument = catalogInstrumentFor(normalized);
          const nextTimeframe =
            nextInstrument?.source === "alpaca" &&
            !isAlpacaChartTimeframe(base.timeframe)
              ? DEFAULT_CHART_TIMEFRAME
              : base.timeframe;
          applySelection({
            ...base,
            symbol: normalized,
            timeframe: nextTimeframe,
          });
        }}
        onSelectTimeframe={(nextTimeframe) => {
          applySelection({ ...base, timeframe: nextTimeframe });
        }}
        onSelectRange={(nextRange) => {
          applySelection({ ...base, rangePreset: nextRange });
        }}
      />
    );
  };

  if (state.kind === "loading") {
    return (
      <div
        className="charts-workspace-shell"
        data-testid="chart-workspace"
        data-chart-state="loading"
        data-symbol={selection.symbol}
        data-timeframe={selection.timeframe}
        data-range={selection.rangePreset}
      >
        {controlsFor(null)}
        <ChartLoadingPanel
          symbol={selection.symbol}
          timeframe={selection.timeframe}
          rangePreset={selection.rangePreset}
          provider={providerLabelForSymbol(selection.symbol)}
        />
      </div>
    );
  }
  if (state.kind === "error") {
    const providerLabel = providerLabelForSymbol(selection.symbol);
    return (
      <div
        className="charts-workspace-shell"
        data-testid="chart-workspace"
        data-chart-state="error"
        data-symbol={selection.symbol}
        data-timeframe={selection.timeframe}
        data-range={selection.rangePreset}
        data-settings-gap={String(state.settingsGap)}
      >
        {controlsFor(null)}
        <ChartErrorPanel
          symbol={selection.symbol}
          message={state.message}
          dependency={state.dependency}
          provider={providerLabel}
          settingsLink={state.settingsGap}
          {...(onNavigate === undefined
            ? {}
            : { onOpenSettings: () => onNavigate("/settings") })}
          onRetry={retry}
        />
      </div>
    );
  }
  if (state.kind === "empty") {
    return (
      <div
        className="charts-workspace-shell"
        data-testid="chart-workspace"
        data-chart-state="empty"
        data-symbol={selection.symbol}
        data-timeframe={selection.timeframe}
        data-range={selection.rangePreset}
      >
        {controlsFor(state.snapshot)}
        <ChartEmptyPanel
          symbol={state.snapshot.symbol}
          timeframe={state.snapshot.timeframe}
          title={`No validated ${state.snapshot.sourceLabel} bars for ${state.snapshot.symbol}`}
          message={`${state.snapshot.sourceLabel} returned no validated ${state.snapshot.timeframe} bars for ${state.snapshot.symbol}. The chart stays empty instead of showing placeholder candles.`}
          dependency={`${state.snapshot.venue} market data provider (empty bar series)`}
          provider={state.snapshot.venue}
          venue={state.snapshot.venue}
        />
      </div>
    );
  }
  const display = displaySnapshot ?? state.snapshot;
  return (
    <div
      className="charts-workspace-shell"
      data-testid="chart-workspace-ready-shell"
    >
      <VelaWorkspaceSurface
        key={`${state.snapshot.symbol}:${state.snapshot.timeframe}:${state.rangePreset}:${String(reloadToken)}`}
        initialSnapshot={state.snapshot}
        snapshot={display}
        rangePreset={state.rangePreset}
        theme={theme}
        streamState={streamState}
        controls={controlsFor(display)}
        onSnapshot={onSnapshot}
        onStreamState={onStreamState}
      />
    </div>
  );
}
