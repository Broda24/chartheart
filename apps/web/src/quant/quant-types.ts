export const QUANT_CHAT_SCHEMA_VERSION = 1;
export const MAX_QUANT_MESSAGE_CHARS = 8000;

export const AI_PROVIDER_IDS = [
  "deepseek",
  "opencode_go",
  "openai_compatible",
  "ollama",
  "vllm",
] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export const QUANT_SELECTION_MODES = [
  "auto",
  "local_only",
  "explicit",
] as const;
export type QuantSelectionMode = (typeof QUANT_SELECTION_MODES)[number];

export type QuantModelSelection =
  | { readonly mode: "auto" }
  | { readonly mode: "local_only" }
  | {
      readonly mode: "explicit";
      readonly provider: AiProviderId;
      readonly model: string;
    };

export interface QuantProviderMeta {
  readonly provider: AiProviderId;
  readonly providerLabel: string;
  readonly model: string;
  readonly mode: QuantSelectionMode;
  readonly local: boolean;
}

export type QuantMessageStatus = "streaming" | "complete" | "error" | "aborted";

export interface QuantMessageUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
}

export interface QuantMessageMetadata {
  readonly createdAt: string;
  readonly completedAt?: string | null;
  readonly runId?: string | null;
  readonly status?: QuantMessageStatus;
  readonly provider?: AiProviderId | null;
  readonly providerLabel?: string | null;
  readonly model?: string | null;
  readonly mode?: QuantSelectionMode | null;
  readonly local?: boolean | null;
  readonly error?: string | null;
  readonly finishReason?: string | null;
  readonly usage?: QuantMessageUsage | null;
}

export const QUANT_CHART_TIMEFRAMES = [
  "5m",
  "15m",
  "1h",
  "2h",
  "4h",
  "6h",
  "12h",
  "1d",
] as const;
export type QuantChartTimeframe = (typeof QUANT_CHART_TIMEFRAMES)[number];

export const QUANT_CHART_RANGES = ["1D", "1W", "1M", "3M"] as const;
export type QuantChartRangePreset = (typeof QUANT_CHART_RANGES)[number];

export interface QuantChartContext {
  readonly symbol: string;
  readonly timeframe: QuantChartTimeframe;
  readonly rangePreset: QuantChartRangePreset;
}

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

export type QuantChartAnnotationDirection = "bullish" | "bearish";

export interface QuantChartAnnotationPoint {
  readonly timestampMs: number;
  readonly price: string;
}

export interface QuantChartAnnotationZone {
  readonly low: string;
  readonly high: string;
  readonly fromTimestampMs: number;
  readonly toTimestampMs: number;
}

export interface QuantChartAnnotationStyle {
  readonly color: string;
  readonly lineWidth: number;
  readonly lineStyle: "solid" | "dashed" | "dotted";
  readonly fillColor: string | null;
  readonly fillOpacity: number | null;
}

export interface QuantChartAnnotationFact {
  readonly label: string;
  readonly value: string;
  readonly barTimestampMs: number | null;
}

export interface QuantChartAnnotationSource {
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly asOf: string | null;
  readonly freshness: string;
}

export interface QuantChartAnnotation {
  readonly id: string;
  readonly kind: QuantChartAnnotationKind;
  readonly label: string;
  readonly direction: QuantChartAnnotationDirection | null;
  readonly points: readonly QuantChartAnnotationPoint[];
  readonly zone: QuantChartAnnotationZone | null;
  readonly style: QuantChartAnnotationStyle;
  readonly facts: readonly QuantChartAnnotationFact[];
  readonly source: QuantChartAnnotationSource;
}

export interface QuantChartAnnotations {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly symbol: string;
  readonly timeframe: QuantChartTimeframe;
  readonly rangePreset: QuantChartRangePreset;
  readonly precision: number;
  readonly currency: string;
  readonly preset: QuantChartAnnotationPreset;
  readonly barCount: number;
  readonly annotations: readonly QuantChartAnnotation[];
  readonly limits: {
    readonly maxAnnotations: 10;
    readonly maxPointsPerAnnotation: 4;
  };
}

export type QuantToolClass = "auto" | "approval" | "forbidden";
export type QuantToolClassWithUnknown = QuantToolClass | "unknown";
export type QuantToolReceiptStatus = "success" | "error" | "blocked";
export type QuantToolErrorCode =
  | "invalid_arguments"
  | "invalid_output"
  | "unknown_tool"
  | "forbidden_tool"
  | "approval_required"
  | "tool_unavailable"
  | "tool_failed"
  | "dependency_unavailable"
  | "data_unavailable"
  | "chart_context_unavailable"
  | "unsupported_symbol"
  | "timeout"
  | "aborted";
export type QuantPlanCardStatus =
  | "planned"
  | "in_progress"
  | "completed"
  | "blocked";
export type QuantPlanStepStatus =
  | "pending"
  | "completed"
  | "failed"
  | "blocked";

export interface QuantToolCitation {
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly url: string | null;
  readonly asOf: string | null;
  readonly freshness: string | null;
  readonly gap: string | null;
}

export interface QuantToolGap {
  readonly code: string;
  readonly sourceId: string | null;
  readonly message: string;
}

export interface QuantToolError {
  readonly code: QuantToolErrorCode;
  readonly message: string;
}

export interface QuantToolReceipt {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly step: number | null;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly toolClass: QuantToolClassWithUnknown;
  readonly status: QuantToolReceiptStatus;
  readonly argsHash: string;
  readonly argsSummary: string;
  readonly durationMs: number;
  readonly sources: readonly QuantToolCitation[];
  readonly gaps: readonly QuantToolGap[];
  readonly error: QuantToolError | null;
}

export interface QuantPlanStep {
  readonly id: string;
  readonly title: string;
  readonly toolName: string | null;
  readonly status: QuantPlanStepStatus;
  readonly detail: string | null;
}

export interface QuantPlanCard {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly planId: string;
  readonly title: string;
  readonly summary: string;
  readonly status: QuantPlanCardStatus;
  readonly steps: readonly QuantPlanStep[];
  readonly sources: readonly QuantToolCitation[];
  readonly createdAt: string;
}


export const QUANT_APPROVAL_STATUSES = [
  "pending",
  "approved",
  "denied",
  "expired",
  "consumed",
  "failed",
] as const;
export type QuantApprovalStatus = (typeof QUANT_APPROVAL_STATUSES)[number];

export const QUANT_BACKTEST_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
] as const;
export type QuantBacktestStatus = (typeof QUANT_BACKTEST_STATUSES)[number];

export interface QuantCostModel {
  readonly commissionType: "percent";
  readonly commissionPercent: number;
  readonly slippageTicks: number;
}

export type QuantStrategyParameters = Readonly<
  Record<string, string | number | boolean>
>;

export interface QuantApproval {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly planId: string;
  readonly runId: string;
  readonly threadId: string | null;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly planHash: string;
  readonly argsHash: string;
  readonly status: QuantApprovalStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly consumedAt: string | null;
  readonly failureCode: string | null;
  readonly backtestId: string | null;
}

export interface QuantBacktestSnapshotSummary {
  readonly snapshotId: string;
  readonly snapshotHash: string;
  readonly symbol: string;
  readonly timeframe: QuantChartTimeframe;
  readonly rangePreset: QuantChartRangePreset;
  readonly source: string;
  readonly sourceLabel: string;
  readonly venue: string;
  readonly precision: number;
  readonly currency: string;
  readonly tickSize: string;
  readonly delayTier: string;
  readonly asOf: string | null;
  readonly fetchedAt: string | null;
  readonly dataOrigin: string;
  readonly demoLabel: string | null;
  readonly barCount: number;
  readonly earliestTimestampMs: number;
  readonly latestTimestampMs: number;
}

export interface QuantStrategyPlan {
  readonly schemaVersion: 1;
  readonly planId: string;
  readonly runId: string;
  readonly threadId: string | null;
  readonly toolCallId: string;
  readonly toolName: "pine_draft";
  readonly title: string;
  readonly summary: string;
  readonly code: string;
  readonly symbol: string;
  readonly timeframe: QuantChartTimeframe;
  readonly rangePreset: QuantChartRangePreset;
  readonly parameters: QuantStrategyParameters;
  readonly costModel: QuantCostModel;
  readonly initialCapital: string;
  readonly snapshot: QuantBacktestSnapshotSummary;
  readonly planHash: string;
  readonly argsHash: string;
  readonly createdAt: string;
  readonly approval: QuantApproval;
}

export interface QuantBacktestMetrics {
  readonly netProfit: string;
  readonly grossProfit: string;
  readonly maxDrawdown: {
    readonly amount: string;
    readonly percent: number;
  };
  readonly winRate: number | null;
  readonly profitFactor: number | null;
  readonly sharpe: number | null;
  readonly sortino: number | null;
  readonly cagrPercent: number | null;
  readonly finalEquity: string;
  readonly totalTrades: number;
  readonly winningTrades: number;
  readonly losingTrades: number;
}

export interface QuantBacktestEquityPoint {
  readonly timestampMs: number;
  readonly equity: string;
}

export interface QuantBacktestTrade {
  readonly id: string;
  readonly side: "long" | "short";
  readonly entryTimestampMs: number;
  readonly exitTimestampMs: number;
  readonly entryPrice: string;
  readonly exitPrice: string;
  readonly quantity: string;
  readonly pnl: string;
  readonly pnlPercent: number;
  readonly commission: string;
  readonly entryBarIndex: number;
  readonly exitBarIndex: number;
  readonly reason: string | null;
}

export interface BacktestEngine {
  readonly name: "pinets";
  readonly version: "0.13.2";
  readonly runtime: "pinets-broker-emulator";
  readonly contractVersion: 1;
}

