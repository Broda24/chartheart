/**
 * Chartheart server backtest adapter for the optional AGPL-3.0-only PineTS
 * add-on. Runs only inside the isolated `pinets-worker` sandbox container (or
 * Node tests of this add-on); it is never imported by the core app/API/worker.
 */
import { createHash } from "node:crypto";
import { Indicator, PineTS } from "pinets";

export const PINETS_ENGINE_NAME = "pinets";
export const PINETS_ENGINE_VERSION = "0.13.2";
export const BACKTEST_ENGINE_RUNTIME = "pinets-broker-emulator";
export const BACKTEST_ENGINE_CONTRACT_VERSION = 1;
export const MAX_BARS = 5_000;
export const MAX_TRADES = 9_000;
export const MAX_PARAMETERS = 16;
export const MAX_CODE_CHARS = 12_000;
export const BACKTEST_DISCLAIMER =
  "Simulation only, not a TradingView parity guarantee and not investment advice.";
export const BACKTEST_PARITY_NOTE =
  "Single-symbol OHLCV simulation using the pinned PineTS 0.13.2 broker emulator in the isolated addon sandbox. TradingView parity is not guaranteed: OCA orders, margin liquidation, commission rounding and broker-emulator intrabar ordering can differ. Browser Pine preview results are preview-only and are never merged with this server result.";
export const BASE_ASSUMPTIONS = [
  "Single-symbol OHLCV only; all approved snapshot bars are passed to the engine and strategy calc_bars_count is ignored.",
  "Fills use the PineTS broker emulator OHLC bar-path assumptions; intrabar tick order is approximated.",
  "The approved initial capital, commission percent and slippage ticks override the script declaration values.",
  "Metrics are computed deterministically from the closed-trade ledger and the bar-close mark-to-market equity curve with a 0 risk-free rate; Sharpe/Sortino are annualized from bar returns and CAGR uses elapsed snapshot time.",
];

const TIMEFRAMES = new Set(["5m", "15m", "1h", "2h", "4h", "6h", "12h", "1d"]);
const RANGES = new Set(["1D", "1W", "1M", "3M"]);
const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9._/-]{1,31}$/;
const PARAMETER_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TIMEFRAME_MS = {
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "2h": 7_200_000,
  "4h": 14_400_000,
  "6h": 21_600_000,
  "12h": 43_200_000,
  "1d": 86_400_000,
};
const YEAR_MS = 365.2425 * 86_400_000;

export class BacktestEngineError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BacktestEngineError";
    this.code = code;
  }
}

