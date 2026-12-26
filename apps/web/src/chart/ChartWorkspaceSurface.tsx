import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  getNativeIndicator,
  type DataWindowReadout,
  type DrawingMode,
  type IndicatorHandle,
  type InputValue,
  type SerializedDrawing,
  type SnapMode,
} from "@luxalgo/vela";
import { VelaWorkspace } from "@luxalgo/vela/workspace";
import type {
  ChartBar,
  ChartHistoryResponse,
  ChartRangePreset,
  ChartSymbolSource,
  ChartWorkspaceDrawingsDocument,
  ChartWorkspaceIndicatorConfig,
  ChartWorkspaceIndicatorType,
  ChartWorkspaceMagnetMode,
  ChartWorkspacePanelId,
  ChartWorkspaceState,
} from "@chartheart/shared";
import {
  formatDelayTierLabel,
  formatFreshnessLabel,
  formatPrice,
  formatQuotePrice,
  formatUtcTimestamp,
} from "@chartheart/shared/display";
import { ChartAnnotationsBar } from "./ChartAnnotationsBar";
import { ChartBacktestBar } from "./ChartBacktestBar";
import { buildBacktestChartMarkers } from "./chart-backtest-markers";
import {
  EMPTY_CHART_ANNOTATION_UI_STATE,
  clearChartAnnotations,
  removeChartAnnotation,
  synchronizeAnnotationState,
  toVelaAnnotationDrawing,
  undoChartAnnotationRemoval,
  visibleChartAnnotations,
  type ChartAnnotationUiState,
} from "./chart-annotations";
import type {
  BacktestResult,
  QuantChartAnnotations,
} from "../quant/quant-types";
import { ChartIndicatorPanel, type IndicatorDiagnostic } from "./ChartIndicatorPanel";
import { ChartDataWindowPanel } from "./ChartDataWindowPanel";
import { ChartNewsPanel } from "./ChartNewsPanel";
import { ChartObjectTreePanel, type ChartDrawingSummary } from "./ChartObjectTreePanel";
import { ChartWatchlistPanel } from "./ChartWatchlistPanel";
import { ChartWorkspaceToolbar, type ChartWorkspaceSaveState } from "./ChartWorkspaceToolbar";
import {
  CHART_HISTORY_TIMEFRAMES,
  toVelaTimeframe,
} from "./chart-api";
import type { ChartTheme } from "./chart-theme";
import { nextMagnetMode } from "./drawing-utils";
import { CHART_INDICATOR_CATALOG } from "./indicator-catalog";
import type { ChartFeedHub } from "./chart-feed-hub";
import {
  createChartHistoryProvider,
  type ChartStreamUiState,
} from "./vela-provider";
import { chartheartVelaTheme } from "./vela-theme";

export interface ChartWorkspacePersistenceNotice {
  readonly kind: "info" | "warning" | "error";
  readonly message: string;
}

type PaneListEntry = ReturnType<
  VelaWorkspace["chart"]["panes"]["list"]
>[number];

function readChartReadout(
  chart: VelaWorkspace["chart"],
): DataWindowReadout | null {
  try {
    return chart.renderer.dataWindowReadout();
  } catch {
    return null;
  }
}

function readChartPanes(chart: VelaWorkspace["chart"]): PaneListEntry[] {
  try {
    return chart.panes.list();
  } catch {
    return [];
  }
}

function readChartInspect(
  chart: VelaWorkspace["chart"],
): ReturnType<VelaWorkspace["chart"]["inspect"]> | null {
  try {
    return chart.inspect();
  } catch {
    return null;
  }
}

function velaTimeframesFor(source: ChartSymbolSource): string[] {
  return source === "alpaca"
    ? (["5m", "15m", "1h", "1d"] as const).map(toVelaTimeframe)
    : CHART_HISTORY_TIMEFRAMES.map(toVelaTimeframe);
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

function sanitizeIndicatorInputs(
  inputs: Readonly<Record<string, InputValue>>,
): ChartWorkspaceIndicatorConfig["inputs"] {
  const result: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(inputs)) {
    if (
      key.length === 0 ||
      key.length > 64 ||
      !/^[A-Za-z0-9_]+$/.test(key)
    ) {
      continue;
    }
    if (typeof value === "number") {
      if (Number.isFinite(value)) {
        result[key] = value;
      }
    } else if (typeof value === "string") {
      if (value.length <= 120) {
        result[key] = value;
      }
    } else if (typeof value === "boolean") {
      result[key] = value;
    }
  }
  return result;
}

function inputsEqual(
  left: ChartWorkspaceIndicatorConfig["inputs"],
  right: ChartWorkspaceIndicatorConfig["inputs"],
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  return leftKeys.every((key) => left[key] === right[key]);
}

function pruneDrawingsBySymbol(
  drawingsBySymbol: Readonly<
    Record<string, ChartWorkspaceDrawingsDocument>
  >,
  activeSymbol: string,
): Record<string, ChartWorkspaceDrawingsDocument> {
  const entries = Object.entries(drawingsBySymbol).filter(
    ([symbol]) => symbol !== activeSymbol,
  );
  const kept: Record<string, ChartWorkspaceDrawingsDocument> = {
    [activeSymbol]: drawingsBySymbol[activeSymbol] as ChartWorkspaceDrawingsDocument,
  };
  for (const [symbol, document] of entries.slice(-23)) {
    kept[symbol] = document;
  }
  return kept;
}

function toDrawingSummary(drawing: SerializedDrawing): ChartDrawingSummary {
  return {
    id: drawing.id,
    type: drawing.type,
    visible: drawing.visible,
    locked: drawing.locked,
    lineColor: drawing.style.lineColor,
    lineWidth: drawing.style.lineWidth,
    text: drawing.text?.value ?? null,
    anchorCount: drawing.anchors.length,
    createdAt: drawing.createdAt,
  };
}

function toWorkspaceDrawingsDocument(
  document: {
    readonly version: 1;
    readonly drawings: readonly SerializedDrawing[];
    readonly groups?: readonly {
      readonly id: string;
      readonly name: string;
      readonly ids: readonly string[];
      readonly pane?: string;
    }[];
  },
): ChartWorkspaceDrawingsDocument {
  return document as unknown as ChartWorkspaceDrawingsDocument;
}

