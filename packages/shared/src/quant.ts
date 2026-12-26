import { z } from "zod";
import {
  quantApprovalSchema,
  quantBacktestSchema,
  quantStrategyPlanSchema,
} from "./backtest.js";
import {
  CHART_HISTORY_SUPPORTED_TIMEFRAMES,
  CHART_RANGE_PRESETS,
  CHART_SYMBOL_PATTERN,
} from "./chart.js";
import {
  compareDecimalStrings,
  isValidPositiveDecimalString,
} from "./decimal.js";
import { DATA_FRESHNESS_STATES } from "./freshness.js";
import {
  PROVIDER_STATES,
  modelIdSchema,
  providerIdSchema,
  type ProviderId,
} from "./providers.js";

export const QUANT_CHAT_PATH = "/api/quant/chat";
export const QUANT_CHAT_THREADS_PATH = "/api/quant/chat/threads";
export const QUANT_CHAT_SCHEMA_VERSION = 1;

export const MAX_QUANT_MESSAGE_CHARS = 8_000;
export const MAX_QUANT_MESSAGES_PER_THREAD = 500;
export const MAX_QUANT_DISCOVERED_MODELS = 256;

export const QUANT_TOOL_CLASSES = ["auto", "approval", "forbidden"] as const;
export type QuantToolClass = (typeof QUANT_TOOL_CLASSES)[number];

export const QUANT_TOOL_CLASSES_WITH_UNKNOWN = [
  ...QUANT_TOOL_CLASSES,
  "unknown",
] as const;
export type QuantToolClassWithUnknown =
  (typeof QUANT_TOOL_CLASSES_WITH_UNKNOWN)[number];

export const QUANT_TOOL_RECEIPT_STATUSES = [
  "success",
  "error",
  "blocked",
] as const;
export type QuantToolReceiptStatus =
  (typeof QUANT_TOOL_RECEIPT_STATUSES)[number];

export const QUANT_TOOL_ERROR_CODES = [
  "invalid_arguments",
  "invalid_output",
  "unknown_tool",
  "forbidden_tool",
  "approval_required",
  "tool_unavailable",
  "tool_failed",
  "dependency_unavailable",
  "data_unavailable",
  "chart_context_unavailable",
  "unsupported_symbol",
  "timeout",
  "aborted",
  "kill_switch_active",
  "provider_disabled",
] as const;
export type QuantToolErrorCode = (typeof QUANT_TOOL_ERROR_CODES)[number];

export const QUANT_PLAN_CARD_STATUSES = [
  "planned",
  "in_progress",
  "completed",
  "blocked",
] as const;
export type QuantPlanCardStatus = (typeof QUANT_PLAN_CARD_STATUSES)[number];

export const QUANT_PLAN_STEP_STATUSES = [
  "pending",
  "completed",
  "failed",
  "blocked",
] as const;
export type QuantPlanStepStatus = (typeof QUANT_PLAN_STEP_STATUSES)[number];

const quantToolNameSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, "Expected a safe tool name");

const quantToolCallIdSchema = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/, "Expected a safe tool call id");

const quantToolGapCodeSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/, "Expected a lowercase gap code");

const quantSourceIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/, "Expected a safe source id");

const quantArgsHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

const quantCitationUrlSchema = z
  .string()
  .min(1)
  .max(2_048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "https:" || url.protocol === "http:") &&
        url.username === "" &&
        url.password === ""
      );
    } catch {
      return false;
    }
  }, "Expected an http(s) URL");

export const quantToolCitationSchema = z
  .object({
    sourceId: quantSourceIdSchema,
    sourceLabel: z.string().min(1).max(160),
    url: quantCitationUrlSchema.nullable(),
    asOf: z.iso.datetime().nullable(),
    freshness: z.enum(DATA_FRESHNESS_STATES).nullable(),
    gap: z.string().min(1).max(280).nullable(),
  })
  .strict();
export type QuantToolCitation = z.infer<typeof quantToolCitationSchema>;

export const quantToolGapSchema = z
  .object({
    code: quantToolGapCodeSchema,
    sourceId: quantSourceIdSchema.nullable(),
    message: z.string().min(1).max(400),
  })
  .strict();
export type QuantToolGap = z.infer<typeof quantToolGapSchema>;

export const quantToolErrorSchema = z
  .object({
    code: z.enum(QUANT_TOOL_ERROR_CODES),
    message: z.string().min(1).max(300),
  })
  .strict();
