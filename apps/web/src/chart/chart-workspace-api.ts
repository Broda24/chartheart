import type {
  ChartSavedLayout,
  ChartSavedLayoutDeleteResponse,
  ChartSavedLayoutDocument,
  ChartSavedLayoutListResponse,
  ChartSavedLayoutSaveResponse,
  ChartSymbolSource,
  ChartWorkspaceCell,
  ChartWorkspaceCellId,
  ChartWorkspaceDrawing,
  ChartWorkspaceDrawingsDocument,
  ChartWorkspaceIndicatorConfig,
  ChartWorkspaceIndicatorInputs,
  ChartWorkspaceLayout,
  ChartWorkspacePanelId,
  ChartWorkspaceResponse,
  ChartWorkspaceSelection,
  ChartWorkspaceState,
} from "@chartheart/shared";
import { catalogInstrumentFor, normalizeCatalogSymbol } from "@chartheart/shared/catalog";
import { ApiError, requestJson } from "../api";
import {
  CHART_HISTORY_TIMEFRAMES,
  CHART_RANGE_PRESETS,
  isAlpacaChartTimeframe,
} from "./chart-api";
import { isChartWorkspaceIndicatorType } from "./indicator-catalog";

export const CHART_WORKSPACE_API_PATH = "/api/market/chart/workspace";
export const CHART_SAVED_LAYOUT_API_PATH = "/api/market/chart/layouts";
export const CHART_WORKSPACE_SCHEMA_VERSION = 2 as const;
export const CHART_SAVED_LAYOUT_SCHEMA_VERSION = 1 as const;
export const CHART_WORKSPACE_LAYOUTS = ["single", "grid"] as const;
export const CHART_WORKSPACE_CELL_IDS = [
  "cell-1",
  "cell-2",
  "cell-3",
  "cell-4",
] as const satisfies readonly ChartWorkspaceCellId[];
export const CHART_WORKSPACE_PANEL_IDS = [
  "watchlist",
  "data",
  "news",
  "objects",
] as const satisfies readonly ChartWorkspacePanelId[];
export const CHART_WORKSPACE_MAGNET_MODES = [
  "off",
  "weak",
  "strong",
] as const;

const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9._/-]{1,31}$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const INPUT_KEY_PATTERN = /^[A-Za-z0-9_]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ISO_TIMESTAMP_PATTERN.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function isPanelId(value: unknown): value is ChartWorkspacePanelId {
  return (
    typeof value === "string" &&
    (CHART_WORKSPACE_PANEL_IDS as readonly string[]).includes(value)
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isTimeframeValue(
  value: unknown,
): value is ChartWorkspaceSelection["timeframe"] {
  return (
    typeof value === "string" &&
    (CHART_HISTORY_TIMEFRAMES as readonly string[]).includes(value)
  );
}

function isRangeValue(
  value: unknown,
): value is ChartWorkspaceSelection["rangePreset"] {
  return (
    typeof value === "string" &&
    (CHART_RANGE_PRESETS as readonly string[]).includes(value)
  );
}

function isMagnetMode(
  value: unknown,
): value is ChartWorkspaceState["drawingTools"]["magnet"] {
  return (
    typeof value === "string" &&
    (CHART_WORKSPACE_MAGNET_MODES as readonly string[]).includes(value)
  );
}

function parseSelection(value: unknown): ChartWorkspaceSelection | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["symbol", "timeframe", "rangePreset"]) ||
    typeof value.symbol !== "string" ||
    !SYMBOL_PATTERN.test(value.symbol) ||
    !isTimeframeValue(value.timeframe) ||
    !isRangeValue(value.rangePreset)
  ) {
    return null;
  }
  return {
    symbol: value.symbol,
    timeframe: value.timeframe,
    rangePreset: value.rangePreset,
  };
}

function isIndicatorInputValue(value: unknown): value is string | number | boolean {
  return (
    typeof value === "boolean" ||
    (typeof value === "string" && value.length <= 120) ||
    isFiniteNumber(value)
  );
}

function parseIndicatorInputs(value: unknown): ChartWorkspaceIndicatorInputs | null {
  if (!isRecord(value) || Object.keys(value).length > 48) {
    return null;
  }
  const inputs: Record<string, string | number | boolean> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (
      key.length === 0 ||
      key.length > 64 ||
      !INPUT_KEY_PATTERN.test(key) ||
      !isIndicatorInputValue(entry)
    ) {
      return null;
    }
    inputs[key] = entry;
  }
  return inputs;
}

