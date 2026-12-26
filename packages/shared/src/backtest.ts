import { createHash } from "node:crypto";
import { z } from "zod";
import {
  CHART_HISTORY_SUPPORTED_TIMEFRAMES,
  CHART_RANGE_PRESETS,
  CHART_SYMBOL_PATTERN,
  chartBarSchema,
} from "./chart.js";
import {
  compareDecimalStrings,
  isSignedDecimalString,
} from "./decimal.js";
import { DATA_ORIGINS } from "./market-data-policy.js";
import { QUOTE_DELAY_TIERS } from "./market.js";
import {
  canonicalJsonStringify,
  createSnapshotIdentity,
} from "./snapshot-hash.js";

export const QUANT_STRATEGY_PLAN_SCHEMA_VERSION = 1 as const;
export const QUANT_APPROVAL_SCHEMA_VERSION = 1 as const;
export const BACKTEST_REQUEST_SCHEMA_VERSION = 1 as const;
export const BACKTEST_RESULT_SCHEMA_VERSION = 1 as const;
export const BACKTEST_JOB_SCHEMA_VERSION = 1 as const;

export const QUANT_APPROVAL_TTL_MS = 10 * 60 * 1_000;
export const MAX_BACKTEST_BARS = 5_000;
export const MAX_BACKTEST_TRADES = 9_000;
export const BACKTEST_TIMEOUT_MS = 60_000;
export const MAX_PINE_SCRIPT_CHARS = 12_000;
export const MAX_BACKTEST_OUTPUT_BYTES = 6 * 1024 * 1024;
export const MAX_QUANT_STRATEGY_PARAMETERS = 16;

export const PINETS_ENGINE_NAME = "pinets" as const;
export const PINETS_ENGINE_VERSION = "0.13.2" as const;
export const BACKTEST_ENGINE_RUNTIME = "pinets-broker-emulator" as const;
export const BACKTEST_ENGINE_CONTRACT_VERSION = 1 as const;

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

export const QUANT_APPROVAL_DECISIONS = ["approve", "deny"] as const;
export type QuantApprovalDecision = (typeof QUANT_APPROVAL_DECISIONS)[number];

export const QUANT_STRATEGY_DRAFT_TOOL_NAME = "pine_draft" as const;
export const QUANT_APPROVALS_PATH = "/api/quant/approvals";
export const QUANT_BACKTESTS_PATH = "/api/quant/backtests";

export const BACKTEST_DISCLAIMER =
  "Simulation only, not a TradingView parity guarantee and not investment advice.";

export const BACKTEST_PARITY_NOTE =
  "Single-symbol OHLCV simulation using the pinned PineTS 0.13.2 broker emulator in the isolated addon sandbox. TradingView parity is not guaranteed: OCA orders, margin liquidation, commission rounding and broker-emulator intrabar ordering can differ. Browser Pine preview results are preview-only and are never merged with this server result.";

export const BACKTEST_BASE_ASSUMPTIONS = [
  "Single-symbol OHLCV only; all approved snapshot bars are passed to the engine and strategy calc_bars_count is ignored.",
  "Fills use the PineTS broker emulator OHLC bar-path assumptions; intrabar tick order is approximated.",
  "The approved initial capital, commission percent and slippage ticks override the script declaration values.",
  "Metrics are computed deterministically from the closed-trade ledger and the bar-close mark-to-market equity curve with a 0 risk-free rate; Sharpe/Sortino are annualized from bar returns and CAGR uses elapsed snapshot time.",
] as const;

const SAFE_CODE_PATTERN = /^[a-z][a-z0-9_]*$/;
const SAFE_TOOL_CALL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const SAFE_TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const SAFE_PARAMETER_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function safeCodeSchema(maxLength = 64) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .regex(SAFE_CODE_PATTERN, "Expected a lowercase code");
}

function safeTextSchema(min: number, max: number) {
  return z
    .string()
    .min(min)
    .max(max)
    .refine(
      (value) => !hasControlCharacters(value),
      "Text must not contain control characters",
    );
}