export type QuantToolError = z.infer<typeof quantToolErrorSchema>;

export const quantToolReceiptSchema = z
  .object({
    schemaVersion: z.literal(1),
    runId: z.uuid(),
    step: z.number().int().min(0).max(64).nullable(),
    toolCallId: quantToolCallIdSchema,
    toolName: quantToolNameSchema,
    toolClass: z.enum(QUANT_TOOL_CLASSES_WITH_UNKNOWN),
    status: z.enum(QUANT_TOOL_RECEIPT_STATUSES),
    argsHash: quantArgsHashSchema,
    argsSummary: z.string().max(200),
    durationMs: z.number().int().min(0).max(3_600_000),
    sources: z.array(quantToolCitationSchema).max(8),
    gaps: z.array(quantToolGapSchema).max(8),
    error: quantToolErrorSchema.nullable(),
  })
  .strict();
export type QuantToolReceipt = z.infer<typeof quantToolReceiptSchema>;

export const quantPlanStepSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/, "Expected a safe plan step id"),
    title: z.string().min(1).max(160),
    toolName: quantToolNameSchema.nullable(),
    status: z.enum(QUANT_PLAN_STEP_STATUSES),
    detail: z.string().min(1).max(240).nullable(),
  })
  .strict();
export type QuantPlanStep = z.infer<typeof quantPlanStepSchema>;

export const quantPlanCardSchema = z
  .object({
    schemaVersion: z.literal(1),
    runId: z.uuid(),
    planId: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[A-Za-z0-9_-]+$/, "Expected a safe plan id"),
    title: z.string().min(1).max(120),
    summary: z.string().max(600),
    status: z.enum(QUANT_PLAN_CARD_STATUSES),
    steps: z.array(quantPlanStepSchema).max(12),
    sources: z.array(quantToolCitationSchema).max(8),
    createdAt: z.iso.datetime(),
  })
  .strict();
export type QuantPlanCard = z.infer<typeof quantPlanCardSchema>;

export const quantChartContextSchema = z
  .object({
    symbol: z
      .string()
      .min(2)
      .max(32)
      .regex(CHART_SYMBOL_PATTERN, "Expected a canonical market symbol"),
    timeframe: z.enum(CHART_HISTORY_SUPPORTED_TIMEFRAMES),
    rangePreset: z.enum(CHART_RANGE_PRESETS),
  })
  .strict();
export type QuantChartContext = z.infer<typeof quantChartContextSchema>;

export const QUANT_CHART_ANNOTATION_KINDS = [
  "trendline",
  "range_high",
  "range_low",
  "support_shelf",
  "demand_zone",
  "supply_zone",
  "fvg",
  "liquidity_sweep",
] as const;
export type QuantChartAnnotationKind =
  (typeof QUANT_CHART_ANNOTATION_KINDS)[number];

export const QUANT_CHART_ANNOTATION_PRESETS = [
  "structure",
  "zones",
  "all",
] as const;
export type QuantChartAnnotationPreset =
  (typeof QUANT_CHART_ANNOTATION_PRESETS)[number];

export const QUANT_CHART_ANNOTATION_DIRECTIONS = [
  "bullish",
  "bearish",
] as const;
export type QuantChartAnnotationDirection =
  (typeof QUANT_CHART_ANNOTATION_DIRECTIONS)[number];

export const QUANT_CHART_ANNOTATION_MAX_COUNT = 10;
export const QUANT_CHART_ANNOTATION_MAX_POINTS = 4;

const quantAnnotationPriceSchema = z
  .string()
  .min(1)
  .max(40)
  .refine(
    (value) => isValidPositiveDecimalString(value),
    "Expected a positive decimal price string",
  );

const quantAnnotationTimestampSchema = z
  .number()
  .int()
  .min(0)
  .max(8_640_000_000_000_000);

const quantAnnotationColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, "Expected a 6-digit hex color");

export const quantChartAnnotationPointSchema = z
  .object({
    timestampMs: quantAnnotationTimestampSchema,
    price: quantAnnotationPriceSchema,
  })
  .strict();
export type QuantChartAnnotationPoint = z.infer<
  typeof quantChartAnnotationPointSchema
>;