export interface BacktestResult {
  readonly schemaVersion: 1;
  readonly kind: "server_backtest";
  readonly backtestId: string;
  readonly approvalId: string;
  readonly planId: string;
  readonly runId: string;
  readonly threadId: string | null;
  readonly planHash: string;
  readonly requestHash: string;
  readonly symbol: string;
  readonly timeframe: QuantChartTimeframe;
  readonly rangePreset: QuantChartRangePreset;
  readonly engine: BacktestEngine;
  readonly metrics: QuantBacktestMetrics;
  readonly equityCurve: readonly QuantBacktestEquityPoint[];
  readonly trades: readonly QuantBacktestTrade[];
  readonly tradesTruncated: boolean;
  readonly totalClosedTrades: number;
  readonly assumptions: readonly string[];
  readonly warnings: readonly string[];
  readonly parityNote: string;
  readonly disclaimer: string;
  readonly data: QuantBacktestSnapshotSummary;
}

export interface QuantBacktest {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly approvalId: string;
  readonly planId: string;
  readonly runId: string;
  readonly threadId: string | null;
  readonly status: QuantBacktestStatus;
  readonly planHash: string;
  readonly requestHash: string;
  readonly symbol: string;
  readonly timeframe: QuantChartTimeframe;
  readonly rangePreset: QuantChartRangePreset;
  readonly parameters: QuantStrategyParameters;
  readonly costModel: QuantCostModel;
  readonly initialCapital: string;
  readonly snapshot: QuantBacktestSnapshotSummary;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly result: BacktestResult | null;
  readonly error: { readonly code: string; readonly message: string } | null;
}

export type QuantMessagePart =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "data-quant-provider";
      readonly id: string;
      readonly data: QuantProviderMeta;
    }
  | {
      readonly type: "data-quant-tool-receipt";
      readonly id: string;
      readonly data: QuantToolReceipt;
    }
  | {
      readonly type: "data-quant-plan-card";
      readonly id: string;
      readonly data: QuantPlanCard;
    }
  | {
      readonly type: "data-quant-chart-annotations";
      readonly id: string;
      readonly data: QuantChartAnnotations;
    }
  | {
      readonly type: "data-quant-strategy-plan";
      readonly id: string;
      readonly data: QuantStrategyPlan;
    };

export interface QuantMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly metadata?: QuantMessageMetadata;
  readonly parts: readonly QuantMessagePart[];
}

export interface QuantThread {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface QuantModelOption {
  readonly key: string;
  readonly provider: AiProviderId;
  readonly providerLabel: string;
  readonly model: string;
  readonly local: boolean;
  readonly configured: boolean;
  readonly available: boolean;
  readonly source: "curated" | "discovered";
}

export interface QuantModelCatalogProvider {
  readonly id: AiProviderId;
  readonly name: string;
  readonly local: boolean;
  readonly state: string;
  readonly configured: boolean;
  readonly available: boolean;
  readonly models: readonly string[];
  readonly gaps: readonly string[];
}

export interface QuantModelCatalog {
  readonly providers: readonly QuantModelCatalogProvider[];
  readonly models: readonly QuantModelOption[];
  readonly auto: QuantModelOption | null;
  readonly localOnly: QuantModelOption | null;
}

export interface QuantChatBootstrap {
  readonly schemaVersion: number;
  readonly thread: QuantThread | null;
  readonly messages: readonly QuantMessage[];
  readonly invalidMessageCount: number;
  readonly catalog: QuantModelCatalog;
  readonly approvals?: readonly QuantApproval[];
  readonly backtests?: readonly QuantBacktest[];
}

export type QuantStreamChunk =
  | {
      readonly type: "start";
      readonly messageId?: string;
      readonly messageMetadata?: QuantMessageMetadata;
    }
  | { readonly type: "start-step" }
  | { readonly type: "finish-step" }
  | { readonly type: "reset-step" }
  | { readonly type: "text-start"; readonly id: string }
  | { readonly type: "text-delta"; readonly id: string; readonly delta: string }
  | { readonly type: "text-end"; readonly id: string }
  | {
      readonly type: "data-quant-provider";
      readonly id: string;
      readonly data: QuantProviderMeta;
    }
  | {
      readonly type: "data-quant-tool-receipt";
      readonly id: string;
      readonly data: QuantToolReceipt;
    }
  | {
      readonly type: "data-quant-plan-card";
      readonly id: string;
      readonly data: QuantPlanCard;
    }
  | {
      readonly type: "data-quant-chart-annotations";
      readonly id: string;
      readonly data: QuantChartAnnotations;
    }
  | {
      readonly type: "data-quant-strategy-plan";
      readonly id: string;
      readonly data: QuantStrategyPlan;
    }
  | {
      readonly type: "message-metadata";
      readonly messageMetadata: QuantMessageMetadata;
    }
  | {
      readonly type: "finish";
      readonly finishReason?: string;
      readonly messageMetadata?: QuantMessageMetadata;
    }
  | { readonly type: "abort"; readonly reason?: string }
  | { readonly type: "error"; readonly errorText: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function parseStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((entry) => isString(entry))) {
    return null;
  }
  return [...value];
}

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9._/-]{1,31}$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SAFE_SOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,63}$/;
const SAFE_TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const SAFE_TOOL_CALL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const SAFE_GAP_CODE_PATTERN = /^[a-z0-9_]{1,64}$/;
const POSITIVE_DECIMAL_PATTERN =
  /^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/;
const SIGNED_DECIMAL_PATTERN = /^-?(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/;
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const ANNOTATION_ID_PATTERN = /^qann-[a-z0-9_]+-[0-9a-f]{12}$/;
const ANNOTATION_KINDS = [
  "trendline",
  "range_high",
  "range_low",
  "support_shelf",
  "demand_zone",
  "supply_zone",
  "fvg",
  "liquidity_sweep",
] as const;
const ANNOTATION_PRESETS = ["structure", "zones", "all"] as const;
const MAX_ANNOTATION_TIMESTAMP = 8_640_000_000_000_000;
const FRESHNESS_STATES = [
  "live",
  "stale",
  "delayed",
  "cached",
  "missing",
] as const;
const TOOL_CLASSES = ["auto", "approval", "forbidden"] as const;
const TOOL_CLASSES_WITH_UNKNOWN = [...TOOL_CLASSES, "unknown"] as const;
const TOOL_RECEIPT_STATUSES = ["success", "error", "blocked"] as const;
const TOOL_ERROR_CODES = [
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
] as const;
const PLAN_CARD_STATUSES = [
  "planned",
  "in_progress",
  "completed",
  "blocked",
] as const;
const PLAN_STEP_STATUSES = [
  "pending",
  "completed",
  "failed",
  "blocked",
] as const;

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ISO_TIMESTAMP_PATTERN.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function isHttpUrlOrNull(value: unknown): value is string | null {
  if (value === null) {
    return true;
  }
  if (typeof value !== "string" || value.length === 0 || value.length > 2_048) {
    return false;
  }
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
}

function hasOnlyKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  return Object.keys(record).every((key) => allowed.includes(key));
}

export function parseQuantChartContext(
  value: unknown,
): QuantChartContext | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["symbol", "timeframe", "rangePreset"]) ||
    typeof value.symbol !== "string" ||
    !SYMBOL_PATTERN.test(value.symbol) ||
    typeof value.timeframe !== "string" ||
    !(QUANT_CHART_TIMEFRAMES as readonly string[]).includes(value.timeframe) ||
    typeof value.rangePreset !== "string" ||
    !(QUANT_CHART_RANGES as readonly string[]).includes(value.rangePreset)
  ) {
    return null;
  }
  return {
    symbol: value.symbol,
    timeframe: value.timeframe as QuantChartTimeframe,
    rangePreset: value.rangePreset as QuantChartRangePreset,
  };
}

function parseQuantToolCitation(value: unknown): QuantToolCitation | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "sourceId",
      "sourceLabel",
      "url",
      "asOf",
      "freshness",
      "gap",
    ]) ||
    typeof value.sourceId !== "string" ||
    !SAFE_SOURCE_ID_PATTERN.test(value.sourceId) ||
    typeof value.sourceLabel !== "string" ||
    value.sourceLabel.length === 0 ||
    value.sourceLabel.length > 160 ||
    !isHttpUrlOrNull(value.url) ||
    !(value.asOf === null || isTimestamp(value.asOf)) ||
    !(
      value.freshness === null ||
      (typeof value.freshness === "string" &&
        (FRESHNESS_STATES as readonly string[]).includes(value.freshness))
    ) ||
    !(
      value.gap === null ||
      (typeof value.gap === "string" &&
        value.gap.length > 0 &&
        value.gap.length <= 300)
    )
  ) {
    return null;
  }
  return {
    sourceId: value.sourceId,
    sourceLabel: value.sourceLabel,
    url: value.url,
    asOf: value.asOf,
    freshness: value.freshness,
    gap: value.gap,
  };
}

function parseQuantToolGap(value: unknown): QuantToolGap | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["code", "sourceId", "message"]) ||
    typeof value.code !== "string" ||
    !SAFE_GAP_CODE_PATTERN.test(value.code) ||
    !(
      value.sourceId === null ||
      (typeof value.sourceId === "string" &&
        SAFE_SOURCE_ID_PATTERN.test(value.sourceId))
    ) ||
    typeof value.message !== "string" ||
    value.message.length === 0 ||
    value.message.length > 400
  ) {
    return null;
  }
  return {
    code: value.code,
    sourceId: value.sourceId,
    message: value.message,
  };
}