function groupRowsForIndicator(
  type: ChartWorkspaceIndicatorType,
  handle: IndicatorHandle,
  readout: DataWindowReadout | null,
): readonly { readonly label: string; readonly value: string }[] {
  if (readout === null) {
    return [];
  }
  const title = handle.title;
  const fallbackTitle = getNativeIndicator(type)?.title;
  const group =
    readout.groups.find((entry) => entry.name === title) ??
    (fallbackTitle === undefined
      ? undefined
      : readout.groups.find((entry) => entry.name === fallbackTitle));
  if (group === undefined) {
    return [];
  }
  return group.rows.map((row) => ({ label: row.label, value: row.value }));
}

function buildIndicatorDiagnostics(
  configs: readonly ChartWorkspaceIndicatorConfig[],
  handles: ReadonlyMap<string, IndicatorHandle>,
  readout: DataWindowReadout | null,
  inspect: ReturnType<VelaWorkspace["chart"]["inspect"]> | null,
  panes: readonly PaneListEntry[],
): Record<string, IndicatorDiagnostic> {
  const diagnostics: Record<string, IndicatorDiagnostic> = {};
  for (const config of configs) {
    const handle = handles.get(config.id);
    if (handle === undefined) {
      continue;
    }
    const summary = inspect?.indicators.find(
      (indicator) => indicator.id === handle.id,
    );
    const pane = panes.find((entry) =>
      entry.indicators.some((indicator) => indicator.id === handle.id),
    );
    const seriesCount =
      summary === undefined
        ? 0
        : Object.values(summary.series).reduce(
            (total, count) => total + count,
            0,
          );
    diagnostics[config.id] = {
      present: true,
      seriesCount,
      paneId: summary?.paneId ?? pane?.id ?? null,
      paneKind: pane?.kind ?? (summary?.overlay === true ? "price" : null),
      values: config.hidden
        ? []
        : groupRowsForIndicator(config.type, handle, readout),
    };
  }
  return diagnostics;
}

function updateDiagnosticValues(
  previous: Readonly<Record<string, IndicatorDiagnostic>>,
  configs: readonly ChartWorkspaceIndicatorConfig[],
  handles: ReadonlyMap<string, IndicatorHandle>,
  readout: DataWindowReadout | null,
): Record<string, IndicatorDiagnostic> {
  const next: Record<string, IndicatorDiagnostic> = {};
  for (const config of configs) {
    const handle = handles.get(config.id);
    const existing = previous[config.id];
    if (handle === undefined) {
      continue;
    }
    next[config.id] = {
      present: existing?.present ?? true,
      seriesCount: existing?.seriesCount ?? 0,
      paneId: existing?.paneId ?? null,
      paneKind: existing?.paneKind ?? null,
      values: config.hidden
        ? []
        : groupRowsForIndicator(config.type, handle, readout),
    };
  }
  return next;
}

const PANEL_TITLES: Readonly<Record<ChartWorkspacePanelId, string>> = {
  watchlist: "Watchlist",
  data: "Data Window",
  news: "News",
  objects: "Object Tree",
};

interface DrawingUiState {
  readonly tool: string | null;
  readonly mode: DrawingMode;
  readonly snap: ChartWorkspaceMagnetMode;
  readonly stay: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly drawings: readonly SerializedDrawing[];
}

const INITIAL_DRAWING_UI_STATE: DrawingUiState = {
  tool: null,
  mode: null,
  snap: "off",
  stay: false,
  canUndo: false,
  canRedo: false,
  drawings: [],
};

type VelaSurfaceState = "mounting" | "ready" | "error";

export interface ChartWorkspaceSurfaceProps {
  readonly variant?: "single" | "grid";
  readonly cellId?: string;
  readonly isActive?: boolean;
  readonly onActivate?: () => void;
  readonly toolbarHost?: HTMLElement | null;
  readonly panelHost?: HTMLElement | null;
  readonly feedHub?: ChartFeedHub;
  readonly initialSnapshot: ChartHistoryResponse;
  readonly snapshot: ChartHistoryResponse;
  readonly rangePreset: ChartRangePreset;
  readonly theme: ChartTheme;
  readonly streamState: ChartStreamUiState;
  readonly controls: ReactNode;
  readonly workspace: ChartWorkspaceState;
  readonly chartAnnotations?: QuantChartAnnotations | null;
  readonly backtestResult?: BacktestResult | null;
  readonly onClearBacktestMarkers?: () => void;
  readonly quantOpen?: boolean;
  readonly onToggleQuant?: () => void;
  readonly saveState: ChartWorkspaceSaveState;
  readonly persistenceNotice: ChartWorkspacePersistenceNotice | null;
  readonly csrfToken?: string;
  readonly onRefreshSession?: () => Promise<void>;
  readonly onWorkspaceChange: (
    mutator: (current: ChartWorkspaceState) => ChartWorkspaceState,
  ) => void;
  readonly onSelectSymbolFromPanel: (symbol: string) => void;
  readonly onSnapshot: (next: ChartHistoryResponse) => void;
  readonly onStreamState: (state: ChartStreamUiState) => void;
}