function parseIndicator(value: unknown): ChartWorkspaceIndicatorConfig | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["id", "type", "inputs", "hidden"]) ||
    typeof value.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(value.id) ||
    typeof value.type !== "string" ||
    !isChartWorkspaceIndicatorType(value.type) ||
    typeof value.hidden !== "boolean"
  ) {
    return null;
  }
  const inputs = parseIndicatorInputs(value.inputs);
  if (inputs === null) {
    return null;
  }
  return {
    id: value.id,
    type: value.type,
    inputs,
    hidden: value.hidden,
  };
}

function parseDrawingStyle(value: unknown): ChartWorkspaceDrawing["style"] | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "lineColor",
      "lineWidth",
      "lineStyle",
      "fillColor",
      "fillOpacity",
      "arrowLeft",
      "arrowRight",
      "extendLeft",
      "extendRight",
      "priceLabels",
    ]) ||
    typeof value.lineColor !== "string" ||
    value.lineColor.length === 0 ||
    value.lineColor.length > 64 ||
    !isFiniteNumber(value.lineWidth) ||
    value.lineWidth <= 0 ||
    value.lineWidth > 100 ||
    (value.lineStyle !== "solid" &&
      value.lineStyle !== "dashed" &&
      value.lineStyle !== "dotted")
  ) {
    return null;
  }
  const style: {
    lineColor: string;
    lineWidth: number;
    lineStyle: "solid" | "dashed" | "dotted";
    fillColor?: string;
    fillOpacity?: number;
    arrowLeft?: boolean;
    arrowRight?: boolean;
    extendLeft?: boolean;
    extendRight?: boolean;
    priceLabels?: boolean;
  } = {
    lineColor: value.lineColor,
    lineWidth: value.lineWidth,
    lineStyle: value.lineStyle,
  };
  if (value.fillColor !== undefined) {
    if (
      typeof value.fillColor !== "string" ||
      value.fillColor.length === 0 ||
      value.fillColor.length > 64
    ) {
      return null;
    }
    style.fillColor = value.fillColor;
  }
  if (value.fillOpacity !== undefined) {
    if (
      !isFiniteNumber(value.fillOpacity) ||
      value.fillOpacity < 0 ||
      value.fillOpacity > 1
    ) {
      return null;
    }
    style.fillOpacity = value.fillOpacity;
  }
  for (const key of [
    "arrowLeft",
    "arrowRight",
    "extendLeft",
    "extendRight",
    "priceLabels",
  ] as const) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== "boolean") {
        return null;
      }
      style[key] = value[key];
    }
  }
  return style;
}

function parseDrawingText(value: unknown): ChartWorkspaceDrawing["text"] | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "value",
      "color",
      "size",
      "hAlign",
      "vAlign",
      "bold",
      "italic",
      "place",
      "side",
    ]) ||
    typeof value.value !== "string" ||
    value.value.length > 2_000 ||
    (value.color !== undefined &&
      (typeof value.color !== "string" ||
        value.color.length === 0 ||
        value.color.length > 64)) ||
    !["tiny", "small", "normal", "large", "huge", "auto"].includes(
      String(value.size),
    ) ||
    !["left", "center", "right"].includes(String(value.hAlign)) ||
    !["top", "center", "bottom"].includes(String(value.vAlign)) ||
    (value.bold !== undefined && typeof value.bold !== "boolean") ||
    (value.italic !== undefined && typeof value.italic !== "boolean") ||
    (value.place !== undefined &&
      (typeof value.place !== "string" ||
        !["start", "middle", "end"].includes(value.place))) ||
    (value.side !== undefined &&
      (typeof value.side !== "string" ||
        !["above", "below"].includes(value.side)))
  ) {
    return null;
  }
  const text: NonNullable<ChartWorkspaceDrawing["text"]> = {
    value: value.value,
    size: value.size as NonNullable<ChartWorkspaceDrawing["text"]>["size"],
    hAlign: value.hAlign as NonNullable<ChartWorkspaceDrawing["text"]>["hAlign"],
    vAlign: value.vAlign as NonNullable<ChartWorkspaceDrawing["text"]>["vAlign"],
  };
  if (typeof value.color === "string") {
    text.color = value.color;
  }
  if (typeof value.bold === "boolean") {
    text.bold = value.bold;
  }
  if (typeof value.italic === "boolean") {
    text.italic = value.italic;
  }
  if (typeof value.place === "string") {
    text.place = value.place as NonNullable<
      NonNullable<ChartWorkspaceDrawing["text"]>["place"]
    >;
  }
  if (typeof value.side === "string") {
    text.side = value.side as NonNullable<
      NonNullable<ChartWorkspaceDrawing["text"]>["side"]
    >;
  }
  return text;
}