export const quantChartAnnotationZoneSchema = z
  .object({
    low: quantAnnotationPriceSchema,
    high: quantAnnotationPriceSchema,
    fromTimestampMs: quantAnnotationTimestampSchema,
    toTimestampMs: quantAnnotationTimestampSchema,
  })
  .strict()
  .superRefine((zone, context) => {
    if (compareDecimalStrings(zone.low, zone.high) > 0) {
      context.addIssue({
        code: "custom",
        path: ["high"],
        message: "Zone high must be at least zone low",
      });
    }
    if (zone.fromTimestampMs > zone.toTimestampMs) {
      context.addIssue({
        code: "custom",
        path: ["toTimestampMs"],
        message: "Zone start timestamp must not exceed end timestamp",
      });
    }
  });
export type QuantChartAnnotationZone = z.infer<
  typeof quantChartAnnotationZoneSchema
>;

export const quantChartAnnotationStyleSchema = z
  .object({
    color: quantAnnotationColorSchema,
    lineWidth: z.number().int().min(1).max(6),
    lineStyle: z.enum(["solid", "dashed", "dotted"]),
    fillColor: quantAnnotationColorSchema.nullable(),
    fillOpacity: z.number().min(0).max(0.6).nullable(),
  })
  .strict()
  .superRefine((style, context) => {
    if ((style.fillColor === null) !== (style.fillOpacity === null)) {
      context.addIssue({
        code: "custom",
        path: ["fillOpacity"],
        message: "Zone fill color and opacity must be provided together",
      });
    }
  });
export type QuantChartAnnotationStyle = z.infer<
  typeof quantChartAnnotationStyleSchema
>;

export const quantChartAnnotationFactSchema = z
  .object({
    label: z.string().min(1).max(80),
    value: z.string().min(1).max(80),
    barTimestampMs: quantAnnotationTimestampSchema.nullable(),
  })
  .strict();
export type QuantChartAnnotationFact = z.infer<
  typeof quantChartAnnotationFactSchema
>;

export const quantChartAnnotationSourceSchema = z
  .object({
    sourceId: quantSourceIdSchema,
    sourceLabel: z.string().min(1).max(160),
    asOf: z.iso.datetime().nullable(),
    freshness: z.enum(DATA_FRESHNESS_STATES),
  })
  .strict();
export type QuantChartAnnotationSource = z.infer<
  typeof quantChartAnnotationSourceSchema
>;

export const quantChartAnnotationSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(80)
      .regex(
        /^qann-[a-z0-9_]+-[0-9a-f]{12}$/,
        "Expected a stable Quant annotation id",
      ),
    kind: z.enum(QUANT_CHART_ANNOTATION_KINDS),
    label: z.string().min(1).max(120),
    direction: z.enum(QUANT_CHART_ANNOTATION_DIRECTIONS).nullable(),
    points: z
      .array(quantChartAnnotationPointSchema)
      .min(1)
      .max(QUANT_CHART_ANNOTATION_MAX_POINTS),
    zone: quantChartAnnotationZoneSchema.nullable(),
    style: quantChartAnnotationStyleSchema,
    facts: z.array(quantChartAnnotationFactSchema).max(6),
    source: quantChartAnnotationSourceSchema,
  })
  .strict();
export type QuantChartAnnotation = z.infer<typeof quantChartAnnotationSchema>;

export const quantChartAnnotationsSchema = z
  .object({
    schemaVersion: z.literal(1),
    generatedAt: z.iso.datetime(),
    symbol: z
      .string()
      .min(2)
      .max(32)
      .regex(CHART_SYMBOL_PATTERN, "Expected a canonical market symbol"),
    timeframe: z.enum(CHART_HISTORY_SUPPORTED_TIMEFRAMES),
    rangePreset: z.enum(CHART_RANGE_PRESETS),
    precision: z.number().int().min(0).max(18),
    currency: z.string().min(1).max(16),
    preset: z.enum(QUANT_CHART_ANNOTATION_PRESETS),
    barCount: z.number().int().min(0).max(5_000),
    annotations: z
      .array(quantChartAnnotationSchema)
      .max(QUANT_CHART_ANNOTATION_MAX_COUNT),
    limits: z
      .object({
        maxAnnotations: z.literal(QUANT_CHART_ANNOTATION_MAX_COUNT),
        maxPointsPerAnnotation: z.literal(QUANT_CHART_ANNOTATION_MAX_POINTS),
      })
      .strict(),
  })
  .strict();
