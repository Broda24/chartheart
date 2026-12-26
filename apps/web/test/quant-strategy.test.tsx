import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChartBacktestBar } from "../src/chart/ChartBacktestBar";
import {
  backtestResultMatchesContext,
  buildBacktestChartMarkers,
} from "../src/chart/chart-backtest-markers";
import {
  QuantBacktestCard,
  QuantStrategyPlanCard,
} from "../src/quant/QuantStrategyCard";
import {
  parseBacktestResult,
  parseQuantApproval,
  parseQuantBacktest,
  parseQuantChatBootstrap,
  parseQuantMessage,
  parseQuantStrategyPlan,
  parseQuantStreamChunk,
  type BacktestResult,
  type QuantApproval,
  type QuantBacktest,
  type QuantStrategyPlan,
} from "../src/quant/quant-types";

const PLAN_ID = "33333333-3333-4333-8333-333333333333";
const APPROVAL_ID = "22222222-2222-4222-8222-222222222222";
const BACKTEST_ID = "66666666-6666-4666-8666-666666666666";
const RUN_ID = "44444444-4444-4444-8444-444444444444";
const THREAD_ID = "55555555-5555-4555-8555-555555555555";
const PLAN_HASH = "a".repeat(64);
const ARGS_HASH = "b".repeat(64);
const REQUEST_HASH = "c".repeat(64);
const SNAPSHOT_HASH = "d".repeat(64);

const CODE = `//@version=6
strategy("Safe <script>alert(1)</script>", overlay=true)
fast = ta.ema(close, input.int(9, "fast"))`;

function sampleApproval(overrides: Partial<QuantApproval> = {}): QuantApproval {
  return {
    schemaVersion: 1,
    id: APPROVAL_ID,
    planId: PLAN_ID,
    runId: RUN_ID,
    threadId: THREAD_ID,
    toolCallId: "call_1",
    toolName: "pine_draft",
    planHash: PLAN_HASH,
    argsHash: ARGS_HASH,
    status: "pending",
    createdAt: "2026-12-26T10:00:00.000Z",
    expiresAt: "2099-12-26T10:10:00.000Z",
    decidedAt: null,
    decidedBy: null,
    consumedAt: null,
    failureCode: null,
    backtestId: null,
    ...overrides,
  };
}

function samplePlan(overrides: Partial<QuantStrategyPlan> = {}): QuantStrategyPlan {
  const approval = sampleApproval(overrides.approval ? overrides.approval : {});
  return {
    schemaVersion: 1,
    planId: PLAN_ID,
    runId: RUN_ID,
    threadId: THREAD_ID,
    toolCallId: "call_1",
    toolName: "pine_draft",
    title: "EMA 9/21 cross",
    summary: "Draft strategy for approval.",
    code: CODE,
    symbol: "BTC-USD",
    timeframe: "1h",
    rangePreset: "1M",
    parameters: { fast: 9, slow: 21 },
    costModel: { commissionType: "percent", commissionPercent: 0.1, slippageTicks: 1 },
    initialCapital: "10000",
    snapshot: {
      snapshotId: `sha256:${SNAPSHOT_HASH}`,
      snapshotHash: SNAPSHOT_HASH,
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
      barCount: 140,
      earliestTimestampMs: 1_798_000_000_000,
      latestTimestampMs: 1_798_500_000_000,
    },
    planHash: PLAN_HASH,
    argsHash: ARGS_HASH,
    createdAt: "2026-12-26T10:00:00.000Z",
    approval,
    ...overrides,
  };
}

function sampleResult(): BacktestResult {
  return parseBacktestResult({
    schemaVersion: 1,
    kind: "server_backtest",
    backtestId: BACKTEST_ID,
    approvalId: APPROVAL_ID,
    planId: PLAN_ID,
    runId: RUN_ID,
    threadId: THREAD_ID,
    planHash: PLAN_HASH,
    requestHash: REQUEST_HASH,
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
      netProfit: "249.63",
      grossProfit: "189.74",
      maxDrawdown: { amount: "198.32", percent: 1.9123 },
      winRate: 66.67,
      profitFactor: 11.0159,
      sharpe: 10.6734,
      sortino: 17.7414,
      cagrPercent: 373.4788,
      finalEquity: "10249.63",
      totalTrades: 1,
      winningTrades: 1,
      losingTrades: 0,
    },
    equityCurve: [
      { timestampMs: 1_798_000_000_000, equity: "10000.00" },
      { timestampMs: 1_798_500_000_000, equity: "10249.63" },
    ],
    trades: [
      {
        id: "trade_1",
        side: "long",
        entryTimestampMs: 1_798_100_000_000,
        exitTimestampMs: 1_798_300_000_000,
        entryPrice: "103.86",
        exitPrice: "106.75",
        quantity: "24.046817",
        pnl: "64.43",
        pnlPercent: 2.5798,
        commission: "5.06",
        entryBarIndex: 2,
        exitBarIndex: 6,
        reason: "Close entry(s) order Long",
      },
    ],
    tradesTruncated: false,
    totalClosedTrades: 1,
    assumptions: ["Single-symbol OHLCV only."],
    warnings: ["Strategy ended with 1 open position."],
    parityNote: "Simulation with the PineTS broker emulator; parity is not guaranteed.",
    disclaimer: "Simulation only, not a TradingView parity guarantee and not investment advice.",
    data: samplePlan().snapshot
      ? {
          ...samplePlan().snapshot,
          barCount: 2,
          earliestTimestampMs: 1_798_000_000_000,
          latestTimestampMs: 1_798_500_000_000,
        }
      : null,
  })!;
}