const sha256Schema = z.string().regex(SHA256_PATTERN, "Expected a SHA-256 hex hash");
const signedDecimalSchema = z
  .string()
  .min(1)
  .max(40)
  .refine((value) => isSignedDecimalString(value), "Expected a decimal string");
const positiveDecimalSchema = z
  .string()
  .min(1)
  .max(40)
  .refine(
    (value) => isSignedDecimalString(value) && compareDecimalStrings(value, "0") > 0,
    "Expected a positive decimal string",
  );
const nonNegativeDecimalSchema = z
  .string()
  .min(1)
  .max(40)
  .refine(
    (value) => isSignedDecimalString(value) && compareDecimalStrings(value, "0") >= 0,
    "Expected a non-negative decimal string",
  );

export const quantPineScriptSchema = z
  .string()
  .min(20)
  .max(MAX_PINE_SCRIPT_CHARS)
  .superRefine((value, context) => {
    const issue = (message: string): void => {
      context.addIssue({ code: "custom", message });
    };
    if (!value.trimStart().startsWith("//@version=6")) {
      issue("Pine strategy code must start with //@version=6");
    }
    if (hasControlCharacters(value)) {
      issue("Pine strategy code must not contain control characters");
    }
    if (!/(^|\n)\s*strategy\s*\(/.test(value)) {
      issue("Pine draft must declare a strategy() script");
    }
    if (/\bimport\s+[A-Za-z_]/.test(value)) {
      issue("Pine imports are not allowed in server backtests");
    }
    if (
      /\brequest\.\s*(?:security|security_lower_tf|seed|financial|dividends|splits|earnings|economic|quandl)\s*\(/.test(
        value,
      )
    ) {
      issue("Multi-symbol or external request.* calls are not allowed in single-symbol backtests");
    }
  });
export type QuantPineScript = z.infer<typeof quantPineScriptSchema>;

export const quantStrategyParametersSchema = z
  .record(
    z.string().regex(SAFE_PARAMETER_KEY_PATTERN, "Expected a safe parameter name"),
    z.union([
      z
        .string()
        .max(120)
        .refine(
          (value) => !hasControlCharacters(value),
          "Parameter text must not contain control characters",
        ),
      z.number().finite().min(-1_000_000_000).max(1_000_000_000),
      z.boolean(),
    ]),
  )
  .refine(
    (value) => Object.keys(value).length <= MAX_QUANT_STRATEGY_PARAMETERS,
    `At most ${String(MAX_QUANT_STRATEGY_PARAMETERS)} strategy parameters are allowed`,
  );
export type QuantStrategyParameters = z.infer<typeof quantStrategyParametersSchema>;

export const quantCostModelSchema = z
  .object({
    commissionType: z.literal("percent"),
    commissionPercent: z
      .number()
      .finite()
      .min(0)
      .max(5)
      .refine(
        (value) => Math.abs(value * 1_000 - Math.round(value * 1_000)) < 1e-7,
        "Commission percent supports at most 3 decimal places",
      ),
    slippageTicks: z.number().int().min(0).max(100),
  })
  .strict();
export type QuantCostModel = z.infer<typeof quantCostModelSchema>;

export const quantInitialCapitalSchema = z
  .string()
  .min(1)
  .max(40)
  .superRefine((value, context) => {
    if (!isSignedDecimalString(value) || compareDecimalStrings(value, "0") <= 0) {
      context.addIssue({ code: "custom", message: "Initial capital must be a positive decimal string" });
      return;
    }
    if (compareDecimalStrings(value, "100") < 0) {
      context.addIssue({ code: "custom", message: "Initial capital must be at least 100" });
    }
    if (compareDecimalStrings(value, "10000000") > 0) {
      context.addIssue({ code: "custom", message: "Initial capital must not exceed 10000000" });
    }
  });

const strategySelectionShape = {
  symbol: z.string().min(2).max(32).regex(CHART_SYMBOL_PATTERN, "Expected a canonical market symbol"),
  timeframe: z.enum(CHART_HISTORY_SUPPORTED_TIMEFRAMES),
  rangePreset: z.enum(CHART_RANGE_PRESETS),
};

export const quantStrategyDraftInputSchema = z
  .object({
    title: safeTextSchema(1, 120),
    summary: safeTextSchema(1, 600),
    code: quantPineScriptSchema,
    symbol: strategySelectionShape.symbol.optional(),
    timeframe: strategySelectionShape.timeframe.optional(),
    rangePreset: strategySelectionShape.rangePreset.optional(),
    parameters: quantStrategyParametersSchema.optional(),
    costModel: quantCostModelSchema.optional(),
    initialCapital: quantInitialCapitalSchema.optional(),
  })
  .strict();
export type QuantStrategyDraftInput = z.infer<typeof quantStrategyDraftInputSchema>;

export const quantBacktestSnapshotSummarySchema = z
  .object({
    snapshotId: z.string().min(1).max(160),
    snapshotHash: sha256Schema,
    symbol: strategySelectionShape.symbol,
    timeframe: strategySelectionShape.timeframe,
    rangePreset: strategySelectionShape.rangePreset,
    source: z.string().min(1).max(32),
    sourceLabel: z.string().min(1).max(80),
    venue: z.string().min(1).max(80),
    precision: z.number().int().min(0).max(18),
    currency: z.string().min(1).max(16),
    tickSize: positiveDecimalSchema,
    delayTier: z.enum(QUOTE_DELAY_TIERS),
    asOf: z.iso.datetime().nullable(),
    fetchedAt: z.iso.datetime().nullable(),
    dataOrigin: z.enum(DATA_ORIGINS),
    demoLabel: z.string().min(1).max(160).nullable(),
    barCount: z.number().int().min(1).max(MAX_BACKTEST_BARS),
    earliestTimestampMs: z.number().int().min(0).max(8_640_000_000_000_000),
    latestTimestampMs: z.number().int().min(0).max(8_640_000_000_000_000),
  })
  .strict();
export type QuantBacktestSnapshotSummary = z.infer<
  typeof quantBacktestSnapshotSummarySchema
>;

export const quantBacktestSnapshotSchema = z
  .object({
    ...quantBacktestSnapshotSummarySchema.shape,
    bars: z.array(chartBarSchema).min(1).max(MAX_BACKTEST_BARS),
  })
  .strict()
  .superRefine((snapshot, context) => {
    if (snapshot.snapshotId !== `sha256:${snapshot.snapshotHash}`) {
      context.addIssue({
        code: "custom",
        path: ["snapshotId"],
        message: "snapshotId must match sha256:<snapshotHash>",
      });
    }
    if (snapshot.barCount !== snapshot.bars.length) {
      context.addIssue({
        code: "custom",
        path: ["barCount"],
        message: "Snapshot barCount must equal the validated bar count",
      });
    }
    const first = snapshot.bars[0];
    const last = snapshot.bars[snapshot.bars.length - 1];
    if (first !== undefined && first.timestampMs !== snapshot.earliestTimestampMs) {
      context.addIssue({
        code: "custom",
        path: ["earliestTimestampMs"],
        message: "Snapshot earliest timestamp must match the first bar",
      });
    }
    if (last !== undefined && last.timestampMs !== snapshot.latestTimestampMs) {
      context.addIssue({
        code: "custom",
        path: ["latestTimestampMs"],
        message: "Snapshot latest timestamp must match the last bar",
      });
    }
    if (snapshot.earliestTimestampMs > snapshot.latestTimestampMs) {
      context.addIssue({
        code: "custom",
        path: ["earliestTimestampMs"],
        message: "Snapshot earliest timestamp must not exceed latest",
      });
    }
    for (let index = 1; index < snapshot.bars.length; index += 1) {
      const previous = snapshot.bars[index - 1];
      const current = snapshot.bars[index];
      if (
        previous !== undefined &&
        current !== undefined &&
        current.timestampMs <= previous.timestampMs
      ) {
        context.addIssue({
          code: "custom",
          path: ["bars"],
          message: "Snapshot bars must be strictly ascending with unique timestamps",
        });
        break;
      }
    }
  });
export type QuantBacktestSnapshot = z.infer<typeof quantBacktestSnapshotSchema>;

export const quantApprovalSchema = z
  .object({
    schemaVersion: z.literal(QUANT_APPROVAL_SCHEMA_VERSION),
    id: z.uuid(),
    planId: z.uuid(),
    runId: z.uuid(),
    threadId: z.uuid().nullable(),
    toolCallId: z.string().regex(SAFE_TOOL_CALL_ID_PATTERN, "Expected a safe tool call id"),
    toolName: z.string().regex(SAFE_TOOL_NAME_PATTERN, "Expected a safe tool name"),
    planHash: sha256Schema,
    argsHash: sha256Schema,
    status: z.enum(QUANT_APPROVAL_STATUSES),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
    decidedAt: z.iso.datetime().nullable(),
    decidedBy: safeTextSchema(1, 320).nullable(),
    consumedAt: z.iso.datetime().nullable(),
    failureCode: safeCodeSchema().nullable(),
    backtestId: z.uuid().nullable(),
  })
  .strict();
export type QuantApproval = z.infer<typeof quantApprovalSchema>;

export const quantStrategyPlanSchema = z
  .object({
    schemaVersion: z.literal(QUANT_STRATEGY_PLAN_SCHEMA_VERSION),
    planId: z.uuid(),
    runId: z.uuid(),
    threadId: z.uuid().nullable(),
    toolCallId: z.string().regex(SAFE_TOOL_CALL_ID_PATTERN, "Expected a safe tool call id"),
    toolName: z.literal(QUANT_STRATEGY_DRAFT_TOOL_NAME),
    title: safeTextSchema(1, 120),
    summary: safeTextSchema(1, 600),
    code: quantPineScriptSchema,
    symbol: strategySelectionShape.symbol,
    timeframe: strategySelectionShape.timeframe,
    rangePreset: strategySelectionShape.rangePreset,
    parameters: quantStrategyParametersSchema,
    costModel: quantCostModelSchema,
    initialCapital: quantInitialCapitalSchema,
    snapshot: quantBacktestSnapshotSummarySchema,
    planHash: sha256Schema,
    argsHash: sha256Schema,
    createdAt: z.iso.datetime(),
    approval: quantApprovalSchema,
  })
  .strict();
export type QuantStrategyPlan = z.infer<typeof quantStrategyPlanSchema>;

export const quantBacktestMetricsSchema = z
  .object({
    netProfit: signedDecimalSchema,
    grossProfit: nonNegativeDecimalSchema,
    maxDrawdown: z
      .object({
        amount: nonNegativeDecimalSchema,
        percent: z.number().finite().min(0).max(1_000),
      })
      .strict(),
    winRate: z.number().finite().min(0).max(100).nullable(),
    profitFactor: z.number().finite().min(0).max(1_000_000).nullable(),
    sharpe: z.number().finite().min(-1_000_000).max(1_000_000).nullable(),
    sortino: z.number().finite().min(-1_000_000).max(1_000_000).nullable(),
    cagrPercent: z.number().finite().min(-100).max(1_000_000_000).nullable(),
    finalEquity: signedDecimalSchema,
    totalTrades: z.number().int().min(0).max(1_000_000),
    winningTrades: z.number().int().min(0).max(1_000_000),
    losingTrades: z.number().int().min(0).max(1_000_000),
  })
  .strict();
export type QuantBacktestMetrics = z.infer<typeof quantBacktestMetricsSchema>;

export const quantBacktestEquityPointSchema = z
  .object({
    timestampMs: z.number().int().min(0).max(8_640_000_000_000_000),
    equity: signedDecimalSchema,
  })
  .strict();
export type QuantBacktestEquityPoint = z.infer<
  typeof quantBacktestEquityPointSchema
>;

export const quantBacktestTradeSchema = z
  .object({
    id: safeTextSchema(1, 64),
    side: z.enum(["long", "short"]),
    entryTimestampMs: z.number().int().min(0).max(8_640_000_000_000_000),
    exitTimestampMs: z.number().int().min(0).max(8_640_000_000_000_000),
    entryPrice: positiveDecimalSchema,
    exitPrice: positiveDecimalSchema,
    quantity: positiveDecimalSchema,
    pnl: signedDecimalSchema,
    pnlPercent: z.number().finite().min(-100_000_000).max(100_000_000),
    commission: nonNegativeDecimalSchema,
    entryBarIndex: z.number().int().min(0).max(MAX_BACKTEST_BARS - 1),
    exitBarIndex: z.number().int().min(0).max(MAX_BACKTEST_BARS - 1),
    reason: safeTextSchema(1, 80).nullable(),
  })
  .strict()
  .superRefine((trade, context) => {
    if (trade.exitTimestampMs < trade.entryTimestampMs) {
      context.addIssue({
        code: "custom",
        path: ["exitTimestampMs"],
        message: "Trade exit timestamp must not precede entry",
      });
    }
    if (trade.exitBarIndex < trade.entryBarIndex) {
      context.addIssue({
        code: "custom",
        path: ["exitBarIndex"],
        message: "Trade exit bar index must not precede entry",
      });
    }
  });
export type QuantBacktestTrade = z.infer<typeof quantBacktestTradeSchema>;

export const backtestEngineSchema = z
  .object({
    name: z.literal(PINETS_ENGINE_NAME),
    version: z.literal(PINETS_ENGINE_VERSION),
    runtime: z.literal(BACKTEST_ENGINE_RUNTIME),
    contractVersion: z.literal(BACKTEST_ENGINE_CONTRACT_VERSION),
  })
  .strict();
export type BacktestEngine = z.infer<typeof backtestEngineSchema>;

export const backtestRequestSchema = z
  .object({
    schemaVersion: z.literal(BACKTEST_REQUEST_SCHEMA_VERSION),
    backtestId: z.uuid(),
    approvalId: z.uuid(),
    planId: z.uuid(),
    runId: z.uuid(),
    threadId: z.uuid().nullable(),
    planHash: sha256Schema,
    code: quantPineScriptSchema,
    parameters: quantStrategyParametersSchema,
    symbol: strategySelectionShape.symbol,
    timeframe: strategySelectionShape.timeframe,
    rangePreset: strategySelectionShape.rangePreset,
    initialCapital: quantInitialCapitalSchema,
    costModel: quantCostModelSchema,
    snapshot: quantBacktestSnapshotSchema,
  })
  .strict()
  .superRefine((request, context) => {
    if (
      request.snapshot.symbol !== request.symbol ||
      request.snapshot.timeframe !== request.timeframe ||
      request.snapshot.rangePreset !== request.rangePreset
    ) {
      context.addIssue({
        code: "custom",
        path: ["snapshot"],
        message: "Snapshot selection must match the backtest request selection",
      });
    }
  });
export type BacktestRequest = z.infer<typeof backtestRequestSchema>;

export const backtestResultSchema = z
  .object({
    schemaVersion: z.literal(BACKTEST_RESULT_SCHEMA_VERSION),
    kind: z.literal("server_backtest"),
    backtestId: z.uuid(),
    approvalId: z.uuid(),
    planId: z.uuid(),
    runId: z.uuid(),
    threadId: z.uuid().nullable(),
    planHash: sha256Schema,
    requestHash: sha256Schema,
    symbol: strategySelectionShape.symbol,
    timeframe: strategySelectionShape.timeframe,
    rangePreset: strategySelectionShape.rangePreset,
    engine: backtestEngineSchema,
    metrics: quantBacktestMetricsSchema,
    equityCurve: z
      .array(quantBacktestEquityPointSchema)
      .min(1)
      .max(MAX_BACKTEST_BARS),
    trades: z.array(quantBacktestTradeSchema).max(MAX_BACKTEST_TRADES),
    tradesTruncated: z.boolean(),
    totalClosedTrades: z.number().int().min(0).max(1_000_000),
    assumptions: z.array(safeTextSchema(1, 400)).min(1).max(16),
    warnings: z.array(safeTextSchema(1, 400)).max(32),
    parityNote: safeTextSchema(1, 1_200),
    disclaimer: safeTextSchema(1, 400),
    data: quantBacktestSnapshotSummarySchema,
  })
  .strict()
  .superRefine((result, context) => {
    if (
      result.data.symbol !== result.symbol ||
      result.data.timeframe !== result.timeframe ||
      result.data.rangePreset !== result.rangePreset
    ) {
      context.addIssue({
        code: "custom",
        path: ["data"],
        message: "Result data selection must match the result selection",
      });
    }
    if (result.equityCurve.length !== result.data.barCount) {
      context.addIssue({
        code: "custom",
        path: ["equityCurve"],
        message: "Equity curve must contain one point per snapshot bar",
      });
    }
    for (let index = 1; index < result.equityCurve.length; index += 1) {
      const previous = result.equityCurve[index - 1];
      const current = result.equityCurve[index];
      if (
        previous !== undefined &&
        current !== undefined &&
        current.timestampMs <= previous.timestampMs
      ) {
        context.addIssue({
          code: "custom",
          path: ["equityCurve"],
          message: "Equity curve timestamps must be strictly ascending",
        });
        break;
      }
    }
    if (result.tradesTruncated) {
      if (
        result.trades.length !== MAX_BACKTEST_TRADES ||
        result.totalClosedTrades <= result.trades.length
      ) {
        context.addIssue({
          code: "custom",
          path: ["tradesTruncated"],
          message: "Truncated trade ledger must emit the 9000-trade cap and report more total trades",
        });
      }
    } else if (result.trades.length !== result.totalClosedTrades) {
      context.addIssue({
        code: "custom",
        path: ["totalClosedTrades"],
        message: "Untruncated trade ledger length must equal totalClosedTrades",
      });
    }
    if (
      result.trades.length > 0 &&
      result.metrics.totalTrades < result.trades.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["metrics", "totalTrades"],
        message: "metrics.totalTrades must cover the emitted ledger",
      });
    }
    const lastPoint = result.equityCurve[result.equityCurve.length - 1];
    if (lastPoint !== undefined) {
      const comparison = compareDecimalStrings(
        lastPoint.equity,
        result.metrics.finalEquity,
      );
      if (comparison !== 0) {
        context.addIssue({
          code: "custom",
          path: ["metrics", "finalEquity"],
          message: "metrics.finalEquity must equal the last equity curve point",
        });
      }
    }
  });
