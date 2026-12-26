import { describe, expect, it } from "vitest";
import {
  backtestJobPayloadSchema,
  backtestJobResultSchema,
  backtestRequestSchema,
  backtestResultSchema,
  backtestSpoolRequestSchema,
  backtestSpoolResultSchema,
  computeBacktestRequestHash,
  computeBacktestSnapshotIdentity,
  computeQuantPlanHash,
  quantApprovalSchema,
  quantMessagePartSchema,
  quantPineScriptSchema,
  quantStrategyDraftInputSchema,
  quantStrategyPlanSchema,
  quantStreamChunkSchema,
  type BacktestResult,
  type QuantApproval,
  type QuantStrategyPlan,
} from "@chartheart/shared";

const CODE = `//@version=6
strategy("Test", overlay=true)
fast = ta.ema(close, input.int(9, "fast"))
slow = ta.ema(close, input.int(21, "slow"))
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")`;

const BARS = [
  {
    timestampMs: 1_798_000_000_000,
    open: "100.00",
    high: "102.00",
    low: "99.00",
    close: "101.00",
    volume: "10",
  },
  {
    timestampMs: 1_798_003_600_000,
    open: "101.00",
    high: "103.00",
    low: "100.00",
    close: "102.50",
    volume: "12",
  },
];

const SNAPSHOT_META = {
  symbol: "BTC-USD",
  timeframe: "1h",
  rangePreset: "1M",
  source: "coinbase",
  sourceLabel: "Coinbase",
  venue: "Coinbase",
  precision: 2,
  currency: "USD",
  tickSize: "0.01",
  delayTier: "real-time",
  asOf: "2026-12-26T10:00:00.000Z",
  fetchedAt: "2026-12-26T10:00:01.000Z",
  dataOrigin: "provider",
  demoLabel: null,
};

function snapshot() {
  const identity = computeBacktestSnapshotIdentity({
    ...SNAPSHOT_META,
    bars: BARS,
  });
  return {
    snapshotId: identity.snapshotId,
    snapshotHash: identity.snapshotHash,
    ...SNAPSHOT_META,
    barCount: BARS.length,
    earliestTimestampMs: BARS[0]!.timestampMs,
    latestTimestampMs: BARS[1]!.timestampMs,
    bars: BARS,
  };
}

function approval(): QuantApproval {
  return {
    schemaVersion: 1,
    id: "22222222-2222-4222-8222-222222222222",
    planId: "33333333-3333-4333-8333-333333333333",
    runId: "44444444-4444-4444-8444-444444444444",
    threadId: "55555555-5555-4555-8555-555555555555",
    toolCallId: "call_1",
    toolName: "pine_draft",
    planHash: "a".repeat(64),
    argsHash: "b".repeat(64),
    status: "pending",
    createdAt: "2026-12-26T10:00:00.000Z",
    expiresAt: "2026-12-26T10:10:00.000Z",
    decidedAt: null,
    decidedBy: null,
    consumedAt: null,
    failureCode: null,
    backtestId: null,
  };
}

function strategyPlan(): QuantStrategyPlan {
  const snapshotValue = snapshot();
  const plan: QuantStrategyPlan = {
    schemaVersion: 1,
    planId: "33333333-3333-4333-8333-333333333333",
    runId: "44444444-4444-4444-8444-444444444444",
    threadId: "55555555-5555-4555-8555-555555555555",
    toolCallId: "call_1",
    toolName: "pine_draft",
    title: "Test strategy",
    summary: "A deterministic strategy draft.",
    code: CODE,
    symbol: "BTC-USD",
    timeframe: "1h",
    rangePreset: "1M",
    parameters: { fast: 9, slow: 21 },
    costModel: { commissionType: "percent", commissionPercent: 0.1, slippageTicks: 1 },
    initialCapital: "10000",
    snapshot: {
      snapshotId: snapshotValue.snapshotId,
      snapshotHash: snapshotValue.snapshotHash,
      symbol: "BTC-USD",
      timeframe: "1h",
      rangePreset: "1M",
      source: "coinbase",
      sourceLabel: "Coinbase",
      venue: "Coinbase",
      precision: 2,
      currency: "USD",
      tickSize: "0.01",
      delayTier: "real-time",
      asOf: "2026-12-26T10:00:00.000Z",
      fetchedAt: "2026-12-26T10:00:01.000Z",
      dataOrigin: "provider",
      demoLabel: null,
      barCount: 2,
      earliestTimestampMs: BARS[0]!.timestampMs,
      latestTimestampMs: BARS[1]!.timestampMs,
    },
    planHash: "a".repeat(64),
    argsHash: "b".repeat(64),
    createdAt: "2026-12-26T10:00:00.000Z",
    approval: approval(),
  };
  return plan;
}