export type QuantChartAnnotations = z.infer<typeof quantChartAnnotationsSchema>;

export const AI_PROVIDER_IDS = [
  "deepseek",
  "opencode_go",
  "openai_compatible",
  "ollama",
  "vllm",
] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export const AI_LOCAL_PROVIDER_IDS = ["ollama", "vllm"] as const;
export type AiLocalProviderId = (typeof AI_LOCAL_PROVIDER_IDS)[number];

export const AUTO_AI_PROVIDER_PRIORITY = [
  "deepseek",
  "opencode_go",
  "ollama",
  "vllm",
  "openai_compatible",
] as const satisfies readonly AiProviderId[];

export const LOCAL_AI_PROVIDER_PRIORITY = [
  "ollama",
  "vllm",
] as const satisfies readonly AiLocalProviderId[];

export const DEFAULT_AI_BASE_URLS: Readonly<
  Partial<Record<AiProviderId, string>>
> = {
  deepseek: "https://api.deepseek.com",
  opencode_go: "https://opencode.ai/inference/go/openai/v1",
};

export const DEFAULT_AI_MODEL_IDS: Readonly<
  Record<AiProviderId, readonly string[]>
> = {
  deepseek: ["deepseek-flash", "deepseek-v4-pro"],
  opencode_go: ["deepseek-v4.1-flash", "deepseek-v4-pro", "kimi-k3"],
  openai_compatible: [],
  ollama: [],
  vllm: [],
};

export function isAiProviderId(value: string): value is AiProviderId {
  return (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

export function isLocalAiProvider(
  provider: ProviderId | AiProviderId,
): provider is AiLocalProviderId {
  return (AI_LOCAL_PROVIDER_IDS as readonly string[]).includes(provider);
}

export function aiProviderLabel(provider: ProviderId | AiProviderId): string {
  switch (provider) {
    case "deepseek":
      return "DeepSeek";
    case "opencode_go":
      return "OpenCode Go";
    case "openai_compatible":
      return "OpenAI-compatible";
    case "ollama":
      return "Ollama";
    case "vllm":
      return "vLLM";
    default:
      return provider;
  }
}

export function defaultAiBaseUrl(provider: AiProviderId): string | null {
  return DEFAULT_AI_BASE_URLS[provider] ?? null;
}

export function normalizeModelIds(
  values: readonly unknown[],
  limit = MAX_QUANT_DISCOVERED_MODELS,
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || !modelIdSchema.safeParse(value).success) {
      continue;
    }
    if (seen.has(value)) {
      continue;
    }
    seen.add(value);
    result.push(value);
    if (result.length >= limit) {
      break;
    }
  }
  return result;
}

export const aiProviderIdSchema = z.enum(AI_PROVIDER_IDS);

export const QUANT_SELECTION_MODES = [
  "auto",
  "local_only",
  "explicit",
] as const;
export type QuantSelectionMode = (typeof QUANT_SELECTION_MODES)[number];

export const quantModelSelectionSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("auto") }).strict(),
  z.object({ mode: z.literal("local_only") }).strict(),
  z
    .object({
      mode: z.literal("explicit"),
      provider: aiProviderIdSchema,
      model: modelIdSchema,
    })
    .strict(),
]);
export type QuantModelSelection = z.infer<typeof quantModelSelectionSchema>;

export const quantProviderMetaSchema = z
  .object({
    provider: aiProviderIdSchema,
    providerLabel: z.string().min(1).max(80),
    model: modelIdSchema,
    mode: z.enum(QUANT_SELECTION_MODES),
    local: z.boolean(),
  })
  .strict();
export type QuantProviderMeta = z.infer<typeof quantProviderMetaSchema>;

export const quantTextPartSchema = z
  .object({
    type: z.literal("text"),
    text: z.string().max(128_000),
  })
  .strict();

export const quantProviderDataPartSchema = z
  .object({
    type: z.literal("data-quant-provider"),
    id: z.string().min(1).max(160),
    data: quantProviderMetaSchema,
  })
  .strict();

export const quantToolReceiptDataPartSchema = z
  .object({
    type: z.literal("data-quant-tool-receipt"),
    id: z.string().min(1).max(160),
    data: quantToolReceiptSchema,
  })
  .strict();