function parseQuantToolError(value: unknown): QuantToolError | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["code", "message"]) ||
    typeof value.code !== "string" ||
    !(TOOL_ERROR_CODES as readonly string[]).includes(value.code) ||
    typeof value.message !== "string" ||
    value.message.length === 0 ||
    value.message.length > 300
  ) {
    return null;
  }
  return {
    code: value.code as QuantToolErrorCode,
    message: value.message,
  };
}

export function parseQuantToolReceipt(
  value: unknown,
): QuantToolReceipt | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "runId",
      "step",
      "toolCallId",
      "toolName",
      "toolClass",
      "status",
      "argsHash",
      "argsSummary",
      "durationMs",
      "sources",
      "gaps",
      "error",
    ]) ||
    value.schemaVersion !== 1 ||
    !isUuid(value.runId) ||
    !(
      value.step === null ||
      (typeof value.step === "number" &&
        Number.isInteger(value.step) &&
        value.step >= 0 &&
        value.step <= 64)
    ) ||
    typeof value.toolCallId !== "string" ||
    !SAFE_TOOL_CALL_ID_PATTERN.test(value.toolCallId) ||
    typeof value.toolName !== "string" ||
    !SAFE_TOOL_NAME_PATTERN.test(value.toolName) ||
    typeof value.toolClass !== "string" ||
    !(TOOL_CLASSES_WITH_UNKNOWN as readonly string[]).includes(value.toolClass) ||
    typeof value.status !== "string" ||
    !(TOOL_RECEIPT_STATUSES as readonly string[]).includes(value.status) ||
    typeof value.argsHash !== "string" ||
    !SHA256_PATTERN.test(value.argsHash) ||
    typeof value.argsSummary !== "string" ||
    value.argsSummary.length > 200 ||
    typeof value.durationMs !== "number" ||
    !Number.isInteger(value.durationMs) ||
    value.durationMs < 0 ||
    value.durationMs > 3_600_000 ||
    !Array.isArray(value.sources) ||
    value.sources.length > 8 ||
    !Array.isArray(value.gaps) ||
    value.gaps.length > 8
  ) {
    return null;
  }
  const sources: QuantToolCitation[] = [];
  for (const entry of value.sources) {
    const parsed = parseQuantToolCitation(entry);
    if (parsed === null) {
      return null;
    }
    sources.push(parsed);
  }
  const gaps: QuantToolGap[] = [];
  for (const entry of value.gaps) {
    const parsed = parseQuantToolGap(entry);
    if (parsed === null) {
      return null;
    }
    gaps.push(parsed);
  }
  let error: QuantToolError | null = null;
  if (value.error !== null) {
    error = parseQuantToolError(value.error);
    if (error === null) {
      return null;
    }
  }
  return {
    schemaVersion: 1,
    runId: value.runId,
    step: value.step,
    toolCallId: value.toolCallId,
    toolName: value.toolName,
    toolClass: value.toolClass as QuantToolClassWithUnknown,
    status: value.status as QuantToolReceiptStatus,
    argsHash: value.argsHash,
    argsSummary: value.argsSummary,
    durationMs: value.durationMs,
    sources,
    gaps,
    error,
  };
}

export function parseQuantPlanCard(value: unknown): QuantPlanCard | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "runId",
      "planId",
      "title",
      "summary",
      "status",
      "steps",
      "sources",
      "createdAt",
    ]) ||
    value.schemaVersion !== 1 ||
    !isUuid(value.runId) ||
    typeof value.planId !== "string" ||
    !/^[A-Za-z0-9_-]{1,120}$/.test(value.planId) ||
    typeof value.title !== "string" ||
    value.title.length === 0 ||
    value.title.length > 120 ||
    typeof value.summary !== "string" ||
    value.summary.length > 600 ||
    typeof value.status !== "string" ||
    !(PLAN_CARD_STATUSES as readonly string[]).includes(value.status) ||
    !Array.isArray(value.steps) ||
    value.steps.length > 12 ||
    !Array.isArray(value.sources) ||
    value.sources.length > 8 ||
    !isTimestamp(value.createdAt)
  ) {
    return null;
  }
  const steps: QuantPlanStep[] = [];
  for (const entry of value.steps) {
    if (
      !isRecord(entry) ||
      !hasOnlyKeys(entry, [
        "id",
        "title",
        "toolName",
        "status",
        "detail",
      ]) ||
      typeof entry.id !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(entry.id) ||
      typeof entry.title !== "string" ||
      entry.title.length === 0 ||
      entry.title.length > 160 ||
      !(
        entry.toolName === null ||
        (typeof entry.toolName === "string" &&
          SAFE_TOOL_NAME_PATTERN.test(entry.toolName))
      ) ||
      typeof entry.status !== "string" ||
      !(PLAN_STEP_STATUSES as readonly string[]).includes(entry.status) ||
      !(
        entry.detail === null ||
        (typeof entry.detail === "string" &&
          entry.detail.length > 0 &&
          entry.detail.length <= 240)
      )
    ) {
      return null;
    }
    steps.push({
      id: entry.id,
      title: entry.title,
      toolName: entry.toolName,
      status: entry.status as QuantPlanStepStatus,
      detail: entry.detail,
    });
  }
  const sources: QuantToolCitation[] = [];
  for (const entry of value.sources) {
    const parsed = parseQuantToolCitation(entry);
    if (parsed === null) {
      return null;
    }
    sources.push(parsed);
  }
  return {
    schemaVersion: 1,
    runId: value.runId,
    planId: value.planId,
    title: value.title,
    summary: value.summary,
    status: value.status as QuantPlanCardStatus,
    steps,
    sources,
    createdAt: value.createdAt,
  };
}

function isPositiveDecimalString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 40 &&
    POSITIVE_DECIMAL_PATTERN.test(value) &&
    /[1-9]/.test(value)
  );
}

function isAnnotationTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_ANNOTATION_TIMESTAMP
  );
}

function parseAnnotationPoint(
  value: unknown,
): QuantChartAnnotationPoint | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["timestampMs", "price"]) ||
    !isAnnotationTimestamp(value.timestampMs) ||
    !isPositiveDecimalString(value.price)
  ) {
    return null;
  }
  return { timestampMs: value.timestampMs, price: value.price };
}

function parseAnnotationZone(
  value: unknown,
): QuantChartAnnotationZone | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "low",
      "high",
      "fromTimestampMs",
      "toTimestampMs",
    ]) ||
    !isPositiveDecimalString(value.low) ||
    !isPositiveDecimalString(value.high) ||
    !isAnnotationTimestamp(value.fromTimestampMs) ||
    !isAnnotationTimestamp(value.toTimestampMs) ||
    Number(value.low) > Number(value.high) ||
    value.fromTimestampMs > value.toTimestampMs
  ) {
    return null;
  }
  return {
    low: value.low,
    high: value.high,
    fromTimestampMs: value.fromTimestampMs,
    toTimestampMs: value.toTimestampMs,
  };
}

function parseAnnotationStyle(
  value: unknown,
): QuantChartAnnotationStyle | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "color",
      "lineWidth",
      "lineStyle",
      "fillColor",
      "fillOpacity",
    ]) ||
    typeof value.color !== "string" ||
    !HEX_COLOR_PATTERN.test(value.color) ||
    typeof value.lineWidth !== "number" ||
    !Number.isInteger(value.lineWidth) ||
    value.lineWidth < 1 ||
    value.lineWidth > 6 ||
    (value.lineStyle !== "solid" &&
      value.lineStyle !== "dashed" &&
      value.lineStyle !== "dotted") ||
    !(
      value.fillColor === null ||
      (typeof value.fillColor === "string" &&
        HEX_COLOR_PATTERN.test(value.fillColor))
    ) ||
    !(
      value.fillOpacity === null ||
      (typeof value.fillOpacity === "number" &&
        Number.isFinite(value.fillOpacity) &&
        value.fillOpacity >= 0 &&
        value.fillOpacity <= 0.6)
    ) ||
    (value.fillColor === null) !== (value.fillOpacity === null)
  ) {
    return null;
  }
  return {
    color: value.color,
    lineWidth: value.lineWidth,
    lineStyle: value.lineStyle,
    fillColor: value.fillColor,
    fillOpacity: value.fillOpacity,
  };
}

function parseAnnotationFact(
  value: unknown,
): QuantChartAnnotationFact | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["label", "value", "barTimestampMs"]) ||
    typeof value.label !== "string" ||
    value.label.length === 0 ||
    value.label.length > 80 ||
    typeof value.value !== "string" ||
    value.value.length === 0 ||
    value.value.length > 80 ||
    !(
      value.barTimestampMs === null ||
      isAnnotationTimestamp(value.barTimestampMs)
    )
  ) {
    return null;
  }
  return {
    label: value.label,
    value: value.value,
    barTimestampMs: value.barTimestampMs,
  };
}

function parseAnnotationSource(
  value: unknown,
): QuantChartAnnotationSource | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["sourceId", "sourceLabel", "asOf", "freshness"]) ||
    typeof value.sourceId !== "string" ||
    !SAFE_SOURCE_ID_PATTERN.test(value.sourceId) ||
    typeof value.sourceLabel !== "string" ||
    value.sourceLabel.length === 0 ||
    value.sourceLabel.length > 160 ||
    !(value.asOf === null || isTimestamp(value.asOf)) ||
    typeof value.freshness !== "string" ||
    !(FRESHNESS_STATES as readonly string[]).includes(value.freshness)
  ) {
    return null;
  }
  return {
    sourceId: value.sourceId,
    sourceLabel: value.sourceLabel,
    asOf: value.asOf,
    freshness: value.freshness,
  };
}