function request() {
  const snapshotValue = snapshot();
  const planHash = computeQuantPlanHash({
    code: CODE,
    symbol: "BTC-USD",
    timeframe: "1h",
    rangePreset: "1M",
    snapshotId: snapshotValue.snapshotId,
    snapshotHash: snapshotValue.snapshotHash,
    parameters: { fast: 9, slow: 21 },
    costModel: { commissionType: "percent", commissionPercent: 0.1, slippageTicks: 1 },
    initialCapital: "10000",
  });
  return backtestRequestSchema.parse({
    schemaVersion: 1,
    backtestId: "11111111-1111-4111-8111-111111111111",
    approvalId: "22222222-2222-4222-8222-222222222222",
    planId: "33333333-3333-4333-8333-333333333333",
    runId: "44444444-4444-4444-8444-444444444444",
    threadId: "55555555-5555-4555-8555-555555555555",
    planHash,
    code: CODE,
    parameters: { fast: 9, slow: 21 },
    symbol: "BTC-USD",
    timeframe: "1h",
    rangePreset: "1M",
    initialCapital: "10000",
    costModel: { commissionType: "percent", commissionPercent: 0.1, slippageTicks: 1 },
    snapshot: snapshotValue,
  });
}

function result(): BacktestResult {
  return backtestResultSchema.parse({
    schemaVersion: 1,
    kind: "server_backtest",
    backtestId: "11111111-1111-4111-8111-111111111111",
    approvalId: "22222222-2222-4222-8222-222222222222",
    planId: "33333333-3333-4333-8333-333333333333",
    runId: "44444444-4444-4444-8444-444444444444",
    threadId: "55555555-5555-4555-8555-555555555555",
    planHash: "a".repeat(64),
    requestHash: "c".repeat(64),
    symbol: "BTC-USD",
    timeframe: "1h",
    rangePreset: "1M",
    engine: {
      name: "pinets",
      version: "0.13.2",
      runtime: "pinets-broker-emulator",
      contractVersion: 1,
    },
    metrics: {
      netProfit: "0.00",
      grossProfit: "0.00",
      maxDrawdown: { amount: "0.00", percent: 0 },
      winRate: null,
      profitFactor: null,
      sharpe: null,
      sortino: null,
      cagrPercent: null,
      finalEquity: "10000.00",
      totalTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
    },
    equityCurve: [
      { timestampMs: BARS[0]!.timestampMs, equity: "10000.00" },
      { timestampMs: BARS[1]!.timestampMs, equity: "10000.00" },
    ],
    trades: [],
    tradesTruncated: false,
    totalClosedTrades: 0,
    assumptions: ["single symbol OHLCV"],
    warnings: [],
    parityNote: "Simulation with the PineTS broker emulator; parity is not guaranteed.",
    disclaimer: "Simulation only, not a TradingView parity guarantee and not investment advice.",
    data: {
      snapshotId: snapshot().snapshotId,
      snapshotHash: snapshot().snapshotHash,
      symbol: "BTC-USD",
      timeframe: "1h",
      rangePreset: "1M",
      source: "coinbase",
      sourceLabel: "Coinbase",
      venue: "Coinbase",
      precision: 2,
      currency: "USD",
      tickSize: "0.01",
      delayTier: "real-time",
      asOf: "2026-12-26T10:00:00.000Z",
      fetchedAt: "2026-12-26T10:00:01.000Z",
      dataOrigin: "provider",
      demoLabel: null,
      barCount: 2,
      earliestTimestampMs: BARS[1]!.timestampMs - 3_600_000,
      latestTimestampMs: BARS[1]!.timestampMs,
    },
  });
}