export const quantPlanCardDataPartSchema = z
  .object({
    type: z.literal("data-quant-plan-card"),
    id: z.string().min(1).max(160),
    data: quantPlanCardSchema,
  })
  .strict();

export const quantChartAnnotationsDataPartSchema = z
  .object({
    type: z.literal("data-quant-chart-annotations"),
    id: z.string().min(1).max(160),
    data: quantChartAnnotationsSchema,
  })
  .strict();

export const quantStrategyPlanDataPartSchema = z
  .object({
    type: z.literal("data-quant-strategy-plan"),
    id: z.string().min(1).max(160),
    data: quantStrategyPlanSchema,
  })
  .strict();

export const quantMessagePartSchema = z.union([
  quantTextPartSchema,
  quantProviderDataPartSchema,
  quantToolReceiptDataPartSchema,
  quantPlanCardDataPartSchema,
  quantChartAnnotationsDataPartSchema,
  quantStrategyPlanDataPartSchema,
]);

export const QUANT_MESSAGE_STATUSES = [
  "streaming",
  "complete",
  "error",
  "aborted",
] as const;
export type QuantMessageStatus = (typeof QUANT_MESSAGE_STATUSES)[number];

export const quantMessageUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type QuantMessageUsage = z.infer<typeof quantMessageUsageSchema>;

export const quantMessageMetadataSchema = z
  .object({
    createdAt: z.iso.datetime(),
    completedAt: z.iso.datetime().nullable().optional(),
    runId: z.uuid().nullable().optional(),
    status: z.enum(QUANT_MESSAGE_STATUSES).optional(),
    provider: aiProviderIdSchema.nullable().optional(),
    providerLabel: z.string().min(1).max(80).nullable().optional(),
    model: modelIdSchema.nullable().optional(),
    mode: z.enum(QUANT_SELECTION_MODES).nullable().optional(),
    local: z.boolean().nullable().optional(),
    error: z.string().min(1).max(500).nullable().optional(),
    finishReason: z.string().min(1).max(64).nullable().optional(),
    usage: quantMessageUsageSchema.nullable().optional(),
  })
  .strict();
export type QuantMessageMetadata = z.infer<typeof quantMessageMetadataSchema>;

export const quantMessageSchema = z
  .object({
    id: z.uuid(),
    role: z.enum(["user", "assistant"]),
    metadata: quantMessageMetadataSchema.optional(),
    parts: z.array(quantMessagePartSchema).min(1).max(64),
  })
  .strict();
export type QuantMessage = z.infer<typeof quantMessageSchema>;

export const quantUserMessageInputSchema = z
  .object({
    id: z.uuid(),
    role: z.literal("user"),
    parts: z
      .array(quantTextPartSchema)
      .length(1)
      .refine(
        (parts) =>
          parts[0] !== undefined &&
          parts[0].text.trim().length > 0 &&
          parts[0].text.length <= MAX_QUANT_MESSAGE_CHARS,
        "Enter a message of 1 to 8000 characters.",
      ),
  })
  .strict();
export type QuantUserMessageInput = z.infer<
  typeof quantUserMessageInputSchema
>;

export const quantChatRequestSchema = z
  .object({
    threadId: z.uuid().nullable().optional(),
    message: quantUserMessageInputSchema,
    selection: quantModelSelectionSchema,
    chartContext: quantChartContextSchema.optional(),
  })
  .strict();
export type QuantChatRequest = z.infer<typeof quantChatRequestSchema>;