function parseDrawing(value: unknown): ChartWorkspaceDrawing | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "id",
      "type",
      "paneId",
      "anchors",
      "style",
      "text",
      "locked",
      "visible",
      "zIndex",
      "createdAt",
      "props",
      "showOn",
    ]) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    value.id.length > 64 ||
    typeof value.type !== "string" ||
    !/^[A-Za-z0-9_.-]{1,80}$/.test(value.type) ||
    typeof value.paneId !== "string" ||
    value.paneId.length === 0 ||
    value.paneId.length > 80 ||
    !Array.isArray(value.anchors) ||
    value.anchors.length < 1 ||
    value.anchors.length > 64 ||
    typeof value.locked !== "boolean" ||
    typeof value.visible !== "boolean" ||
    !isFiniteNumber(value.zIndex) ||
    !isFiniteNumber(value.createdAt)
  ) {
    return null;
  }
  const anchors: Array<{ time: number; price: number }> = [];
  for (const anchor of value.anchors) {
    if (
      !isRecord(anchor) ||
      !hasOnlyKeys(anchor, ["time", "price"]) ||
      !isFiniteNumber(anchor.time) ||
      !isFiniteNumber(anchor.price)
    ) {
      return null;
    }
    anchors.push({ time: anchor.time, price: anchor.price });
  }
  const style = parseDrawingStyle(value.style);
  if (style === null) {
    return null;
  }
  const drawing: ChartWorkspaceDrawing = {
    id: value.id,
    type: value.type,
    paneId: value.paneId,
    anchors,
    style,
    locked: value.locked,
    visible: value.visible,
    zIndex: value.zIndex,
    createdAt: value.createdAt,
  };
  if (value.text !== undefined) {
    const text = parseDrawingText(value.text);
    if (text === null) {
      return null;
    }
    drawing.text = text;
  }
  if (value.props !== undefined) {
    if (!isRecord(value.props)) {
      return null;
    }
    drawing.props = value.props;
  }
  if (value.showOn !== undefined) {
    if (
      !Array.isArray(value.showOn) ||
      value.showOn.length > 16 ||
      !value.showOn.every(
        (entry) =>
          typeof entry === "string" && /^[A-Za-z0-9]{1,8}$/.test(entry),
      )
    ) {
      return null;
    }
    drawing.showOn = [...(value.showOn as string[])];
  }
  return drawing;
}

function parseDrawingsDocument(
  value: unknown,
): ChartWorkspaceDrawingsDocument | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["version", "drawings", "groups"]) ||
    value.version !== 1 ||
    !Array.isArray(value.drawings) ||
    value.drawings.length > 256
  ) {
    return null;
  }
  const drawings: ChartWorkspaceDrawing[] = [];
  for (const rawDrawing of value.drawings) {
    const drawing = parseDrawing(rawDrawing);
    if (drawing === null) {
      return null;
    }
    drawings.push(drawing);
  }
  const document: ChartWorkspaceDrawingsDocument = {
    version: 1,
    drawings,
  };
  if (value.groups !== undefined) {
    if (!Array.isArray(value.groups) || value.groups.length > 64) {
      return null;
    }
    const groups: Array<{
      id: string;
      name: string;
      ids: string[];
      pane?: string;
    }> = [];
    for (const rawGroup of value.groups) {
      if (
        !isRecord(rawGroup) ||
        !hasOnlyKeys(rawGroup, ["id", "name", "ids", "pane"]) ||
        typeof rawGroup.id !== "string" ||
        rawGroup.id.length === 0 ||
        rawGroup.id.length > 64 ||
        typeof rawGroup.name !== "string" ||
        rawGroup.name.length > 120 ||
        !Array.isArray(rawGroup.ids) ||
        rawGroup.ids.length > 128 ||
        !rawGroup.ids.every(
          (entry) => typeof entry === "string" && entry.length > 0 && entry.length <= 64,
        ) ||
        (rawGroup.pane !== undefined &&
          (typeof rawGroup.pane !== "string" ||
            rawGroup.pane.length === 0 ||
            rawGroup.pane.length > 80))
      ) {
        return null;
      }
      const group: { id: string; name: string; ids: string[]; pane?: string } = {
        id: rawGroup.id,
        name: rawGroup.name,
        ids: [...(rawGroup.ids as string[])],
      };
      if (typeof rawGroup.pane === "string") {
        group.pane = rawGroup.pane;
      }
      groups.push(group);
    }
    document.groups = groups;
  }
  return document;
}