function parseQuantChartAnnotation(
  value: unknown,
): QuantChartAnnotation | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "id",
      "kind",
      "label",
      "direction",
      "points",
      "zone",
      "style",
      "facts",
      "source",
    ]) ||
    typeof value.id !== "string" ||
    !ANNOTATION_ID_PATTERN.test(value.id) ||
    typeof value.kind !== "string" ||
    !(ANNOTATION_KINDS as readonly string[]).includes(value.kind) ||
    typeof value.label !== "string" ||
    value.label.length === 0 ||
    value.label.length > 120 ||
    !(
      value.direction === null ||
      value.direction === "bullish" ||
      value.direction === "bearish"
    ) ||
    !Array.isArray(value.points) ||
    value.points.length < 1 ||
    value.points.length > 4 ||
    !Array.isArray(value.facts) ||
    value.facts.length > 6
  ) {
    return null;
  }
  const points: QuantChartAnnotationPoint[] = [];
  for (const entry of value.points) {
    const parsed = parseAnnotationPoint(entry);
    if (parsed === null) {
      return null;
    }
    points.push(parsed);
  }
  const zone =
    value.zone === null ? null : parseAnnotationZone(value.zone);
  if (value.zone !== null && zone === null) {
    return null;
  }
  const style = parseAnnotationStyle(value.style);
  if (style === null) {
    return null;
  }
  const facts: QuantChartAnnotationFact[] = [];
  for (const entry of value.facts) {
    const parsed = parseAnnotationFact(entry);
    if (parsed === null) {
      return null;
    }
    facts.push(parsed);
  }
  const source = parseAnnotationSource(value.source);
  if (source === null) {
    return null;
  }
  return {
    id: value.id,
    kind: value.kind as QuantChartAnnotationKind,
    label: value.label,
    direction: value.direction,
    points,
    zone,
    style,
    facts,
    source,
  };
}

export function parseQuantChartAnnotations(
  value: unknown,
): QuantChartAnnotations | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "generatedAt",
      "symbol",
      "timeframe",
      "rangePreset",
      "precision",
      "currency",
      "preset",
      "barCount",
      "annotations",
      "limits",
    ]) ||
    value.schemaVersion !== 1 ||
    !isTimestamp(value.generatedAt) ||
    typeof value.symbol !== "string" ||
    !SYMBOL_PATTERN.test(value.symbol) ||
    typeof value.timeframe !== "string" ||
    !(QUANT_CHART_TIMEFRAMES as readonly string[]).includes(value.timeframe) ||
    typeof value.rangePreset !== "string" ||
    !(QUANT_CHART_RANGES as readonly string[]).includes(value.rangePreset) ||
    typeof value.precision !== "number" ||
    !Number.isInteger(value.precision) ||
    value.precision < 0 ||
    value.precision > 18 ||
    typeof value.currency !== "string" ||
    value.currency.length === 0 ||
    value.currency.length > 16 ||
    typeof value.preset !== "string" ||
    !(ANNOTATION_PRESETS as readonly string[]).includes(value.preset) ||
    typeof value.barCount !== "number" ||
    !Number.isInteger(value.barCount) ||
    value.barCount < 0 ||
    value.barCount > 5_000 ||
    !Array.isArray(value.annotations) ||
    value.annotations.length > 10 ||
    !isRecord(value.limits) ||
    !hasOnlyKeys(value.limits, [
      "maxAnnotations",
      "maxPointsPerAnnotation",
    ]) ||
    value.limits.maxAnnotations !== 10 ||
    value.limits.maxPointsPerAnnotation !== 4
  ) {
    return null;
  }
  const annotations: QuantChartAnnotation[] = [];
  for (const entry of value.annotations) {
    const parsed = parseQuantChartAnnotation(entry);
    if (parsed === null) {
      return null;
    }
    annotations.push(parsed);
  }
  return {
    schemaVersion: 1,
    generatedAt: value.generatedAt,
    symbol: value.symbol,
    timeframe: value.timeframe as QuantChartTimeframe,
    rangePreset: value.rangePreset as QuantChartRangePreset,
    precision: value.precision,
    currency: value.currency,
    preset: value.preset as QuantChartAnnotationPreset,
    barCount: value.barCount,
    annotations,
    limits: {
      maxAnnotations: 10,
      maxPointsPerAnnotation: 4,
    },
  };
}


function isSignedDecimalString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 40 &&
    SIGNED_DECIMAL_PATTERN.test(value)
  );
}

function isNonNegativeDecimalString(value: unknown): value is string {
  return isSignedDecimalString(value) && !value.startsWith("-");
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parseStringList(value: unknown, maxItems: number, maxLength: number): string[] | null {
  if (!Array.isArray(value) || value.length > maxItems) {
    return null;
  }
  const result: string[] = [];
  for (const entry of value) {
    if (
      typeof entry !== "string" ||
      entry.length === 0 ||
      entry.length > maxLength ||
      hasControlCharacters(entry)
    ) {
      return null;
    }
    result.push(entry);
  }
  return result;
}

function parseParameters(value: unknown): QuantStrategyParameters | null {
  if (!isRecord(value)) {
    return null;
  }
  const entries = Object.entries(value);
  if (entries.length > 16) {
    return null;
  }
  const result: Record<string, string | number | boolean> = {};
  for (const [key, entry] of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)) {
      return null;
    }
    if (
      typeof entry !== "boolean" &&
      !(typeof entry === "number" && Number.isFinite(entry)) &&
      !(
        typeof entry === "string" &&
        entry.length <= 120 &&
        !hasControlCharacters(entry)
      )
    ) {
      return null;
    }
    result[key] = entry;
  }
  return result;
}

function parseCostModel(value: unknown): QuantCostModel | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ["commissionType", "commissionPercent", "slippageTicks"]) ||
    value.commissionType !== "percent" ||
    typeof value.commissionPercent !== "number" ||
    !Number.isFinite(value.commissionPercent) ||
    value.commissionPercent < 0 ||
    value.commissionPercent > 5 ||
    typeof value.slippageTicks !== "number" ||
    !Number.isInteger(value.slippageTicks) ||
    value.slippageTicks < 0 ||
    value.slippageTicks > 100
  ) {
    return null;
  }
  return {
    commissionType: "percent",
    commissionPercent: value.commissionPercent,
    slippageTicks: value.slippageTicks,
  };
}

function parseSnapshotSummary(value: unknown): QuantBacktestSnapshotSummary | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "snapshotId",
      "snapshotHash",
      "symbol",
      "timeframe",
      "rangePreset",
      "source",
      "sourceLabel",
      "venue",
      "precision",
      "currency",
      "tickSize",
      "delayTier",
      "asOf",
      "fetchedAt",
      "dataOrigin",
      "demoLabel",
      "barCount",
      "earliestTimestampMs",
      "latestTimestampMs",
    ]) ||
    typeof value.snapshotId !== "string" ||
    value.snapshotId !== `sha256:${String(value.snapshotHash)}` ||
    typeof value.snapshotHash !== "string" ||
    !SHA256_PATTERN.test(value.snapshotHash) ||
    typeof value.symbol !== "string" ||
    !SYMBOL_PATTERN.test(value.symbol) ||
    typeof value.timeframe !== "string" ||
    !(QUANT_CHART_TIMEFRAMES as readonly string[]).includes(value.timeframe) ||
    typeof value.rangePreset !== "string" ||
    !(QUANT_CHART_RANGES as readonly string[]).includes(value.rangePreset) ||
    typeof value.source !== "string" ||
    value.source.length === 0 ||
    value.source.length > 32 ||
    typeof value.sourceLabel !== "string" ||
    value.sourceLabel.length === 0 ||
    value.sourceLabel.length > 80 ||
    typeof value.venue !== "string" ||
    value.venue.length === 0 ||
    value.venue.length > 80 ||
    typeof value.precision !== "number" ||
    !Number.isInteger(value.precision) ||
    value.precision < 0 ||
    value.precision > 18 ||
    typeof value.currency !== "string" ||
    value.currency.length === 0 ||
    value.currency.length > 16 ||
    !isPositiveDecimalString(value.tickSize) ||
    typeof value.delayTier !== "string" ||
    value.delayTier.length === 0 ||
    value.delayTier.length > 32 ||
    !(value.asOf === null || isTimestamp(value.asOf)) ||
    !(value.fetchedAt === null || isTimestamp(value.fetchedAt)) ||
    typeof value.dataOrigin !== "string" ||
    !["provider", "fixture", "demo"].includes(value.dataOrigin) ||
    !(
      value.demoLabel === null ||
      (typeof value.demoLabel === "string" &&
        value.demoLabel.length > 0 &&
        value.demoLabel.length <= 160)
    ) ||
    typeof value.barCount !== "number" ||
    !Number.isInteger(value.barCount) ||
    value.barCount < 1 ||
    value.barCount > 5_000 ||
    typeof value.earliestTimestampMs !== "number" ||
    !Number.isInteger(value.earliestTimestampMs) ||
    value.earliestTimestampMs < 0 ||
    typeof value.latestTimestampMs !== "number" ||
    !Number.isInteger(value.latestTimestampMs) ||
    value.latestTimestampMs < value.earliestTimestampMs
  ) {
    return null;
  }
  return {
    snapshotId: value.snapshotId,
    snapshotHash: value.snapshotHash,
    symbol: value.symbol,
    timeframe: value.timeframe as QuantChartTimeframe,
    rangePreset: value.rangePreset as QuantChartRangePreset,
    source: value.source,
    sourceLabel: value.sourceLabel,
    venue: value.venue,
    precision: value.precision,
    currency: value.currency,
    tickSize: value.tickSize,
    delayTier: value.delayTier,
    asOf: value.asOf,
    fetchedAt: value.fetchedAt,
    dataOrigin: value.dataOrigin,
    demoLabel: value.demoLabel,
    barCount: value.barCount,
    earliestTimestampMs: value.earliestTimestampMs,
    latestTimestampMs: value.latestTimestampMs,
  };
}