export const quantThreadSchema = z
  .object({
    id: z.uuid(),
    title: z.string().min(1).max(120),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();
export type QuantThread = z.infer<typeof quantThreadSchema>;

export const quantThreadCreateResponseSchema = z
  .object({
    thread: quantThreadSchema,
  })
  .strict();
export type QuantThreadCreateResponse = z.infer<
  typeof quantThreadCreateResponseSchema
>;

export const quantModelOptionSchema = z
  .object({
    key: z.string().min(1).max(220),
    provider: aiProviderIdSchema,
    providerLabel: z.string().min(1).max(80),
    model: modelIdSchema,
    local: z.boolean(),
    configured: z.boolean(),
    available: z.boolean(),
    source: z.enum(["curated", "discovered"]),
  })
  .strict();
export type QuantModelOption = z.infer<typeof quantModelOptionSchema>;

export const quantModelCatalogProviderSchema = z
  .object({
    id: aiProviderIdSchema,
    name: z.string().min(1).max(80),
    local: z.boolean(),
    state: z.enum(PROVIDER_STATES),
    configured: z.boolean(),
    disabled: z.boolean(),
    available: z.boolean(),
    models: z.array(modelIdSchema).max(MAX_QUANT_DISCOVERED_MODELS),
    gaps: z.array(z.string().min(1)).max(32),
  })
  .strict();
export type QuantModelCatalogProvider = z.infer<
  typeof quantModelCatalogProviderSchema
>;

export const quantModelCatalogSchema = z
  .object({
    providers: z.array(quantModelCatalogProviderSchema).max(16),
    models: z.array(quantModelOptionSchema).max(512),
    auto: quantModelOptionSchema.nullable(),
    localOnly: quantModelOptionSchema.nullable(),
  })
  .strict();
export type QuantModelCatalog = z.infer<typeof quantModelCatalogSchema>;

export const quantChatBootstrapSchema = z
  .object({
    schemaVersion: z.literal(QUANT_CHAT_SCHEMA_VERSION),
    thread: quantThreadSchema.nullable(),
    messages: z.array(quantMessageSchema).max(MAX_QUANT_MESSAGES_PER_THREAD),
    invalidMessageCount: z.number().int().nonnegative(),
    catalog: quantModelCatalogSchema,
    approvals: z.array(quantApprovalSchema).max(50).optional(),
    backtests: z.array(quantBacktestSchema).max(50).optional(),
  })
  .strict();
export type QuantChatBootstrap = z.infer<typeof quantChatBootstrapSchema>;

export const QUANT_STREAM_CHUNK_TYPES = [
  "start",
  "start-step",
  "finish-step",
  "reset-step",
  "finish",
  "abort",
  "error",
  "text-start",
  "text-delta",
  "text-end",
  "data-quant-provider",
  "data-quant-tool-receipt",
  "data-quant-plan-card",
  "data-quant-chart-annotations",
  "data-quant-strategy-plan",
  "message-metadata",
] as const;

/**
 * Validated subset of AI SDK UI message stream chunks used by the Quant chat.
 * Unknown future chunk types are rejected at the client trust boundary.
 */
export const quantStreamChunkSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("start"),
      messageId: z.uuid().optional(),
      messageMetadata: quantMessageMetadataSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("start-step"),
    })
    .strict(),
  z
    .object({
      type: z.literal("finish-step"),
      runningToolResults: z.unknown().optional(),
      lateToolCallIds: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("reset-step"),
    })
    .strict(),
  z
    .object({
      type: z.literal("text-start"),
      id: z.string().min(1).max(160),
      providerMetadata: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("text-delta"),
      id: z.string().min(1).max(160),
      delta: z.string().max(128_000),
      providerMetadata: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("text-end"),
      id: z.string().min(1).max(160),
      citations: z.unknown().optional(),
      providerMetadata: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("data-quant-provider"),
      id: z.string().min(1).max(160),
      data: quantProviderMetaSchema,
      transient: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("data-quant-tool-receipt"),
      id: z.string().min(1).max(160),
      data: quantToolReceiptSchema,
      transient: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("data-quant-plan-card"),
      id: z.string().min(1).max(160),
      data: quantPlanCardSchema,
      transient: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("data-quant-chart-annotations"),
      id: z.string().min(1).max(160),
      data: quantChartAnnotationsSchema,
      transient: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("data-quant-strategy-plan"),
      id: z.string().min(1).max(160),
      data: quantStrategyPlanSchema,
      transient: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("message-metadata"),
      messageMetadata: quantMessageMetadataSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("finish"),
      finishReason: z.string().min(1).max(64).optional(),
      messageMetadata: quantMessageMetadataSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("abort"),
      reason: z.string().min(1).max(500).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("error"),
      errorText: z.string().min(1).max(500),
    })
    .strict(),
]);
export type QuantStreamChunk = z.infer<typeof quantStreamChunkSchema>;

export const QUANT_MESSAGE_DATA_SCHEMAS = {
  "quant-provider": quantProviderMetaSchema,
  "quant-tool-receipt": quantToolReceiptSchema,
  "quant-plan-card": quantPlanCardSchema,
  "quant-chart-annotations": quantChartAnnotationsSchema,
  "quant-strategy-plan": quantStrategyPlanSchema,
} as const;

export { providerIdSchema };
export type { ProviderId };