function parseCell(value: unknown): ChartWorkspaceCell | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["id", "selection", "indicators"]) ||
    typeof value.id !== "string" ||
    !(CHART_WORKSPACE_CELL_IDS as readonly string[]).includes(value.id) ||
    !Array.isArray(value.indicators) ||
    value.indicators.length > 24
  ) {
    return null;
  }
  const selection = parseSelection(value.selection);
  if (selection === null) {
    return null;
  }
  const indicators: ChartWorkspaceIndicatorConfig[] = [];
  const indicatorIds = new Set<string>();
  const indicatorTypes = new Set<string>();
  for (const rawIndicator of value.indicators) {
    const indicator = parseIndicator(rawIndicator);
    if (
      indicator === null ||
      indicatorIds.has(indicator.id) ||
      indicatorTypes.has(indicator.type)
    ) {
      return null;
    }
    indicatorIds.add(indicator.id);
    indicatorTypes.add(indicator.type);
    indicators.push(indicator);
  }
  return {
    id: value.id as ChartWorkspaceCellId,
    selection,
    indicators,
  };
}

function parseCells(value: unknown): ChartWorkspaceCell[] | null {
  if (
    !Array.isArray(value) ||
    value.length !== CHART_WORKSPACE_CELL_IDS.length
  ) {
    return null;
  }
  const cells: ChartWorkspaceCell[] = [];
  for (const [index, rawCell] of value.entries()) {
    const cell = parseCell(rawCell);
    if (cell === null || cell.id !== CHART_WORKSPACE_CELL_IDS[index]) {
      return null;
    }
    cells.push(cell);
  }
  return cells;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableJson(entry)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function parseChartWorkspaceState(
  value: unknown,
): ChartWorkspaceState | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "layout",
      "activeCellId",
      "cells",
      "selection",
      "panel",
      "indicators",
      "drawingsBySymbol",
      "drawingTools",
      "watchlist",
    ]) ||
    value.schemaVersion !== CHART_WORKSPACE_SCHEMA_VERSION ||
    typeof value.layout !== "string" ||
    !(CHART_WORKSPACE_LAYOUTS as readonly string[]).includes(value.layout) ||
    typeof value.activeCellId !== "string" ||
    !(CHART_WORKSPACE_CELL_IDS as readonly string[]).includes(value.activeCellId) ||
    !Array.isArray(value.indicators) ||
    value.indicators.length > 24 ||
    !isRecord(value.drawingsBySymbol) ||
    Object.keys(value.drawingsBySymbol).length > 24 ||
    !isRecord(value.drawingTools) ||
    !hasOnlyKeys(value.drawingTools, ["magnet", "stay"]) ||
    !isMagnetMode(value.drawingTools.magnet) ||
    typeof value.drawingTools.stay !== "boolean" ||
    !isRecord(value.watchlist) ||
    !hasOnlyKeys(value.watchlist, ["selectedSymbol"]) ||
    !(value.watchlist.selectedSymbol === null ||
      (typeof value.watchlist.selectedSymbol === "string" &&
        SYMBOL_PATTERN.test(value.watchlist.selectedSymbol)))
  ) {
    return null;
  }
  const cells = parseCells(value.cells);
  if (cells === null) {
    return null;
  }
  const selection = parseSelection(value.selection);
  if (selection === null) {
    return null;
  }
  const panel =
    value.panel === null
      ? null
      : isPanelId(value.panel)
        ? value.panel
        : undefined;
  if (panel === undefined) {
    return null;
  }
  const indicators: ChartWorkspaceIndicatorConfig[] = [];
  const indicatorIds = new Set<string>();
  const indicatorTypes = new Set<string>();
  for (const rawIndicator of value.indicators) {
    const indicator = parseIndicator(rawIndicator);
    if (
      indicator === null ||
      indicatorIds.has(indicator.id) ||
      indicatorTypes.has(indicator.type)
    ) {
      return null;
    }
    indicatorIds.add(indicator.id);
    indicatorTypes.add(indicator.type);
    indicators.push(indicator);
  }
  const activeCellId = value.activeCellId as ChartWorkspaceCellId;
  const activeCell = cells.find((cell) => cell.id === activeCellId);
  if (
    activeCell === undefined ||
    stableJson(activeCell.selection) !== stableJson(selection) ||
    stableJson(activeCell.indicators) !== stableJson(indicators)
  ) {
    return null;
  }
  const drawingsBySymbol: Record<string, ChartWorkspaceDrawingsDocument> = {};
  for (const [symbol, rawDocument] of Object.entries(value.drawingsBySymbol)) {
    if (!SYMBOL_PATTERN.test(symbol)) {
      return null;
    }
    const document = parseDrawingsDocument(rawDocument);
    if (document === null) {
      return null;
    }
    drawingsBySymbol[symbol] = document;
  }
  return {
    schemaVersion: 2,
    layout: value.layout as ChartWorkspaceLayout,
    activeCellId,
    cells,
    selection,
    panel,
    indicators,
    drawingsBySymbol,
    drawingTools: {
      magnet: value.drawingTools.magnet,
      stay: value.drawingTools.stay,
    },
    watchlist: {
      selectedSymbol: value.watchlist.selectedSymbol,
    },
  };
}

