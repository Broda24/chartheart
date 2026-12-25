import { z } from "zod";
import {
  CHART_HISTORY_SUPPORTED_TIMEFRAMES,
  CHART_RANGE_PRESETS,
  CHART_SYMBOL_PATTERN,
} from "./chart.js";

export const CHART_WORKSPACE_PATH = "/api/market/chart/workspace";
export const CHART_WORKSPACE_SCHEMA_VERSION = 1 as const;

export const CHART_WORKSPACE_LAYOUTS = ["single"] as const;
export type ChartWorkspaceLayout = (typeof CHART_WORKSPACE_LAYOUTS)[number];

export const CHART_WORKSPACE_PANEL_IDS = [
  "watchlist",
  "data",
  "news",
  "objects",
] as const;
export type ChartWorkspacePanelId =
  (typeof CHART_WORKSPACE_PANEL_IDS)[number];

/**
 * Curated built-in Vela native indicators exposed by the Chartheart host
 * picker/settings. The server validates persisted state against this list so a
 * stale or hand-crafted document cannot inject arbitrary indicator types.
 */
export const CHART_WORKSPACE_INDICATOR_TYPES = [
  "sma",
  "ema",
  "moving-average",
  "bollinger-bands",
  "vwap",
  "rsi",
  "macd",
  "stochastic",
  "average-true-range",
  "momentum",
  "williams-percent-r",
  "supertrend",
  "keltner-channels",
  "donchian-channels",
] as const;
export type ChartWorkspaceIndicatorType =
  (typeof CHART_WORKSPACE_INDICATOR_TYPES)[number];

export const CHART_WORKSPACE_MAGNET_MODES = [
  "off",
  "weak",
  "strong",
] as const;
export type ChartWorkspaceMagnetMode =
  (typeof CHART_WORKSPACE_MAGNET_MODES)[number];

export const CHART_WORKSPACE_RESPONSE_STATUSES = [
  "ok",
  "empty",
  "invalid",
] as const;
export type ChartWorkspaceResponseStatus =
  (typeof CHART_WORKSPACE_RESPONSE_STATUSES)[number];

export const CHART_WORKSPACE_INVALID_REASONS = [
  "invalid_state",
  "unsupported_schema_version",
] as const;
export type ChartWorkspaceInvalidReason =
  (typeof CHART_WORKSPACE_INVALID_REASONS)[number];

const symbolSchema = z
  .string()
  .min(2)
  .max(32)
  .regex(CHART_SYMBOL_PATTERN, "Expected a canonical market symbol");

export const chartWorkspaceSelectionSchema = z
  .object({
    symbol: symbolSchema,
    timeframe: z.enum(CHART_HISTORY_SUPPORTED_TIMEFRAMES),
    rangePreset: z.enum(CHART_RANGE_PRESETS),
  })
  .strict();
export type ChartWorkspaceSelection = z.infer<
  typeof chartWorkspaceSelectionSchema
>;

const indicatorInputKeySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_]+$/);

const indicatorInputValueSchema = z.union([
  z.number().finite(),
  z.string().max(120),
  z.boolean(),
]);

export const chartWorkspaceIndicatorInputsSchema = z
  .record(indicatorInputKeySchema, indicatorInputValueSchema)
  .refine(
    (inputs) => Object.keys(inputs).length <= 48,
    "Indicator inputs must contain at most 48 entries",
  );
export type ChartWorkspaceIndicatorInputs = z.infer<
  typeof chartWorkspaceIndicatorInputsSchema
>;

export const chartWorkspaceIndicatorConfigSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/),
    type: z.enum(CHART_WORKSPACE_INDICATOR_TYPES),
    inputs: chartWorkspaceIndicatorInputsSchema,
    hidden: z.boolean(),
  })
  .strict();
export type ChartWorkspaceIndicatorConfig = z.infer<
  typeof chartWorkspaceIndicatorConfigSchema