export function parseQuantApproval(value: unknown): QuantApproval | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "id",
      "planId",
      "runId",
      "threadId",
      "toolCallId",
      "toolName",
      "planHash",
      "argsHash",
      "status",
      "createdAt",
      "expiresAt",
      "decidedAt",
      "decidedBy",
      "consumedAt",
      "failureCode",
      "backtestId",
    ]) ||
    value.schemaVersion !== 1 ||
    !isUuid(value.id) ||
    !isUuid(value.planId) ||
    !isUuid(value.runId) ||
    !(value.threadId === null || isUuid(value.threadId)) ||
    typeof value.toolCallId !== "string" ||
    !SAFE_TOOL_CALL_ID_PATTERN.test(value.toolCallId) ||
    typeof value.toolName !== "string" ||
    !SAFE_TOOL_NAME_PATTERN.test(value.toolName) ||
    typeof value.planHash !== "string" ||
    !SHA256_PATTERN.test(value.planHash) ||
    typeof value.argsHash !== "string" ||
    !SHA256_PATTERN.test(value.argsHash) ||
    typeof value.status !== "string" ||
    !(QUANT_APPROVAL_STATUSES as readonly string[]).includes(value.status) ||
    !isTimestamp(value.createdAt) ||
    !isTimestamp(value.expiresAt) ||
    !(value.decidedAt === null || isTimestamp(value.decidedAt)) ||
    !(value.decidedBy === null || (typeof value.decidedBy === "string" && value.decidedBy.length > 0 && value.decidedBy.length <= 320)) ||
    !(value.consumedAt === null || isTimestamp(value.consumedAt)) ||
    !(value.failureCode === null || (typeof value.failureCode === "string" && SAFE_GAP_CODE_PATTERN.test(value.failureCode))) ||
    !(value.backtestId === null || isUuid(value.backtestId))
  ) {
    return null;
  }
  return {
    schemaVersion: 1,
    id: value.id,
    planId: value.planId,
    runId: value.runId,
    threadId: value.threadId,
    toolCallId: value.toolCallId,
    toolName: value.toolName,
    planHash: value.planHash,
    argsHash: value.argsHash,
    status: value.status as QuantApprovalStatus,
    createdAt: value.createdAt,
    expiresAt: value.expiresAt,
    decidedAt: value.decidedAt,
    decidedBy: value.decidedBy,
    consumedAt: value.consumedAt,
    failureCode: value.failureCode,
    backtestId: value.backtestId,
  };
}

export function parseQuantStrategyPlan(value: unknown): QuantStrategyPlan | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "planId",
      "runId",
      "threadId",
      "toolCallId",
      "toolName",
      "title",
      "summary",
      "code",
      "symbol",
      "timeframe",
      "rangePreset",
      "parameters",
      "costModel",
      "initialCapital",
      "snapshot",
      "planHash",
      "argsHash",
      "createdAt",
      "approval",
    ]) ||
    value.schemaVersion !== 1 ||
    !isUuid(value.planId) ||
    !isUuid(value.runId) ||
    !(value.threadId === null || isUuid(value.threadId)) ||
    typeof value.toolCallId !== "string" ||
    !SAFE_TOOL_CALL_ID_PATTERN.test(value.toolCallId) ||
    value.toolName !== "pine_draft" ||
    typeof value.title !== "string" ||
    value.title.length === 0 ||
    value.title.length > 120 ||
    typeof value.summary !== "string" ||
    value.summary.length === 0 ||
    value.summary.length > 600 ||
    typeof value.code !== "string" ||
    value.code.length < 20 ||
    value.code.length > 12_000 ||
    !value.code.trimStart().startsWith("//@version=6") ||
    typeof value.symbol !== "string" ||
    !SYMBOL_PATTERN.test(value.symbol) ||
    typeof value.timeframe !== "string" ||
    !(QUANT_CHART_TIMEFRAMES as readonly string[]).includes(value.timeframe) ||
    typeof value.rangePreset !== "string" ||
    !(QUANT_CHART_RANGES as readonly string[]).includes(value.rangePreset) ||
    typeof value.planHash !== "string" ||
    !SHA256_PATTERN.test(value.planHash) ||
    typeof value.argsHash !== "string" ||
    !SHA256_PATTERN.test(value.argsHash) ||
    !isTimestamp(value.createdAt)
  ) {
    return null;
  }
  const parameters = parseParameters(value.parameters);
  const costModel = parseCostModel(value.costModel);
  const snapshot = parseSnapshotSummary(value.snapshot);
  const approval = parseQuantApproval(value.approval);
  if (
    parameters === null ||
    costModel === null ||
    snapshot === null ||
    approval === null ||
    !isPositiveDecimalString(value.initialCapital) ||
    snapshot.symbol !== value.symbol ||
    snapshot.timeframe !== value.timeframe ||
    snapshot.rangePreset !== value.rangePreset ||
    approval.planHash !== value.planHash ||
    approval.argsHash !== value.argsHash ||
    approval.planId !== value.planId
  ) {
    return null;
  }
  return {
    schemaVersion: 1,
    planId: value.planId,
    runId: value.runId,
    threadId: value.threadId,
    toolCallId: value.toolCallId,
    toolName: "pine_draft",
    title: value.title,
    summary: value.summary,
    code: value.code,
    symbol: value.symbol,
    timeframe: value.timeframe,
    rangePreset: value.rangePreset,
    parameters,
    costModel,
    initialCapital: value.initialCapital,
    snapshot,
    planHash: value.planHash,
    argsHash: value.argsHash,
    createdAt: value.createdAt,
    approval,
  };
}

function parseBacktestMetrics(value: unknown): QuantBacktestMetrics | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "netProfit",
      "grossProfit",
      "maxDrawdown",
      "winRate",
      "profitFactor",
      "sharpe",
      "sortino",
      "cagrPercent",
      "finalEquity",
      "totalTrades",
      "winningTrades",
      "losingTrades",
    ]) ||
    !isSignedDecimalString(value.netProfit) ||
    !isNonNegativeDecimalString(value.grossProfit) ||
    !isRecord(value.maxDrawdown) ||
    !hasOnlyKeys(value.maxDrawdown, ["amount", "percent"]) ||
    !isNonNegativeDecimalString(value.maxDrawdown.amount) ||
    typeof value.maxDrawdown.percent !== "number" ||
    !Number.isFinite(value.maxDrawdown.percent) ||
    value.maxDrawdown.percent < 0 ||
    !(value.winRate === null || (typeof value.winRate === "number" && Number.isFinite(value.winRate) && value.winRate >= 0 && value.winRate <= 100)) ||
    !(value.profitFactor === null || (typeof value.profitFactor === "number" && Number.isFinite(value.profitFactor) && value.profitFactor >= 0)) ||
    !(value.sharpe === null || (typeof value.sharpe === "number" && Number.isFinite(value.sharpe))) ||
    !(value.sortino === null || (typeof value.sortino === "number" && Number.isFinite(value.sortino))) ||
    !(value.cagrPercent === null || (typeof value.cagrPercent === "number" && Number.isFinite(value.cagrPercent))) ||
    !isSignedDecimalString(value.finalEquity) ||
    typeof value.totalTrades !== "number" ||
    !Number.isInteger(value.totalTrades) ||
    value.totalTrades < 0 ||
    typeof value.winningTrades !== "number" ||
    !Number.isInteger(value.winningTrades) ||
    value.winningTrades < 0 ||
    typeof value.losingTrades !== "number" ||
    !Number.isInteger(value.losingTrades) ||
    value.losingTrades < 0
  ) {
    return null;
  }
  return {
    netProfit: value.netProfit,
    grossProfit: value.grossProfit,
    maxDrawdown: {
      amount: value.maxDrawdown.amount,
      percent: value.maxDrawdown.percent,
    },
    winRate: value.winRate,
    profitFactor: value.profitFactor,
    sharpe: value.sharpe,
    sortino: value.sortino,
    cagrPercent: value.cagrPercent,
    finalEquity: value.finalEquity,
    totalTrades: value.totalTrades,
    winningTrades: value.winningTrades,
    losingTrades: value.losingTrades,
  };
}

function parseBacktestTrade(value: unknown): QuantBacktestTrade | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "id",
      "side",
      "entryTimestampMs",
      "exitTimestampMs",
      "entryPrice",
      "exitPrice",
      "quantity",
      "pnl",
      "pnlPercent",
      "commission",
      "entryBarIndex",
      "exitBarIndex",
      "reason",
    ]) ||
    typeof value.id !== "string" ||
    value.id.length === 0 ||
    value.id.length > 64 ||
    (value.side !== "long" && value.side !== "short") ||
    typeof value.entryTimestampMs !== "number" ||
    !Number.isInteger(value.entryTimestampMs) ||
    value.entryTimestampMs < 0 ||
    typeof value.exitTimestampMs !== "number" ||
    !Number.isInteger(value.exitTimestampMs) ||
    value.exitTimestampMs < value.entryTimestampMs ||
    !isPositiveDecimalString(value.entryPrice) ||
    !isPositiveDecimalString(value.exitPrice) ||
    !isPositiveDecimalString(value.quantity) ||
    !isSignedDecimalString(value.pnl) ||
    typeof value.pnlPercent !== "number" ||
    !Number.isFinite(value.pnlPercent) ||
    !isNonNegativeDecimalString(value.commission) ||
    typeof value.entryBarIndex !== "number" ||
    !Number.isInteger(value.entryBarIndex) ||
    value.entryBarIndex < 0 ||
    typeof value.exitBarIndex !== "number" ||
    !Number.isInteger(value.exitBarIndex) ||
    value.exitBarIndex < value.entryBarIndex ||
    !(value.reason === null || (typeof value.reason === "string" && value.reason.length > 0 && value.reason.length <= 80))
  ) {
    return null;
  }
  return {
    id: value.id,
    side: value.side,
    entryTimestampMs: value.entryTimestampMs,
    exitTimestampMs: value.exitTimestampMs,
    entryPrice: value.entryPrice,
    exitPrice: value.exitPrice,
    quantity: value.quantity,
    pnl: value.pnl,
    pnlPercent: value.pnlPercent,
    commission: value.commission,
    entryBarIndex: value.entryBarIndex,
    exitBarIndex: value.exitBarIndex,
    reason: value.reason,
  };
}