export type BacktestResult = z.infer<typeof backtestResultSchema>;

export const quantBacktestSchema = z
  .object({
    schemaVersion: z.literal(QUANT_APPROVAL_SCHEMA_VERSION),
    id: z.uuid(),
    approvalId: z.uuid(),
    planId: z.uuid(),
    runId: z.uuid(),
    threadId: z.uuid().nullable(),
    status: z.enum(QUANT_BACKTEST_STATUSES),
    planHash: sha256Schema,
    requestHash: sha256Schema,
    symbol: strategySelectionShape.symbol,
    timeframe: strategySelectionShape.timeframe,
    rangePreset: strategySelectionShape.rangePreset,
    parameters: quantStrategyParametersSchema,
    costModel: quantCostModelSchema,
    initialCapital: quantInitialCapitalSchema,
    snapshot: quantBacktestSnapshotSummarySchema,
    createdAt: z.iso.datetime(),
    startedAt: z.iso.datetime().nullable(),
    completedAt: z.iso.datetime().nullable(),
    result: backtestResultSchema.nullable(),
    error: z
      .object({
        code: safeCodeSchema(),
        message: safeTextSchema(1, 400),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type QuantBacktest = z.infer<typeof quantBacktestSchema>;

export const quantApprovalDecisionRequestSchema = z
  .object({
    planHash: sha256Schema,
    argsHash: sha256Schema,
    runId: z.uuid(),
    toolCallId: z.string().regex(SAFE_TOOL_CALL_ID_PATTERN, "Expected a safe tool call id"),
  })
  .strict();
export type QuantApprovalDecisionRequest = z.infer<
  typeof quantApprovalDecisionRequestSchema
>;

export const quantApprovalResponseSchema = z
  .object({
    approval: quantApprovalSchema,
    backtest: quantBacktestSchema.nullable(),
  })
  .strict();
export type QuantApprovalResponse = z.infer<typeof quantApprovalResponseSchema>;

export const quantBacktestResponseSchema = z
  .object({
    backtest: quantBacktestSchema,
  })
  .strict();
export type QuantBacktestResponse = z.infer<typeof quantBacktestResponseSchema>;

export const backtestJobPayloadSchema = z
  .object({
    schemaVersion: z.literal(BACKTEST_JOB_SCHEMA_VERSION),
    backtestId: z.uuid(),
    approvalId: z.uuid(),
    planId: z.uuid(),
    planHash: sha256Schema,
    requestHash: sha256Schema,
  })
  .strict();
export type BacktestJobPayload = z.infer<typeof backtestJobPayloadSchema>;

export const backtestJobResultSchema = z
  .object({
    schemaVersion: z.literal(BACKTEST_JOB_SCHEMA_VERSION),
    backtestId: z.uuid(),
    approvalId: z.uuid(),
    planHash: sha256Schema,
    requestHash: sha256Schema,
    status: z.literal("succeeded"),
  })
  .strict();
export type BacktestJobResult = z.infer<typeof backtestJobResultSchema>;

export const backtestSpoolRequestSchema = z
  .object({
    schemaVersion: z.literal(BACKTEST_JOB_SCHEMA_VERSION),
    kind: z.literal("chartheart.backtest.request"),
    backtestId: z.uuid(),
    requestHash: sha256Schema,
    request: backtestRequestSchema,
  })
  .strict();
export type BacktestSpoolRequest = z.infer<typeof backtestSpoolRequestSchema>;

export const backtestSpoolResultSchema = z
  .object({
    schemaVersion: z.literal(BACKTEST_JOB_SCHEMA_VERSION),
    kind: z.literal("chartheart.backtest.result"),
    backtestId: z.uuid(),
    requestHash: sha256Schema,
    status: z.enum(["succeeded", "failed"]),
    result: backtestResultSchema.nullable(),
    error: z
      .object({
        code: safeCodeSchema(),
        message: safeTextSchema(1, 400),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.status === "succeeded") {
      if (value.result === null || value.error !== null) {
        context.addIssue({
          code: "custom",
          path: ["result"],
          message: "Succeeded spool result requires result only",
        });
      }
    } else if (value.result !== null || value.error === null) {
      context.addIssue({
        code: "custom",
        path: ["error"],
        message: "Failed spool result requires an error only",
      });
    }
  });
export type BacktestSpoolResult = z.infer<typeof backtestSpoolResultSchema>;

export interface QuantPlanHashMaterialInput {
  readonly code: string;
  readonly symbol: string;
  readonly timeframe: string;
  readonly rangePreset: string;
  readonly snapshotId: string;
  readonly snapshotHash: string;
  readonly parameters: QuantStrategyParameters;
  readonly costModel: QuantCostModel;
  readonly initialCapital: string;
}

export function buildQuantPlanHashMaterial(
  input: QuantPlanHashMaterialInput,
): Record<string, unknown> {
  return {
    code: input.code,
    symbol: input.symbol,
    timeframe: input.timeframe,
    rangePreset: input.rangePreset,
    snapshotId: input.snapshotId,
    snapshotHash: input.snapshotHash,
    parameters: input.parameters,
    costModel: input.costModel,
    initialCapital: input.initialCapital,
  };
}

export function computeQuantPlanHash(input: QuantPlanHashMaterialInput): string {
  return createHash("sha256")
    .update(canonicalJsonStringify(buildQuantPlanHashMaterial(input)), "utf8")
    .digest("hex");
}

export function computeBacktestRequestHash(request: BacktestRequest): string {
  return createHash("sha256")
    .update(canonicalJsonStringify(request), "utf8")
    .digest("hex");
}

export function computeBacktestSnapshotIdentity(input: {
  readonly symbol: string;
  readonly timeframe: string;
  readonly rangePreset: string;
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
  readonly bars: readonly unknown[];
}): { readonly snapshotId: string; readonly snapshotHash: string } {
  return createSnapshotIdentity(input);
}
