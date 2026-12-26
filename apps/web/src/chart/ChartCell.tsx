import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import type {
  ChartHistoryResponse,
  ChartRangePreset,
  ChartSymbolSource,
  ChartWorkspaceCell,
  ChartWorkspaceCellId,
  ChartWorkspaceSelection,
  ChartWorkspaceState,
} from "@chartheart/shared";
import { catalogInstrumentFor } from "@chartheart/shared/catalog";
import { ApiError } from "../api";
import { ChartControls } from "./ChartControls";
import {
  DEFAULT_CHART_TIMEFRAME,
  isAlpacaChartTimeframe,
} from "./chart-api";
import type { ChartFeedHub } from "./chart-feed-hub";
import type { ChartTheme } from "./chart-theme";
import {
  ChartEmptyPanel,
  ChartErrorPanel,
  ChartLoadingPanel,
} from "./ChartStatePanel";
import {
  ChartWorkspaceSurface,
  type ChartWorkspacePersistenceNotice,
} from "./ChartWorkspaceSurface";
import type { ChartWorkspaceSaveState } from "./ChartWorkspaceToolbar";
import type {
  BacktestResult,
  QuantChartAnnotations,
} from "../quant/quant-types";
import {
  applyCellWorkspaceViewToState,
  buildCellWorkspaceView,
} from "./chart-workspace-api";
import {
  INITIAL_CHART_STREAM_STATE,
  type ChartStreamUiState,
} from "./vela-provider";

type ChartCellState =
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

export interface ChartCellProps {
  readonly cell: ChartWorkspaceCell;
  readonly cellNumber: number;
  readonly layout: "single" | "grid";
  readonly active: boolean;
  readonly workspaceReady: boolean;
  readonly workspace: ChartWorkspaceState;
  readonly chartAnnotations?: QuantChartAnnotations | null;
  readonly backtestResult?: BacktestResult | null;
  readonly onClearBacktestMarkers?: () => void;
  readonly theme: ChartTheme;
  readonly feedHub: ChartFeedHub;
  readonly quantOpen?: boolean;
  readonly onToggleQuant?: () => void;
  readonly saveState: ChartWorkspaceSaveState;
  readonly persistenceNotice: ChartWorkspacePersistenceNotice | null;
  readonly toolbarHost: HTMLElement | null;
  readonly panelHost: HTMLElement | null;
  readonly csrfToken?: string;
  readonly onRefreshSession?: () => Promise<void>;
  readonly onNavigate?: (to: string) => void;
  readonly onActivate: (cellId: ChartWorkspaceCellId) => void;
  readonly onSelectionChange: (
    cellId: ChartWorkspaceCellId,
    selection: ChartWorkspaceSelection,
  ) => void;
  readonly onWorkspaceChange: (
    mutator: (current: ChartWorkspaceState) => ChartWorkspaceState,
  ) => void;
}