function sampleBacktest(overrides: Partial<QuantBacktest> = {}): QuantBacktest {
  const result = sampleResult();
  return {
    schemaVersion: 1,
    id: BACKTEST_ID,
    approvalId: APPROVAL_ID,
    planId: PLAN_ID,
    runId: RUN_ID,
    threadId: THREAD_ID,
    status: "succeeded",
    planHash: PLAN_HASH,
    requestHash: REQUEST_HASH,
    symbol: "BTC-USD",
    timeframe: "1h",
    rangePreset: "1M",
    parameters: { fast: 9, slow: 21 },
    costModel: { commissionType: "percent", commissionPercent: 0.1, slippageTicks: 1 },
    initialCapital: "10000",
    snapshot: result.data,
    createdAt: "2026-12-26T10:01:00.000Z",
    startedAt: "2026-12-26T10:01:01.000Z",
    completedAt: "2026-12-26T10:01:02.000Z",
    result,
    error: null,
    ...overrides,
  };
}

describe("Quant strategy draft, Approval Gate and server backtest UI", () => {
  it("validates strategy plans, approvals, backtest results, bootstrap and stream chunks", () => {
    const plan = samplePlan();
    expect(parseQuantStrategyPlan(plan)).toEqual(plan);
    expect(parseQuantApproval(sampleApproval())).toEqual(sampleApproval());
    const result = sampleResult();
    expect(parseBacktestResult(result)).toEqual(result);
    const backtest = sampleBacktest();
    expect(parseQuantBacktest(backtest)).toEqual(backtest);
    expect(parseQuantStrategyPlan({ ...plan, planHash: "short" })).toBeNull();
    expect(
      parseQuantBacktest({ ...backtest, status: "succeeded", result: null }),
    ).toBeNull();
    expect(
      parseQuantStreamChunk({
        type: "data-quant-strategy-plan",
        id: "quant-strategy-1",
        data: plan,
      }),
    ).toMatchObject({ type: "data-quant-strategy-plan" });
    expect(
      parseQuantMessage({
        id: "77777777-7777-4777-8777-777777777777",
        role: "assistant",
        parts: [
          { type: "data-quant-strategy-plan", id: "quant-strategy-1", data: plan },
          { type: "text", text: "Ready for approval." },
        ],
      })?.parts[0]?.type,
    ).toBe("data-quant-strategy-plan");
    const bootstrap = parseQuantChatBootstrap({
      schemaVersion: 1,
      thread: {
        id: THREAD_ID,
        title: "Thread",
        createdAt: "2026-12-26T10:00:00.000Z",
        updatedAt: "2026-12-26T10:00:00.000Z",
      },
      messages: [],
      invalidMessageCount: 0,
      catalog: { providers: [], models: [], auto: null, localOnly: null },
      approvals: [sampleApproval()],
      backtests: [backtest],
    });
    expect(bootstrap?.approvals).toHaveLength(1);
    expect(bootstrap?.backtests).toHaveLength(1);
  });

  it("renders a safe Pine strategy plan card with hash, parameters and Approve/Deny controls", () => {
    const plan = samplePlan();
    const html = renderToStaticMarkup(
      <QuantStrategyPlanCard
        plan={plan}
        csrfToken="csrf"
        onStrategyUpdate={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="quant-strategy-plan-card"');
    expect(html).toContain('data-approval-status="pending"');
    expect(html).toContain(`data-plan-hash="${PLAN_HASH}"`);
    expect(html).toContain('data-testid="quant-strategy-code"');
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>alert");
    expect(html).toContain('data-testid="quant-strategy-approve"');
    expect(html).toContain('data-testid="quant-strategy-deny"');
    expect(html).toContain('data-testid="quant-strategy-countdown"');
    expect(html).toContain("fast");
    expect(html).toContain("21");
    expect(html).toContain("10000");
  });

  it("hides approval actions for expired, denied, consumed and failed approvals", () => {
    for (const status of ["denied", "consumed", "failed", "expired"] as const) {
      const approval = sampleApproval({ status });
      const html = renderToStaticMarkup(
        <QuantStrategyPlanCard
          plan={samplePlan({ approval })}
          approval={approval}
          csrfToken="csrf"
          onStrategyUpdate={() => undefined}
        />,
      );
      expect(html).not.toContain('data-testid="quant-strategy-approve"');
      expect(html).not.toContain('data-testid="quant-strategy-deny"');
    }
    const expiredApproval = sampleApproval({
      expiresAt: "2000-01-01T00:00:00.000Z",
    });
    const expiredHtml = renderToStaticMarkup(
      <QuantStrategyPlanCard
        plan={samplePlan({ approval: expiredApproval })}
        approval={expiredApproval}
        csrfToken="csrf"
        onStrategyUpdate={() => undefined}
      />,
    );
    expect(expiredHtml).toContain('data-expired="true"');
    expect(expiredHtml).toContain('data-testid="quant-strategy-expired"');
    expect(expiredHtml).not.toContain('data-testid="quant-strategy-approve"');
  });

  it("renders authoritative server backtest metrics, equity, ledger, warnings and engine metadata", () => {
    const backtest = sampleBacktest();
    const html = renderToStaticMarkup(<QuantBacktestCard backtest={backtest} />);
    expect(html).toContain('data-testid="quant-backtest-card"');
    expect(html).toContain('data-backtest-status="succeeded"');
    expect(html).toContain("authoritative");
    expect(html).toContain("Browser Pine preview results are preview-only");
    expect(html).toContain('data-testid="quant-metric-net-profit"');
    expect(html).toContain('data-value="249.63"');
    expect(html).toContain('data-testid="quant-metric-max-drawdown"');
    expect(html).toContain('data-testid="quant-metric-sharpe"');
    expect(html).toContain('data-testid="quant-metric-sortino"');
    expect(html).toContain('data-testid="quant-metric-cagr"');
    expect(html).toContain('data-testid="quant-metric-final-equity"');
    expect(html).toContain('data-testid="quant-backtest-equity"');
    expect(html).toContain('data-point-count="2"');
    expect(html).toContain('data-testid="quant-backtest-trades"');
    expect(html).toContain("trade_1");
    expect(html).toContain('data-testid="quant-backtest-warnings"');
    expect(html).toContain('data-engine-version="0.13.2"');
    expect(html).toContain(`data-snapshot-hash="${SNAPSHOT_HASH}"`);
    expect(html).toContain("not investment advice");

    const running = renderToStaticMarkup(
      <QuantBacktestCard
        backtest={sampleBacktest({
          status: "running",
          result: null,
          completedAt: null,
        })}
      />,
    );
    expect(running).toContain('data-testid="quant-backtest-running"');
    const failed = renderToStaticMarkup(
      <QuantBacktestCard
        backtest={sampleBacktest({
          status: "failed",
          result: null,
          error: { code: "script_error", message: "Pine script failed." },
        })}
      />,
    );
    expect(failed).toContain('data-testid="quant-backtest-error"');
    expect(failed).toContain("script_error");
  });

  it("maps authoritative server trades to distinct chart markers that reset on context changes", () => {
    const result = sampleResult();
    const document = buildBacktestChartMarkers(result);
    expect(document.totalTrades).toBe(1);
    expect(document.shownTrades).toBe(1);
    expect(document.markers).toHaveLength(2);
    expect(document.markers[0]).toMatchObject({
      kind: "entry",
      side: "long",
      type: "arrowmarkup",
      anchor: { time: 1_798_100_000_000, price: 103.86 },
      color: "#26a69a",
    });
    expect(document.markers[1]).toMatchObject({
      kind: "exit",
      side: "long",
      type: "arrowmarkdown",
      anchor: { time: 1_798_300_000_000, price: 106.75 },
    });
    expect(
      backtestResultMatchesContext(result, {
        symbol: "BTC-USD",
        timeframe: "1h",
        rangePreset: "1M",
      }),
    ).toBe(true);
    expect(
      backtestResultMatchesContext(result, {
        symbol: "BTC-USD",
        timeframe: "4h",
        rangePreset: "1M",
      }),
    ).toBe(false);
    expect(
      backtestResultMatchesContext(result, {
        symbol: "ETH-USD",
        timeframe: "1h",
        rangePreset: "1M",
      }),
    ).toBe(false);
    const html = renderToStaticMarkup(
      <ChartBacktestBar result={result} onClear={() => undefined} />,
    );
    expect(html).toContain('data-testid="chart-server-backtest-markers"');
    expect(html).toContain("Server backtest trades · authoritative");
    expect(html).toContain("not Pine preview");
    expect(html).toContain('data-testid="chart-backtest-authoritative-badge"');
    expect(html).toContain('data-marker-count="2"');
    expect(html).toContain('data-testid="chart-backtest-trade"');
    expect(html).toContain('data-entry-price="103.86"');
    expect(html).toContain('data-exit-price="106.75"');
    expect(html).toContain('data-testid="chart-backtest-clear-markers"');
  });
});