export function parseChartWorkspaceResponse(
  value: unknown,
): ChartWorkspaceResponse | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "status",
      "state",
      "updatedAt",
      "reason",
      "storedSchemaVersion",
    ]) ||
    value.schemaVersion !== CHART_WORKSPACE_SCHEMA_VERSION ||
    typeof value.status !== "string"
  ) {
    return null;
  }
  if (value.status === "ok") {
    if (
      !isIsoTimestamp(value.updatedAt) ||
      value.reason !== null ||
      value.storedSchemaVersion !== null
    ) {
      return null;
    }
    const state = parseChartWorkspaceState(value.state);
    if (state === null) {
      return null;
    }
    return {
      schemaVersion: 2,
      status: "ok",
      state,
      updatedAt: value.updatedAt,
      reason: null,
      storedSchemaVersion: null,
    };
  }
  if (value.status === "empty") {
    if (
      value.state !== null ||
      value.updatedAt !== null ||
      value.reason !== null ||
      value.storedSchemaVersion !== null
    ) {
      return null;
    }
    return {
      schemaVersion: 2,
      status: "empty",
      state: null,
      updatedAt: null,
      reason: null,
      storedSchemaVersion: null,
    };
  }
  if (value.status === "invalid") {
    if (
      value.state !== null ||
      !isIsoTimestamp(value.updatedAt) ||
      (value.reason !== "invalid_state" &&
        value.reason !== "unsupported_schema_version") ||
      !(
        value.storedSchemaVersion === null ||
        (typeof value.storedSchemaVersion === "number" &&
          Number.isInteger(value.storedSchemaVersion) &&
          value.storedSchemaVersion >= 0)
      ) ||
      (value.reason === "unsupported_schema_version" &&
        value.storedSchemaVersion === null)
    ) {
      return null;
    }
    return {
      schemaVersion: 2,
      status: "invalid",
      state: null,
      updatedAt: value.updatedAt,
      reason: value.reason,
      storedSchemaVersion: value.storedSchemaVersion,
    };
  }
  return null;
}

function parseSaveResponse(
  value: unknown,
): { readonly state: ChartWorkspaceState; readonly updatedAt: string } | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["schemaVersion", "status", "state", "updatedAt"]) ||
    value.schemaVersion !== CHART_WORKSPACE_SCHEMA_VERSION ||
    value.status !== "saved" ||
    !isIsoTimestamp(value.updatedAt)
  ) {
    return null;
  }
  const state = parseChartWorkspaceState(value.state);
  if (state === null) {
    return null;
  }
  return { state, updatedAt: value.updatedAt };
}

