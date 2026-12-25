import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  createDefaultChartWorkspaceState,
  syncChartWorkspaceMirrors,
} from "../src/chart/chart-workspace-api";
import { ChartFeedHub } from "../src/chart/chart-feed-hub";
import { ChartsLayoutBar } from "../src/chart/ChartsLayoutBar";
import { ChartCell } from "../src/chart/ChartCell";
import ChartsWorkspace from "../src/chart/ChartsWorkspace";
import { ChartControls } from "../src/chart/ChartControls";
import { ChartWorkspaceToolbar } from "../src/chart/ChartWorkspaceToolbar";

const selection = {
  symbol: "BTC-USD",
  timeframe: "1h" as const,
  rangePreset: "1M" as const,
};

describe("multi-chart grid layout components", () => {
  it("renders single and 2x2 layout controls, saved layout controls and notices", () => {
    const html = renderToStaticMarkup(
      <ChartsLayoutBar
        layout="grid"
        activeCellNumber={2}
        activeCellSymbol="ETH-USD"
        savedLayouts={[
          {
            schemaVersion: 1,
            id: "layout-majors",
            name: "Majors 2x2",
            layout: "grid",
            activeCellId: "cell-2",
            cells: createDefaultChartWorkspaceState(selection).cells,
            createdAt: "2026-12-25T10:00:00.000Z",
            updatedAt: "2026-12-25T10:05:00.000Z",
          },
        ]}
        selectedLayoutId="layout-majors"
        layoutName="Majors 2x2"
        busy={false}
        canPersist
        notice={{ kind: "warning", message: "One saved layout was invalid and skipped." }}
        onLayoutChange={() => undefined}
        onSelectedLayoutChange={() => undefined}
        onLayoutNameChange={() => undefined}
        onSave={() => undefined}
        onLoad={() => undefined}
        onDelete={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="charts-layout-bar"');
    expect(html).toContain('data-layout="grid"');
    expect(html).toContain('data-testid="chart-layout-single"');
    expect(html).toContain('data-testid="chart-layout-grid"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("Cell 2 · ETH-USD");
    expect(html).toContain('data-testid="chart-saved-layout-select"');
    expect(html).toContain("Majors 2x2 (2×2)");
    expect(html).toContain('data-testid="chart-saved-layout-load"');
    expect(html).toContain('data-testid="chart-saved-layout-delete"');
    expect(html).toContain('data-testid="chart-saved-layout-name"');
    expect(html).toContain('data-testid="chart-saved-layout-save"');
    expect(html).toContain('data-testid="chart-saved-layout-notice"');
    expect(html).toContain("One saved layout was invalid and skipped.");
    expect(html).toContain('role="status"');
  });

  it("scopes per-cell controls with unique ids and test ids while keeping single-chart defaults", () => {
    const single = renderToStaticMarkup(
      <ChartControls
        symbol="BTC-USD"
        timeframe="1h"
        rangePreset="1M"
        onSelectSymbol={() => undefined}
        onSelectTimeframe={() => undefined}
        onSelectRange={() => undefined}
      />,
    );
    expect(single).toContain('data-testid="chart-controls"');
    expect(single).toContain('id="chart-symbol-search"');
    expect(single).toContain('data-testid="chart-symbol-search-input"');
    expect(single).toContain('data-testid="chart-timeframe-select"');
    expect(single).toContain('data-testid="chart-range-1D"');

    const grid = renderToStaticMarkup(
      <ChartControls
        symbol="ETH-USD"
        timeframe="4h"
        rangePreset="3M"
        idPrefix="cell-2"
        testIdPrefix="chart-cell-2"
        compact
        onSelectSymbol={() => undefined}
        onSelectTimeframe={() => undefined}
        onSelectRange={() => undefined}
      />,
    );
    expect(grid).toContain('class="charts-controls charts-controls-compact"');
    expect(grid).toContain('data-testid="chart-cell-2-controls"');
    expect(grid).toContain('id="cell-2-symbol-search"');
    expect(grid).toContain('data-testid="chart-cell-2-symbol-search-input"');
    expect(grid).toContain('id="cell-2-timeframe-select"');
    expect(grid).toContain('data-testid="chart-cell-2-range-3M"');
    expect(grid).not.toContain('id="chart-symbol-search"');
  });

  it("labels single and grid layouts in the workspace toolbar", () => {
    const baseProps = {
      chartReady: true,
      activeTool: null,
      drawingMode: null,
      snapMode: "off" as const,
      stayMode: false,
      canUndo: false,
      canRedo: false,
      indicatorPanelOpen: false,
      activePanel: null,
      saveState: "idle" as const,
      persistenceNotice: null,
      persistenceNoticeKind: "info" as const,
      onToggleIndicatorPanel: () => undefined,
      onSelectTool: () => undefined,
      onToggleMeasure: () => undefined,
      onCycleMagnet: () => undefined,
      onToggleStay: () => undefined,
      onUndo: () => undefined,
      onRedo: () => undefined,
      onTogglePanel: () => undefined,
    };
    const single = renderToStaticMarkup(<ChartWorkspaceToolbar {...baseProps} />);
    expect(single).toContain("Single chart layout");
    expect(single).toContain('data-layout="single"');
    const grid = renderToStaticMarkup(
      <ChartWorkspaceToolbar {...baseProps} layout="grid" />,
    );
    expect(grid).toContain("2×2 grid layout");
    expect(grid).toContain('data-layout="grid"');
  });

  it("renders four isolated grid cells with loading labels and cell-specific controls", () => {
    const html = renderToStaticMarkup(
      <ChartsWorkspace
        symbol="BTC-USD"
        timeframe="1h"
        rangePreset="1M"
        initialLayout="grid"
        theme="dark"
      />,
    );
    expect(html).toContain('data-testid="charts-layout-bar"');
    expect(html).toContain('data-testid="chart-grid"');
    expect(html).toContain('data-cells="4"');
    expect(html).toContain('data-testid="chart-cell-1"');
    expect(html).toContain('data-testid="chart-cell-2"');
    expect(html).toContain('data-testid="chart-cell-3"');
    expect(html).toContain('data-testid="chart-cell-4"');
    expect(html).toContain('data-cell-label="Cell 1"');
    expect(html).toContain('data-cell-label="Cell 4"');
    expect(html).toContain('data-symbol="ETH-USD"');
    expect(html).toContain('data-symbol="SOL-USD"');
    expect(html).toContain('data-testid="chart-cell-2-symbol-search-input"');
    expect(html).toContain('data-testid="chart-cell-4-range-1M"');
    expect(html).toContain('data-testid="chart-grid-panel-host"');
    expect(html).toContain('data-testid="chart-attribution"');
    expect(html).toContain('data-testid="vela-attribution-link"');
    expect(html).toContain('data-testid="chart-notices-link"');
    expect(html).toContain("Multi-chart 2×2 grid");
  });

  it("renders single layout with the existing single-chart shell and attribution", () => {
    const html = renderToStaticMarkup(
      <ChartsWorkspace
        symbol="BTC-USD"
        timeframe="1h"
        rangePreset="1M"
        theme="dark"
      />,
    );
    expect(html).toContain('data-testid="charts-layout-bar"');
    expect(html).not.toContain('data-testid="chart-grid"');
    expect(html).toContain('data-testid="chart-workspace"');
    expect(html).toContain('data-chart-state="loading"');
    expect(html).toContain('data-testid="chart-controls"');
    expect(html).not.toContain('data-testid="chart-cell-2"');
  });

  it("isolates cell loading/error rendering with per-cell labels and controls", () => {
    const workspace = syncChartWorkspaceMirrors({
      ...createDefaultChartWorkspaceState(selection, "grid"),
      layout: "grid",
    });
    const cell = workspace.cells[0];
    if (cell === undefined) {
      throw new Error("Expected default cell");
    }
    const html = renderToStaticMarkup(
      <ChartCell
        cell={cell}
        cellNumber={1}
        layout="grid"
        active
        workspaceReady={false}
        workspace={workspace}
        theme="dark"
        feedHub={new ChartFeedHub()}
        saveState="idle"
        persistenceNotice={null}
        toolbarHost={null}
        panelHost={null}
        onActivate={() => undefined}
        onSelectionChange={() => undefined}
        onWorkspaceChange={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="chart-cell-1"');
    expect(html).toContain('data-cell-active="true"');
    expect(html).toContain('data-cell-label="Cell 1"');
    expect(html).toContain('data-chart-state="loading"');
    expect(html).toContain('data-testid="chart-cell-1-controls"');
    expect(html).toContain("Loading Vela chart workspace");
    expect(html).toContain("BTC-USD");
  });
});