describe("BacktestRequest / BacktestResult contracts", () => {
  it("binds the plan hash to code, symbol, timeframe, snapshot, parameters, cost model and capital", () => {
    const base = {
      code: CODE,
      symbol: "BTC-USD",
      timeframe: "1h",
      rangePreset: "1M",
      snapshotId: "sha256:abc",
      snapshotHash: "a".repeat(64),
      parameters: { fast: 9, slow: 21 },
      costModel: { commissionType: "percent" as const, commissionPercent: 0.1, slippageTicks: 1 },
      initialCapital: "10000",
    };
    const hash = computeQuantPlanHash(base);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      computeQuantPlanHash({ ...base, code: `${CODE}\n// change` }),
    ).not.toBe(hash);
    expect(computeQuantPlanHash({ ...base, symbol: "ETH-USD" })).not.toBe(hash);
    expect(computeQuantPlanHash({ ...base, timeframe: "4h" })).not.toBe(hash);
    expect(computeQuantPlanHash({ ...base, snapshotHash: "b".repeat(64) })).not.toBe(hash);
    expect(computeQuantPlanHash({ ...base, parameters: { fast: 5, slow: 21 } })).not.toBe(hash);
    expect(
      computeQuantPlanHash({
        ...base,
        costModel: { commissionType: "percent", commissionPercent: 0.2, slippageTicks: 1 },
      }),
    ).not.toBe(hash);
    expect(computeQuantPlanHash({ ...base, initialCapital: "20000" })).not.toBe(hash);
    const parsed = request();
    expect(computeBacktestRequestHash(parsed)).toMatch(/^[0-9a-f]{64}$/);
    expect(computeBacktestRequestHash(parsed)).toBe(
      computeBacktestRequestHash(structuredClone(parsed)),
    );
    expect(computeBacktestRequestHash({ ...parsed, initialCapital: "20000" })).not.toBe(
      computeBacktestRequestHash(parsed),
    );
  });

  it("validates Pine drafts strictly and rejects multi-symbol/import/unsafe scripts", () => {
    expect(quantPineScriptSchema.safeParse(CODE).success).toBe(true);
    for (const invalid of [
      CODE.replace("//@version=6", "//@version=5"),
      CODE.replace('strategy("Test"', 'indicator("Test"'),
      `${CODE}\nimport foo/bar/1 as baz`,
      `${CODE}\nvalue = request.security("AAPL", "1D", close)`,
      `${CODE}\u0000`,
    ]) {
      expect(quantPineScriptSchema.safeParse(invalid).success).toBe(false);
    }
    const draft = quantStrategyDraftInputSchema.safeParse({
      title: "Test",
      summary: "Summary",
      code: CODE,
      parameters: { fast: 9 },
      costModel: { commissionType: "percent", commissionPercent: 0.1, slippageTicks: 1 },
      initialCapital: "10000",
    });
    expect(draft.success).toBe(true);
    expect(
      quantStrategyDraftInputSchema.safeParse({
        title: "Test",
        summary: "Summary",
        code: CODE,
        initialCapital: "50",
      }).success,
    ).toBe(false);
    expect(
      quantStrategyDraftInputSchema.safeParse({
        title: "Test",
        summary: "Summary",
        code: CODE,
        parameters: Object.fromEntries(
          Array.from({ length: 17 }, (_, index) => [`p${String(index)}`, 1]),
        ),
      }).success,
    ).toBe(false);
  });

  it("validates approvals, strategy plans, stream/message parts, spool envelopes and job payloads", () => {
    const plan = strategyPlan();
    expect(quantStrategyPlanSchema.parse(plan)).toEqual(plan);
    expect(quantApprovalSchema.parse(approval())).toEqual(approval());
    expect(
      quantApprovalSchema.safeParse({ ...approval(), status: "unknown" }).success,
    ).toBe(false);
    const part = {
      type: "data-quant-strategy-plan",
      id: "quant-strategy-1",
      data: plan,
    };
    expect(quantMessagePartSchema.parse(part)).toEqual(part);
    const chunk = { ...part, type: "data-quant-strategy-plan" };
    expect(quantStreamChunkSchema.parse(chunk)).toEqual(chunk);
    const requestValue = request();
    const requestHash = computeBacktestRequestHash(requestValue);
    const spool = backtestSpoolRequestSchema.parse({
      schemaVersion: 1,
      kind: "chartheart.backtest.request",
      backtestId: requestValue.backtestId,
      requestHash,
      request: requestValue,
    });
    expect(spool.request.planHash).toBe(requestValue.planHash);
    const spoolResult = {
      schemaVersion: 1,
      kind: "chartheart.backtest.result",
      backtestId: requestValue.backtestId,
      requestHash,
      status: "succeeded",
      result: result(),
      error: null,
    };
    expect(backtestSpoolResultSchema.parse(spoolResult)).toEqual(spoolResult);
    expect(
      backtestSpoolResultSchema.safeParse({ ...spoolResult, error: { code: "engine_error", message: "x" } }).success,
    ).toBe(false);
    const payload = {
      schemaVersion: 1,
      backtestId: requestValue.backtestId,
      approvalId: requestValue.approvalId,
      planId: requestValue.planId,
      planHash: requestValue.planHash,
      requestHash,
    };
    expect(backtestJobPayloadSchema.parse(payload)).toEqual(payload);
    expect(backtestJobPayloadSchema.safeParse({ ...payload, extra: true }).success).toBe(false);
    expect(
      backtestJobResultSchema.parse({
        schemaVersion: 1,
        backtestId: payload.backtestId,
        approvalId: payload.approvalId,
        planHash: payload.planHash,
        requestHash,
        status: "succeeded",
      }).status,
    ).toBe("succeeded");
  });

  it("enforces bar/trade caps and result identity consistency", () => {
    const base = request();
    const tooManyBars = structuredClone(base);
    while (tooManyBars.snapshot.bars.length <= 5000) {
      tooManyBars.snapshot.bars.push({ ...tooManyBars.snapshot.bars[0]! });
    }
    expect(backtestRequestSchema.safeParse(tooManyBars).success).toBe(false);
    expect(backtestResultSchema.safeParse(result()).success).toBe(true);
    const badFinal = result();
    (badFinal.metrics as { finalEquity: string }).finalEquity = "10001.00";
    expect(backtestResultSchema.safeParse(badFinal).success).toBe(false);
    const truncatedMissing = {
      ...result(),
      tradesTruncated: true,
      totalClosedTrades: 9001,
    };
    expect(backtestResultSchema.safeParse(truncatedMissing).success).toBe(false);
    const badSelection = result();
    (badSelection as { symbol: string }).symbol = "ETH-USD";
    expect(backtestResultSchema.safeParse(badSelection).success).toBe(false);
  });
});