export function parseBacktestResult(value: unknown): BacktestResult | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "kind",
      "backtestId",
      "approvalId",
      "planId",
      "runId",
      "threadId",
      "planHash",
      "requestHash",
      "symbol",
      "timeframe",
      "rangePreset",
      "engine",
      "metrics",
      "equityCurve",
      "trades",
      "tradesTruncated",
      "totalClosedTrades",
      "assumptions",
      "warnings",
      "parityNote",
      "disclaimer",
      "data",
    ]) ||
    value.schemaVersion !== 1 ||
    value.kind !== "server_backtest" ||
    !isUuid(value.backtestId) ||
    !isUuid(value.approvalId) ||
    !isUuid(value.planId) ||
    !isUuid(value.runId) ||
    !(value.threadId === null || isUuid(value.threadId)) ||
    typeof value.planHash !== "string" ||
    !SHA256_PATTERN.test(value.planHash) ||
    typeof value.requestHash !== "string" ||
    !SHA256_PATTERN.test(value.requestHash) ||
    typeof value.symbol !== "string" ||
    !SYMBOL_PATTERN.test(value.symbol) ||
    typeof value.timeframe !== "string" ||
    !(QUANT_CHART_TIMEFRAMES as readonly string[]).includes(value.timeframe) ||
    typeof value.rangePreset !== "string" ||
    !(QUANT_CHART_RANGES as readonly string[]).includes(value.rangePreset) ||
    !isRecord(value.engine) ||
    value.engine.name !== "pinets" ||
    value.engine.version !== "0.13.2" ||
    value.engine.runtime !== "pinets-broker-emulator" ||
    value.engine.contractVersion !== 1 ||
    !Array.isArray(value.equityCurve) ||
    value.equityCurve.length === 0 ||
    value.equityCurve.length > 5_000 ||
    !Array.isArray(value.trades) ||
    value.trades.length > 9_000 ||
    typeof value.tradesTruncated !== "boolean" ||
    typeof value.totalClosedTrades !== "number" ||
    !Number.isInteger(value.totalClosedTrades) ||
    value.totalClosedTrades < 0
  ) {
    return null;
  }
  const metrics = parseBacktestMetrics(value.metrics);
  const data = parseSnapshotSummary(value.data);
  const assumptions = parseStringList(value.assumptions, 16, 400);
  const warnings = parseStringList(value.warnings, 32, 400);
  if (
    metrics === null ||
    data === null ||
    assumptions === null ||
    assumptions.length === 0 ||
    warnings === null ||
    typeof value.parityNote !== "string" ||
    value.parityNote.length === 0 ||
    value.parityNote.length > 1_200 ||
    typeof value.disclaimer !== "string" ||
    value.disclaimer.length === 0 ||
    value.disclaimer.length > 400 ||
    data.symbol !== value.symbol ||
    data.timeframe !== value.timeframe ||
    data.rangePreset !== value.rangePreset ||
    value.equityCurve.length !== data.barCount
  ) {
    return null;
  }
  const equityCurve: QuantBacktestEquityPoint[] = [];
  let previousTimestamp = -1;
  for (const entry of value.equityCurve) {
    if (
      !isRecord(entry) ||
      !hasOnlyKeys(entry, ["timestampMs", "equity"]) ||
      typeof entry.timestampMs !== "number" ||
      !Number.isInteger(entry.timestampMs) ||
      entry.timestampMs <= previousTimestamp ||
      !isSignedDecimalString(entry.equity)
    ) {
      return null;
    }
    previousTimestamp = entry.timestampMs;
    equityCurve.push({ timestampMs: entry.timestampMs, equity: entry.equity });
  }
  const lastPoint = equityCurve[equityCurve.length - 1];
  if (lastPoint === undefined || Number(lastPoint.equity) !== Number(metrics.finalEquity)) {
    return null;
  }
  const trades: QuantBacktestTrade[] = [];
  for (const entry of value.trades) {
    const parsed = parseBacktestTrade(entry);
    if (parsed === null) {
      return null;
    }
    trades.push(parsed);
  }
  if (
    (value.tradesTruncated &&
      (trades.length !== 9_000 || value.totalClosedTrades <= trades.length)) ||
    (!value.tradesTruncated && value.totalClosedTrades !== trades.length)
  ) {
    return null;
  }
  return {
    schemaVersion: 1,
    kind: "server_backtest",
    backtestId: value.backtestId,
    approvalId: value.approvalId,
    planId: value.planId,
    runId: value.runId,
    threadId: value.threadId,
    planHash: value.planHash,
    requestHash: value.requestHash,
    symbol: value.symbol,
    timeframe: value.timeframe,
    rangePreset: value.rangePreset,
    engine: {
      name: "pinets",
      version: "0.13.2",
      runtime: "pinets-broker-emulator",
      contractVersion: 1,
    },
    metrics,
    equityCurve,
    trades,
    tradesTruncated: value.tradesTruncated,
    totalClosedTrades: value.totalClosedTrades,
    assumptions,
    warnings,
    parityNote: value.parityNote,
    disclaimer: value.disclaimer,
    data,
  };
}

export function parseQuantBacktest(value: unknown): QuantBacktest | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      "schemaVersion",
      "id",
      "approvalId",
      "planId",
      "runId",
      "threadId",
      "status",
      "planHash",
      "requestHash",
      "symbol",
      "timeframe",
      "rangePreset",
      "parameters",
      "costModel",
      "initialCapital",
      "snapshot",
      "createdAt",
      "startedAt",
      "completedAt",
      "result",
      "error",
    ]) ||
    value.schemaVersion !== 1 ||
    !isUuid(value.id) ||
    !isUuid(value.approvalId) ||
    !isUuid(value.planId) ||
    !isUuid(value.runId) ||
    !(value.threadId === null || isUuid(value.threadId)) ||
    typeof value.status !== "string" ||
    !(QUANT_BACKTEST_STATUSES as readonly string[]).includes(value.status) ||
    typeof value.planHash !== "string" ||
    !SHA256_PATTERN.test(value.planHash) ||
    typeof value.requestHash !== "string" ||
    !SHA256_PATTERN.test(value.requestHash) ||
    typeof value.symbol !== "string" ||
    !SYMBOL_PATTERN.test(value.symbol) ||
    typeof value.timeframe !== "string" ||
    !(QUANT_CHART_TIMEFRAMES as readonly string[]).includes(value.timeframe) ||
    typeof value.rangePreset !== "string" ||
    !(QUANT_CHART_RANGES as readonly string[]).includes(value.rangePreset) ||
    !isPositiveDecimalString(value.initialCapital) ||
    !isTimestamp(value.createdAt) ||
    !(value.startedAt === null || isTimestamp(value.startedAt)) ||
    !(value.completedAt === null || isTimestamp(value.completedAt))
  ) {
    return null;
  }
  const parameters = parseParameters(value.parameters);
  const costModel = parseCostModel(value.costModel);
  const snapshot = parseSnapshotSummary(value.snapshot);
  if (
    parameters === null ||
    costModel === null ||
    snapshot === null ||
    snapshot.symbol !== value.symbol ||
    snapshot.timeframe !== value.timeframe ||
    snapshot.rangePreset !== value.rangePreset
  ) {
    return null;
  }
  const result =
    value.result === null ? null : parseBacktestResult(value.result);
  if (value.result !== null && result === null) {
    return null;
  }
  let error: { readonly code: string; readonly message: string } | null = null;
  if (value.error !== null) {
    if (
      !isRecord(value.error) ||
      !hasOnlyKeys(value.error, ["code", "message"]) ||
      typeof value.error.code !== "string" ||
      !SAFE_GAP_CODE_PATTERN.test(value.error.code) ||
      typeof value.error.message !== "string" ||
      value.error.message.length === 0 ||
      value.error.message.length > 400
    ) {
      return null;
    }
    error = { code: value.error.code, message: value.error.message };
  }
  if (
    (value.status === "succeeded") !== (result !== null) ||
    (value.status === "failed") !== (error !== null)
  ) {
    return null;
  }
  return {
    schemaVersion: 1,
    id: value.id,
    approvalId: value.approvalId,
    planId: value.planId,
    runId: value.runId,
    threadId: value.threadId,
    status: value.status as QuantBacktestStatus,
    planHash: value.planHash,
    requestHash: value.requestHash,
    symbol: value.symbol,
    timeframe: value.timeframe,
    rangePreset: value.rangePreset,
    parameters,
    costModel,
    initialCapital: value.initialCapital,
    snapshot,
    createdAt: value.createdAt,
    startedAt: value.startedAt,
    completedAt: value.completedAt,
    result,
    error,
  };
}

