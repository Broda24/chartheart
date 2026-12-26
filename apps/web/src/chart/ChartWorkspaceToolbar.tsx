import type { ReactElement } from "react";
import type { ChartWorkspacePanelId } from "@chartheart/shared";

export type ChartWorkspaceSaveState =
  | "idle"
  | "saving"
  | "saved"
  | "error"
  | "unavailable";

export interface ChartWorkspaceToolbarProps {
  readonly layout?: "single" | "grid";
  readonly chartReady: boolean;
  readonly activeTool: string | null;
  readonly drawingMode: "measure" | "eraser" | null;
  readonly snapMode: "off" | "weak" | "strong";
  readonly stayMode: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly indicatorPanelOpen: boolean;
  readonly activePanel: ChartWorkspacePanelId | null;
  readonly quantOpen?: boolean;
  readonly saveState: ChartWorkspaceSaveState;
  readonly persistenceNotice: string | null;
  readonly persistenceNoticeKind: "info" | "warning" | "error";
  readonly onToggleQuant?: () => void;
  readonly onToggleIndicatorPanel: () => void;
  readonly onSelectTool: (tool: string | null) => void;
  readonly onToggleMeasure: () => void;
  readonly onCycleMagnet: () => void;
  readonly onToggleStay: () => void;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  readonly onTogglePanel: (panel: ChartWorkspacePanelId) => void;
}

const DRAWING_TOOLS = [
  { id: "pointer", tool: null, label: "Select / pointer" },
  { id: "trendline", tool: "trendline", label: "Trend line" },
  { id: "hline", tool: "hline", label: "Horizontal line" },
  { id: "box", tool: "box", label: "Rectangle" },
  { id: "fibretracement", tool: "fibretracement", label: "Fibonacci retracement" },
  { id: "text", tool: "text", label: "Text" },
] as const;

const PANEL_BUTTONS = [
  { id: "watchlist", label: "Watchlist" },
  { id: "data", label: "Data Window" },
  { id: "news", label: "News" },
  { id: "objects", label: "Object Tree" },
] as const satisfies ReadonlyArray<{
  readonly id: ChartWorkspacePanelId;
  readonly label: string;
}>;

function saveStateLabel(state: ChartWorkspaceSaveState): string {
  switch (state) {
    case "idle":
      return "Workspace ready";
    case "saving":
      return "Saving…";
    case "saved":
      return "Saved";
    case "error":
      return "Save failed";
    case "unavailable":
      return "Not saving";
  }
}

