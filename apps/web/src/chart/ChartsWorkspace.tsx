import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import type {
  ChartHistoryTimeframe,
  ChartRangePreset,
  ChartSavedLayout,
  ChartWorkspaceCell,
  ChartWorkspaceCellId,
  ChartWorkspaceLayout,
  ChartWorkspaceSelection,
  ChartWorkspaceState,
} from "@chartheart/shared";
import { ChartCell } from "./ChartCell";
import { ChartFeedHub } from "./chart-feed-hub";
import type { ChartTheme } from "./chart-theme";
import {
  ChartsLayoutBar,
  type ChartsLayoutBarNotice,
} from "./ChartsLayoutBar";
import { PineAddonPanel } from "./PineAddonPanel";
import { QuantPanel } from "../quant/QuantPanel";
import type {
  BacktestResult,
  QuantChartAnnotations,
} from "../quant/quant-types";
import type { ChartWorkspacePersistenceNotice } from "./ChartWorkspaceSurface";
import type { ChartWorkspaceSaveState } from "./ChartWorkspaceToolbar";
import {
  activeCellForState,
  applySavedLayoutToWorkspace,
  applyUrlStateToWorkspace,
  createDefaultChartWorkspaceState,
  createSavedLayoutDocument,
  deleteChartLayout,
  describeWorkspaceError,
  loadChartLayouts,
  loadChartWorkspace,
  saveChartLayout,
  saveChartWorkspace,
  syncChartWorkspaceMirrors,
  updateCellSelection,
} from "./chart-workspace-api";
import {
  DEFAULT_CHART_RANGE_PRESET,
  DEFAULT_CHART_TIMEFRAME,
} from "./chart-api";

function buildChartsUrl(state: ChartWorkspaceState): string {
  const active = activeCellForState(state);
  const params = new URLSearchParams();
  if (state.layout === "grid") {
    params.set("layout", "grid");
  }
  params.set("symbol", active.selection.symbol);
  params.set("timeframe", active.selection.timeframe);
  params.set("range", active.selection.rangePreset);
  return `/charts?${params.toString()}`;
}