export function ChartCell({
  cell,
  cellNumber,
  layout,
  active,
  workspaceReady,
  workspace,
  chartAnnotations = null,
  backtestResult = null,
  onClearBacktestMarkers,
  theme,
  feedHub,
  quantOpen = false,
  onToggleQuant,
  saveState,
  persistenceNotice,
  toolbarHost,
  panelHost,
  csrfToken,
  onRefreshSession,
  onNavigate,
  onActivate,
  onSelectionChange,
  onWorkspaceChange,
}: ChartCellProps): ReactElement {
  const selection = cell.selection;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const [state, setState] = useState<ChartCellState>({ kind: "loading" });
  const [reloadToken, setReloadToken] = useState(0);
  const [displaySnapshot, setDisplaySnapshot] =
    useState<ChartHistoryResponse | null>(null);
  const [streamState, setStreamState] = useState<ChartStreamUiState>(
    INITIAL_CHART_STREAM_STATE,
  );

  useEffect(() => {
    if (!workspaceReady) {
      return;
    }
    let cancelled = false;
    setState({ kind: "loading" });
    setDisplaySnapshot(null);
    setStreamState(INITIAL_CHART_STREAM_STATE);
    void feedHub
      .fetchHistory(selection.symbol, selection.timeframe, selection.rangePreset, {
        ...(reloadToken > 0 ? { force: true } : {}),
      })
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
    };
  }, [
    feedHub,
    workspaceReady,
    selection.symbol,
    selection.timeframe,
    selection.rangePreset,
    reloadToken,
  ]);

  const retry = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  const onSnapshot = useCallback((next: ChartHistoryResponse) => {
    setDisplaySnapshot(next);
  }, []);

  const onStreamState = useCallback((next: ChartStreamUiState) => {
    setStreamState(next);
  }, []);

  const applySelection = useCallback(
    (next: ChartWorkspaceSelection) => {
      const current = selectionRef.current;
      if (
        current.symbol === next.symbol &&
        current.timeframe === next.timeframe &&
        current.rangePreset === next.rangePreset
      ) {
        return;
      }
      selectionRef.current = next;
      setState({ kind: "loading" });
      setDisplaySnapshot(null);
      setStreamState(INITIAL_CHART_STREAM_STATE);
      onSelectionChange(cell.id, next);
    },
    [cell.id, onSelectionChange],
  );

  const selectSymbol = useCallback(
    (nextSymbol: string) => {
      const normalized = nextSymbol.trim().toUpperCase();
      if (normalized.length === 0) {
        return;
      }
      const current = selectionRef.current;
      const nextInstrument = catalogInstrumentFor(normalized);
      const nextTimeframe =
        nextInstrument?.source === "alpaca" &&
        !isAlpacaChartTimeframe(current.timeframe)
          ? DEFAULT_CHART_TIMEFRAME
          : current.timeframe;
      if (
        normalized === current.symbol &&
        nextTimeframe === current.timeframe
      ) {
        return;
      }
      applySelection({ ...current, symbol: normalized, timeframe: nextTimeframe });
    },
    [applySelection],
  );

  const matchesSelection = (
    snapshot: ChartHistoryResponse,
    current: ChartWorkspaceSelection,
  ): boolean =>
    snapshot.symbol === current.symbol &&
    snapshot.timeframe === current.timeframe &&
    (snapshot.coverage.rangePreset ?? current.rangePreset) ===
      current.rangePreset;

  const effectiveState: ChartCellState =
    (state.kind === "ready" || state.kind === "empty") &&
    !matchesSelection(state.snapshot, selection)
      ? { kind: "loading" }
      : state;

  const activeSnapshot =
    displaySnapshot ??
    (effectiveState.kind === "ready" || effectiveState.kind === "empty"
      ? effectiveState.snapshot
      : null);

  const controlsFor = (
    currentSnapshot: ChartHistoryResponse | null,
  ): ReactElement => {
    const displayed = currentSnapshot ?? activeSnapshot;
    const base: ChartWorkspaceSelection =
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
        idPrefix={layout === "grid" ? cell.id : "chart"}
        testIdPrefix={layout === "grid" ? `chart-${cell.id}` : "chart"}
        compact={layout === "grid"}
        onSelectSymbol={(nextSymbol) => selectSymbol(nextSymbol)}
        onSelectTimeframe={(nextTimeframe) => {
          applySelection({ ...base, timeframe: nextTimeframe });
        }}
        onSelectRange={(nextRange) => {
          applySelection({ ...base, rangePreset: nextRange });
        }}
      />
    );
  };

  const cellTestId =
    layout === "grid" ? `chart-${cell.id}` : "chart-workspace";
  const cellActiveAttrs = {
    "data-cell-id": cell.id,
    "data-cell-active": String(active),
  };
  const activate = (): void => onActivate(cell.id);
  const workspaceForCell = buildCellWorkspaceView(workspace, cell.id);
  const onCellWorkspaceChange = (
    mutator: (current: ChartWorkspaceState) => ChartWorkspaceState,
  ): void => {
    onWorkspaceChange((current) => {
      const view = buildCellWorkspaceView(current, cell.id);
      const nextView = mutator(view);
      if (nextView === view) {
        return current;
      }
      return applyCellWorkspaceViewToState(current, cell.id, nextView);
    });
  };

  if (effectiveState.kind === "loading") {
    return (
      <div
        className={
          layout === "grid"
            ? "charts-workspace charts-grid-cell-surface charts-grid-cell-state"
            : "charts-workspace-shell"
        }
        data-testid={cellTestId}
        data-chart-state="loading"
        data-symbol={selection.symbol}
        data-timeframe={selection.timeframe}
        data-range={selection.rangePreset}
        data-cell-label={`Cell ${String(cellNumber)}`}
        {...cellActiveAttrs}
        onPointerDownCapture={activate}
        onFocusCapture={activate}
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
  if (effectiveState.kind === "error") {
    const providerLabel = providerLabelForSymbol(selection.symbol);
    return (
      <div
        className={
          layout === "grid"
            ? "charts-workspace charts-grid-cell-surface charts-grid-cell-state"
            : "charts-workspace-shell"
        }
        data-testid={cellTestId}
        data-chart-state="error"
        data-symbol={selection.symbol}
        data-timeframe={selection.timeframe}
        data-range={selection.rangePreset}
        data-settings-gap={String(effectiveState.settingsGap)}
        data-cell-label={`Cell ${String(cellNumber)}`}
        {...cellActiveAttrs}
        onPointerDownCapture={activate}
        onFocusCapture={activate}
      >
        {controlsFor(null)}
        <ChartErrorPanel
          symbol={selection.symbol}
          message={effectiveState.message}
          dependency={effectiveState.dependency}
          provider={providerLabel}
          settingsLink={effectiveState.settingsGap}
          {...(onNavigate === undefined
            ? {}
            : { onOpenSettings: () => onNavigate("/settings") })}
          onRetry={retry}
        />
      </div>
    );
  }
  if (effectiveState.kind === "empty") {
    return (
      <div
        className={
          layout === "grid"
            ? "charts-workspace charts-grid-cell-surface charts-grid-cell-state"
            : "charts-workspace-shell"
        }
        data-testid={cellTestId}
        data-chart-state="empty"
        data-symbol={selection.symbol}
        data-timeframe={selection.timeframe}
        data-range={selection.rangePreset}
        data-cell-label={`Cell ${String(cellNumber)}`}
        {...cellActiveAttrs}
        onPointerDownCapture={activate}
        onFocusCapture={activate}
      >
        {controlsFor(effectiveState.snapshot)}
        <ChartEmptyPanel
          symbol={effectiveState.snapshot.symbol}
          timeframe={effectiveState.snapshot.timeframe}
          title={`No validated ${effectiveState.snapshot.sourceLabel} bars for ${effectiveState.snapshot.symbol}`}
          message={`${effectiveState.snapshot.sourceLabel} returned no validated ${effectiveState.snapshot.timeframe} bars for ${effectiveState.snapshot.symbol}. The chart stays empty instead of showing placeholder candles.`}
          dependency={`${effectiveState.snapshot.venue} market data provider (empty bar series)`}
          provider={effectiveState.snapshot.venue}
          venue={effectiveState.snapshot.venue}
        />
      </div>
    );
  }
  const display = displaySnapshot ?? effectiveState.snapshot;
  if (!workspaceReady) {
    return (
      <div
        className={
          layout === "grid"
            ? "charts-workspace charts-grid-cell-surface charts-grid-cell-state"
            : "charts-workspace-shell"
        }
        data-testid={cellTestId}
        data-chart-state="loading"
        data-symbol={selection.symbol}
        data-timeframe={selection.timeframe}
        data-range={selection.rangePreset}
        data-cell-label={`Cell ${String(cellNumber)}`}
        {...cellActiveAttrs}
      >
        {controlsFor(display)}
        <ChartLoadingPanel
          symbol={display.symbol}
          timeframe={display.timeframe}
          rangePreset={effectiveState.rangePreset}
          provider={providerLabelForSymbol(display.symbol)}
        />
      </div>
    );
  }
  const surface = (
    <ChartWorkspaceSurface
      key={`${cell.id}:${effectiveState.snapshot.symbol}:${effectiveState.snapshot.timeframe}:${effectiveState.rangePreset}:${String(reloadToken)}`}
      variant={layout}
      cellId={cell.id}
      isActive={layout === "single" ? true : active}
      onActivate={activate}
      toolbarHost={layout === "grid" ? toolbarHost : null}
      panelHost={layout === "grid" ? panelHost : null}
      feedHub={feedHub}
      initialSnapshot={effectiveState.snapshot}
      snapshot={display}
      rangePreset={effectiveState.rangePreset}
      theme={theme}
      streamState={streamState}
      controls={controlsFor(display)}
      workspace={workspaceForCell}
      chartAnnotations={chartAnnotations}
      backtestResult={backtestResult}
      {...(onClearBacktestMarkers === undefined
        ? {}
        : { onClearBacktestMarkers })}
      quantOpen={quantOpen}
      {...(onToggleQuant === undefined ? {} : { onToggleQuant })}
      saveState={saveState}
      persistenceNotice={persistenceNotice}
      {...(csrfToken === undefined ? {} : { csrfToken })}
      {...(onRefreshSession === undefined ? {} : { onRefreshSession })}
      onWorkspaceChange={onCellWorkspaceChange}
      onSelectSymbolFromPanel={selectSymbol}
      onSnapshot={onSnapshot}
      onStreamState={onStreamState}
    />
  );
  if (layout === "grid") {
    return surface;
  }
  return (
    <div
      className="charts-workspace-shell"
      data-testid="chart-workspace-ready-shell"
      data-cell-id={cell.id}
      data-cell-active="true"
    >
      {surface}
    </div>
  );
}

