/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory fetch mock for API tests */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  CHART_WORKSPACE_INDICATOR_TYPES,
  type ChartHistoryResponse,
  type ChartWorkspaceState,
} from "@chartheart/shared";
import { ChartDataWindowPanel } from "../src/chart/ChartDataWindowPanel";
import { ChartIndicatorPanel } from "../src/chart/ChartIndicatorPanel";
import { ChartNewsPanelView, type ChartNewsPanelState } from "../src/chart/ChartNewsPanel";
import { ChartObjectTreePanel } from "../src/chart/ChartObjectTreePanel";
import { ChartWatchlistPanelView, type ChartWatchlistPanelState } from "../src/chart/ChartWatchlistPanel";
import { ChartWorkspaceToolbar } from "../src/chart/ChartWorkspaceToolbar";
import {
  CHART_SAVED_LAYOUT_API_PATH,
  CHART_WORKSPACE_API_PATH,
  applySavedLayoutToWorkspace,
  applyUrlStateToWorkspace,
  createDefaultChartWorkspaceState,
  createSavedLayoutDocument,
  deleteChartLayout,
  loadChartLayouts,
  loadChartWorkspace,
  parseChartSavedLayout,
  parseChartSavedLayoutListResponse,
  parseChartWorkspaceResponse,
  parseChartWorkspaceState,
  resolveUsableSelection,
  saveChartLayout,
  saveChartWorkspace,
  syncChartWorkspaceMirrors,
} from "../src/chart/chart-workspace-api";
import {
  drawingTypeLabel,
  nextMagnetMode,
  normalizeHexColor,
  normalizeLineWidth,
} from "../src/chart/drawing-utils";
import {
  CHART_INDICATOR_CATALOG,
  isChartWorkspaceIndicatorType,
} from "../src/chart/indicator-catalog";

function validState(): ChartWorkspaceState {
  const indicators = [
    { id: "ind-1", type: "sma" as const, inputs: { length: 20 }, hidden: false },
    { id: "ind-2", type: "rsi" as const, inputs: { length: 14 }, hidden: true },
  ];
  return {
    schemaVersion: 2,
    layout: "single",
    activeCellId: "cell-1",
    cells: [
      {
        id: "cell-1",
        selection: { symbol: "BTC-USD", timeframe: "1h", rangePreset: "1M" },
        indicators,
      },
      {
        id: "cell-2",
        selection: { symbol: "ETH-USD", timeframe: "1h", rangePreset: "1M" },
        indicators: [],
      },
      {
        id: "cell-3",
        selection: { symbol: "SOL-USD", timeframe: "1h", rangePreset: "1M" },
        indicators: [],
      },
      {
        id: "cell-4",
        selection: { symbol: "BTC-USD", timeframe: "4h", rangePreset: "1M" },
        indicators: [],
      },
    ],
    selection: { symbol: "BTC-USD", timeframe: "1h", rangePreset: "1M" },
    panel: "objects",
    indicators,
    drawingsBySymbol: {
      "BTC-USD": {
        version: 1,
        drawings: [
          {
            id: "dw-1",
            type: "trendline",
            paneId: "price",
            anchors: [
              { time: 1_798_000_000_000, price: 95_000 },
              { time: 1_798_360_000_000, price: 96_123.45 },
            ],
            style: {
              lineColor: "#2962ff",
              lineWidth: 2,
              lineStyle: "solid",
            },
            locked: false,
            visible: true,
            zIndex: 1,
            createdAt: 1_798_000_000_000,
          },
        ],
      },
    },
    drawingTools: { magnet: "weak", stay: true },
    watchlist: { selectedSymbol: "BTC-USD" },
  };
}

