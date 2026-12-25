import { describe, expect, it } from "vitest";
import {
  CHART_SAVED_LAYOUT_PATH,
  CHART_SAVED_LAYOUT_SCHEMA_VERSION,
  CHART_WORKSPACE_CELL_IDS,
  CHART_WORKSPACE_INDICATOR_TYPES,
  CHART_WORKSPACE_LAYOUTS,
  CHART_WORKSPACE_PATH,
  CHART_WORKSPACE_SCHEMA_VERSION,
  CHART_WORKSPACE_SCHEMA_VERSION_V1,
  chartSavedLayoutDeleteResponseSchema,
  chartSavedLayoutDocumentSchema,
  chartSavedLayoutListResponseSchema,
  chartSavedLayoutSaveResponseSchema,
  chartSavedLayoutSchema,
  chartWorkspaceResponseSchema,
  chartWorkspaceSaveResponseSchema,
  chartWorkspaceStateSchema,
  chartWorkspaceStateV1Schema,
  createDefaultChartWorkspaceCells,
  isChartWorkspaceIndicatorType,
  migrateChartWorkspaceStateV1ToV2,
} from "@chartheart/shared";

function validIndicators() {
  return [
    {
      id: "ind-1",
      type: "sma",
      inputs: { length: 20, source: "Close", color: "#2962ff" },
      hidden: false,
    },
    {
      id: "ind-2",
      type: "rsi",
      inputs: { length: 14 },
      hidden: true,
    },
  ] as const;
}

function validState() {
  return {
    schemaVersion: 2,
    layout: "single",
    activeCellId: "cell-1",
    cells: [
      {
        id: "cell-1",
        selection: {
          symbol: "BTC-USD",
          timeframe: "1h",
          rangePreset: "1M",
        },
        indicators: [...validIndicators()],
      },
      {
        id: "cell-2",
        selection: {
          symbol: "ETH-USD",
          timeframe: "1h",
          rangePreset: "1M",
        },
        indicators: [],
      },
      {
        id: "cell-3",
        selection: {
          symbol: "SOL-USD",
          timeframe: "1h",
          rangePreset: "1M",
        },
        indicators: [],
      },
      {
        id: "cell-4",
        selection: {
          symbol: "BTC-USD",
          timeframe: "4h",
          rangePreset: "1M",
        },
        indicators: [],
      },
    ],
    selection: {
      symbol: "BTC-USD",
      timeframe: "1h",
      rangePreset: "1M",
    },
    panel: "data",
    indicators: [...validIndicators()],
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
              extendRight: true,
            },
            text: {
              value: "Breakout",
              size: "normal",
              hAlign: "left",
              vAlign: "top",
            },
            locked: true,
            visible: true,
            zIndex: 1,
            createdAt: 1_798_000_000_000,
            props: { levels: [{ ratio: 0.5, enabled: true }] },
            showOn: ["60", "D"],
          },
        ],
        groups: [
          {
            id: "grp-1",
            name: "Range",
            ids: ["dw-1"],
            pane: "price",
          },
        ],
      },
    },
    drawingTools: {
      magnet: "strong",
      stay: false,
    },
    watchlist: {
      selectedSymbol: "LINK-USD",
    },
  };
}

function validV1State() {
  return {
    schemaVersion: 1,
    layout: "single",
    selection: {
      symbol: "BTC-USD",
      timeframe: "1h",
      rangePreset: "1M",
    },
    panel: "watchlist",
    indicators: [...validIndicators()],
    drawingsBySymbol: {},
    drawingTools: { magnet: "off", stay: false },
    watchlist: { selectedSymbol: "BTC-USD" },
  };
}

function validSavedLayout() {
  return {
    schemaVersion: 1,
    id: "layout-majors",
    name: "Majors 2x2",
    layout: "grid",
    activeCellId: "cell-2",
    cells: createDefaultChartWorkspaceCells({
      symbol: "BTC-USD",
      timeframe: "1h",
      rangePreset: "1M",
    }).map((cell) =>
      cell.id === "cell-2"
        ? {
            ...cell,
            selection: { symbol: "ETH-USD", timeframe: "4h", rangePreset: "3M" },
            indicators: [...validIndicators()],
          }
        : cell,
    ),
  };
}