export function isModelId(value: unknown): value is string {
  return typeof value === "string" && MODEL_ID_PATTERN.test(value);
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function isAiProviderId(value: unknown): value is AiProviderId {
  return (
    typeof value === "string" &&
    (AI_PROVIDER_IDS as readonly string[]).includes(value)
  );
}

function isSelectionMode(value: unknown): value is QuantSelectionMode {
  return (
    typeof value === "string" &&
    (QUANT_SELECTION_MODES as readonly string[]).includes(value)
  );
}

export function parseQuantProviderMeta(value: unknown): QuantProviderMeta | null {
  if (
    !isRecord(value) ||
    !isAiProviderId(value.provider) ||
    !isString(value.providerLabel) ||
    value.providerLabel.length === 0 ||
    !isModelId(value.model) ||
    !isSelectionMode(value.mode) ||
    typeof value.local !== "boolean"
  ) {
    return null;
  }
  return {
    provider: value.provider,
    providerLabel: value.providerLabel,
    model: value.model,
    mode: value.mode,
    local: value.local,
  };
}

function parseUsage(value: unknown): QuantMessageUsage | null {
  if (!isRecord(value)) {
    return null;
  }
  const input = value.inputTokens;
  const output = value.outputTokens;
  if (input !== null && typeof input !== "number") {
    return null;
  }
  if (output !== null && typeof output !== "number") {
    return null;
  }
  return { inputTokens: input, outputTokens: output };
}

export function parseQuantMessageMetadata(
  value: unknown,
): QuantMessageMetadata | null {
  if (!isRecord(value) || !isString(value.createdAt)) {
    return null;
  }
  const metadata: {
    createdAt: string;
    completedAt?: string | null;
    runId?: string | null;
    status?: QuantMessageStatus;
    provider?: AiProviderId | null;
    providerLabel?: string | null;
    model?: string | null;
    mode?: QuantSelectionMode | null;
    local?: boolean | null;
    error?: string | null;
    finishReason?: string | null;
    usage?: QuantMessageUsage | null;
  } = { createdAt: value.createdAt };
  if (value.completedAt !== undefined) {
    if (value.completedAt !== null && !isString(value.completedAt)) {
      return null;
    }
    metadata.completedAt = value.completedAt;
  }
  if (value.runId !== undefined) {
    if (value.runId !== null && !isUuid(value.runId)) {
      return null;
    }
    metadata.runId = value.runId;
  }
  if (value.status !== undefined) {
    if (
      value.status !== "streaming" &&
      value.status !== "complete" &&
      value.status !== "error" &&
      value.status !== "aborted"
    ) {
      return null;
    }
    metadata.status = value.status;
  }
  if (value.provider !== undefined) {
    if (value.provider !== null && !isAiProviderId(value.provider)) {
      return null;
    }
    metadata.provider = value.provider;
  }
  if (value.providerLabel !== undefined) {
    if (value.providerLabel !== null && !isString(value.providerLabel)) {
      return null;
    }
    metadata.providerLabel = value.providerLabel;
  }
  if (value.model !== undefined) {
    if (value.model !== null && !isModelId(value.model)) {
      return null;
    }
    metadata.model = value.model;
  }
  if (value.mode !== undefined) {
    if (value.mode !== null && !isSelectionMode(value.mode)) {
      return null;
    }
    metadata.mode = value.mode;
  }
  if (value.local !== undefined) {
    if (value.local !== null && typeof value.local !== "boolean") {
      return null;
    }
    metadata.local = value.local;
  }
  if (value.error !== undefined) {
    if (value.error !== null && !isString(value.error)) {
      return null;
    }
    metadata.error = value.error;
  }
  if (value.finishReason !== undefined) {
    if (value.finishReason !== null && !isString(value.finishReason)) {
      return null;
    }
    metadata.finishReason = value.finishReason;
  }
  if (value.usage !== undefined) {
    if (value.usage !== null) {
      const usage = parseUsage(value.usage);
      if (usage === null) {
        return null;
      }
      metadata.usage = usage;
    } else {
      metadata.usage = null;
    }
  }
  return metadata;
}

function parseMessagePart(value: unknown): QuantMessagePart | null {
  if (!isRecord(value)) {
    return null;
  }
  if (value.type === "text" && isString(value.text)) {
    return { type: "text", text: value.text };
  }
  if (
    value.type === "data-quant-provider" &&
    isString(value.id) &&
    value.id.length > 0
  ) {
    const data = parseQuantProviderMeta(value.data);
    if (data === null) {
      return null;
    }
    return { type: "data-quant-provider", id: value.id, data };
  }
  if (
    value.type === "data-quant-tool-receipt" &&
    isString(value.id) &&
    value.id.length > 0 &&
    value.id.length <= 160
  ) {
    const data = parseQuantToolReceipt(value.data);
    if (data === null) {
      return null;
    }
    return { type: "data-quant-tool-receipt", id: value.id, data };
  }
  if (
    value.type === "data-quant-plan-card" &&
    isString(value.id) &&
    value.id.length > 0 &&
    value.id.length <= 160
  ) {
    const data = parseQuantPlanCard(value.data);
    if (data === null) {
      return null;
    }
    return { type: "data-quant-plan-card", id: value.id, data };
  }
  if (
    value.type === "data-quant-chart-annotations" &&
    isString(value.id) &&
    value.id.length > 0 &&
    value.id.length <= 160
  ) {
    const data = parseQuantChartAnnotations(value.data);
    if (data === null) {
      return null;
    }
    return { type: "data-quant-chart-annotations", id: value.id, data };
  }
  if (
    value.type === "data-quant-strategy-plan" &&
    isString(value.id) &&
    value.id.length > 0 &&
    value.id.length <= 160
  ) {
    const data = parseQuantStrategyPlan(value.data);
    if (data === null) {
      return null;
    }
    return { type: "data-quant-strategy-plan", id: value.id, data };
  }
  return null;
}

export function parseQuantMessage(value: unknown): QuantMessage | null {
  if (
    !isRecord(value) ||
    !isUuid(value.id) ||
    (value.role !== "user" && value.role !== "assistant") ||
    !Array.isArray(value.parts) ||
    value.parts.length === 0
  ) {
    return null;
  }
  const parts: QuantMessagePart[] = [];
  for (const rawPart of value.parts) {
    const part = parseMessagePart(rawPart);
    if (part === null) {
      return null;
    }
    parts.push(part);
  }
  const metadata =
    value.metadata === undefined
      ? null
      : parseQuantMessageMetadata(value.metadata);
  if (value.metadata !== undefined && metadata === null) {
    return null;
  }
  return {
    id: value.id,
    role: value.role,
    ...(metadata === null ? {} : { metadata }),
    parts,
  };
}

function parseThread(value: unknown): QuantThread | null {
  if (
    !isRecord(value) ||
    !isUuid(value.id) ||
    !isString(value.title) ||
    value.title.length === 0 ||
    !isString(value.createdAt) ||
    !isString(value.updatedAt)
  ) {
    return null;
  }
  return {
    id: value.id,
    title: value.title,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function parseModelOption(value: unknown): QuantModelOption | null {
  if (
    !isRecord(value) ||
    !isString(value.key) ||
    !isAiProviderId(value.provider) ||
    !isString(value.providerLabel) ||
    !isModelId(value.model) ||
    typeof value.local !== "boolean" ||
    typeof value.configured !== "boolean" ||
    typeof value.available !== "boolean" ||
    (value.source !== "curated" && value.source !== "discovered")
  ) {
    return null;
  }
  return {
    key: value.key,
    provider: value.provider,
    providerLabel: value.providerLabel,
    model: value.model,
    local: value.local,
    configured: value.configured,
    available: value.available,
    source: value.source,
  };
}

function parseCatalogProvider(value: unknown): QuantModelCatalogProvider | null {
  if (
    !isRecord(value) ||
    !isAiProviderId(value.id) ||
    !isString(value.name) ||
    typeof value.local !== "boolean" ||
    !isString(value.state) ||
    typeof value.configured !== "boolean" ||
    typeof value.available !== "boolean"
  ) {
    return null;
  }
  const models = parseStringArray(value.models);
  const gaps = parseStringArray(value.gaps);
  if (models === null || gaps === null) {
    return null;
  }
  return {
    id: value.id,
    name: value.name,
    local: value.local,
    state: value.state,
    configured: value.configured,
    available: value.available,
    models,
    gaps,
  };
}

function parseCatalog(value: unknown): QuantModelCatalog | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.providers) ||
    !Array.isArray(value.models)
  ) {
    return null;
  }
  const providers: QuantModelCatalogProvider[] = [];
  for (const entry of value.providers) {
    const parsed = parseCatalogProvider(entry);
    if (parsed === null) {
      return null;
    }
    providers.push(parsed);
  }
  const models: QuantModelOption[] = [];
  for (const entry of value.models) {
    const parsed = parseModelOption(entry);
    if (parsed === null) {
      return null;
    }
    models.push(parsed);
  }
  const auto =
    value.auto === null || value.auto === undefined
      ? null
      : parseModelOption(value.auto);
  const localOnly =
    value.localOnly === null || value.localOnly === undefined
      ? null
      : parseModelOption(value.localOnly);
  if (
    (value.auto !== null && value.auto !== undefined && auto === null) ||
    (value.localOnly !== null &&
      value.localOnly !== undefined &&
      localOnly === null)
  ) {
    return null;
  }
  return { providers, models, auto, localOnly };
}

