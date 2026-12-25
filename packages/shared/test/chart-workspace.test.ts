import { describe, expect, it } from "vitest";
import {
  CHART_WORKSPACE_INDICATOR_TYPES,
  CHART_WORKSPACE_PATH,
  CHART_WORKSPACE_SCHEMA_VERSION,
  chartWorkspaceResponseSchema,
  chartWorkspaceSaveResponseSchema,
  chartWorkspaceStateSchema,
  isChartWorkspaceIndicatorType,
} from "@chartheart/shared";

function validState() {
  return {
    schemaVersion: 1,
    layout: "single",
    selection: {
      symbol: "BTC-USD",
      timeframe: "1h",
      rangePreset: "1M",
    },
    panel: "data",
    indicators: [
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
    ],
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

describe("chart workspace persistence schema", () => {
  it("publishes the versioned endpoint path and curated built-in Vela indicators", () => {
    expect(CHART_WORKSPACE_PATH).toBe("/api/market/chart/workspace");
    expect(CHART_WORKSPACE_SCHEMA_VERSION).toBe(1);
    for (const required of ["sma", "ema", "rsi", "macd", "bollinger-bands"]) {
      expect(CHART_WORKSPACE_INDICATOR_TYPES).toContain(required);
      expect(isChartWorkspaceIndicatorType(required)).toBe(true);
    }
    expect(new Set(CHART_WORKSPACE_INDICATOR_TYPES).size).toBe(
      CHART_WORKSPACE_INDICATOR_TYPES.length,
    );
    expect(isChartWorkspaceIndicatorType("unknown-indicator")).toBe(false);
  });

  it("accepts a complete validated workspace with indicators, drawings, tools and context", () => {
    const parsed = chartWorkspaceStateSchema.parse(validState());
    expect(parsed.selection.symbol).toBe("BTC-USD");
    expect(parsed.indicators).toHaveLength(2);
    expect(parsed.drawingsBySymbol["BTC-USD"]?.drawings[0]).toMatchObject({
      id: "dw-1",
      type: "trendline",
      locked: true,
      visible: true,
    });
    expect(parsed.drawingTools.magnet).toBe("strong");
    expect(parsed.watchlist.selectedSymbol).toBe("LINK-USD");
  });

  it("accepts empty defaults and rejects corrupted or unsupported state", () => {
    const base = validState();
    expect(
      chartWorkspaceStateSchema.safeParse({
        ...base,
        panel: null,
        indicators: [],
        drawingsBySymbol: {},
        watchlist: { selectedSymbol: null },
      }).success,
    ).toBe(true);

    const invalidStates: unknown[] = [
      null,
      { ...base, schemaVersion: 2 },
      { ...base, schemaVersion: 0 },
      { ...base, layout: "grid" },
      { ...base, unexpected: true },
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

  it("discriminates ok, empty and invalid API responses strictly", () => {
    const state = chartWorkspaceStateSchema.parse(validState());
    const updatedAt = "2026-12-25T10:00:00.000Z";
    expect(
      chartWorkspaceResponseSchema.parse({
        schemaVersion: 1,
        status: "ok",
        state,
        updatedAt,
        reason: null,
        storedSchemaVersion: null,
      }).status,
    ).toBe("ok");
    expect(
      chartWorkspaceResponseSchema.parse({
        schemaVersion: 1,
        status: "empty",
        state: null,
        updatedAt: null,
        reason: null,
        storedSchemaVersion: null,
      }).status,
    ).toBe("empty");
    expect(
      chartWorkspaceResponseSchema.parse({
        schemaVersion: 1,
        status: "invalid",
        state: null,
        updatedAt,
        reason: "unsupported_schema_version",
        storedSchemaVersion: 9,
      }).status,
    ).toBe("invalid");

    expect(
      chartWorkspaceResponseSchema.safeParse({
        schemaVersion: 1,
        status: "ok",
        state: null,
        updatedAt,
        reason: null,
        storedSchemaVersion: null,
      }).success,
    ).toBe(false);
    expect(
      chartWorkspaceResponseSchema.safeParse({
        schemaVersion: 1,
        status: "invalid",
        state: null,
        updatedAt,
        reason: "unsupported_schema_version",
        storedSchemaVersion: null,
      }).success,
    ).toBe(false);
    expect(
      chartWorkspaceResponseSchema.safeParse({
        schemaVersion: 1,
        status: "invalid",
        state,
        updatedAt,
        reason: "invalid_state",
        storedSchemaVersion: null,
      }).success,
    ).toBe(false);
    expect(
      chartWorkspaceSaveResponseSchema.parse({
        schemaVersion: 1,
        status: "saved",
        state,
        updatedAt,
      }).status,
    ).toBe("saved");
  });
});