describe("chart workspace persistence schema", () => {
  it("publishes the versioned endpoint path, layouts, cell ids and curated built-in Vela indicators", () => {
    expect(CHART_WORKSPACE_PATH).toBe("/api/market/chart/workspace");
    expect(CHART_SAVED_LAYOUT_PATH).toBe("/api/market/chart/layouts");
    expect(CHART_WORKSPACE_SCHEMA_VERSION).toBe(2);
    expect(CHART_WORKSPACE_SCHEMA_VERSION_V1).toBe(1);
    expect(CHART_SAVED_LAYOUT_SCHEMA_VERSION).toBe(1);
    expect(CHART_WORKSPACE_LAYOUTS).toEqual(["single", "grid"]);
    expect(CHART_WORKSPACE_CELL_IDS).toEqual([
      "cell-1",
      "cell-2",
      "cell-3",
      "cell-4",
    ]);
    for (const required of ["sma", "ema", "rsi", "macd", "bollinger-bands"]) {
      expect(CHART_WORKSPACE_INDICATOR_TYPES).toContain(required);
      expect(isChartWorkspaceIndicatorType(required)).toBe(true);
    }
    expect(new Set(CHART_WORKSPACE_INDICATOR_TYPES).size).toBe(
      CHART_WORKSPACE_INDICATOR_TYPES.length,
    );
    expect(isChartWorkspaceIndicatorType("unknown-indicator")).toBe(false);
  });

  it("accepts a complete validated workspace with cells, indicators, drawings, tools and context", () => {
    const parsed = chartWorkspaceStateSchema.parse(validState());
    expect(parsed.selection.symbol).toBe("BTC-USD");
    expect(parsed.cells).toHaveLength(4);
    expect(parsed.cells[1]?.selection.symbol).toBe("ETH-USD");
    expect(parsed.indicators).toHaveLength(2);
    expect(parsed.drawingsBySymbol["BTC-USD"]?.drawings[0]).toMatchObject({
      id: "dw-1",
      type: "trendline",
      locked: true,
      visible: true,
    });
    expect(parsed.drawingTools.magnet).toBe("strong");
    expect(parsed.watchlist.selectedSymbol).toBe("LINK-USD");

    const grid = chartWorkspaceStateSchema.parse({
      ...validState(),
      layout: "grid",
    });
    expect(grid.layout).toBe("grid");
  });

  it("accepts empty defaults and rejects corrupted or unsupported state", () => {
    const base = validState();
    expect(
      chartWorkspaceStateSchema.safeParse({
        ...base,
        panel: null,
        indicators: [],
        cells: [
          { ...base.cells[0], indicators: [] },
          ...base.cells.slice(1),
        ],
        drawingsBySymbol: {},
        watchlist: { selectedSymbol: null },
      }).success,
    ).toBe(true);

    const invalidStates: unknown[] = [
      null,
      { ...base, schemaVersion: 1 },
      { ...base, schemaVersion: 3 },
      { ...base, schemaVersion: 0 },
      { ...base, layout: "2x2" },
      { ...base, unexpected: true },
      { ...base, activeCellId: "cell-9" },
      { ...base, activeCellId: "cell-2" },
      {
        ...base,
        cells: base.cells.slice(0, 3),
      },
      {
        ...base,
        cells: [
          base.cells[1],
          base.cells[0],
          base.cells[2],
          base.cells[3],
        ],
      },
      {
        ...base,
        selection: { ...base.selection, symbol: "ETH-USD" },
      },
      {
        ...base,
        indicators: [],
      },
      { ...base, selection: { ...base.selection, symbol: "bad symbol" } },
      { ...base, selection: { ...base.selection, timeframe: "2m" } },
      { ...base, selection: { ...base.selection, rangePreset: "1Y" } },
      { ...base, panel: "alerts" },
      {
        ...base,
        indicators: [
          { id: "ind-1", type: "not-a-vela-indicator", inputs: {}, hidden: false },
        ],
      },
      {
        ...base,
        indicators: [
          { id: "ind-1", type: "sma", inputs: { nested: { length: 20 } }, hidden: false },
        ],
      },
      {
        ...base,
        indicators: [
          { id: "ind-1", type: "sma", inputs: { length: 20 }, hidden: false },
          { id: "ind-2", type: "sma", inputs: { length: 50 }, hidden: false },
        ],
      },
      {
        ...base,
        indicators: [
          { id: "ind-1", type: "sma", inputs: {}, hidden: false },
          { id: "ind-1", type: "rsi", inputs: {}, hidden: false },
        ],
      },
      {
        ...base,
        drawingsBySymbol: {
          "BTC-USD": {
            version: 2,
            drawings: [],
          },
        },
      },
      {
        ...base,
        drawingsBySymbol: {
          "BTC-USD": {
            version: 1,
            drawings: [
              {
                ...base.drawingsBySymbol["BTC-USD"].drawings[0],
                style: { lineColor: "#2962ff", lineWidth: 0, lineStyle: "solid" },
              },
            ],
          },
        },
      },
      {
        ...base,
        drawingsBySymbol: {
          "BTC-USD": {
            version: 1,
            drawings: [
              {
                ...base.drawingsBySymbol["BTC-USD"].drawings[0],
                anchors: [{ time: "not-a-time", price: 1 }],
              },
            ],
          },
        },
      },
      { ...base, drawingTools: { magnet: "sometimes", stay: false } },
      { ...base, watchlist: { selectedSymbol: "not valid" } },
    ];
    for (const candidate of invalidStates) {
      expect(chartWorkspaceStateSchema.safeParse(candidate).success).toBe(false);
    }
  });

  it("keeps the v1 schema and migrates a validated v1 workspace into four cells", () => {
    const v1 = chartWorkspaceStateV1Schema.parse(validV1State());
    expect(v1.layout).toBe("single");
    expect(chartWorkspaceStateSchema.safeParse(validV1State()).success).toBe(false);
    const migrated = migrateChartWorkspaceStateV1ToV2(v1);
    expect(chartWorkspaceStateSchema.parse(migrated)).toMatchObject({
      schemaVersion: 2,
      layout: "single",
      activeCellId: "cell-1",
      selection: v1.selection,
      indicators: v1.indicators,
      panel: v1.panel,
      watchlist: v1.watchlist,
    });
    expect(migrated.cells).toHaveLength(4);
    expect(migrated.cells[0]).toMatchObject({
      id: "cell-1",
      selection: v1.selection,
      indicators: v1.indicators,
    });
    expect(migrated.cells[1]?.selection).toEqual({
      symbol: "ETH-USD",
      timeframe: "1h",
      rangePreset: "1M",
    });
    expect(chartWorkspaceStateV1Schema.safeParse({ schemaVersion: 1 }).success).toBe(
      false,
    );
  });

  it("discriminates ok, empty and invalid API responses strictly", () => {
    const state = chartWorkspaceStateSchema.parse(validState());
    const updatedAt = "2026-12-25T10:00:00.000Z";
    expect(
      chartWorkspaceResponseSchema.parse({
        schemaVersion: 2,
        status: "ok",
        state,
        updatedAt,
        reason: null,
        storedSchemaVersion: null,
      }).status,
    ).toBe("ok");
    expect(
      chartWorkspaceResponseSchema.parse({
        schemaVersion: 2,
        status: "empty",
        state: null,
        updatedAt: null,
        reason: null,
        storedSchemaVersion: null,
      }).status,
    ).toBe("empty");
    expect(
      chartWorkspaceResponseSchema.parse({
        schemaVersion: 2,
        status: "invalid",
        state: null,
        updatedAt,
        reason: "unsupported_schema_version",
        storedSchemaVersion: 9,
      }).status,
    ).toBe("invalid");

    expect(
      chartWorkspaceResponseSchema.safeParse({
        schemaVersion: 2,
        status: "ok",
        state: null,
        updatedAt,
        reason: null,
        storedSchemaVersion: null,
      }).success,
    ).toBe(false);
    expect(
      chartWorkspaceResponseSchema.safeParse({
        schemaVersion: 2,
        status: "invalid",
        state: null,
        updatedAt,
        reason: "unsupported_schema_version",
        storedSchemaVersion: null,
      }).success,
    ).toBe(false);
    expect(
      chartWorkspaceResponseSchema.safeParse({
        schemaVersion: 2,
        status: "invalid",
        state,
        updatedAt,
        reason: "invalid_state",
        storedSchemaVersion: null,
      }).success,
    ).toBe(false);
    expect(
      chartWorkspaceSaveResponseSchema.parse({
        schemaVersion: 2,
        status: "saved",
        state,
        updatedAt,
      }).status,
    ).toBe("saved");
  });

  it("validates saved layout documents, list/save/delete responses strictly", () => {
    const saved = validSavedLayout();
    const parsed = chartSavedLayoutDocumentSchema.parse(saved);
    expect(parsed.cells).toHaveLength(4);
    expect(parsed.layout).toBe("grid");
    expect(parsed.activeCellId).toBe("cell-2");
    expect(
      chartSavedLayoutDocumentSchema.safeParse({
        ...saved,
        name: "   ",
      }).success,
    ).toBe(false);
    expect(
      chartSavedLayoutDocumentSchema.safeParse({
        ...saved,
        id: "bad id",
      }).success,
    ).toBe(false);
    expect(
      chartSavedLayoutDocumentSchema.safeParse({
        ...saved,
        layout: "2x2",
      }).success,
    ).toBe(false);
    expect(
      chartSavedLayoutDocumentSchema.safeParse({
        ...saved,
        cells: saved.cells.slice(0, 3),
      }).success,
    ).toBe(false);
    expect(
      chartSavedLayoutDocumentSchema.safeParse({
        ...saved,
        extra: true,
      }).success,
    ).toBe(false);

    const createdAt = "2026-12-25T10:00:00.000Z";
    const updatedAt = "2026-12-25T10:05:00.000Z";
    const record = chartSavedLayoutSchema.parse({ ...parsed, createdAt, updatedAt });
    expect(record.id).toBe("layout-majors");
    expect(
      chartSavedLayoutListResponseSchema.parse({
        schemaVersion: 1,
        layouts: [record],
        invalidCount: 1,
      }),
    ).toMatchObject({ layouts: [record], invalidCount: 1 });
    expect(
      chartSavedLayoutSaveResponseSchema.parse({
        schemaVersion: 1,
        status: "saved",
        layout: record,
      }).status,
    ).toBe("saved");
    expect(
      chartSavedLayoutDeleteResponseSchema.parse({
        schemaVersion: 1,
        status: "deleted",
        id: "layout-majors",
      }).id,
    ).toBe("layout-majors");
    expect(
      chartSavedLayoutListResponseSchema.safeParse({
        schemaVersion: 1,
        layouts: [record],
        invalidCount: -1,
      }).success,
    ).toBe(false);
    expect(
      chartSavedLayoutListResponseSchema.safeParse({
        schemaVersion: 1,
        layouts: [{ ...record, extra: true }],
        invalidCount: 0,
      }).success,
    ).toBe(false);
  });
});