export function parseQuantChatBootstrap(
  value: unknown,
): QuantChatBootstrap | null {
  if (
    !isRecord(value) ||
    value.schemaVersion !== QUANT_CHAT_SCHEMA_VERSION ||
    !Array.isArray(value.messages) ||
    typeof value.invalidMessageCount !== "number"
  ) {
    return null;
  }
  const thread =
    value.thread === null || value.thread === undefined
      ? null
      : parseThread(value.thread);
  if (value.thread !== null && value.thread !== undefined && thread === null) {
    return null;
  }
  const messages: QuantMessage[] = [];
  for (const entry of value.messages) {
    const parsed = parseQuantMessage(entry);
    if (parsed === null) {
      return null;
    }
    messages.push(parsed);
  }
  const catalog = parseCatalog(value.catalog);
  if (catalog === null) {
    return null;
  }
  let approvals: QuantApproval[] | undefined;
  if (value.approvals !== undefined) {
    if (!Array.isArray(value.approvals) || value.approvals.length > 50) {
      return null;
    }
    approvals = [];
    for (const entry of value.approvals) {
      const parsed = parseQuantApproval(entry);
      if (parsed === null) {
        return null;
      }
      approvals.push(parsed);
    }
  }
  let backtests: QuantBacktest[] | undefined;
  if (value.backtests !== undefined) {
    if (!Array.isArray(value.backtests) || value.backtests.length > 50) {
      return null;
    }
    backtests = [];
    for (const entry of value.backtests) {
      const parsed = parseQuantBacktest(entry);
      if (parsed === null) {
        return null;
      }
      backtests.push(parsed);
    }
  }
  return {
    schemaVersion: QUANT_CHAT_SCHEMA_VERSION,
    thread,
    messages,
    invalidMessageCount: value.invalidMessageCount,
    catalog,
    ...(approvals === undefined ? {} : { approvals }),
    ...(backtests === undefined ? {} : { backtests }),
  };
}

export function parseQuantThreadCreateResponse(
  value: unknown,
): { readonly thread: QuantThread } | null {
  if (!isRecord(value)) {
    return null;
  }
  const thread = parseThread(value.thread);
  return thread === null ? null : { thread };
}

export function parseQuantStreamChunk(value: unknown): QuantStreamChunk | null {
  if (!isRecord(value) || !isString(value.type)) {
    return null;
  }
  switch (value.type) {
    case "start": {
      if (value.messageId !== undefined && !isUuid(value.messageId)) {
        return null;
      }
      let metadata: QuantMessageMetadata | undefined;
      if (value.messageMetadata !== undefined) {
        const parsed = parseQuantMessageMetadata(value.messageMetadata);
        if (parsed === null) {
          return null;
        }
        metadata = parsed;
      }
      return {
        type: "start",
        ...(isString(value.messageId) ? { messageId: value.messageId } : {}),
        ...(metadata === undefined ? {} : { messageMetadata: metadata }),
      };
    }
    case "start-step":
      return { type: "start-step" };
    case "finish-step":
      return { type: "finish-step" };
    case "reset-step":
      return { type: "reset-step" };
    case "text-start":
      return isString(value.id) ? { type: "text-start", id: value.id } : null;
    case "text-delta":
      return isString(value.id) && isString(value.delta)
        ? { type: "text-delta", id: value.id, delta: value.delta }
        : null;
    case "text-end":
      return isString(value.id) ? { type: "text-end", id: value.id } : null;
    case "data-quant-provider": {
      if (!isString(value.id) || value.id.length === 0) {
        return null;
      }
      const data = parseQuantProviderMeta(value.data);
      return data === null
        ? null
        : { type: "data-quant-provider", id: value.id, data };
    }
    case "data-quant-tool-receipt": {
      if (
        !isString(value.id) ||
        value.id.length === 0 ||
        value.id.length > 160
      ) {
        return null;
      }
      const data = parseQuantToolReceipt(value.data);
      return data === null
        ? null
        : { type: "data-quant-tool-receipt", id: value.id, data };
    }
    case "data-quant-plan-card": {
      if (
        !isString(value.id) ||
        value.id.length === 0 ||
        value.id.length > 160
      ) {
        return null;
      }
      const data = parseQuantPlanCard(value.data);
      return data === null
        ? null
        : { type: "data-quant-plan-card", id: value.id, data };
    }
    case "data-quant-chart-annotations": {
      if (
        !isString(value.id) ||
        value.id.length === 0 ||
        value.id.length > 160
      ) {
        return null;
      }
      const data = parseQuantChartAnnotations(value.data);
      return data === null
        ? null
        : { type: "data-quant-chart-annotations", id: value.id, data };
    }
    case "data-quant-strategy-plan": {
      if (
        !isString(value.id) ||
        value.id.length === 0 ||
        value.id.length > 160
      ) {
        return null;
      }
      const data = parseQuantStrategyPlan(value.data);
      return data === null
        ? null
        : { type: "data-quant-strategy-plan", id: value.id, data };
    }
    case "message-metadata": {
      const metadata = parseQuantMessageMetadata(value.messageMetadata);
      return metadata === null
        ? null
        : { type: "message-metadata", messageMetadata: metadata };
    }
    case "finish": {
      let metadata: QuantMessageMetadata | undefined;
      if (value.messageMetadata !== undefined) {
        const parsed = parseQuantMessageMetadata(value.messageMetadata);
        if (parsed === null) {
          return null;
        }
        metadata = parsed;
      }
      if (value.finishReason !== undefined && !isString(value.finishReason)) {
        return null;
      }
      return {
        type: "finish",
        ...(isString(value.finishReason)
          ? { finishReason: value.finishReason }
          : {}),
        ...(metadata === undefined ? {} : { messageMetadata: metadata }),
      };
    }
    case "abort":
      return {
        type: "abort",
        ...(isString(value.reason) ? { reason: value.reason } : {}),
      };
    case "error":
      return isString(value.errorText) && value.errorText.length > 0
        ? { type: "error", errorText: value.errorText }
        : null;
    default:
      return null;
  }
}

export function parseQuantSseData(raw: string): QuantStreamChunk | "done" | null {
  const dataLines = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trimStart());
  if (dataLines.length === 0) {
    return null;
  }
  const payload = dataLines.join("\n");
  if (payload.trim() === "[DONE]") {
    return "done";
  }
  try {
    return parseQuantStreamChunk(JSON.parse(payload) as unknown);
  } catch {
    return null;
  }
}

export function selectionKey(selection: QuantModelSelection): string {
  return selection.mode === "explicit"
    ? `explicit:${selection.provider}:${selection.model}`
    : selection.mode;
}

export function parseSelectionKey(key: string): QuantModelSelection | null {
  if (key === "auto") {
    return { mode: "auto" };
  }
  if (key === "local_only") {
    return { mode: "local_only" };
  }
  if (key.startsWith("explicit:")) {
    const rest = key.slice("explicit:".length);
    const separator = rest.indexOf(":");
    if (separator <= 0) {
      return null;
    }
    const provider = rest.slice(0, separator);
    const model = rest.slice(separator + 1);
    if (!isAiProviderId(provider) || !isModelId(model)) {
      return null;
    }
    return { mode: "explicit", provider, model };
  }
  return null;
}

export function describeQuantSelection(
  selection: QuantModelSelection,
  catalog: QuantModelCatalog | null,
): string {
  if (selection.mode === "auto") {
    const auto = catalog?.auto ?? null;
    return auto === null
      ? "Auto · no provider"
      : `Auto · ${auto.providerLabel} ${auto.model}`;
  }
  if (selection.mode === "local_only") {
    const local = catalog?.localOnly ?? null;
    return local === null
      ? "Local-only · unavailable"
      : `Local-only · ${local.providerLabel} ${local.model}`;
  }
  const option = catalog?.models.find(
    (entry) =>
      entry.provider === selection.provider && entry.model === selection.model,
  );
  return `${option?.providerLabel ?? selection.provider} · ${selection.model}`;
}

export function quantMessageText(message: QuantMessage): string {
  return message.parts
    .filter(
      (part): part is { readonly type: "text"; readonly text: string } =>
        part.type === "text",
    )
    .map((part) => part.text)
    .join("");
}

export function quantMessageToolReceipts(
  message: QuantMessage,
): readonly QuantToolReceipt[] {
  const receipts: QuantToolReceipt[] = [];
  for (const part of message.parts) {
    if (part.type === "data-quant-tool-receipt") {
      receipts.push(part.data);
    }
  }
  return receipts;
}

export function quantMessagePlanCard(
  message: QuantMessage,
): QuantPlanCard | null {
  for (const part of message.parts) {
    if (part.type === "data-quant-plan-card") {
      return part.data;
    }
  }
  return null;
}

export function quantMessageChartAnnotations(
  message: QuantMessage,
): readonly QuantChartAnnotations[] {
  const documents: QuantChartAnnotations[] = [];
  for (const part of message.parts) {
    if (part.type === "data-quant-chart-annotations") {
      documents.push(part.data);
    }
  }
  return documents;
}

export function quantMessageStrategyPlans(
  message: QuantMessage,
): readonly QuantStrategyPlan[] {
  const plans: QuantStrategyPlan[] = [];
  for (const part of message.parts) {
    if (part.type === "data-quant-strategy-plan") {
      plans.push(part.data);
    }
  }
  return plans;
}

export function quantMessageProviderMeta(
  message: QuantMessage,
): QuantProviderMeta | null {
  for (const part of message.parts) {
    if (part.type === "data-quant-provider") {
      return part.data;
    }
  }
  const metadata = message.metadata;
  if (
    metadata?.provider !== undefined &&
    metadata.provider !== null &&
    metadata.providerLabel !== undefined &&
    metadata.providerLabel !== null &&
    metadata.model !== undefined &&
    metadata.model !== null &&
    metadata.mode !== undefined &&
    metadata.mode !== null &&
    metadata.local !== undefined &&
    metadata.local !== null
  ) {
    return {
      provider: metadata.provider,
      providerLabel: metadata.providerLabel,
      model: metadata.model,
      mode: metadata.mode,
      local: metadata.local,
    };
  }
  return null;
}