>;

export const chartWorkspaceIndicatorsSchema = z
  .array(chartWorkspaceIndicatorConfigSchema)
  .max(24)
  .superRefine((indicators, context) => {
    const ids = new Set<string>();
    const types = new Set<string>();
    for (const [index, indicator] of indicators.entries()) {
      if (ids.has(indicator.id)) {
        context.addIssue({
          code: "custom",
          path: [index, "id"],
          message: "Indicator ids must be unique",
        });
      }
      ids.add(indicator.id);
      if (types.has(indicator.type)) {
        context.addIssue({
          code: "custom",
          path: [index, "type"],
          message: "Only one instance of each built-in indicator type is supported",
        });
      }
      types.add(indicator.type);
    }
  });

const drawingPointSchema = z
  .object({
    time: z.number().finite(),
    price: z.number().finite(),
  })
  .strict();

const drawingStyleSchema = z
  .object({
    lineColor: z.string().min(1).max(64),
    lineWidth: z.number().finite().positive().max(100),
    lineStyle: z.enum(["solid", "dashed", "dotted"]),
    fillColor: z.string().min(1).max(64).optional(),
    fillOpacity: z.number().finite().min(0).max(1).optional(),
    arrowLeft: z.boolean().optional(),
    arrowRight: z.boolean().optional(),
    extendLeft: z.boolean().optional(),
    extendRight: z.boolean().optional(),
    priceLabels: z.boolean().optional(),
  })
  .strict();

const drawingTextSchema = z
  .object({
    value: z.string().max(2_000),
    color: z.string().min(1).max(64).optional(),
    size: z.enum(["tiny", "small", "normal", "large", "huge", "auto"]),
    hAlign: z.enum(["left", "center", "right"]),
    vAlign: z.enum(["top", "center", "bottom"]),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    place: z.enum(["start", "middle", "end"]).optional(),
    side: z.enum(["above", "below"]).optional(),
  })
  .strict();

export const chartWorkspaceDrawingSchema = z
  .object({
    id: z.string().min(1).max(64),
    type: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[A-Za-z0-9_.-]+$/),
    paneId: z.string().min(1).max(80),
    anchors: z.array(drawingPointSchema).min(1).max(64),
    style: drawingStyleSchema,
    text: drawingTextSchema.optional(),
    locked: z.boolean(),
    visible: z.boolean(),
    zIndex: z.number().finite(),
    createdAt: z.number().finite(),
    props: z.record(z.string(), z.unknown()).optional(),
    showOn: z
      .array(
        z
          .string()
          .min(1)
          .max(8)
          .regex(/^[A-Za-z0-9]+$/),
      )
      .max(16)
      .optional(),
  })
  .strict();
export type ChartWorkspaceDrawing = z.infer<
  typeof chartWorkspaceDrawingSchema
>;

export const chartWorkspaceDrawingGroupSchema = z
  .object({
    id: z.string().min(1).max(64),
    name: z.string().max(120),
    ids: z.array(z.string().min(1).max(64)).max(128),
    pane: z.string().min(1).max(80).optional(),
  })
  .strict();

export const chartWorkspaceDrawingsDocumentSchema = z
  .object({
    version: z.literal(1),
    drawings: z.array(chartWorkspaceDrawingSchema).max(256),
    groups: z.array(chartWorkspaceDrawingGroupSchema).max(64).optional(),
  })
  .strict();
export type ChartWorkspaceDrawingsDocument = z.infer<
  typeof chartWorkspaceDrawingsDocumentSchema
>;

export const chartWorkspaceDrawingsBySymbolSchema = z
  .record(symbolSchema, chartWorkspaceDrawingsDocumentSchema)
  .refine(
    (bySymbol) => Object.keys(bySymbol).length <= 24,
    "At most 24 per-symbol drawing documents can be persisted",
  );