export function ChartWorkspaceSurface({
  variant = "single",
  cellId,
  isActive = true,
  onActivate,
  toolbarHost = null,
  panelHost = null,
  feedHub,
  initialSnapshot,
  snapshot,
  rangePreset,
  theme,
  streamState,
  controls,
  workspace,
  chartAnnotations = null,
  backtestResult = null,
  onClearBacktestMarkers,
  quantOpen = false,
  onToggleQuant,
  saveState,
  persistenceNotice,
  csrfToken,
  onRefreshSession,
  onWorkspaceChange,
  onSelectSymbolFromPanel,
  onSnapshot,
  onStreamState,
}: ChartWorkspaceSurfaceProps): ReactElement {
  const containerRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<VelaWorkspace | null>(null);
  const themeRef = useRef(theme);
  const onSnapshotRef = useRef(onSnapshot);
  const onStreamStateRef = useRef(onStreamState);
  const onWorkspaceChangeRef = useRef(onWorkspaceChange);
  const workspaceDataRef = useRef(workspace);
  const surfaceStateRef = useRef<VelaSurfaceState>("mounting");
  const handleByConfigIdRef = useRef(new Map<string, IndicatorHandle>());
  const configIdByHandleIdRef = useRef(new Map<string, string>());
  const restoringRef = useRef(false);
  const applyingAnnotationsRef = useRef(false);
  const annotationDrawingIdsRef = useRef(new Map<string, string>());
  const knownAnnotationDrawingIdsRef = useRef(new Set<string>());
  const applyingBacktestRef = useRef(false);
  const backtestDrawingIdsRef = useRef(new Map<string, string>());
  const knownBacktestDrawingIdsRef = useRef(new Set<string>());
  const lastDrawingsJsonRef = useRef<string | null>(null);
  const selectedIdsRef = useRef<readonly string[]>([]);
  const refreshAllRef = useRef<() => void>(() => undefined);
  const refreshReadoutRef = useRef<() => void>(() => undefined);
  const refreshTimersRef = useRef<Set<number>>(new Set());
  onSnapshotRef.current = onSnapshot;
  onStreamStateRef.current = onStreamState;
  onWorkspaceChangeRef.current = onWorkspaceChange;
  workspaceDataRef.current = workspace;

  const [surfaceState, setSurfaceState] = useState<VelaSurfaceState>("mounting");
  surfaceStateRef.current = surfaceState;
  const [failure, setFailure] = useState<string | null>(null);
  const [readout, setReadout] = useState<DataWindowReadout | null>(null);
  const [crosshairTime, setCrosshairTime] = useState<number | null>(null);
  const [diagnostics, setDiagnostics] = useState<
    Record<string, IndicatorDiagnostic>
  >({});
  const [drawingUi, setDrawingUi] = useState<DrawingUiState>(
    INITIAL_DRAWING_UI_STATE,
  );
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [paneCount, setPaneCount] = useState(0);
  const [indicatorPanelOpen, setIndicatorPanelOpen] = useState(false);
  const [indicatorType, setIndicatorType] =
    useState<ChartWorkspaceIndicatorType>("sma");
  const [indicatorNotice, setIndicatorNotice] = useState<string | null>(null);
  const [annotationUi, setAnnotationUi] = useState<ChartAnnotationUiState>(
    EMPTY_CHART_ANNOTATION_UI_STATE,
  );

  const scheduleRefresh = useCallback((delayMs = 0): void => {
    const timer = window.setTimeout(() => {
      refreshTimersRef.current.delete(timer);
      refreshAllRef.current();
    }, delayMs);
    refreshTimersRef.current.add(timer);
  }, []);

  useEffect(() => {
    return () => {
      for (const timer of refreshTimersRef.current) {
        window.clearTimeout(timer);
      }
      refreshTimersRef.current.clear();
    };
  }, []);

  const refreshReadoutOnly = useCallback((): void => {
    const chart = workspaceRef.current?.chart;
    if (chart === undefined) {
      return;
    }
    const nextReadout = readChartReadout(chart);
    setReadout(nextReadout);
    setDiagnostics((previous) =>
      updateDiagnosticValues(
        previous,
        workspaceDataRef.current.indicators,
        handleByConfigIdRef.current,
        nextReadout,
      ),
    );
  }, []);
  refreshReadoutRef.current = refreshReadoutOnly;

  const refreshAll = useCallback((): void => {
    const chart = workspaceRef.current?.chart;
    if (chart === undefined) {
      return;
    }
    const nextReadout = readChartReadout(chart);
    const nextPaned = readChartPanes(chart);
    const nextInspect = readChartInspect(chart);
    const drawings = chart.drawings.all();
    const validIds = new Set(drawings.map((drawing) => drawing.id));
    const nextSelected = selectedIdsRef.current.filter((id) => validIds.has(id));
    if (nextSelected.length !== selectedIdsRef.current.length) {
      selectedIdsRef.current = nextSelected;
      setSelectedIds(nextSelected);
    }
    setReadout(nextReadout);
    setPaneCount(nextPaned.length);
    setDiagnostics(
      buildIndicatorDiagnostics(
        workspaceDataRef.current.indicators,
        handleByConfigIdRef.current,
        nextReadout,
        nextInspect,
        nextPaned,
      ),
    );
    setDrawingUi({
      tool: chart.drawings.getTool(),
      mode: chart.drawings.getMode(),
      snap: chart.drawings.getSnapMode(),
      stay: chart.drawings.getStayMode(),
      canUndo: chart.drawings.canUndo(),
      canRedo: chart.drawings.canRedo(),
      drawings,
    });
  }, []);
  refreshAllRef.current = refreshAll;

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) {
      return;
    }
    let disposed = false;
    let workspace: VelaWorkspace | null = null;
    const unsubs: Array<() => void> = [];
    const chartSymbol = initialSnapshot.symbol;
    const initialWorkspaceState = workspaceDataRef.current;
    try {
      const provider = createChartHistoryProvider({
        initialSnapshot,
        rangePreset,
        ...(feedHub === undefined ? {} : { hub: feedHub }),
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
        topbar: { left: [], right: [] },
        bottombar: false,
        statusline: false,
        watermark: false,
        volume: false,
        drawingToolbar: false,
        symbolMenuFromKey: false,
      });
      workspaceRef.current = workspace;
      const chart = workspace.chart;

      const persistDrawings = (): void => {
        const currentChart = workspaceRef.current?.chart;
        if (
          currentChart === undefined ||
          restoringRef.current ||
          applyingAnnotationsRef.current ||
          applyingBacktestRef.current
        ) {
          return;
        }
        const raw = currentChart.drawings.toJSON();
        const document = toWorkspaceDrawingsDocument({
          version: 1,
          drawings: raw.drawings.filter(
            (drawing) =>
              !knownAnnotationDrawingIdsRef.current.has(drawing.id) &&
              !knownBacktestDrawingIdsRef.current.has(drawing.id),
          ),
          ...(raw.groups === undefined ? {} : { groups: raw.groups }),
        });
        const serialized = JSON.stringify(document);
        if (serialized === lastDrawingsJsonRef.current) {
          return;
        }
        lastDrawingsJsonRef.current = serialized;
        onWorkspaceChangeRef.current((previous) => {
          const drawingsBySymbol = pruneDrawingsBySymbol(
            { ...previous.drawingsBySymbol, [chartSymbol]: document },
            chartSymbol,
          );
          return { ...previous, drawingsBySymbol };
        });
      };

      const onReadoutEvent = (): void => {
        refreshAllRef.current();
      };

      const onIndicatorInputs = (payload: { readonly id: string }): void => {
        refreshAllRef.current();
        if (restoringRef.current) {
          return;
        }
        const configId = configIdByHandleIdRef.current.get(payload.id);
        if (configId === undefined) {
          return;
        }
        const handle = handleByConfigIdRef.current.get(configId);
        if (handle === undefined) {
          return;
        }
        const inputs = sanitizeIndicatorInputs(handle.inputValues());
        onWorkspaceChangeRef.current((previous) => {
          const index = previous.indicators.findIndex(
            (indicator) => indicator.id === configId,
          );
          const current = previous.indicators[index];
          if (current === undefined || inputsEqual(current.inputs, inputs)) {
            return previous;
          }
          const indicators = [...previous.indicators];
          indicators[index] = { ...current, inputs };
          return { ...previous, indicators };
        });
      };

      const onIndicatorVisibility = (payload: {
        readonly id: string;
        readonly visible: boolean;
      }): void => {
        refreshAllRef.current();
        if (restoringRef.current) {
          return;
        }
        const configId = configIdByHandleIdRef.current.get(payload.id);
        if (configId === undefined) {
          return;
        }
        const hidden = !payload.visible;
        onWorkspaceChangeRef.current((previous) => {
          const current = previous.indicators.find(
            (indicator) => indicator.id === configId,
          );
          if (current === undefined || current.hidden === hidden) {
            return previous;
          }
          return {
            ...previous,
            indicators: previous.indicators.map((indicator) =>
              indicator.id === configId
                ? { ...indicator, hidden }
                : indicator,
            ),
          };
        });
      };

      const onIndicatorRemoved = (payload: { readonly id: string }): void => {
        refreshAllRef.current();
        if (restoringRef.current) {
          return;
        }
        const configId = configIdByHandleIdRef.current.get(payload.id);
        if (configId === undefined) {
          return;
        }
        handleByConfigIdRef.current.delete(configId);
        configIdByHandleIdRef.current.delete(payload.id);
        onWorkspaceChangeRef.current((previous) =>
          previous.indicators.some((indicator) => indicator.id === configId)
            ? {
                ...previous,
                indicators: previous.indicators.filter(
                  (indicator) => indicator.id !== configId,
                ),
              }
            : previous,
        );
      };

      const onIndicatorStructure = (): void => {
        refreshAllRef.current();
      };

      const onDrawingChanged = (): void => {
        refreshAllRef.current();
        persistDrawings();
      };

      const onDrawingSelected = (payload: {
        readonly ids?: readonly string[];
      }): void => {
        const ids = [...(payload.ids ?? [])];
        selectedIdsRef.current = ids;
        setSelectedIds(ids);
        refreshAllRef.current();
      };

      const onDrawingSnap = (payload: { readonly mode: SnapMode }): void => {
        refreshAllRef.current();
        if (restoringRef.current) {
          return;
        }
        onWorkspaceChangeRef.current((previous) =>
          previous.drawingTools.magnet === payload.mode
            ? previous
            : {
                ...previous,
                drawingTools: {
                  ...previous.drawingTools,
                  magnet: payload.mode,
                },
              },
        );
      };

      const onDrawingStay = (payload: { readonly on: boolean }): void => {
        refreshAllRef.current();
        if (restoringRef.current) {
          return;
        }
        onWorkspaceChangeRef.current((previous) =>
          previous.drawingTools.stay === payload.on
            ? previous
            : {
                ...previous,
                drawingTools: {
                  ...previous.drawingTools,
                  stay: payload.on,
                },
              },
        );
      };

      const onDrawingModeChanged = (): void => {
        refreshAllRef.current();
      };

      const onCrosshair = (event: {
        readonly time: number | null;
      }): void => {
        setCrosshairTime(event.time ?? null);
        refreshReadoutRef.current();
      };

      unsubs.push(
        chart.on("load:end", onReadoutEvent),
        chart.on("bar", onReadoutEvent),
        chart.on("pane:changed", onReadoutEvent),
        chart.on("market:changed", onReadoutEvent),
        chart.on("indicator:added", onIndicatorStructure),
        chart.on("indicator:inputs", onIndicatorInputs),
        chart.on("indicator:visibility", onIndicatorVisibility),
        chart.on("indicator:removed", onIndicatorRemoved),
        chart.on("indicator:moved", onIndicatorStructure),
        chart.on("drawing:created", onDrawingChanged),
        chart.on("drawing:edited", onDrawingChanged),
        chart.on("drawing:removed", onDrawingChanged),
        chart.on("drawing:history", onDrawingChanged),
        chart.on("drawing:replaced", onDrawingChanged),
        chart.on("drawing:groups", onDrawingChanged),
        chart.on("drawing:selected", onDrawingSelected),
        chart.on("drawing:snap", onDrawingSnap),
        chart.on("drawing:stay", onDrawingStay),
        chart.on("drawing:tool", onDrawingModeChanged),
        chart.on("drawing:mode", onDrawingModeChanged),
        chart.renderer.onCrosshairMove(onCrosshair),
      );

      void chart
        .ready()
        .then(() => {
          if (disposed) {
            return;
          }
          restoringRef.current = true;
          try {
            for (const config of initialWorkspaceState.indicators) {
              const descriptor = getNativeIndicator(config.type);
              if (descriptor === undefined) {
                continue;
              }
              const handle = chart.addNativeIndicator(config.type, {
                inputs: config.inputs,
              });
              if (handle.nativeType !== config.type) {
                continue;
              }
              handleByConfigIdRef.current.set(config.id, handle);
              configIdByHandleIdRef.current.set(handle.id, config.id);
              if (config.hidden) {
                handle.setVisible(false);
              }
            }
            const persistedDrawings =
              initialWorkspaceState.drawingsBySymbol[chartSymbol];
            if (persistedDrawings !== undefined) {
              chart.drawings.fromJSON(persistedDrawings);
            }
            chart.drawings.setSnapMode(
              initialWorkspaceState.drawingTools.magnet,
            );
            chart.drawings.setStayMode(initialWorkspaceState.drawingTools.stay);
            lastDrawingsJsonRef.current = JSON.stringify(
              toWorkspaceDrawingsDocument(chart.drawings.toJSON()),
            );
            selectedIdsRef.current = [];
            setSelectedIds([]);
          } finally {
            restoringRef.current = false;
          }
          refreshAllRef.current();
          setSurfaceState("ready");
          scheduleRefresh(80);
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
      for (const unsubscribe of unsubs) {
        try {
          unsubscribe();
        } catch {
          // Vela subscriptions are best-effort during route transitions.
        }
      }
      unsubs.length = 0;
      workspaceRef.current = null;
      handleByConfigIdRef.current.clear();
      configIdByHandleIdRef.current.clear();
      restoringRef.current = false;
      applyingAnnotationsRef.current = false;
      annotationDrawingIdsRef.current.clear();
      knownAnnotationDrawingIdsRef.current.clear();
      applyingBacktestRef.current = false;
      backtestDrawingIdsRef.current.clear();
      knownBacktestDrawingIdsRef.current.clear();
      try {
        workspace?.destroy();
      } catch {
        // Vela cleanup is best-effort during route transitions.
      }
    };
  }, [feedHub, initialSnapshot, rangePreset, scheduleRefresh]);

  useEffect(() => {
    const workspaceInstance = workspaceRef.current;
    if (workspaceInstance === null) {
      return;
    }
    try {
      workspaceInstance.setTheme(chartheartVelaTheme(theme));
    } catch {
      setSurfaceState("error");
      setFailure("The Vela chart theme could not be applied.");
    }
  }, [theme]);

  useEffect(() => {
    setAnnotationUi((previous) =>
      synchronizeAnnotationState(previous, chartAnnotations, {
        symbol: snapshot.symbol,
        timeframe: snapshot.timeframe,
        rangePreset: snapshot.coverage.rangePreset ?? rangePreset,
      }),
    );
  }, [
    chartAnnotations,
    snapshot.symbol,
    snapshot.timeframe,
    snapshot.coverage.rangePreset,
    rangePreset,
  ]);

  useEffect(() => {
    const workspaceInstance = workspaceRef.current;
    if (workspaceInstance === null || surfaceState !== "ready") {
      return;
    }
    const chart = workspaceInstance.chart;
    const visible = visibleChartAnnotations(annotationUi);
    applyingAnnotationsRef.current = true;
    try {
      let existingDrawingIds = new Set<string>();
      try {
        existingDrawingIds = new Set(
          chart.drawings.all().map((drawing) => drawing.id),
        );
      } catch {
        existingDrawingIds = new Set<string>();
      }
      for (const [annotationId, drawingId] of [
        ...annotationDrawingIdsRef.current.entries(),
      ]) {
        if (!existingDrawingIds.has(drawingId)) {
          annotationDrawingIdsRef.current.delete(annotationId);
          continue;
        }
        if (!visible.some((annotation) => annotation.id === annotationId)) {
          try {
            chart.drawings.remove(drawingId);
          } catch {
            // Annotation overlay was already removed.
          }
          annotationDrawingIdsRef.current.delete(annotationId);
        }
      }
      const activeDrawingIds = new Set(
        annotationDrawingIdsRef.current.values(),
      );
      for (const drawingId of knownAnnotationDrawingIdsRef.current) {
        if (!activeDrawingIds.has(drawingId) && existingDrawingIds.has(drawingId)) {
          try {
            chart.drawings.remove(drawingId);
          } catch {
            // Restored stale annotation overlay was already removed.
          }
        }
      }
      for (const annotation of visible) {
        if (annotationDrawingIdsRef.current.has(annotation.id)) {
          continue;
        }
        const spec = toVelaAnnotationDrawing(annotation);
        if (spec === null) {
          continue;
        }
        try {
          const drawing = chart.drawings.add(spec.type, {
            anchors: spec.anchors.map((anchor) => ({
              time: anchor.time,
              price: anchor.price,
            })),
            style: spec.style,
            text: spec.text,
            ...(spec.props === undefined ? {} : { props: { ...spec.props } }),
          });
          if (drawing !== null) {
            annotationDrawingIdsRef.current.set(annotation.id, drawing.id);
            knownAnnotationDrawingIdsRef.current.add(drawing.id);
          }
        } catch {
          // The renderer drawing surface is unavailable; the accessible list
          // still shows the validated overlay specs.
        }
      }
    } finally {
      applyingAnnotationsRef.current = false;
    }
    scheduleRefresh(0);
  }, [annotationUi, surfaceState, scheduleRefresh]);

  useEffect(() => {
    const workspaceInstance = workspaceRef.current;
    if (workspaceInstance === null || surfaceState !== "ready") {
      return;
    }
    const chart = workspaceInstance.chart;
    const markerDocument =
      backtestResult === null ? null : buildBacktestChartMarkers(backtestResult);
    const markers = markerDocument?.markers ?? [];
    applyingBacktestRef.current = true;
    try {
      let existingDrawingIds = new Set<string>();
      try {
        existingDrawingIds = new Set(
          chart.drawings.all().map((drawing) => drawing.id),
        );
      } catch {
        existingDrawingIds = new Set<string>();
      }
      for (const [markerKey, drawingId] of [
        ...backtestDrawingIdsRef.current.entries(),
      ]) {
        if (!existingDrawingIds.has(drawingId)) {
          backtestDrawingIdsRef.current.delete(markerKey);
          continue;
        }
        if (!markers.some((marker) => marker.key === markerKey)) {
          try {
            chart.drawings.remove(drawingId);
          } catch {
            // Backtest marker overlay was already removed.
          }
          backtestDrawingIdsRef.current.delete(markerKey);
        }
      }
      const activeDrawingIds = new Set(
        backtestDrawingIdsRef.current.values(),
      );
      for (const drawingId of knownBacktestDrawingIdsRef.current) {
        if (!activeDrawingIds.has(drawingId) && existingDrawingIds.has(drawingId)) {
          try {
            chart.drawings.remove(drawingId);
          } catch {
            // Stale restored backtest marker was already removed.
          }
        }
      }
      for (const marker of markers) {
        if (backtestDrawingIdsRef.current.has(marker.key)) {
          continue;
        }
        if (!Number.isFinite(marker.anchor.price)) {
          continue;
        }
        try {
          const drawing = chart.drawings.add(marker.type, {
            anchors: [
              { time: marker.anchor.time, price: marker.anchor.price },
            ],
            style: {
              lineColor: marker.color,
              lineWidth: 1,
              lineStyle: "solid",
            },
            text: {
              value: marker.label,
              color: marker.color,
              size: "small",
              hAlign: "left",
              vAlign: "top",
            },
          });
          if (drawing !== null) {
            backtestDrawingIdsRef.current.set(marker.key, drawing.id);
            knownBacktestDrawingIdsRef.current.add(drawing.id);
          }
        } catch {
          // The renderer drawing surface is unavailable; the accessible bar
          // still lists the authoritative server trades.
        }
      }
    } finally {
      applyingBacktestRef.current = false;
    }
    scheduleRefresh(0);
  }, [backtestResult, surfaceState, scheduleRefresh]);

  const getReadyChart = (): VelaWorkspace["chart"] | null => {
    const workspaceInstance = workspaceRef.current;
    if (
      workspaceInstance === null ||
      surfaceStateRef.current !== "ready"
    ) {
      return null;
    }
    return workspaceInstance.chart;
  };

  const addIndicator = (type: ChartWorkspaceIndicatorType): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    if (getNativeIndicator(type) === undefined) {
      setIndicatorNotice(
        `${type} is not available in this Vela build; no indicator was added.`,
      );
      return;
    }
    const currentState = workspaceDataRef.current;
    if (currentState.indicators.some((indicator) => indicator.type === type)) {
      setIndicatorNotice(`${type} is already on the chart.`);
      return;
    }
    try {
      const handle = chart.addNativeIndicator(type);
      if (handle.nativeType !== type) {
        try {
          handle.remove();
        } catch {
          // Fail-soft handle cleanup.
        }
        setIndicatorNotice(
          `${type} could not be added on this chart; no indicator was added.`,
        );
        return;
      }
      const existingIds = new Set(
        currentState.indicators.map((indicator) => indicator.id),
      );
      let counter = currentState.indicators.length + 1;
      let id = `ind-${String(counter)}`;
      while (existingIds.has(id)) {
        counter += 1;
        id = `ind-${String(counter)}`;
      }
      const inputs = sanitizeIndicatorInputs(handle.inputValues());
      handleByConfigIdRef.current.set(id, handle);
      configIdByHandleIdRef.current.set(handle.id, id);
      setIndicatorNotice(null);
      onWorkspaceChangeRef.current((previous) => {
        if (
          previous.indicators.some(
            (indicator) =>
              indicator.id === id || indicator.type === type,
          )
        ) {
          return previous;
        }
        return {
          ...previous,
          indicators: [
            ...previous.indicators,
            { id, type, inputs, hidden: false },
          ],
        };
      });
      const presentTypes = new Set([
        ...currentState.indicators.map((indicator) => indicator.type),
        type,
      ]);
      const nextType = CHART_INDICATOR_CATALOG.find(
        (entry) => !presentTypes.has(entry.type),
      );
      if (nextType !== undefined) {
        setIndicatorType(nextType.type);
      }
      scheduleRefresh(0);
      scheduleRefresh(80);
    } catch {
      setIndicatorNotice(
        `${type} could not be added on this chart; no indicator was added.`,
      );
    }
  };

  const removeIndicator = (id: string): void => {
    const currentState = workspaceDataRef.current;
    const config = currentState.indicators.find(
      (indicator) => indicator.id === id,
    );
    if (config === undefined) {
      return;
    }
    const handle = handleByConfigIdRef.current.get(id);
    handleByConfigIdRef.current.delete(id);
    if (handle !== undefined) {
      configIdByHandleIdRef.current.delete(handle.id);
      try {
        handle.remove();
      } catch {
        // Indicator is already gone.
      }
    }
    onWorkspaceChangeRef.current((previous) => ({
      ...previous,
      indicators: previous.indicators.filter(
        (indicator) => indicator.id !== id,
      ),
    }));
    setIndicatorType(config.type);
    setIndicatorNotice(null);
    scheduleRefresh(0);
    scheduleRefresh(80);
  };

  const toggleIndicatorHidden = (id: string): void => {
    const config = workspaceDataRef.current.indicators.find(
      (indicator) => indicator.id === id,
    );
    const handle = handleByConfigIdRef.current.get(id);
    if (config === undefined || handle === undefined) {
      return;
    }
    const hidden = !config.hidden;
    onWorkspaceChangeRef.current((previous) => ({
      ...previous,
      indicators: previous.indicators.map((indicator) =>
        indicator.id === id ? { ...indicator, hidden } : indicator,
      ),
    }));
    try {
      handle.setVisible(!hidden);
    } catch {
      setIndicatorNotice("Indicator visibility could not be changed.");
    }
    scheduleRefresh(0);
    scheduleRefresh(80);
  };

  const changeIndicatorInput = (
    id: string,
    key: string,
    value: InputValue,
  ): void => {
    const handle = handleByConfigIdRef.current.get(id);
    if (handle === undefined) {
      return;
    }
    try {
      handle.setInput(key, value);
    } catch {
      setIndicatorNotice(`Parameter ${key} was rejected by the indicator.`);
      return;
    }
    const inputs = sanitizeIndicatorInputs(handle.inputValues());
    onWorkspaceChangeRef.current((previous) => {
      const current = previous.indicators.find(
        (indicator) => indicator.id === id,
      );
      if (current === undefined || inputsEqual(current.inputs, inputs)) {
        return previous;
      }
      return {
        ...previous,
        indicators: previous.indicators.map((indicator) =>
          indicator.id === id ? { ...indicator, inputs } : indicator,
        ),
      };
    });
    scheduleRefresh(0);
    scheduleRefresh(80);
  };

  const selectTool = (tool: string | null): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    try {
      if (tool === null) {
        chart.drawings.setTool(null);
        chart.drawings.setMode(null);
      } else {
        const current = chart.drawings.getTool();
        chart.drawings.setTool(current === tool ? null : tool);
      }
    } catch {
      // Renderer drawing surface is unavailable.
    }
    scheduleRefresh(0);
  };

  const toggleMeasure = (): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    try {
      chart.drawings.setMode(
        chart.drawings.getMode() === "measure" ? null : "measure",
      );
    } catch {
      // Renderer drawing surface is unavailable.
    }
    scheduleRefresh(0);
  };

  const cycleMagnet = (): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    const next = nextMagnetMode(chart.drawings.getSnapMode());
    try {
      chart.drawings.setSnapMode(next);
    } catch {
      return;
    }
    onWorkspaceChangeRef.current((previous) =>
      previous.drawingTools.magnet === next
        ? previous
        : {
            ...previous,
            drawingTools: { ...previous.drawingTools, magnet: next },
          },
    );
    scheduleRefresh(0);
  };

  const toggleStay = (): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    const next = !chart.drawings.getStayMode();
    try {
      chart.drawings.setStayMode(next);
    } catch {
      return;
    }
    onWorkspaceChangeRef.current((previous) =>
      previous.drawingTools.stay === next
        ? previous
        : {
            ...previous,
            drawingTools: { ...previous.drawingTools, stay: next },
          },
    );
    scheduleRefresh(0);
  };

  const undoDrawing = (): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    try {
      chart.drawings.undo();
    } catch {
      // Nothing to undo.
    }
    scheduleRefresh(0);
  };

  const redoDrawing = (): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    try {
      chart.drawings.redo();
    } catch {
      // Nothing to redo.
    }
    scheduleRefresh(0);
  };

  const selectDrawing = (id: string): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    try {
      chart.drawings.select(id);
    } catch {
      // Drawing may have been removed.
    }
    scheduleRefresh(0);
  };

  const toggleDrawingVisibility = (id: string): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    const drawing = chart.drawings
      .all()
      .find((entry) => entry.id === id);
    if (drawing === undefined) {
      return;
    }
    try {
      chart.drawings.show(id, !drawing.visible);
    } catch {
      // Drawing may have been removed.
    }
    scheduleRefresh(0);
  };

  const toggleDrawingLock = (id: string): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    const drawing = chart.drawings
      .all()
      .find((entry) => entry.id === id);
    if (drawing === undefined) {
      return;
    }
    try {
      chart.drawings.lock(id, !drawing.locked);
    } catch {
      // Drawing may have been removed.
    }
    scheduleRefresh(0);
  };

  const updateDrawing = (
    id: string,
    patch: {
      readonly lineColor?: string;
      readonly lineWidth?: number;
      readonly text?: string;
    },
  ): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    const drawing = chart.drawings
      .all()
      .find((entry) => entry.id === id);
    if (drawing === undefined) {
      return;
    }
    const nextStyle = {
      ...drawing.style,
      ...(patch.lineColor === undefined ? {} : { lineColor: patch.lineColor }),
      ...(patch.lineWidth === undefined ? {} : { lineWidth: patch.lineWidth }),
    };
    const nextText =
      patch.text === undefined
        ? undefined
        : {
            ...(drawing.text ?? {
              value: "",
              size: "normal" as const,
              hAlign: "left" as const,
              vAlign: "top" as const,
            }),
            value: patch.text,
          };
    try {
      chart.drawings.update(id, {
        style: nextStyle,
        ...(nextText === undefined ? {} : { text: nextText }),
      });
    } catch {
      // Drawing may have been removed.
    }
    scheduleRefresh(0);
  };

  const removeDrawing = (id: string): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    try {
      chart.drawings.remove(id);
    } catch {
      // Drawing may have been removed.
    }
    scheduleRefresh(0);
  };

  const clearDrawings = (): void => {
    const chart = getReadyChart();
    if (chart === null) {
      return;
    }
    try {
      chart.drawings.clear();
    } catch {
      // Nothing to clear.
    }
    scheduleRefresh(0);
  };

  const togglePanel = (panel: ChartWorkspacePanelId): void => {
    onWorkspaceChangeRef.current((previous) => ({
      ...previous,
      panel: previous.panel === panel ? null : panel,
    }));
  };

  const closePanel = (): void => {
    onWorkspaceChangeRef.current((previous) =>
      previous.panel === null ? previous : { ...previous, panel: null },
    );
  };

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

  const selectedBar =
    crosshairTime === null
      ? undefined
      : snapshot.bars.find((bar) => bar.timestampMs === crosshairTime);
  const activeBar: ChartBar | null = selectedBar ?? latest ?? null;
  const visibleAnnotations = visibleChartAnnotations(annotationUi);
  const handleRemoveAnnotation = (annotationId: string): void => {
    setAnnotationUi((previous) => removeChartAnnotation(previous, annotationId));
  };
  const handleClearAnnotations = (): void => {
    setAnnotationUi((previous) => clearChartAnnotations(previous));
  };
  const handleUndoAnnotation = (): void => {
    setAnnotationUi((previous) => undoChartAnnotationRemoval(previous));
  };
  const drawingSummaries: ChartDrawingSummary[] =
    drawingUi.drawings.map(toDrawingSummary);
  const activePanel = workspace.panel;
  const sidePanelTitle =
    activePanel === null ? null : PANEL_TITLES[activePanel];

  const chooseIndicatorType = (type: ChartWorkspaceIndicatorType): void => {
    setIndicatorType(type);
    setIndicatorNotice(null);
  };

  const surfaceTestId =
    variant === "grid" && cellId !== undefined
      ? `chart-${cellId}`
      : "chart-workspace";
  const footerTestId =
    variant === "grid" && cellId !== undefined
      ? `chart-${cellId}-attribution`
      : "chart-attribution";
  const dataAttributionTestId =
    variant === "grid" && cellId !== undefined
      ? `chart-${cellId}-data-attribution`
      : "chart-data-attribution";

  const toolbarAndIndicator = (
    <>
      <ChartWorkspaceToolbar
        layout={workspace.layout}
        chartReady={surfaceState === "ready"}
        activeTool={drawingUi.tool}
        drawingMode={drawingUi.mode}
        snapMode={drawingUi.snap}
        stayMode={drawingUi.stay}
        canUndo={drawingUi.canUndo}
        canRedo={drawingUi.canRedo}
        indicatorPanelOpen={indicatorPanelOpen}
        activePanel={activePanel}
        quantOpen={quantOpen}
        saveState={saveState}
        persistenceNotice={persistenceNotice?.message ?? null}
        persistenceNoticeKind={persistenceNotice?.kind ?? "info"}
        {...(onToggleQuant === undefined ? {} : { onToggleQuant })}
        onToggleIndicatorPanel={() => setIndicatorPanelOpen((open) => !open)}
        onSelectTool={selectTool}
        onToggleMeasure={toggleMeasure}
        onCycleMagnet={cycleMagnet}
        onToggleStay={toggleStay}
        onUndo={undoDrawing}
        onRedo={redoDrawing}
        onTogglePanel={togglePanel}
      />
      {indicatorPanelOpen ? (
        <ChartIndicatorPanel
          configs={workspace.indicators}
          selectedType={indicatorType}
          diagnostics={diagnostics}
          notice={indicatorNotice}
          onSelectType={chooseIndicatorType}
          onAdd={addIndicator}
          onRemove={removeIndicator}
          onToggleHidden={toggleIndicatorHidden}
          onInputChange={changeIndicatorInput}
        />
      ) : null}
    </>
  );

  const sidePanelElement =
    activePanel === null || sidePanelTitle === null ? null : (
      <aside
        id="chart-side-panel"
        className="charts-side-panel"
        data-testid="chart-side-panel"
        data-panel={activePanel}
        aria-label={`${sidePanelTitle} panel`}
      >
        <header className="charts-side-panel-head">
          <h2>{sidePanelTitle}</h2>
          <button
            type="button"
            className="btn btn-sm"
            data-testid="chart-panel-close"
            aria-label={`Close ${sidePanelTitle} panel`}
            onClick={closePanel}
          >
            Close
          </button>
        </header>
        <div className="charts-side-panel-body">
          {activePanel === "watchlist" ? (
            <ChartWatchlistPanel
              {...(csrfToken === undefined ? {} : { csrfToken })}
              selectedSymbol={workspace.watchlist.selectedSymbol}
              onSelectedSymbolChange={(symbol) => {
                onWorkspaceChangeRef.current((previous) =>
                  previous.watchlist.selectedSymbol === symbol
                    ? previous
                    : {
                        ...previous,
                        watchlist: { selectedSymbol: symbol },
                      },
                );
              }}
              onSelectChartSymbol={(symbol) => onSelectSymbolFromPanel(symbol)}
              {...(onRefreshSession === undefined
                ? {}
                : { onRefreshSession })}
            />
          ) : activePanel === "data" ? (
            activeBar === null ? null : (
              <ChartDataWindowPanel
                snapshot={snapshot}
                activeBar={activeBar}
                readout={readout}
                crosshairTime={crosshairTime}
              />
            )
          ) : activePanel === "news" ? (
            <ChartNewsPanel
              {...(onRefreshSession === undefined
                ? {}
                : { onRefreshSession })}
            />
          ) : (
            <ChartObjectTreePanel
              drawings={drawingSummaries}
              selectedIds={selectedIds}
              onSelect={selectDrawing}
              onToggleVisibility={toggleDrawingVisibility}
              onToggleLock={toggleDrawingLock}
              onUpdate={updateDrawing}
              onRemove={removeDrawing}
              onClear={clearDrawings}
            />
          )}
        </div>
      </aside>
    );

  const gridChrome =
    variant === "grid" && isActive && toolbarHost !== null
      ? createPortal(toolbarAndIndicator, toolbarHost)
      : null;
  const gridSidePanel =
    variant === "grid" && isActive && panelHost !== null && sidePanelElement !== null
      ? createPortal(sidePanelElement, panelHost)
      : null;

  return (
    <div
      className={
        variant === "grid"
          ? "charts-workspace charts-grid-cell-surface"
          : "charts-workspace"
      }
      data-testid={surfaceTestId}
      data-chart-state="ready"
      data-cell-id={cellId ?? ""}
      data-cell-active={String(isActive)}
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
      data-workspace-layout={workspace.layout}
      data-workspace-panel={activePanel ?? ""}
      data-workspace-indicator-count={String(workspace.indicators.length)}
      data-workspace-drawing-count={String(
        workspace.drawingsBySymbol[snapshot.symbol]?.drawings.length ?? 0,
      )}
      data-quant-annotation-count={String(visibleAnnotations.length)}
      data-quant-annotation-total={String(
        annotationUi.document?.annotations.length ?? 0,
      )}
      data-server-backtest-id={backtestResult?.backtestId ?? ""}
      data-server-backtest-marker-count={String(
        backtestResult === null
          ? 0
          : buildBacktestChartMarkers(backtestResult).markers.length,
      )}
      onPointerDownCapture={onActivate}
      onFocusCapture={onActivate}
    >
      {controls}
      {variant === "single" ? toolbarAndIndicator : gridChrome}

      <div className="charts-main-layout">
        <div className="charts-main-column">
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
                <span className="badge" data-testid="chart-legend-venue">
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
              className={streamProblem ? "badge badge-warn" : "badge badge-up"}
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
          <ChartAnnotationsBar
            state={annotationUi}
            onRemove={handleRemoveAnnotation}
            onClear={handleClearAnnotations}
            onUndo={handleUndoAnnotation}
          />
          {backtestResult === null ? null : (
            <ChartBacktestBar
              result={backtestResult}
              onClear={onClearBacktestMarkers ?? (() => undefined)}
            />
          )}
          <div
            ref={containerRef}
            className="charts-vela-host"
            data-testid={variant === "grid" ? `vela-workspace-${cellId ?? "cell"}` : "vela-workspace"}
            data-vela-state={failure === null ? surfaceState : "error"}
            data-chart-theme={theme}
            data-tool={drawingUi.tool ?? ""}
            data-mode={drawingUi.mode ?? ""}
            data-snap={drawingUi.snap}
            data-stay={String(drawingUi.stay)}
            data-drawing-count={String(drawingUi.drawings.length)}
            data-selected-count={String(selectedIds.length)}
            data-pane-count={String(paneCount)}
            aria-label={`Vela chart workspace for ${snapshot.symbol} ${snapshot.timeframe}`}
          />
          <footer
            className={
              variant === "grid"
                ? "charts-footer charts-cell-footer"
                : "charts-footer"
            }
            data-testid={footerTestId}
          >
            <span data-testid={dataAttributionTestId}>
              Data: {snapshot.sourceLabel} · {snapshot.venue} venue ·{" "}
              {snapshot.symbol} · {snapshot.timeframe} ·{" "}
              {snapshot.aggregation.label} · {rangeLabel} range ·{" "}
              {formatFreshnessLabel(effectiveFreshness)}
              {latest === undefined
                ? ""
                : ` · last bar ${formatUtcTimestamp(latest.timestampMs)}`}
            </span>
            {variant === "single" ? (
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
            ) : null}
          </footer>
        </div>

        {variant === "single" ? sidePanelElement : gridSidePanel}
      </div>
    </div>
  );
}