export function createDefaultChartWorkspaceCells(
  primary: ChartWorkspaceSelection,
): ChartWorkspaceCell[] {
  return [
    {
      id: "cell-1",
      selection: { ...primary },
      indicators: [],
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
  ];
}

export function createDefaultChartWorkspaceState(
  selection: ChartWorkspaceSelection,
  layout: ChartWorkspaceLayout = "single",
): ChartWorkspaceState {
  const cells = createDefaultChartWorkspaceCells(selection);
  return {
    schemaVersion: 2,
    layout,
    activeCellId: "cell-1",
    cells,
    selection: { ...selection },
    panel: null,
    indicators: [],
    drawingsBySymbol: {},
    drawingTools: {
      magnet: "off",
      stay: false,
    },
    watchlist: {
      selectedSymbol: null,
    },
  };
}

export function activeCellForState(
  state: ChartWorkspaceState,
): ChartWorkspaceCell {
  const active =
    state.cells.find((cell) => cell.id === state.activeCellId) ??
    state.cells[0];
  if (active === undefined) {
    throw new Error("Chart workspace state has no cells");
  }
  return active;
}

export function buildCellWorkspaceView(
  state: ChartWorkspaceState,
  cellId: ChartWorkspaceCellId,
): ChartWorkspaceState {
  const cell = state.cells.find((entry) => entry.id === cellId);
  if (cell === undefined) {
    return state;
  }
  return {
    ...state,
    activeCellId: cellId,
    selection: { ...cell.selection },
    indicators: cell.indicators,
  };
}

export function syncChartWorkspaceMirrors(
  state: ChartWorkspaceState,
): ChartWorkspaceState {
  const active =
    state.cells.find((cell) => cell.id === state.activeCellId) ?? state.cells[0];
  if (active === undefined) {
    return state;
  }
  if (
    active.id === state.activeCellId &&
    stableJson(active.selection) === stableJson(state.selection) &&
    stableJson(active.indicators) === stableJson(state.indicators)
  ) {
    return state;
  }
  return {
    ...state,
    activeCellId: active.id,
    selection: { ...active.selection },
    indicators: active.indicators,
  };
}

export function updateCellSelection(
  state: ChartWorkspaceState,
  cellId: ChartWorkspaceCellId,
  selection: ChartWorkspaceSelection,
): ChartWorkspaceState {
  const cells = state.cells.map((cell) =>
    cell.id === cellId ? { ...cell, selection: { ...selection } } : cell,
  );
  return syncChartWorkspaceMirrors({ ...state, cells });
}

export function applyUrlStateToWorkspace(
  state: ChartWorkspaceState,
  selection: ChartWorkspaceSelection,
  layout: ChartWorkspaceLayout,
): ChartWorkspaceState {
  const active = activeCellForState(state);
  let next = state;
  if (next.layout !== layout) {
    next = syncChartWorkspaceMirrors({ ...next, layout });
  }
  if (
    active.selection.symbol !== selection.symbol ||
    active.selection.timeframe !== selection.timeframe ||
    active.selection.rangePreset !== selection.rangePreset
  ) {
    next = updateCellSelection(next, active.id, selection);
  }
  return next;
}

export function applyCellWorkspaceViewToState(
  state: ChartWorkspaceState,
  cellId: ChartWorkspaceCellId,
  nextView: ChartWorkspaceState,
): ChartWorkspaceState {
  const cell = state.cells.find((entry) => entry.id === cellId);
  if (cell === undefined) {
    return state;
  }
  const cells = state.cells.map((entry) =>
    entry.id === cellId
      ? {
          ...entry,
          selection: { ...nextView.selection },
          indicators: nextView.indicators,
        }
      : entry,
  );
  const nextState: ChartWorkspaceState = {
    ...state,
    layout: nextView.layout,
    panel: nextView.panel,
    drawingsBySymbol: nextView.drawingsBySymbol,
    drawingTools: nextView.drawingTools,
    watchlist: nextView.watchlist,
    cells,
  };
  return syncChartWorkspaceMirrors(nextState);
}

export function applySavedLayoutToWorkspace(
  state: ChartWorkspaceState,
  saved: ChartSavedLayoutDocument | ChartSavedLayout,
): { readonly state: ChartWorkspaceState; readonly warnings: readonly string[] } {
  const warnings: string[] = [];
  const defaultCells = createDefaultChartWorkspaceCells(state.selection);
  const cells = saved.cells.map((cell, index) => {
    const fallbackCell = defaultCells[index] ?? defaultCells[0];
    const fallbackSelection =
      fallbackCell?.selection ?? {
        symbol: "BTC-USD",
        timeframe: "1h",
        rangePreset: "1M",
      };
    const resolved = resolveUsableSelection(cell.selection, fallbackSelection);
    if (stableJson(resolved) !== stableJson(cell.selection)) {
      warnings.push(
        `${cell.id} selection ${cell.selection.symbol} ${cell.selection.timeframe} was not usable and fell back to ${resolved.symbol} ${resolved.timeframe}.`,
      );
    }
    return {
      id: cell.id,
      selection: resolved,
      indicators: cell.indicators,
    };
  });
  const next: ChartWorkspaceState = {
    ...state,
    layout: saved.layout,
    activeCellId: saved.activeCellId,
    cells,
  };
  return { state: syncChartWorkspaceMirrors(next), warnings };
}

export function createSavedLayoutDocument(
  state: ChartWorkspaceState,
  name: string,
  id: string,
): ChartSavedLayoutDocument {
  return {
    schemaVersion: CHART_SAVED_LAYOUT_SCHEMA_VERSION,
    id,
    name,
    layout: state.layout,
    activeCellId: state.activeCellId,
    cells: state.cells.map((cell) => ({
      id: cell.id,
      selection: { ...cell.selection },
      indicators: cell.indicators.map((indicator) => ({
        ...indicator,
        inputs: { ...indicator.inputs },
      })),
    })),
  };
}

export function resolveUsableSelection(
  selection: ChartWorkspaceSelection,
  fallback: ChartWorkspaceSelection,
): ChartWorkspaceSelection {
  const normalizedSymbol = normalizeCatalogSymbol(selection.symbol);
  if (normalizedSymbol === null) {
    return fallback;
  }
  const instrument = catalogInstrumentFor(normalizedSymbol);
  let source: ChartSymbolSource;
  if (instrument !== null) {
    source = instrument.source;
  } else if (/^[A-Z0-9]{2,16}-[A-Z0-9]{2,16}$/.test(normalizedSymbol)) {
    source = "coinbase";
  } else {
    return fallback;
  }
  if (source === "alpaca" && !isAlpacaChartTimeframe(selection.timeframe)) {
    return fallback;
  }
  if (
    !(CHART_HISTORY_TIMEFRAMES as readonly string[]).includes(
      selection.timeframe,
    ) ||
    !(CHART_RANGE_PRESETS as readonly string[]).includes(
      selection.rangePreset,
    )
  ) {
    return fallback;
  }
  return {
    symbol: normalizedSymbol,
    timeframe: selection.timeframe,
    rangePreset: selection.rangePreset,
  };
}

export async function loadChartWorkspace(): Promise<ChartWorkspaceResponse> {
  const body = await requestJson(CHART_WORKSPACE_API_PATH, { method: "GET" });
  const parsed = parseChartWorkspaceResponse(body);
  if (parsed === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected chart workspace response.",
    );
  }
  return parsed;
}

