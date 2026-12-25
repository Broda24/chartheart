import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import type {
  ChartHistoryResponse,
  ChartHistoryTimeframe,
  ChartRangePreset,
  ChartSymbolSource,
  ChartWorkspaceState,
} from "@chartheart/shared";
import { catalogInstrumentFor } from "@chartheart/shared/catalog";
import { ApiError } from "../api";
import { ChartControls } from "./ChartControls";
import {
  DEFAULT_CHART_RANGE_PRESET,
  DEFAULT_CHART_TIMEFRAME,
  fetchChartHistory,
  isAlpacaChartTimeframe,
} from "./chart-api";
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
import {
  createDefaultChartWorkspaceState,
  describeWorkspaceError,
  loadChartWorkspace,
  resolveUsableSelection,
  saveChartWorkspace,
} from "./chart-workspace-api";
import {
  INITIAL_CHART_STREAM_STATE,
  type ChartStreamUiState,
} from "./vela-provider";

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

interface Selection {
  readonly symbol: string;
  readonly timeframe: ChartHistoryTimeframe;
  readonly rangePreset: ChartRangePreset;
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
  csrfToken,
  onRefreshSession,
  preferSavedSelection = false,
}: {
  readonly symbol: string;
  readonly timeframe?: ChartHistoryTimeframe;
  readonly rangePreset?: ChartRangePreset;
  readonly theme: ChartTheme;
  readonly onNavigate?: (to: string) => void;
  readonly csrfToken?: string;
  readonly onRefreshSession?: () => Promise<void>;
  readonly preferSavedSelection?: boolean;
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

  const [workspace, setWorkspace] = useState<ChartWorkspaceState | null>(null);
  const workspaceRef = useRef<ChartWorkspaceState | null>(null);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] =
    useState<ChartWorkspaceSaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [persistenceNotice, setPersistenceNotice] =
    useState<ChartWorkspacePersistenceNotice | null>(null);
  const saveSequenceRef = useRef(0);
  const preferSavedSelectionOnMountRef = useRef(preferSavedSelection);

  const updateWorkspace = useCallback(
    (mutator: (current: ChartWorkspaceState) => ChartWorkspaceState): void => {
      const current = workspaceRef.current;
      if (current === null) {
        return;
      }
      const next = mutator(current);
      if (next === current) {
        return;
      }
      workspaceRef.current = next;
      setWorkspace(next);
      setDirty(true);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void loadChartWorkspace()
      .then((response) => {
        if (cancelled) {
          return;
        }
        const currentSelection = selectionRef.current;
        const fallbackSelection = { ...currentSelection };
        if (response.status === "ok" && response.state !== null) {
          if (preferSavedSelectionOnMountRef.current) {
            const restored = resolveUsableSelection(
              response.state.selection,
              fallbackSelection,
            );
            const nextSelection = { ...restored };
            if (
              nextSelection.symbol !== currentSelection.symbol ||
              nextSelection.timeframe !== currentSelection.timeframe ||
              nextSelection.rangePreset !== currentSelection.rangePreset
            ) {
              selectionRef.current = nextSelection;
              setSelection(nextSelection);
            }
            const nextWorkspace: ChartWorkspaceState = {
              ...response.state,
              selection: nextSelection,
            };
            workspaceRef.current = nextWorkspace;
            setWorkspace(nextWorkspace);
          } else {
            const nextWorkspace: ChartWorkspaceState = {
              ...response.state,
              selection: fallbackSelection,
            };
            workspaceRef.current = nextWorkspace;
            setWorkspace(nextWorkspace);
          }
          setSaveState("idle");
        } else if (response.status === "invalid") {
          const nextWorkspace =
            createDefaultChartWorkspaceState(fallbackSelection);
          workspaceRef.current = nextWorkspace;
          setWorkspace(nextWorkspace);
          setPersistenceNotice({
            kind: "warning",
            message:
              response.reason === "unsupported_schema_version"
                ? `Saved chart workspace uses unsupported schema version ${String(response.storedSchemaVersion ?? "unknown")}. Safe defaults were loaded; the next edit replaces the invalid record.`
                : "Saved chart workspace failed schema validation. Safe defaults were loaded; the next edit replaces the invalid record.",
          });
          setSaveState("idle");
        } else {
          const nextWorkspace =
            createDefaultChartWorkspaceState(fallbackSelection);
          workspaceRef.current = nextWorkspace;
          setWorkspace(nextWorkspace);
          setSaveState("idle");
        }
        setWorkspaceReady(true);
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        const nextWorkspace = createDefaultChartWorkspaceState({
          ...selectionRef.current,
        });
        workspaceRef.current = nextWorkspace;
        setWorkspace(nextWorkspace);
        setPersistenceNotice({
          kind: "error",
          message: `Saved chart workspace could not be loaded (Chartheart API and Postgres): ${describeWorkspaceError(error, "request failed")}. Using safe local defaults; edits will retry saving.`,
        });
        setSaveState("error");
        setWorkspaceReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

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
    if (!workspaceReady) {
      return;
    }
    updateWorkspace((current) =>
      current.selection.symbol === selection.symbol &&
      current.selection.timeframe === selection.timeframe &&
      current.selection.rangePreset === selection.rangePreset
        ? current
        : { ...current, selection: { ...selection } },
    );
  }, [selection, workspaceReady, updateWorkspace]);

  useEffect(() => {
    if (!workspaceReady || !dirty || workspace === null) {
      return;
    }
    if (csrfToken === undefined || csrfToken.length === 0) {
      setSaveState("unavailable");
      return;
    }
    const sequence = ++saveSequenceRef.current;
    const snapshotToSave = workspace;
    setSaveState("saving");
    const timer = window.setTimeout(() => {
      void saveChartWorkspace(snapshotToSave, csrfToken)
        .then(() => {
          if (saveSequenceRef.current !== sequence) {
            return;
          }
          setSaveState("saved");
          setSaveError(null);
          setPersistenceNotice(null);
          setDirty(false);
        })
        .catch((error: unknown) => {
          if (saveSequenceRef.current !== sequence) {
            return;
          }
          setSaveState("error");
          setSaveError(
            `Chart workspace could not be saved (Chartheart API and Postgres): ${describeWorkspaceError(error, "request failed")}. Current changes remain on screen.`,
          );
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
    };
  }, [workspace, dirty, workspaceReady, csrfToken]);

  useEffect(() => {
    if (!workspaceReady) {
      return;
    }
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
  }, [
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
  if (workspace === null) {
    return (
      <div
        className="charts-workspace-shell"
        data-testid="chart-workspace"
        data-chart-state="loading"
        data-symbol={selection.symbol}
        data-timeframe={selection.timeframe}
        data-range={selection.rangePreset}
      >
        {controlsFor(display)}
        <ChartLoadingPanel
          symbol={display.symbol}
          timeframe={display.timeframe}
          rangePreset={state.rangePreset}
          provider={providerLabelForSymbol(display.symbol)}
        />
      </div>
    );
  }
  const effectiveNotice: ChartWorkspacePersistenceNotice | null =
    saveError !== null
      ? { kind: "error", message: saveError }
      : persistenceNotice;
  return (
    <div
      className="charts-workspace-shell"
      data-testid="chart-workspace-ready-shell"
    >
      <ChartWorkspaceSurface
        key={`${state.snapshot.symbol}:${state.snapshot.timeframe}:${state.rangePreset}:${String(reloadToken)}`}
        initialSnapshot={state.snapshot}
        snapshot={display}
        rangePreset={state.rangePreset}
        theme={theme}
        streamState={streamState}
        controls={controlsFor(display)}
        workspace={workspace}
        saveState={saveState}
        persistenceNotice={effectiveNotice}
        {...(csrfToken === undefined ? {} : { csrfToken })}
        {...(onRefreshSession === undefined ? {} : { onRefreshSession })}
        onWorkspaceChange={updateWorkspace}
        onSelectSymbolFromPanel={selectSymbol}
        onSnapshot={onSnapshot}
        onStreamState={onStreamState}
      />
    </div>
  );
}