export function ChartWorkspaceToolbar({
  layout = "single",
  chartReady,
  activeTool,
  drawingMode,
  snapMode,
  stayMode,
  canUndo,
  canRedo,
  indicatorPanelOpen,
  activePanel,
  quantOpen = false,
  saveState,
  persistenceNotice,
  persistenceNoticeKind,
  onToggleQuant,
  onToggleIndicatorPanel,
  onSelectTool,
  onToggleMeasure,
  onCycleMagnet,
  onToggleStay,
  onUndo,
  onRedo,
  onTogglePanel,
}: ChartWorkspaceToolbarProps): ReactElement {
  return (
    <div
      className="charts-toolbar"
      data-testid="chart-workspace-toolbar"
      role="toolbar"
      aria-label="Chart tools and workspace panels"
    >
      <div className="charts-toolbar-cluster">
        <button
          type="button"
          className="btn btn-sm charts-tool-button quant-toolbar-toggle"
          aria-pressed={quantOpen}
          aria-expanded={quantOpen}
          aria-controls="quant-panel"
          data-testid="quant-panel-toggle"
          onClick={onToggleQuant}
        >
          <span aria-hidden="true">✦</span> Quant
        </button>
        <button
          type="button"
          className="btn btn-sm charts-tool-button"
          aria-expanded={indicatorPanelOpen}
          aria-controls="chart-indicator-panel"
          aria-pressed={indicatorPanelOpen}
          data-testid="indicator-panel-toggle"
          onClick={onToggleIndicatorPanel}
        >
          Indicators
        </button>
        <span
          className="badge"
          data-testid="chart-layout-label"
          data-layout={layout}
          title="Persisted chart layout"
        >
          {layout === "grid" ? "2×2 grid layout" : "Single chart layout"}
        </span>
      </div>

      <div
        className="charts-toolbar-cluster"
        role="group"
        aria-label="Drawing tools"
      >
        <span className="charts-toolbar-label">Draw</span>
        {DRAWING_TOOLS.map((entry) => {
          const active = entry.tool === null
            ? activeTool === null && drawingMode === null
            : activeTool === entry.tool;
          return (
            <button
              key={entry.id}
              type="button"
              className="btn btn-sm charts-tool-button"
              aria-pressed={active}
              data-testid={`tool-${entry.id}`}
              data-tool={entry.tool ?? "pointer"}
              disabled={!chartReady}
              onClick={() => onSelectTool(entry.tool)}
            >
              {entry.label}
            </button>
          );
        })}
        <button
          type="button"
          className="btn btn-sm charts-tool-button"
          aria-pressed={drawingMode === "measure"}
          data-testid="tool-measure"
          data-mode={drawingMode ?? "none"}
          disabled={!chartReady}
          onClick={onToggleMeasure}
        >
          Ruler
        </button>
        <button
          type="button"
          className="btn btn-sm charts-tool-button"
          aria-pressed={snapMode !== "off"}
          data-testid="tool-magnet"
          data-snap-mode={snapMode}
          disabled={!chartReady}
          aria-label={`Magnet snap: ${snapMode}`}
          onClick={onCycleMagnet}
        >
          Magnet: {snapMode}
        </button>
        <button
          type="button"
          className="btn btn-sm charts-tool-button"
          aria-pressed={stayMode}
          data-testid="tool-stay"
          data-stay-mode={String(stayMode)}
          disabled={!chartReady}
          onClick={onToggleStay}
        >
          Stay in drawing mode
        </button>
        <button
          type="button"
          className="btn btn-sm charts-tool-button"
          data-testid="drawing-undo"
          disabled={!chartReady || !canUndo}
          onClick={onUndo}
        >
          Undo drawing
        </button>
        <button
          type="button"
          className="btn btn-sm charts-tool-button"
          data-testid="drawing-redo"
          disabled={!chartReady || !canRedo}
          onClick={onRedo}
        >
          Redo drawing
        </button>
      </div>

      <div
        className="charts-toolbar-cluster charts-toolbar-panels"
        role="group"
        aria-label="Workspace panels"
      >
        <span className="charts-toolbar-label">Panels</span>
        {PANEL_BUTTONS.map((panel) => {
          const pressed = activePanel === panel.id;
          return (
            <button
              key={panel.id}
              type="button"
              className="btn btn-sm charts-tool-button"
              aria-pressed={pressed}
              aria-controls="chart-side-panel"
              data-testid={`panel-toggle-${panel.id}`}
              disabled={!chartReady}
              onClick={() => onTogglePanel(panel.id)}
            >
              {panel.label}
            </button>
          );
        })}
      </div>

      <div className="charts-toolbar-status">
        <span
          className={
            saveState === "error"
              ? "badge badge-down"
              : saveState === "saved"
                ? "badge badge-up"
                : "badge"
          }
          role="status"
          aria-live="polite"
          data-testid="workspace-save-status"
          data-state={saveState}
        >
          {saveStateLabel(saveState)}
        </span>
      </div>

      {persistenceNotice === null ? null : (
        <p
          className={
            persistenceNoticeKind === "error"
              ? "charts-persistence-notice alert alert-error"
              : persistenceNoticeKind === "warning"
                ? "charts-persistence-notice alert alert-warn"
                : "charts-persistence-notice small muted"
          }
          role={persistenceNoticeKind === "error" ? "alert" : "status"}
          data-testid="workspace-persistence-notice"
          data-kind={persistenceNoticeKind}
        >
          {persistenceNotice}
        </p>
      )}
    </div>
  );
}