export const chartWorkspaceDrawingToolsSchema = z
  .object({
    magnet: z.enum(CHART_WORKSPACE_MAGNET_MODES),
    stay: z.boolean(),
  })
  .strict();
export type ChartWorkspaceDrawingTools = z.infer<
  typeof chartWorkspaceDrawingToolsSchema
>;

export const chartWorkspaceWatchlistContextSchema = z
  .object({
    selectedSymbol: symbolSchema.nullable(),
  })
  .strict();
export type ChartWorkspaceWatchlistContext = z.infer<
  typeof chartWorkspaceWatchlistContextSchema
>;

export const chartWorkspaceStateSchema = z
  .object({
    schemaVersion: z.literal(CHART_WORKSPACE_SCHEMA_VERSION),
    layout: z.enum(CHART_WORKSPACE_LAYOUTS),
    selection: chartWorkspaceSelectionSchema,
    panel: z.enum(CHART_WORKSPACE_PANEL_IDS).nullable(),
    indicators: chartWorkspaceIndicatorsSchema,
    drawingsBySymbol: chartWorkspaceDrawingsBySymbolSchema,
    drawingTools: chartWorkspaceDrawingToolsSchema,
    watchlist: chartWorkspaceWatchlistContextSchema,
  })
  .strict();
export type ChartWorkspaceState = z.infer<typeof chartWorkspaceStateSchema>;

export const chartWorkspaceResponseSchema = z
  .object({
    schemaVersion: z.literal(CHART_WORKSPACE_SCHEMA_VERSION),
    status: z.enum(CHART_WORKSPACE_RESPONSE_STATUSES),
    state: chartWorkspaceStateSchema.nullable(),
    updatedAt: z.iso.datetime().nullable(),
    reason: z.enum(CHART_WORKSPACE_INVALID_REASONS).nullable(),
    storedSchemaVersion: z
      .number()
      .int()
      .min(0)
      .max(2_147_483_647)
      .nullable(),
  })
  .strict()
  .superRefine((response, context) => {
    if (response.status === "ok") {
      if (
        response.state === null ||
        response.reason !== null ||
        response.updatedAt === null ||
        response.storedSchemaVersion !== null
      ) {
        context.addIssue({
          code: "custom",
          message: "OK chart workspace responses require validated state",
        });
      }
      return;
    }
    if (response.status === "empty") {
      if (
        response.state !== null ||
        response.reason !== null ||
        response.updatedAt !== null ||
        response.storedSchemaVersion !== null
      ) {
        context.addIssue({
          code: "custom",
          message: "Empty chart workspace responses must not carry state",
        });
      }
      return;
    }
    if (
      response.state !== null ||
      response.reason === null ||
      response.updatedAt === null
    ) {
      context.addIssue({
        code: "custom",
        message: "Invalid chart workspace responses require a fallback reason and timestamp",
      });
    }
    if (
      response.reason === "unsupported_schema_version" &&
      response.storedSchemaVersion === null
    ) {
      context.addIssue({
        code: "custom",
        path: ["storedSchemaVersion"],
        message: "Unsupported schema version responses must report the stored version",
      });
    }
  });
export type ChartWorkspaceResponse = z.infer<
  typeof chartWorkspaceResponseSchema
>;

export const chartWorkspaceSaveResponseSchema = z
  .object({
    schemaVersion: z.literal(CHART_WORKSPACE_SCHEMA_VERSION),
    status: z.literal("saved"),
    state: chartWorkspaceStateSchema,
    updatedAt: z.iso.datetime(),
  })
  .strict();
export type ChartWorkspaceSaveResponse = z.infer<
  typeof chartWorkspaceSaveResponseSchema
>;

export function isChartWorkspaceIndicatorType(
  value: string,
): value is ChartWorkspaceIndicatorType {
  return (CHART_WORKSPACE_INDICATOR_TYPES as readonly string[]).includes(
    value,
  );
}
