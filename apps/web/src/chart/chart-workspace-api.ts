import type {
  ChartSymbolSource,
  ChartWorkspaceDrawing,
  ChartWorkspaceDrawingsDocument,
  ChartWorkspaceIndicatorConfig,
  ChartWorkspaceIndicatorInputs,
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
export const CHART_WORKSPACE_SCHEMA_VERSION = 1 as const;
export const CHART_WORKSPACE_LAYOUTS = ["single"] as const;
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

export function parseChartWorkspaceState(
  value: unknown,
): ChartWorkspaceState | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "layout",
      "selection",
      "panel",
      "indicators",
      "drawingsBySymbol",
      "drawingTools",
      "watchlist",
    ]) ||
    value.schemaVersion !== CHART_WORKSPACE_SCHEMA_VERSION ||
    value.layout !== "single" ||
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
    schemaVersion: 1,
    layout: "single",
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
      schemaVersion: 1,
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
      schemaVersion: 1,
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
      schemaVersion: 1,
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

export function createDefaultChartWorkspaceState(
  selection: ChartWorkspaceSelection,
): ChartWorkspaceState {
  return {
    schemaVersion: 1,
    layout: "single",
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

export function describeWorkspaceError(
  error: unknown,
  fallback: string,
): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  return fallback;
}