export async function saveChartWorkspace(
  state: ChartWorkspaceState,
  csrfToken: string,
): Promise<{ readonly updatedAt: string }> {
  const body = await requestJson(CHART_WORKSPACE_API_PATH, {
    method: "PUT",
    headers: { "x-csrf-token": csrfToken },
    body: JSON.stringify(state),
  });
  const parsed = parseSaveResponse(body);
  if (parsed === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected chart workspace save response.",
    );
  }
  return { updatedAt: parsed.updatedAt };
}

function parseSavedLayoutDocument(
  value: unknown,
): ChartSavedLayoutDocument | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "id",
      "name",
      "layout",
      "activeCellId",
      "cells",
    ]) ||
    value.schemaVersion !== CHART_SAVED_LAYOUT_SCHEMA_VERSION ||
    typeof value.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(value.id) ||
    typeof value.name !== "string" ||
    value.name.length < 1 ||
    value.name.length > 80 ||
    value.name.trim().length === 0 ||
    typeof value.layout !== "string" ||
    !(CHART_WORKSPACE_LAYOUTS as readonly string[]).includes(value.layout) ||
    typeof value.activeCellId !== "string" ||
    !(CHART_WORKSPACE_CELL_IDS as readonly string[]).includes(value.activeCellId)
  ) {
    return null;
  }
  const cells = parseCells(value.cells);
  if (cells === null) {
    return null;
  }
  return {
    schemaVersion: 1,
    id: value.id,
    name: value.name,
    layout: value.layout as ChartWorkspaceLayout,
    activeCellId: value.activeCellId as ChartWorkspaceCellId,
    cells,
  };
}