function canonicalize(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Snapshot values must be finite numbers");
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => canonicalize(entry));
  }
  if (typeof value === "object") {
    const ordered = {};
    for (const key of Object.keys(value).sort()) {
      const entry = value[key];
      if (entry === undefined) {
        continue;
      }
      ordered[key] = canonicalize(entry);
    }
    return ordered;
  }
  throw new TypeError(`Unsupported value type: ${typeof value}`);
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanText(value, maxLength) {
  return [...String(value)]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 0x20 || code === 0x7f ? " " : character;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function roundTo(value, digits) {
  if (!Number.isFinite(value)) {
    return null;
  }
  const factor = 10 ** digits;
  const scaled = value * factor;
  const rounded =
    scaled >= 0 ? Math.round(scaled) : -Math.round(-scaled);
  const result = rounded / factor;
  return Object.is(result, -0) ? 0 : result;
}

function money(value) {
  const rounded = roundTo(value, 2);
  if (rounded === null) {
    throw new BacktestEngineError("engine_error", "Non-finite monetary value.");
  }
  return rounded.toFixed(2);
}

function decimal(value, digits = 8) {
  const rounded = roundTo(value, digits);
  if (rounded === null) {
    throw new BacktestEngineError("engine_error", "Non-finite price/quantity value.");
  }
  return rounded.toFixed(digits).replace(/\.?0+$/, "") || "0";
}

function positiveDecimal(value, digits = 8) {
  const rounded = roundTo(value, digits);
  if (rounded === null || rounded <= 0) {
    throw new BacktestEngineError("engine_error", "Invalid price or quantity in trade ledger.");
  }
  return rounded.toFixed(digits).replace(/\.?0+$/, "") || "0";
}

function validateRequest(request) {
  if (!isRecord(request)) {
    throw new BacktestEngineError("invalid_request", "Request must be an object.");
  }
  if (request.schemaVersion !== 1) {
    throw new BacktestEngineError("invalid_request", "Unsupported request schema version.");
  }
  if (
    typeof request.backtestId !== "string" ||
    typeof request.approvalId !== "string" ||
    typeof request.planId !== "string" ||
    typeof request.runId !== "string" ||
    (request.threadId !== null && typeof request.threadId !== "string")
  ) {
    throw new BacktestEngineError("invalid_request", "Request identity fields are invalid.");
  }
  if (typeof request.code !== "string" || request.code.length < 20 || request.code.length > MAX_CODE_CHARS) {
    throw new BacktestEngineError("invalid_request", "Pine code length is outside the allowed bounds.");
  }
  if (!request.code.trimStart().startsWith("//@version=6") || !/(^|\n)\s*strategy\s*\(/.test(request.code)) {
    throw new BacktestEngineError("invalid_request", "Pine code must declare a v6 strategy().");
  }
  if (/\bimport\s+[A-Za-z_]/.test(request.code) || /\brequest\.\s*(?:security|security_lower_tf|seed|financial|dividends|splits|earnings|economic|quandl)\s*\(/.test(request.code)) {
    throw new BacktestEngineError("invalid_request", "Pine imports and multi-symbol request.* calls are not allowed.");
  }
  if (typeof request.symbol !== "string" || !SYMBOL_PATTERN.test(request.symbol)) {
    throw new BacktestEngineError("invalid_request", "Symbol is invalid.");
  }
  if (!TIMEFRAMES.has(request.timeframe) || !RANGES.has(request.rangePreset)) {
    throw new BacktestEngineError("invalid_request", "Timeframe or range is invalid.");
  }
  const initialCapital = Number(request.initialCapital);
  if (!Number.isFinite(initialCapital) || initialCapital < 100 || initialCapital > 10_000_000) {
    throw new BacktestEngineError("invalid_request", "Initial capital is outside the allowed bounds.");
  }
  if (
    !isRecord(request.costModel) ||
    request.costModel.commissionType !== "percent" ||
    typeof request.costModel.commissionPercent !== "number" ||
    !Number.isFinite(request.costModel.commissionPercent) ||
    request.costModel.commissionPercent < 0 ||
    request.costModel.commissionPercent > 5 ||
    !Number.isInteger(request.costModel.slippageTicks) ||
    request.costModel.slippageTicks < 0 ||
    request.costModel.slippageTicks > 100
  ) {
    throw new BacktestEngineError("invalid_request", "Cost model is invalid.");
  }
  if (!isRecord(request.parameters)) {
    throw new BacktestEngineError("invalid_request", "Parameters must be an object.");
  }
  const parameterEntries = Object.entries(request.parameters);
  if (parameterEntries.length > MAX_PARAMETERS) {
    throw new BacktestEngineError("invalid_request", "Too many strategy parameters.");
  }
  for (const [key, value] of parameterEntries) {
    if (!PARAMETER_KEY_PATTERN.test(key)) {
      throw new BacktestEngineError("invalid_request", "Strategy parameter name is invalid.");
    }
    if (
      !(
        typeof value === "boolean" ||
        (typeof value === "number" && Number.isFinite(value)) ||
        (typeof value === "string" && value.length <= 120)
      )
    ) {
      throw new BacktestEngineError("invalid_request", "Strategy parameter value is invalid.");
    }
  }
  const snapshot = request.snapshot;
  if (!isRecord(snapshot) || !Array.isArray(snapshot.bars)) {
    throw new BacktestEngineError("invalid_request", "Snapshot is missing bars.");
  }
  if (snapshot.bars.length < 1 || snapshot.bars.length > MAX_BARS) {
    throw new BacktestEngineError(
      "invalid_request",
      `Snapshot must contain between 1 and ${String(MAX_BARS)} bars.`,
    );
  }
  if (
    snapshot.barCount !== snapshot.bars.length ||
    snapshot.symbol !== request.symbol ||
    snapshot.timeframe !== request.timeframe ||
    snapshot.rangePreset !== request.rangePreset ||
    typeof snapshot.snapshotHash !== "string" ||
    snapshot.snapshotId !== `sha256:${snapshot.snapshotHash}`
  ) {
    throw new BacktestEngineError("invalid_request", "Snapshot identity metadata is invalid.");
  }
  let previousTimestamp = -1;
  const parsedBars = snapshot.bars.map((bar) => {
    if (!isRecord(bar)) {
      throw new BacktestEngineError("invalid_request", "Snapshot bar is invalid.");
    }
    const timestampMs = Number(bar.timestampMs);
    const open = Number(bar.open);
    const high = Number(bar.high);
    const low = Number(bar.low);
    const close = Number(bar.close);
    const volume = Number(bar.volume);
    if (
      !Number.isInteger(timestampMs) ||
      timestampMs <= previousTimestamp ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      !Number.isFinite(volume) ||
      open <= 0 ||
      high <= 0 ||
      low <= 0 ||
      close <= 0 ||
      volume < 0 ||
      high < Math.max(open, close) ||
      low > Math.min(open, close)
    ) {
      throw new BacktestEngineError("invalid_request", "Snapshot bars failed OHLC/order validation.");
    }
    previousTimestamp = timestampMs;
    return { timestampMs, open, high, low, close, volume };
  });
  if (
    parsedBars[0].timestampMs !== snapshot.earliestTimestampMs ||
    parsedBars[parsedBars.length - 1].timestampMs !== snapshot.latestTimestampMs
  ) {
    throw new BacktestEngineError("invalid_request", "Snapshot coverage timestamps are invalid.");
  }
  return { initialCapital, parsedBars };
}

export function buildPlanHashMaterial(request) {
  return {
    code: request.code,
    symbol: request.symbol,
    timeframe: request.timeframe,
    rangePreset: request.rangePreset,
    snapshotId: request.snapshot.snapshotId,
    snapshotHash: request.snapshot.snapshotHash,
    parameters: request.parameters,
    costModel: request.costModel,
    initialCapital: request.initialCapital,
  };
}

export function computeSnapshotIdentity(snapshot) {
  const material = {
    symbol: snapshot.symbol,
    timeframe: snapshot.timeframe,
    rangePreset: snapshot.rangePreset,
    source: snapshot.source,
    sourceLabel: snapshot.sourceLabel,
    venue: snapshot.venue,
    precision: snapshot.precision,
    currency: snapshot.currency,
    tickSize: snapshot.tickSize,
    delayTier: snapshot.delayTier,
    asOf: snapshot.asOf,
    fetchedAt: snapshot.fetchedAt,
    dataOrigin: snapshot.dataOrigin,
    demoLabel: snapshot.demoLabel,
    bars: snapshot.bars,
  };
  const hash = sha256(canonicalJson(material));
  return { snapshotHash: hash, snapshotId: `sha256:${hash}` };
}

function roundMetric(value, digits) {
  const rounded = roundTo(value, digits);
  if (rounded === null) {
    return null;
  }
  if (Math.abs(rounded) > 1_000_000_000) {
    return null;
  }
  return rounded;
}

function computeMetrics({
  initialCapital,
  finalEquityRaw,
  equityRaw,
  closedTrades,
  totalClosedTrades,
  timeframe,
  earliestTimestampMs,
  latestTimestampMs,
}) {
  let grossProfitRaw = 0;
  let grossLossRaw = 0;
  let wins = 0;
  let losses = 0;
  for (const trade of closedTrades) {
    const profit = typeof trade.profit === "number" && Number.isFinite(trade.profit) ? trade.profit : 0;
    if (profit > 0) {
      grossProfitRaw += profit;
      wins += 1;
    } else if (profit < 0) {
      grossLossRaw += Math.abs(profit);
      losses += 1;
    }
  }
  const reportedTotal = Math.min(totalClosedTrades, 1_000_000);
  const reportedWins = Math.min(wins, 1_000_000);
  const reportedLosses = Math.min(losses, 1_000_000);
  const winRate =
    reportedTotal > 0 ? roundMetric((wins / totalClosedTrades) * 100, 2) : null;
  const profitFactor =
    grossLossRaw > 0 ? roundMetric(grossProfitRaw / grossLossRaw, 4) : null;

  let peak = initialCapital;
  let maxDrawdownAmount = 0;
  let maxDrawdownPercent = 0;
  for (const equity of equityRaw) {
    if (equity > peak) {
      peak = equity;
    }
    const drawdown = peak - equity;
    if (drawdown > maxDrawdownAmount) {
      maxDrawdownAmount = drawdown;
    }
    if (peak > 0) {
      const percent = (drawdown / peak) * 100;
      if (percent > maxDrawdownPercent) {
        maxDrawdownPercent = percent;
      }
    }
  }

  const returns = [];
  let previousEquity = initialCapital;
  for (const equity of equityRaw) {
    returns.push(previousEquity > 0 ? equity / previousEquity - 1 : 0);
    previousEquity = equity;
  }
  const periodMs = TIMEFRAME_MS[timeframe] ?? 3_600_000;
  const periodsPerYear = YEAR_MS / periodMs;
  let sharpe = null;
  let sortino = null;
  if (returns.length >= 3) {
    const mean = returns.reduce((total, value) => total + value, 0) / returns.length;
    const variance =
      returns.reduce((total, value) => total + (value - mean) ** 2, 0) /
      returns.length;
    const stdev = Math.sqrt(variance);
    if (stdev > 1e-12) {
      sharpe = roundMetric((mean / stdev) * Math.sqrt(periodsPerYear), 4);
    }
    const downside = Math.sqrt(
      returns.reduce((total, value) => total + Math.min(0, value) ** 2, 0) /
        returns.length,
    );
    if (downside > 1e-12) {
      sortino = roundMetric((mean / downside) * Math.sqrt(periodsPerYear), 4);
    }
  }
  let cagrPercent = null;
  const elapsedMs = latestTimestampMs - earliestTimestampMs;
  if (elapsedMs > 0 && initialCapital > 0 && finalEquityRaw > 0) {
    const years = elapsedMs / YEAR_MS;
    const ratio = finalEquityRaw / initialCapital;
    const rawCagr = (ratio ** (1 / years) - 1) * 100;
    if (Number.isFinite(rawCagr)) {
      cagrPercent = roundMetric(rawCagr, 4);
    }
  }
  return {
    netProfit: money(finalEquityRaw - initialCapital),
    grossProfit: money(grossProfitRaw),
    maxDrawdown: {
      amount: money(maxDrawdownAmount),
      percent: roundMetric(maxDrawdownPercent, 4) ?? 0,
    },
    winRate,
    profitFactor,
    sharpe,
    sortino,
    cagrPercent,
    finalEquity: money(finalEquityRaw),
    totalTrades: reportedTotal,
    winningTrades: reportedWins,
    losingTrades: reportedLosses,
  };
}

function buildEquityCurve({ initialCapital, bars, closedTrades, openTrades }) {
  const entriesByBar = new Map();
  const exitsByBar = new Map();
  const addEvent = (map, barIndex, event) => {
    const list = map.get(barIndex) ?? [];
    list.push(event);
    map.set(barIndex, list);
  };
  for (let index = 0; index < closedTrades.length; index += 1) {
    const trade = closedTrades[index];
    const entryBar = Math.max(
      0,
      Math.min(bars.length - 1, Number.isInteger(trade.entry_bar_index) ? trade.entry_bar_index : 0),
    );
    const exitBar = Math.max(
      entryBar,
      Math.min(bars.length - 1, Number.isInteger(trade.exit_bar_index) ? trade.exit_bar_index : entryBar),
    );
    const event = { id: `closed-${String(index)}`, trade, entryBar, exitBar };
    addEvent(entriesByBar, entryBar, event);
    addEvent(exitsByBar, exitBar, event);
  }
  for (let index = 0; index < openTrades.length; index += 1) {
    const trade = openTrades[index];
    const entryBar = Math.max(
      0,
      Math.min(bars.length - 1, Number.isInteger(trade.entry_bar_index) ? trade.entry_bar_index : 0),
    );
    addEvent(entriesByBar, entryBar, {
      id: `open-${String(index)}`,
      trade,
      entryBar,
      exitBar: Number.POSITIVE_INFINITY,
    });
  }
  const active = new Map();
  let realized = 0;
  const equityRaw = [];
  for (let barIndex = 0; barIndex < bars.length; barIndex += 1) {
    const bar = bars[barIndex];
    const exits = exitsByBar.get(barIndex) ?? [];
    for (const event of exits) {
      active.delete(event.id);
      const profit =
        typeof event.trade.profit === "number" && Number.isFinite(event.trade.profit)
          ? event.trade.profit
          : 0;
      realized += profit;
    }
    const entries = entriesByBar.get(barIndex) ?? [];
    for (const event of entries) {
      if (event.exitBar === barIndex) {
        // Same-bar round trip: realized profit is booked at this bar close.
        continue;
      }
      active.set(event.id, event.trade);
    }
    let unrealized = 0;
    for (const trade of active.values()) {
      const size = Number.isFinite(trade.size) ? trade.size : 0;
      const entryPrice = Number.isFinite(trade.entry_price) ? trade.entry_price : bar.close;
      unrealized += size * (bar.close - entryPrice);
    }
    equityRaw.push(initialCapital + realized + unrealized);
  }
  return equityRaw;
}

export async function runBacktest(request, requestHashFromEnvelope) {
  const { initialCapital, parsedBars } = validateRequest(request);
  if (typeof requestHashFromEnvelope !== "string") {
    throw new BacktestEngineError("invalid_request", "Request hash is missing.");
  }
  const expectedRequestHash = sha256(canonicalJson(request));
  if (expectedRequestHash !== requestHashFromEnvelope) {
    throw new BacktestEngineError("invalid_request", "Request hash mismatch.");
  }
  const expectedPlanHash = sha256(canonicalJson(buildPlanHashMaterial(request)));
  if (expectedPlanHash !== request.planHash) {
    throw new BacktestEngineError("invalid_request", "Plan hash mismatch.");
  }
  const snapshotIdentity = computeSnapshotIdentity(request.snapshot);
  if (
    snapshotIdentity.snapshotHash !== request.snapshot.snapshotHash ||
    snapshotIdentity.snapshotId !== request.snapshot.snapshotId
  ) {
    throw new BacktestEngineError("invalid_request", "Snapshot hash mismatch.");
  }

  const candles = parsedBars.map((bar) => ({
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    openTime: bar.timestampMs,
  }));
  const indicator = new Indicator(request.code);
  let declarationType = null;
  try {
    declarationType = indicator.getDeclarationType();
  } catch {
    declarationType = null;
  }
  if (declarationType !== "strategy") {
    throw new BacktestEngineError("script_error", "Pine script does not declare a strategy().");
  }
  const warnings = [];
  try {
    indicator.prop.initial_capital = initialCapital;
    indicator.prop.commission_type = "percent";
    indicator.prop.commission_value = request.costModel.commissionPercent;
    indicator.prop.slippage = request.costModel.slippageTicks;
  } catch {
    throw new BacktestEngineError("script_error", "Strategy declaration options could not be overridden.");
  }
  const unmatchedParameters = [];
  for (const [key, value] of Object.entries(request.parameters)) {
    try {
      indicator.input[key] = value;
    } catch {
      unmatchedParameters.push(key);
    }
  }
  for (const key of unmatchedParameters) {
    warnings.push(
      `Parameter "${cleanText(key, 64)}" did not match a Pine input() title and was kept only in the approval plan.`,
    );
  }
  if (/calc_bars_count\s*=/.test(request.code)) {
    warnings.push(
      "Strategy calc_bars_count is ignored; all approved snapshot bars are used.",
    );
  }

  const pineTS = new PineTS(candles);
  pineTS.setFillsOnTickGrid(false);
  pineTS.setMaxLoops(200_000);
  pineTS.setImportResolver(() => null);
  let context;
  try {
    context = await pineTS.run(indicator);
  } catch (error) {
    const message =
      error instanceof Error ? cleanText(error.message, 220) : "Pine script failed.";
    throw new BacktestEngineError("script_error", message || "Pine script failed.");
  }
  const strategy = context?.strategy;
  if (!strategy || !Array.isArray(strategy.closedtrades)) {
    throw new BacktestEngineError("script_error", "Pine script did not produce strategy results.");
  }
  if (Array.isArray(context.warnings)) {
    for (const warning of context.warnings.slice(0, 8)) {
      if (typeof warning === "string" && warning.trim().length > 0) {
        warnings.push(cleanText(warning, 300));
      }
    }
  }
  const closedTrades = strategy.closedtrades;
  const openTrades = Array.isArray(strategy.opentrades) ? strategy.opentrades : [];
  const totalClosedTrades = closedTrades.length;
  if (totalClosedTrades > MAX_TRADES) {
    warnings.push(
      `Closed-trade ledger truncated to the first ${String(MAX_TRADES)} of ${String(totalClosedTrades)} trades; metrics reflect all closed trades.`,
    );
  }
  if (totalClosedTrades > 1_000_000) {
    warnings.push("Total closed trade count was capped at 1000000 in the contract.");
  }
  if (totalClosedTrades === 0) {
    warnings.push("Strategy produced no closed trades on the approved snapshot.");
  }
  if (openTrades.length > 0) {
    warnings.push(
      `Strategy ended with ${String(openTrades.length)} open position(s); their mark-to-market P&L is included in equity and net profit but not in the closed-trade ledger.`,
    );
  }

  const ledgerSource = closedTrades.slice(0, MAX_TRADES);
  const trades = [];
  for (let index = 0; index < ledgerSource.length; index += 1) {
    const trade = ledgerSource[index];
    if (!isRecord(trade)) {
      throw new BacktestEngineError("engine_error", "Strategy produced a malformed trade entry.");
    }
    const rawSize = Number(trade.size ?? 0);
    const entryPrice = Number(trade.entry_price);
    const exitPrice = Number(trade.exit_price);
    const profit = Number(trade.profit ?? 0);
    const commission = Number(trade.commission ?? 0);
    const entryBarIndex = Number(trade.entry_bar_index);
    const exitBarIndex = Number(trade.exit_bar_index);
    if (
      !Number.isFinite(rawSize) ||
      rawSize === 0 ||
      !Number.isFinite(entryPrice) ||
      entryPrice <= 0 ||
      !Number.isFinite(exitPrice) ||
      exitPrice <= 0 ||
      !Number.isFinite(profit) ||
      !Number.isFinite(commission) ||
      commission < 0 ||
      !Number.isInteger(entryBarIndex) ||
      !Number.isInteger(exitBarIndex) ||
      entryBarIndex < 0 ||
      exitBarIndex < entryBarIndex ||
      entryBarIndex >= parsedBars.length ||
      exitBarIndex >= parsedBars.length
    ) {
      throw new BacktestEngineError("engine_error", "Strategy produced an invalid trade entry.");
    }
    const quantity = Math.abs(rawSize);
    const notional = quantity * entryPrice;
    const pnlPercent =
      notional > 0 ? roundMetric((profit / notional) * 100, 4) ?? 0 : 0;
    const entryTimestampMs = parsedBars[entryBarIndex].timestampMs;
    const exitTimestampMs = parsedBars[exitBarIndex].timestampMs;
    const rawReason =
      typeof trade.exit_comment === "string" && trade.exit_comment.trim().length > 0
        ? trade.exit_comment
        : typeof trade.exit_id === "string" && trade.exit_id.trim().length > 0
          ? trade.exit_id
          : null;
    trades.push({
      id: cleanText(String(trade.id ?? `trade_${String(index + 1)}`), 64) || `trade_${String(index + 1)}`,
      side: rawSize > 0 ? "long" : "short",
      entryTimestampMs,
      exitTimestampMs,
      entryPrice: positiveDecimal(entryPrice, 8),
      exitPrice: positiveDecimal(exitPrice, 8),
      quantity: positiveDecimal(quantity, 8),
      pnl: money(profit),
      pnlPercent,
      commission: money(Math.max(0, commission)),
      entryBarIndex,
      exitBarIndex,
      reason: rawReason === null ? null : cleanText(rawReason, 80) || null,
    });
  }

  const equityRaw = buildEquityCurve({
    initialCapital,
    bars: parsedBars,
    closedTrades,
    openTrades,
  });
  const equityCurve = equityRaw.map((equity, index) => ({
    timestampMs: parsedBars[index].timestampMs,
    equity: money(equity),
  }));
  const finalEquityRaw = equityRaw[equityRaw.length - 1] ?? initialCapital;
  const metrics = computeMetrics({
    initialCapital,
    finalEquityRaw,
    equityRaw,
    closedTrades,
    totalClosedTrades,
    timeframe: request.timeframe,
    earliestTimestampMs: request.snapshot.earliestTimestampMs,
    latestTimestampMs: request.snapshot.latestTimestampMs,
  });
  const assumptions = [...BASE_ASSUMPTIONS];
  return {
    schemaVersion: 1,
    kind: "server_backtest",
    backtestId: request.backtestId,
    approvalId: request.approvalId,
    planId: request.planId,
    runId: request.runId,
    threadId: request.threadId,
    planHash: request.planHash,
    requestHash: requestHashFromEnvelope,
    symbol: request.symbol,
    timeframe: request.timeframe,
    rangePreset: request.rangePreset,
    engine: {
      name: PINETS_ENGINE_NAME,
      version: PINETS_ENGINE_VERSION,
      runtime: BACKTEST_ENGINE_RUNTIME,
      contractVersion: BACKTEST_ENGINE_CONTRACT_VERSION,
    },
    metrics,
    equityCurve,
    trades,
    tradesTruncated: totalClosedTrades > MAX_TRADES,
    totalClosedTrades: Math.min(totalClosedTrades, 1_000_000),
    assumptions,
    warnings: warnings.slice(0, 32).map((warning) => cleanText(warning, 400)),
    parityNote: BACKTEST_PARITY_NOTE,
    disclaimer: BACKTEST_DISCLAIMER,
    data: {
      snapshotId: request.snapshot.snapshotId,
      snapshotHash: request.snapshot.snapshotHash,
      symbol: request.snapshot.symbol,
      timeframe: request.snapshot.timeframe,
      rangePreset: request.snapshot.rangePreset,
      source: request.snapshot.source,
      sourceLabel: request.snapshot.sourceLabel,
      venue: request.snapshot.venue,
      precision: request.snapshot.precision,
      currency: request.snapshot.currency,
      tickSize: request.snapshot.tickSize,
      delayTier: request.snapshot.delayTier,
      asOf: request.snapshot.asOf,
      fetchedAt: request.snapshot.fetchedAt,
      dataOrigin: request.snapshot.dataOrigin,
      demoLabel: request.snapshot.demoLabel,
      barCount: request.snapshot.barCount,
      earliestTimestampMs: request.snapshot.earliestTimestampMs,
      latestTimestampMs: request.snapshot.latestTimestampMs,
    },
  };
}