function chartSnapshot(): ChartHistoryResponse {
  return {
    status: "ready",
    generatedAt: "2026-12-25T10:00:00.000Z",
    symbol: "BTC-USD",
    name: "Bitcoin",
    assetClass: "crypto",
    precision: 2,
    currency: "USD",
    tickSize: "0.01",
    timeframe: "1h",
    aggregation: {
      aggregated: false,
      sourceTimeframe: "1h",
      providerGranularitySeconds: 3_600,
      label: "Coinbase 1h candles",
    },
    coverage: {
      rangePreset: "1M",
      requestedBars: 1,
      returnedBars: 1,
      truncated: false,
      earliestTimestampMs: 1_798_000_000_000,
      latestTimestampMs: 1_798_000_000_000,
    },
    source: "coinbase",
    sourceLabel: "Coinbase",
    venue: "Coinbase",
    delayTier: "real-time",
    freshness: "live",
    asOf: "2026-12-25T10:00:00.000Z",
    fetchedAt: "2026-12-25T10:00:00.000Z",
    staleAfterMs: 3_630_000,
    snapshotId: `sha256:${"a".repeat(64)}`,
    snapshotHash: "b".repeat(64),
    dataOrigin: "provider",
    demoLabel: null,
    bars: [
      {
        timestampMs: 1_798_000_000_000,
        open: "95000.00",
        high: "96500.00",
        low: "94500.00",
        close: "96123.45",
        volume: "120",
      },
    ],
    error: null,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("chart workspace client parser and persistence API", () => {
  it("keeps the web indicator catalog in sync with the shared allowlist", () => {
    expect(CHART_INDICATOR_CATALOG.map((entry) => entry.type)).toEqual([
      ...CHART_WORKSPACE_INDICATOR_TYPES,
    ]);
    expect(isChartWorkspaceIndicatorType("rsi")).toBe(true);
    expect(isChartWorkspaceIndicatorType("not-real")).toBe(false);
  });

  it("parses valid workspace states and rejects corrupted/unknown documents", () => {
    const state = validState();
    expect(parseChartWorkspaceState(state)).toEqual(state);
    expect(
      parseChartWorkspaceState(createDefaultChartWorkspaceState(state.selection)),
    ).toMatchObject({
      schemaVersion: 2,
      layout: "single",
      activeCellId: "cell-1",
      panel: null,
      indicators: [],
      drawingTools: { magnet: "off", stay: false },
    });
    const gridDefault = parseChartWorkspaceState(
      createDefaultChartWorkspaceState(state.selection, "grid"),
    );
    expect(gridDefault).toMatchObject({ schemaVersion: 2, layout: "grid" });
    expect(gridDefault?.cells).toHaveLength(4);
    expect(state.cells).toHaveLength(4);

    const corrupted: unknown[] = [
      null,
      { ...state, schemaVersion: 1 },
      { ...state, schemaVersion: 3 },
      { ...state, layout: "2x2" },
      { ...state, activeCellId: "cell-2" },
      { ...state, cells: state.cells.slice(0, 3) },
      { ...state, selection: { ...state.selection, symbol: "ETH-USD" } },
      { ...state, indicators: [] },
      { ...state, panel: "alerts" },
      { ...state, selection: { ...state.selection, symbol: "bad symbol" } },
      { ...state, selection: { ...state.selection, timeframe: "2m" } },
      { ...state, extra: "field" },
      {
        ...state,
        indicators: [
          { id: "ind-1", type: "unknown-indicator", inputs: {}, hidden: false },
        ],
      },
      {
        ...state,
        indicators: [
          { id: "ind-1", type: "sma", inputs: { length: {} }, hidden: false },
        ],
      },
      {
        ...state,
        indicators: [
          { id: "ind-1", type: "sma", inputs: {}, hidden: false },
          { id: "ind-2", type: "sma", inputs: {}, hidden: false },
        ],
      },
      {
        ...state,
        drawingsBySymbol: {
          "BTC-USD": {
            version: 1,
            drawings: [
              {
                ...state.drawingsBySymbol["BTC-USD"]?.drawings[0],
                style: { lineColor: "#2962ff", lineWidth: 0, lineStyle: "solid" },
              },
            ],
          },
        },
      },
      { ...state, drawingTools: { magnet: "always", stay: false } },
      { ...state, watchlist: { selectedSymbol: "not valid" } },
    ];
    for (const candidate of corrupted) {
      expect(parseChartWorkspaceState(candidate)).toBeNull();
    }
  });

  it("applies URL navigation to the active cell and layout without disturbing other cells", () => {
    const state = validState();
    expect(
      applyUrlStateToWorkspace(
        state,
        { symbol: "BTC-USD", timeframe: "1h", rangePreset: "1M" },
        "single",
      ),
    ).toBe(state);

    const navigated = applyUrlStateToWorkspace(
      state,
      { symbol: "ETH-USD", timeframe: "4h", rangePreset: "3M" },
      "grid",
    );
    expect(navigated.layout).toBe("grid");
    expect(navigated.activeCellId).toBe("cell-1");
    expect(navigated.cells[0]?.selection).toEqual({
      symbol: "ETH-USD",
      timeframe: "4h",
      rangePreset: "3M",
    });
    expect(navigated.selection).toEqual(navigated.cells[0]?.selection);
    expect(navigated.cells[1]?.selection).toEqual(state.cells[1]?.selection);
    expect(navigated.cells[2]?.selection).toEqual(state.cells[2]?.selection);
    expect(navigated.cells[3]?.selection).toEqual(state.cells[3]?.selection);

    const activeCellTwo = syncChartWorkspaceMirrors({
      ...state,
      activeCellId: "cell-2",
    });
    const backToSingle = applyUrlStateToWorkspace(
      activeCellTwo,
      { symbol: "SOL-USD", timeframe: "1d", rangePreset: "1W" },
      "single",
    );
    expect(backToSingle.layout).toBe("single");
    expect(backToSingle.activeCellId).toBe("cell-2");
    expect(backToSingle.cells[1]?.selection).toEqual({
      symbol: "SOL-USD",
      timeframe: "1d",
      rangePreset: "1W",
    });
    expect(backToSingle.cells[0]?.selection).toEqual(state.cells[0]?.selection);
  });

  it("parses ok, empty and invalid workspace responses and rejects malformed envelopes", () => {
    const state = validState();
    const updatedAt = "2026-12-25T10:00:00.000Z";
    expect(
      parseChartWorkspaceResponse({
        schemaVersion: 2,
        status: "ok",
        state,
        updatedAt,
        reason: null,
        storedSchemaVersion: null,
      }),
    ).toMatchObject({ status: "ok", state, updatedAt });
    expect(
      parseChartWorkspaceResponse({
        schemaVersion: 2,
        status: "empty",
        state: null,
        updatedAt: null,
        reason: null,
        storedSchemaVersion: null,
      }),
    ).toMatchObject({ status: "empty", state: null });
    expect(
      parseChartWorkspaceResponse({
        schemaVersion: 2,
        status: "invalid",
        state: null,
        updatedAt,
        reason: "unsupported_schema_version",
        storedSchemaVersion: 9,
      }),
    ).toMatchObject({
      status: "invalid",
      reason: "unsupported_schema_version",
      storedSchemaVersion: 9,
    });

    expect(
      parseChartWorkspaceResponse({
        schemaVersion: 2,
        status: "ok",
        state: null,
        updatedAt,
        reason: null,
        storedSchemaVersion: null,
      }),
    ).toBeNull();
    expect(
      parseChartWorkspaceResponse({
        schemaVersion: 1,
        status: "empty",
        state: null,
        updatedAt: null,
        reason: null,
        storedSchemaVersion: null,
      }),
    ).toBeNull();
    expect(parseChartWorkspaceResponse("not json")).toBeNull();
  });

  it("restores a usable persisted selection and falls back for unavailable symbol/timeframes", () => {
    const fallback = {
      symbol: "BTC-USD",
      timeframe: "1h" as const,
      rangePreset: "1M" as const,
    };
    expect(
      resolveUsableSelection(
        { symbol: "LINK-USD", timeframe: "4h", rangePreset: "3M" },
        fallback,
      ),
    ).toEqual({ symbol: "LINK-USD", timeframe: "4h", rangePreset: "3M" });
    expect(
      resolveUsableSelection(
        { symbol: "AAPL", timeframe: "4h", rangePreset: "1M" },
        fallback,
      ),
    ).toEqual(fallback);
    expect(
      resolveUsableSelection(
        { symbol: "NOTCATALOG", timeframe: "1h", rangePreset: "1M" },
        fallback,
      ),
    ).toEqual(fallback);
  });

  it("loads and saves the workspace with CSRF and rejects malformed API responses", async () => {
    const state = validState();
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url === CHART_WORKSPACE_API_PATH && init?.method === "GET") {
        return new Response(
          JSON.stringify({
            schemaVersion: 2,
            status: "ok",
            state,
            updatedAt: "2026-12-25T10:00:00.000Z",
            reason: null,
            storedSchemaVersion: null,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === CHART_WORKSPACE_API_PATH && init?.method === "PUT") {
        expect(init.headers).toMatchObject({ "x-csrf-token": "csrf-token" });
        expect(init.body).toBe(JSON.stringify(state));
        return new Response(
          JSON.stringify({
            schemaVersion: 2,
            status: "saved",
            state,
            updatedAt: "2026-12-25T10:00:05.000Z",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: { code: "not_found" } }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadChartWorkspace()).resolves.toMatchObject({
      status: "ok",
      state,
    });
    await expect(saveChartWorkspace(state, "csrf-token")).resolves.toEqual({
      updatedAt: "2026-12-25T10:00:05.000Z",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{not json", { status: 200 })),
    );
    await expect(loadChartWorkspace()).rejects.toMatchObject({
      code: "invalid_response",
    });
  });

  it("builds, synchronizes and safely applies four-cell grid layouts with fallbacks", () => {
    const state = validState();
    const grid = syncChartWorkspaceMirrors({ ...state, layout: "grid" });
    expect(grid.layout).toBe("grid");
    const parsedGrid = parseChartWorkspaceState(grid);
    expect(parsedGrid).toMatchObject({ schemaVersion: 2, layout: "grid" });
    expect(parsedGrid?.cells).toHaveLength(4);
    const document = createSavedLayoutDocument(grid, "Majors grid", "layout-majors");
    expect(document).toMatchObject({
      schemaVersion: 1,
      id: "layout-majors",
      name: "Majors grid",
      layout: "grid",
      activeCellId: "cell-1",
    });
    expect(document.cells).toHaveLength(4);

    const parsed = parseChartSavedLayout({
      ...document,
      createdAt: "2026-12-25T10:00:00.000Z",
      updatedAt: "2026-12-25T10:00:00.000Z",
    });
    expect(parsed).not.toBeNull();
    expect(
      parseChartSavedLayout({
        ...document,
        cells: document.cells.slice(0, 3),
      }),
    ).toBeNull();

    const invalidCellLayout = {
      ...document,
      layout: "grid" as const,
      activeCellId: "cell-2" as const,
      cells: document.cells.map((cell) =>
        cell.id === "cell-2"
          ? {
              ...cell,
              selection: { symbol: "AAPL", timeframe: "4h" as const, rangePreset: "1M" as const },
              indicators: [{ id: "ind-9", type: "rsi" as const, inputs: { length: 14 }, hidden: false }],
            }
          : cell,
      ),
    };
    const applied = applySavedLayoutToWorkspace(state, invalidCellLayout);
    expect(applied.state.layout).toBe("grid");
    expect(applied.state.activeCellId).toBe("cell-2");
    expect(applied.state.cells[1]?.selection).toEqual({
      symbol: "ETH-USD",
      timeframe: "1h",
      rangePreset: "1M",
    });
    expect(applied.state.cells[1]?.indicators).toHaveLength(1);
    expect(applied.warnings).toHaveLength(1);
    expect(applied.warnings[0]).toContain("cell-2");
    expect(parseChartWorkspaceState(applied.state)).not.toBeNull();
  });

  it("loads, saves and deletes named saved layouts with strict response validation", async () => {
    const state = validState();
    const document = createSavedLayoutDocument(state, "Majors", "layout-majors");
    const record = {
      ...document,
      createdAt: "2026-12-25T10:00:00.000Z",
      updatedAt: "2026-12-25T10:05:00.000Z",
    };
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url === CHART_SAVED_LAYOUT_API_PATH && init?.method === "GET") {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              layouts: [record],
              invalidCount: 1,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (
          url === `${CHART_SAVED_LAYOUT_API_PATH}/${document.id}` &&
          init?.method === "PUT"
        ) {
          expect(init.headers).toMatchObject({ "x-csrf-token": "csrf-token" });
          expect(init.body).toBe(JSON.stringify(document));
          return new Response(
            JSON.stringify({ schemaVersion: 1, status: "saved", layout: record }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (
          url === `${CHART_SAVED_LAYOUT_API_PATH}/${document.id}` &&
          init?.method === "DELETE"
        ) {
          expect(init.headers).toMatchObject({ "x-csrf-token": "csrf-token" });
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              status: "deleted",
              id: document.id,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ error: { code: "not_found" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(loadChartLayouts()).resolves.toMatchObject({
      layouts: [record],
      invalidCount: 1,
    });
    await expect(saveChartLayout(document, "csrf-token")).resolves.toEqual(record);
    await expect(
      deleteChartLayout(document.id, "csrf-token"),
    ).resolves.toBeUndefined();
    expect(
      parseChartSavedLayoutListResponse({
        schemaVersion: 1,
        layouts: [{ ...record, extra: true }],
        invalidCount: 0,
      }),
    ).toBeNull();
    expect(
      parseChartSavedLayoutListResponse({
        schemaVersion: 1,
        layouts: [record],
        invalidCount: -1,
      }),
    ).toBeNull();

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{not json", { status: 200 })),
    );
    await expect(loadChartLayouts()).rejects.toMatchObject({
      code: "invalid_response",
    });
  });
});

describe("drawing helpers", () => {
  it("maps drawing labels, magnet cycling and color/width normalization", () => {
    expect(drawingTypeLabel("trendline")).toBe("Trend line");
    expect(drawingTypeLabel("box")).toBe("Rectangle");
    expect(drawingTypeLabel("fibretracement")).toBe("Fibonacci retracement");
    expect(drawingTypeLabel("custom-tool")).toBe("custom-tool");
    expect(nextMagnetMode("off")).toBe("weak");
    expect(nextMagnetMode("weak")).toBe("strong");
    expect(nextMagnetMode("strong")).toBe("off");
    expect(normalizeHexColor("#ABCDEF")).toBe("#abcdef");
    expect(normalizeHexColor("bad")).toBe("#2962ff");
    expect(normalizeHexColor("#11223380")).toBe("#112233");
    expect(normalizeLineWidth(99)).toBe(12);
    expect(normalizeLineWidth(0)).toBe(1);
    expect(normalizeLineWidth(Number.NaN)).toBe(2);
  });
});

describe("chart workspace toolbar and panels markup", () => {
  it("renders accessible toolbar states, panel toggles, save status and fallback notice", () => {
    const html = renderToStaticMarkup(
      <ChartWorkspaceToolbar
        chartReady
        activeTool="trendline"
        drawingMode={null}
        snapMode="weak"
        stayMode
        canUndo
        canRedo={false}
        indicatorPanelOpen
        activePanel="data"
        saveState="saved"
        persistenceNotice="Saved state was invalid; defaults loaded."
        persistenceNoticeKind="warning"
        onToggleIndicatorPanel={() => undefined}
        onSelectTool={() => undefined}
        onToggleMeasure={() => undefined}
        onCycleMagnet={() => undefined}
        onToggleStay={() => undefined}
        onUndo={() => undefined}
        onRedo={() => undefined}
        onTogglePanel={() => undefined}
      />,
    );
    expect(html).toContain('role="toolbar"');
    expect(html).toContain('aria-label="Chart tools and workspace panels"');
    expect(html).toContain('data-testid="indicator-panel-toggle"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('data-testid="tool-trendline"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('data-snap-mode="weak"');
    expect(html).toContain("Magnet: weak");
    expect(html).toContain('data-testid="tool-measure"');
    expect(html).toContain('data-testid="drawing-undo"');
    expect(html).toContain('data-testid="drawing-redo"');
    expect(html).toContain("disabled");
    expect(html).toContain('data-testid="panel-toggle-data"');
    expect(html).toContain('data-testid="workspace-save-status"');
    expect(html).toContain('data-state="saved"');
    expect(html).toContain('data-testid="workspace-persistence-notice"');
    expect(html).toContain("Saved state was invalid");
    expect(html).toContain('data-testid="chart-layout-label"');
  });

  it("renders indicator rows with native inputs, diagnostics values and hide/remove controls", () => {
    const html = renderToStaticMarkup(
      <ChartIndicatorPanel
        configs={[
          {
            id: "ind-1",
            type: "sma",
            inputs: { length: 20, source: "Close" },
            hidden: false,
          },
        ]}
        selectedType="rsi"
        diagnostics={{
          "ind-1": {
            present: true,
            seriesCount: 1,
            paneId: "price",
            paneKind: "price",
            values: [{ label: "SMA", value: "96,000.00" }],
          },
        }}
        notice={null}
        onSelectType={() => undefined}
        onAdd={() => undefined}
        onRemove={() => undefined}
        onToggleHidden={() => undefined}
        onInputChange={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="chart-indicator-panel"');
    expect(html).toContain('data-testid="indicator-type-select"');
    expect(html).toContain("Simple Moving Average (SMA)");
    expect(html).toContain('data-testid="indicator-row-sma"');
    expect(html).toContain('data-series-count="1"');
    expect(html).toContain('data-testid="indicator-values-sma"');
    expect(html).toContain("SMA 96,000.00");
    expect(html).toContain('data-testid="indicator-input-sma-length"');
    expect(html).toContain('data-testid="indicator-input-sma-source"');
    expect(html).toContain('data-testid="indicator-toggle-sma"');
    expect(html).toContain('data-testid="indicator-remove-sma"');
    expect(html).toContain('data-testid="indicator-add"');
  });

  it("renders object tree rows with selection, visibility, lock, edit and clear controls", () => {
    const html = renderToStaticMarkup(
      <ChartObjectTreePanel
        drawings={[
          {
            id: "dw-1",
            type: "trendline",
            visible: true,
            locked: false,
            lineColor: "#2962ff",
            lineWidth: 2,
            text: "Breakout",
            anchorCount: 2,
            createdAt: 1,
          },
          {
            id: "dw-2",
            type: "hline",
            visible: false,
            locked: true,
            lineColor: "#ff0000",
            lineWidth: 3,
            text: null,
            anchorCount: 1,
            createdAt: 2,
          },
        ]}
        selectedIds={["dw-1"]}
        onSelect={() => undefined}
        onToggleVisibility={() => undefined}
        onToggleLock={() => undefined}
        onUpdate={() => undefined}
        onRemove={() => undefined}
        onClear={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="chart-object-tree"');
    expect(html).toContain('data-drawing-count="2"');
    expect(html).toContain('data-testid="object-row-dw-1"');
    expect(html).toContain('data-selected="true"');
    expect(html).toContain('data-testid="object-select-dw-1"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('data-testid="object-visibility-dw-2"');
    expect(html).toContain("Show Horizontal line dw-2");
    expect(html).toContain('data-testid="object-lock-dw-2"');
    expect(html).toContain("Unlock Horizontal line dw-2");
    expect(html).toContain('data-testid="object-edit-dw-1"');
    expect(html).toContain('data-testid="object-delete-dw-1"');
    expect(html).toContain('data-testid="object-clear"');
  });

  it("renders validated data window OHLCV and Vela indicator readout rows", () => {
    const snapshot = chartSnapshot();
    const html = renderToStaticMarkup(
      <ChartDataWindowPanel
        snapshot={snapshot}
        activeBar={snapshot.bars[0]!}
        readout={{
          date: "2026-12-25",
          time: "10:00",
          ohlc: null,
          groups: [
            {
              name: "Simple Moving Average",
              rows: [
                { label: "SMA", value: "96,000.00", color: "#2962ff" },
              ],
            },
          ],
        }}
        crosshairTime={null}
      />,
    );
    expect(html).toContain('data-testid="chart-data-window"');
    expect(html).toContain('data-source-label="Coinbase"');
    expect(html).toContain('data-precision="2"');
    expect(html).toContain('data-testid="data-window-bar"');
    expect(html).toContain('data-open="95000.00"');
    expect(html).toContain('data-close="96123.45"');
    expect(html).toContain("$96,123.45");
    expect(html).toContain('data-testid="data-window-group-simple-moving-average"');
    expect(html).toContain("SMA");
    expect(html).toContain("96,000.00");
  });

  it("renders news and watchlist panel states with explicit gaps and accessible controls", () => {
    const newsState: ChartNewsPanelState = {
      kind: "ready",
      calendar: {
        generatedAt: "2026-12-25T10:00:00.000Z",
        snapshotId: `sha256:${"c".repeat(64)}`,
        snapshotHash: "d".repeat(64),
        news: [
          {
            id: "news:0123456789abcdef",
            title: "Federal Reserve issues FOMC statement",
            link: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm",
            sourceId: "fed_rss",
            sourceLabel: "Federal Reserve",
            publishedAt: "2026-12-24T19:00:00.000Z",
            fetchedAt: "2026-12-25T10:00:00.000Z",
          },
        ],
        releases: [
          {
            id: "bea_gdp",
            title: "Gross Domestic Product",
            details: "Quarterly GDP release",
            sourceId: "bea",
            sourceLabel: "BEA",
            link: null,
            seriesId: null,
            unit: "percent",
            frequency: "quarterly",
            delayTier: "eod",
            releaseDate: null,
            asOf: null,
            fetchedAt: null,
            rawValue: null,
            freshness: "missing",
            status: "gap",
            keyState: "key_missing",
            note: "BEA API UserID is not configured.",
            placeholder: "BEA API UserID is not configured.",
            gap: {
              code: "missing_credentials",
              sourceId: "bea",
              itemId: "bea_gdp",
              message: "BEA API UserID is not configured.",
            },
          },
        ],
        sources: [],
        gaps: [
          {
            code: "missing_credentials",
            sourceId: "bea",
            itemId: "bea_gdp",
            message: "BEA API UserID is not configured.",
          },
        ],
      },
    };
    const newsHtml = renderToStaticMarkup(
      <ChartNewsPanelView state={newsState} onRetry={() => undefined} />,
    );
    expect(newsHtml).toContain('data-testid="chart-news-panel"');
    expect(newsHtml).toContain('data-testid="chart-news-item-0"');
    expect(newsHtml).toContain(
      "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm",
    );
    expect(newsHtml).toContain('target="_blank"');
    expect(newsHtml).toContain('rel="noopener noreferrer"');
    expect(newsHtml).toContain('data-testid="chart-release-bea_gdp"');
    expect(newsHtml).toContain("BEA API UserID is not configured.");
    expect(newsHtml).toContain('role="status"');

    const emptyNewsHtml = renderToStaticMarkup(
      <ChartNewsPanelView
        state={{
          kind: "ready",
          calendar: {
            generatedAt: "2026-12-25T10:00:00.000Z",
            snapshotId: `sha256:${"c".repeat(64)}`,
            snapshotHash: "d".repeat(64),
            news: [],
            releases: [],
            sources: [],
            gaps: [],
          },
        }}
        onRetry={() => undefined}
      />,
    );
    expect(emptyNewsHtml).toContain('data-testid="chart-news-empty"');
    const errorNewsHtml = renderToStaticMarkup(
      <ChartNewsPanelView
        state={{ kind: "error", message: "News calendar unavailable" }}
        onRetry={() => undefined}
      />,
    );
    expect(errorNewsHtml).toContain('data-testid="chart-news-error"');
    expect(errorNewsHtml).toContain('role="alert"');
    expect(errorNewsHtml).toContain("/api/news/calendar");

    const watchlistState: ChartWatchlistPanelState = {
      kind: "ready",
      watchlist: {
        generatedAt: "2026-12-25T10:00:00.000Z",
        items: [
          {
            symbol: "BTC-USD",
            name: "Bitcoin",
            assetClass: "crypto",
            precision: 2,
            currency: "USD",
            tickSize: "0.01",
            status: "ready",
            gap: null,
            error: null,
            price: "96123.45",
            changeAbsolute: "1123.45",
            changePercent: "1.18",
            dayRangeLow: "94500.00",
            dayRangeHigh: "96500.00",
            dayRangePositionPercent: "80.5",
            sparkline: [
              { timestamp: "2026-12-25T09:00:00.000Z", close: "96123.45" },
            ],
            source: "coinbase",
            sourceLabel: "Coinbase",
            venue: "Coinbase",
            delayTier: "real-time",
            freshness: "live",
            asOf: "2026-12-25T10:00:00.000Z",
            fetchedAt: "2026-12-25T10:00:00.000Z",
            staleAfterMs: 3_630_000,
            snapshotId: `sha256:${"e".repeat(64)}`,
          },
        ],
        availableSymbols: [
          {
            symbol: "LINK-USD",
            name: "Chainlink",
            assetClass: "crypto",
            precision: 2,
            currency: "USD",
          },
        ],
      },
    };
    const watchlistHtml = renderToStaticMarkup(
      <ChartWatchlistPanelView
        state={watchlistState}
        selectedSymbol="BTC-USD"
        addSymbol="LINK-USD"
        pendingSymbol={null}
        actionError={null}
        onAddSymbolChange={() => undefined}
        onAdd={() => undefined}
        onRemove={() => undefined}
        onSelect={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(watchlistHtml).toContain('data-testid="chart-watchlist-panel"');
    expect(watchlistHtml).toContain('data-testid="chart-watchlist-item-BTC-USD"');
    expect(watchlistHtml).toContain("$96,123.45");
    expect(watchlistHtml).toContain("+1.18%");
    expect(watchlistHtml).toContain('data-testid="chart-watchlist-select-BTC-USD"');
    expect(watchlistHtml).toContain('aria-pressed="true"');
    expect(watchlistHtml).toContain('data-testid="chart-watchlist-remove-BTC-USD"');
    expect(watchlistHtml).toContain('data-testid="chart-watchlist-add-symbol"');
    expect(watchlistHtml).toContain('data-testid="chart-watchlist-add-submit"');
  });
});