export function parseChartSavedLayout(value: unknown): ChartSavedLayout | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "id",
      "name",
      "layout",
      "activeCellId",
      "cells",
      "createdAt",
      "updatedAt",
    ])
  ) {
    return null;
  }
  const document = parseSavedLayoutDocument({
    schemaVersion: value.schemaVersion,
    id: value.id,
    name: value.name,
    layout: value.layout,
    activeCellId: value.activeCellId,
    cells: value.cells,
  });
  if (
    document === null ||
    !isIsoTimestamp(value.createdAt) ||
    !isIsoTimestamp(value.updatedAt)
  ) {
    return null;
  }
  return {
    ...document,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

export function parseChartSavedLayoutListResponse(
  value: unknown,
): ChartSavedLayoutListResponse | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["schemaVersion", "layouts", "invalidCount"]) ||
    value.schemaVersion !== CHART_SAVED_LAYOUT_SCHEMA_VERSION ||
    !Array.isArray(value.layouts) ||
    value.layouts.length > 64 ||
    typeof value.invalidCount !== "number" ||
    !Number.isInteger(value.invalidCount) ||
    value.invalidCount < 0 ||
    value.invalidCount > 1_000
  ) {
    return null;
  }
  const layouts: ChartSavedLayout[] = [];
  for (const entry of value.layouts) {
    const layout = parseChartSavedLayout(entry);
    if (layout === null) {
      return null;
    }
    layouts.push(layout);
  }
  return {
    schemaVersion: 1,
    layouts,
    invalidCount: value.invalidCount,
  };
}

function parseChartSavedLayoutSaveResponse(
  value: unknown,
): ChartSavedLayoutSaveResponse | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["schemaVersion", "status", "layout"]) ||
    value.schemaVersion !== CHART_SAVED_LAYOUT_SCHEMA_VERSION ||
    value.status !== "saved"
  ) {
    return null;
  }
  const layout = parseChartSavedLayout(value.layout);
  if (layout === null) {
    return null;
  }
  return { schemaVersion: 1, status: "saved", layout };
}

function parseChartSavedLayoutDeleteResponse(
  value: unknown,
): ChartSavedLayoutDeleteResponse | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["schemaVersion", "status", "id"]) ||
    value.schemaVersion !== CHART_SAVED_LAYOUT_SCHEMA_VERSION ||
    value.status !== "deleted" ||
    typeof value.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(value.id)
  ) {
    return null;
  }
  return { schemaVersion: 1, status: "deleted", id: value.id };
}

export async function loadChartLayouts(): Promise<ChartSavedLayoutListResponse> {
  const body = await requestJson(CHART_SAVED_LAYOUT_API_PATH, {
    method: "GET",
  });
  const parsed = parseChartSavedLayoutListResponse(body);
  if (parsed === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected saved chart layouts response.",
    );
  }
  return parsed;
}

export async function saveChartLayout(
  document: ChartSavedLayoutDocument,
  csrfToken: string,
): Promise<ChartSavedLayout> {
  const body = await requestJson(
    `${CHART_SAVED_LAYOUT_API_PATH}/${encodeURIComponent(document.id)}`,
    {
      method: "PUT",
      headers: { "x-csrf-token": csrfToken },
      body: JSON.stringify(document),
    },
  );
  const parsed = parseChartSavedLayoutSaveResponse(body);
  if (parsed === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected saved chart layout response.",
    );
  }
  return parsed.layout;
}

export async function deleteChartLayout(
  layoutId: string,
  csrfToken: string,
): Promise<void> {
  const body = await requestJson(
    `${CHART_SAVED_LAYOUT_API_PATH}/${encodeURIComponent(layoutId)}`,
    {
      method: "DELETE",
      headers: { "x-csrf-token": csrfToken },
    },
  );
  const parsed = parseChartSavedLayoutDeleteResponse(body);
  if (parsed === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected saved chart layout delete response.",
    );
  }
}

export function describeWorkspaceError(
  error: unknown,
  fallback: string,
): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  return fallback;
}