function createLayoutId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `layout-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

function restoreSavedWorkspaceState(
  saved: ChartWorkspaceState,
  options: {
    readonly preferSavedSelection: boolean;
    readonly initialLayout: ChartWorkspaceLayout;
    readonly fallbackSelection: ChartWorkspaceSelection;
  },
): ChartWorkspaceState {
  if (options.preferSavedSelection) {
    if (
      options.initialLayout === "grid" &&
      saved.layout === "single"
    ) {
      return syncChartWorkspaceMirrors({ ...saved, layout: "grid" });
    }
    return saved;
  }
  const activeId = saved.activeCellId;
  const cells = saved.cells.map((cell) =>
    cell.id === activeId
      ? { ...cell, selection: { ...options.fallbackSelection } }
      : cell,
  );
  return syncChartWorkspaceMirrors({
    ...saved,
    layout: "single",
    cells,
  });
}

export default function ChartsWorkspace({
  symbol,
  timeframe = DEFAULT_CHART_TIMEFRAME,
  rangePreset = DEFAULT_CHART_RANGE_PRESET,
  initialLayout = "single",
  theme,
  onNavigate,
  csrfToken,
  onRefreshSession,
  preferSavedSelection = false,
  killSwitchPaused = false,
}: {
  readonly symbol: string;
  readonly timeframe?: ChartHistoryTimeframe;
  readonly rangePreset?: ChartRangePreset;
  readonly initialLayout?: ChartWorkspaceLayout;
  readonly theme: ChartTheme;
  readonly onNavigate?: (to: string) => void;
  readonly csrfToken?: string;
  readonly onRefreshSession?: () => Promise<void>;
  readonly preferSavedSelection?: boolean;
  readonly killSwitchPaused?: boolean;
}): ReactElement {
  const fallbackSelectionRef = useRef<ChartWorkspaceSelection>({
    symbol,
    timeframe,
    rangePreset,
  });
  const initialLayoutRef = useRef<ChartWorkspaceLayout>(initialLayout);
  const preferSavedSelectionOnMountRef = useRef(preferSavedSelection);
  const urlStateRef = useRef<{
    symbol: string;
    timeframe: ChartHistoryTimeframe;
    rangePreset: ChartRangePreset;
    layout: ChartWorkspaceLayout;
  }>({ symbol, timeframe, rangePreset, layout: initialLayout });
  const feedHubRef = useRef<ChartFeedHub | null>(null);
  if (feedHubRef.current === null) {
    feedHubRef.current = new ChartFeedHub();
  }
  const feedHub = feedHubRef.current;

  const [workspace, setWorkspace] = useState<ChartWorkspaceState>(() =>
    createDefaultChartWorkspaceState(
      fallbackSelectionRef.current,
      initialLayoutRef.current,
    ),
  );
  const workspaceRef = useRef<ChartWorkspaceState>(workspace);
  workspaceRef.current = workspace;
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] =
    useState<ChartWorkspaceSaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [persistenceNotice, setPersistenceNotice] =
    useState<ChartWorkspacePersistenceNotice | null>(null);
  const saveSequenceRef = useRef(0);

  const [savedLayouts, setSavedLayouts] = useState<readonly ChartSavedLayout[]>(
    [],
  );
  const [selectedSavedLayoutId, setSelectedSavedLayoutId] = useState("");
  const [layoutName, setLayoutName] = useState("");
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [layoutNotice, setLayoutNotice] =
    useState<ChartsLayoutBarNotice | null>(null);
  const [gridToolbarHost, setGridToolbarHost] =
    useState<HTMLDivElement | null>(null);
  const [gridPanelHost, setGridPanelHost] =
    useState<HTMLDivElement | null>(null);
  const [quantOpen, setQuantOpen] = useState(false);
  const [chartAnnotations, setChartAnnotations] = useState<{
    readonly cellId: ChartWorkspaceCellId;
    readonly document: QuantChartAnnotations;
  } | null>(null);
  const [serverBacktest, setServerBacktest] = useState<{
    readonly cellId: ChartWorkspaceCellId;
    readonly result: BacktestResult;
  } | null>(null);
  const clearServerBacktestMarkers = useCallback((): void => {
    setServerBacktest(null);
  }, []);
  const clearChartAnnotations = useCallback((): void => {
    setChartAnnotations(null);
    setServerBacktest(null);
  }, []);

  const updateWorkspace = useCallback(
    (mutator: (current: ChartWorkspaceState) => ChartWorkspaceState): void => {
      const current = workspaceRef.current;
      const next = syncChartWorkspaceMirrors(mutator(current));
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
        const fallbackSelection = fallbackSelectionRef.current;
        if (response.status === "ok" && response.state !== null) {
          const nextWorkspace = restoreSavedWorkspaceState(response.state, {
            preferSavedSelection: preferSavedSelectionOnMountRef.current,
            initialLayout: initialLayoutRef.current,
            fallbackSelection,
          });
          workspaceRef.current = nextWorkspace;
          setWorkspace(nextWorkspace);
          setSaveState("idle");
        } else if (response.status === "invalid") {
          const nextWorkspace = createDefaultChartWorkspaceState(
            fallbackSelection,
            initialLayoutRef.current,
          );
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
          const nextWorkspace = createDefaultChartWorkspaceState(
            fallbackSelection,
            initialLayoutRef.current,
          );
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
        const nextWorkspace = createDefaultChartWorkspaceState(
          fallbackSelectionRef.current,
          initialLayoutRef.current,
        );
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
    if (!workspaceReady) {
      return;
    }
    const previous = urlStateRef.current;
    if (
      previous.symbol === symbol &&
      previous.timeframe === timeframe &&
      previous.rangePreset === rangePreset &&
      previous.layout === initialLayout
    ) {
      return;
    }
    const next = { symbol, timeframe, rangePreset, layout: initialLayout };
    urlStateRef.current = next;
    clearChartAnnotations();
    updateWorkspace((current) =>
      applyUrlStateToWorkspace(
        current,
        {
          symbol: next.symbol,
          timeframe: next.timeframe,
          rangePreset: next.rangePreset,
        },
        next.layout,
      ),
    );
  }, [
    symbol,
    timeframe,
    rangePreset,
    initialLayout,
    workspaceReady,
    updateWorkspace,
    clearChartAnnotations,
  ]);

  useEffect(() => {
    let cancelled = false;
    void loadChartLayouts()
      .then((response) => {
        if (cancelled) {
          return;
        }
        setSavedLayouts(response.layouts);
        if (response.invalidCount > 0) {
          setLayoutNotice({
            kind: "warning",
            message: `${String(response.invalidCount)} saved chart ${response.invalidCount === 1 ? "layout" : "layouts"} failed validation and ${response.invalidCount === 1 ? "was" : "were"} skipped. Current and other saved layouts remain safe.`,
          });
        }
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setLayoutNotice({
          kind: "warning",
          message: `Saved chart layouts could not be loaded (Chartheart API and Postgres): ${describeWorkspaceError(error, "request failed")}. The current chart workspace is still usable; saved layout actions will retry after the API recovers.`,
        });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!workspaceReady || !dirty) {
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

  const navigateToWorkspace = useCallback(
    (state: ChartWorkspaceState): void => {
      onNavigate?.(buildChartsUrl(state));
    },
    [onNavigate],
  );

  const handleActivateCell = useCallback(
    (cellId: ChartWorkspaceCellId): void => {
      const current = workspaceRef.current;
      if (current.activeCellId === cellId) {
        return;
      }
      clearChartAnnotations();
      const next = syncChartWorkspaceMirrors({
        ...current,
        activeCellId: cellId,
      });
      updateWorkspace(() => next);
      navigateToWorkspace(next);
    },
    [clearChartAnnotations, navigateToWorkspace, updateWorkspace],
  );

  const handleSelectionChange = useCallback(
    (cellId: ChartWorkspaceCellId, selection: ChartWorkspaceSelection): void => {
      clearChartAnnotations();
      const current = workspaceRef.current;
      const withActive = syncChartWorkspaceMirrors({
        ...current,
        activeCellId: cellId,
      });
      const next = updateCellSelection(withActive, cellId, selection);
      updateWorkspace(() => next);
      navigateToWorkspace(next);
    },
    [clearChartAnnotations, navigateToWorkspace, updateWorkspace],
  );

  const handleLayoutChange = useCallback(
    (nextLayout: ChartWorkspaceLayout): void => {
      const current = workspaceRef.current;
      if (current.layout === nextLayout) {
        return;
      }
      clearChartAnnotations();
      const next = syncChartWorkspaceMirrors({
        ...current,
        layout: nextLayout,
      });
      updateWorkspace(() => next);
      navigateToWorkspace(next);
    },
    [clearChartAnnotations, navigateToWorkspace, updateWorkspace],
  );

  const handleSaveLayout = useCallback((): void => {
    const current = workspaceRef.current;
    const name = layoutName.trim();
    if (name.length === 0) {
      setLayoutNotice({
        kind: "warning",
        message: "Enter a layout name before saving.",
      });
      return;
    }
    if (csrfToken === undefined || csrfToken.length === 0) {
      setLayoutNotice({
        kind: "error",
        message: "Session CSRF token is unavailable; sign in again to save layouts.",
      });
      return;
    }
    const existing = savedLayouts.find(
      (entry) => entry.name.toLowerCase() === name.toLowerCase(),
    );
    const id = existing?.id ?? createLayoutId();
    const document = createSavedLayoutDocument(current, name, id);
    setLayoutBusy(true);
    setLayoutNotice(null);
    void saveChartLayout(document, csrfToken)
      .then((saved) => {
        setSavedLayouts((previous) => {
          const remaining = previous.filter((entry) => entry.id !== saved.id);
          return [saved, ...remaining].sort(
            (left, right) =>
              right.updatedAt.localeCompare(left.updatedAt) ||
              left.name.localeCompare(right.name),
          );
        });
        setSelectedSavedLayoutId(saved.id);
        setLayoutName(saved.name);
        setLayoutNotice({
          kind: "info",
          message: `Saved layout "${saved.name}" (${saved.layout === "grid" ? "2×2 grid" : "single chart"}).`,
        });
      })
      .catch((error: unknown) => {
        setLayoutNotice({
          kind: "error",
          message: `Saved layout could not be saved (Chartheart API and Postgres): ${describeWorkspaceError(error, "request failed")}.`,
        });
      })
      .finally(() => {
        setLayoutBusy(false);
      });
  }, [csrfToken, layoutName, savedLayouts]);

  const handleLoadLayout = useCallback((): void => {
    const saved = savedLayouts.find(
      (entry) => entry.id === selectedSavedLayoutId,
    );
    if (saved === undefined) {
      setLayoutNotice({
        kind: "warning",
        message: "Select a saved layout to load.",
      });
      return;
    }
    clearChartAnnotations();
    const applied = applySavedLayoutToWorkspace(workspaceRef.current, saved);
    updateWorkspace(() => applied.state);
    navigateToWorkspace(applied.state);
    setLayoutNotice({
      kind: applied.warnings.length > 0 ? "warning" : "info",
      message:
        applied.warnings.length > 0
          ? `Loaded layout "${saved.name}" with safe fallbacks: ${applied.warnings.join(" ")}`
          : `Loaded layout "${saved.name}" (${saved.layout === "grid" ? "2×2 grid" : "single chart"}).`,
    });
  }, [
    clearChartAnnotations,
    navigateToWorkspace,
    savedLayouts,
    selectedSavedLayoutId,
    updateWorkspace,
  ]);

  const handleDeleteLayout = useCallback((): void => {
    const saved = savedLayouts.find(
      (entry) => entry.id === selectedSavedLayoutId,
    );
    if (saved === undefined) {
      setLayoutNotice({
        kind: "warning",
        message: "Select a saved layout to delete.",
      });
      return;
    }
    if (csrfToken === undefined || csrfToken.length === 0) {
      setLayoutNotice({
        kind: "error",
        message: "Session CSRF token is unavailable; sign in again to delete layouts.",
      });
      return;
    }
    setLayoutBusy(true);
    setLayoutNotice(null);
    void deleteChartLayout(saved.id, csrfToken)
      .then(() => {
        setSavedLayouts((previous) =>
          previous.filter((entry) => entry.id !== saved.id),
        );
        setSelectedSavedLayoutId("");
        setLayoutNotice({
          kind: "info",
          message: `Deleted saved layout "${saved.name}".`,
        });
      })
      .catch((error: unknown) => {
        setLayoutNotice({
          kind: "error",
          message: `Saved layout could not be deleted (Chartheart API and Postgres): ${describeWorkspaceError(error, "request failed")}.`,
        });
      })
      .finally(() => {
        setLayoutBusy(false);
      });
  }, [csrfToken, savedLayouts, selectedSavedLayoutId]);

  const effectiveNotice: ChartWorkspacePersistenceNotice | null =
    saveError !== null
      ? { kind: "error", message: saveError }
      : persistenceNotice;
  const activeCell = activeCellForState(workspace);
  const activeCellNumber =
    workspace.cells.findIndex((cell) => cell.id === activeCell.id) + 1;
  const canPersist = csrfToken !== undefined && csrfToken.length > 0;
  const activeChartAnnotations: QuantChartAnnotations | null =
    chartAnnotations !== null &&
    chartAnnotations.cellId === activeCell.id &&
    chartAnnotations.document.symbol === activeCell.selection.symbol &&
    chartAnnotations.document.timeframe === activeCell.selection.timeframe &&
    chartAnnotations.document.rangePreset === activeCell.selection.rangePreset
      ? chartAnnotations.document
      : null;
  const activeBacktestResult: BacktestResult | null =
    serverBacktest !== null &&
    serverBacktest.cellId === activeCell.id &&
    serverBacktest.result.symbol === activeCell.selection.symbol &&
    serverBacktest.result.timeframe === activeCell.selection.timeframe &&
    serverBacktest.result.rangePreset === activeCell.selection.rangePreset
      ? serverBacktest.result
      : null;

  const renderCell = (
    cell: ChartWorkspaceCell,
    index: number,
    layout: ChartWorkspaceLayout,
    active: boolean,
  ): ReactElement => (
    <ChartCell
      key={`${layout}:${cell.id}`}
      cell={cell}
      cellNumber={index + 1}
      layout={layout}
      active={active}
      workspaceReady={workspaceReady}
      workspace={workspace}
      chartAnnotations={active ? activeChartAnnotations : null}
      backtestResult={active ? activeBacktestResult : null}
      onClearBacktestMarkers={clearServerBacktestMarkers}
      theme={theme}
      feedHub={feedHub}
      quantOpen={quantOpen}
      onToggleQuant={() => setQuantOpen((open) => !open)}
      saveState={saveState}
      persistenceNotice={effectiveNotice}
      toolbarHost={gridToolbarHost}
      panelHost={gridPanelHost}
      {...(csrfToken === undefined ? {} : { csrfToken })}
      {...(onRefreshSession === undefined ? {} : { onRefreshSession })}
      {...(onNavigate === undefined ? {} : { onNavigate })}
      onActivate={handleActivateCell}
      onSelectionChange={handleSelectionChange}
      onWorkspaceChange={updateWorkspace}
    />
  );

  return (
    <div
      className="charts-workspace-shell"
      data-testid="charts-workspace-shell"
      data-layout={workspace.layout}
    >
      <ChartsLayoutBar
        layout={workspace.layout}
        activeCellNumber={activeCellNumber}
        activeCellSymbol={activeCell.selection.symbol}
        savedLayouts={savedLayouts}
        selectedLayoutId={selectedSavedLayoutId}
        layoutName={layoutName}
        busy={layoutBusy}
        canPersist={canPersist}
        notice={layoutNotice}
        onLayoutChange={handleLayoutChange}
        onSelectedLayoutChange={setSelectedSavedLayoutId}
        onLayoutNameChange={setLayoutName}
        onSave={handleSaveLayout}
        onLoad={handleLoadLayout}
        onDelete={handleDeleteLayout}
      />

      <PineAddonPanel
        symbol={activeCell.selection.symbol}
        timeframe={activeCell.selection.timeframe}
        rangePreset={activeCell.selection.rangePreset}
        theme={theme}
      />

      <div
        className={
          workspace.layout === "grid"
            ? "charts-grid-layout charts-grid-layout-grid"
            : "charts-grid-layout"
        }
        data-testid="charts-grid-layout"
        data-layout={workspace.layout}
      >
        {quantOpen ? (
          <QuantPanel
            {...(csrfToken === undefined ? {} : { csrfToken })}
            context={{
              symbol: activeCell.selection.symbol,
              timeframe: activeCell.selection.timeframe,
              rangePreset: activeCell.selection.rangePreset,
            }}
            onChartAnnotations={(document) => {
              const current = activeCellForState(workspaceRef.current);
              if (
                document.symbol === current.selection.symbol &&
                document.timeframe === current.selection.timeframe &&
                document.rangePreset === current.selection.rangePreset
              ) {
                setChartAnnotations({
                  cellId: current.id,
                  document,
                });
              }
            }}
            onServerBacktestResult={(result) => {
              if (result === null) {
                setServerBacktest(null);
                return;
              }
              const current = activeCellForState(workspaceRef.current);
              if (
                result.symbol === current.selection.symbol &&
                result.timeframe === current.selection.timeframe &&
                result.rangePreset === current.selection.rangePreset
              ) {
                setServerBacktest({
                  cellId: current.id,
                  result,
                });
              } else {
                setServerBacktest(null);
              }
            }}
            onClose={() => setQuantOpen(false)}
            killSwitchPaused={killSwitchPaused}
            {...(onRefreshSession === undefined ? {} : { onRefreshSession })}
            {...(onNavigate === undefined ? {} : { onNavigate })}
          />
        ) : null}
        <div className="charts-grid-main">
          {workspace.layout === "grid" ? (
            <div
              ref={setGridToolbarHost}
              className="charts-grid-toolbar-host"
              data-testid="chart-grid-toolbar-host"
            />
          ) : null}
          {workspace.layout === "grid" ? (
            <div
              className="charts-grid"
              data-testid="chart-grid"
              data-cells="4"
              data-active-cell={workspace.activeCellId}
            >
              {workspace.cells.map((cell, index) =>
                renderCell(cell, index, "grid", workspace.activeCellId === cell.id),
              )}
            </div>
          ) : (
            renderCell(
              activeCell,
              workspace.cells.findIndex((cell) => cell.id === activeCell.id),
              "single",
              true,
            )
          )}
        </div>
        {workspace.layout === "grid" ? (
          <div
            ref={setGridPanelHost}
            className="charts-grid-panel-host"
            data-testid="chart-grid-panel-host"
          />
        ) : null}
      </div>

      {workspace.layout === "grid" ? (
        <footer
          className="charts-footer charts-grid-footer"
          data-testid="chart-attribution"
        >
          <span data-testid="chart-data-attribution">
            Multi-chart 2×2 grid · shared validated market feed ·{" "}
            {workspace.cells.map((cell) => cell.selection.symbol).join(" / ")} ·{" "}
            {workspace.cells.length} cells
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
      ) : null}
    </div>
  );
}
