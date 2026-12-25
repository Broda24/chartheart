import {
  type BarRange,
  type DataProvider,
  type OHLCV,
  type ProviderInfo,
  type SymbolDescriptor,
  type SymbolInfo,
} from "@luxalgo/vela";
import { VelaWorkspace } from "@luxalgo/vela/workspace";
import { PineWorkerEngine } from "@luxalgo/vela-pinets";
import "./styles.css";

const WORKER_PATH = "/pinets-addon/pine-worker.js";
const WORKER_URL = new URL("./pine-worker.js", window.location.href).pathname;
const MAX_SCRIPT_LENGTH = 16_000;
const SAMPLE_TIMEOUT_MS = 20_000;
const CUSTOM_TIMEOUT_MS = 12_000;
const MAX_SYMBOL_LENGTH = 32;
const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9._/-]{1,31}$/;
const TIMEFRAMES = ["5m", "15m", "1h", "2h", "4h", "6h", "12h", "1d"] as const;
type PreviewTimeframe = (typeof TIMEFRAMES)[number];
const RANGES = ["1D", "1W", "1M", "3M"] as const;
type PreviewRange = (typeof RANGES)[number];
type PreviewTheme = "dark" | "light";

const VELA_TIMEFRAME: Readonly<Record<PreviewTimeframe, string>> = {
  "5m": "5",
  "15m": "15",
  "1h": "60",
  "2h": "120",
  "4h": "240",
  "6h": "360",
  "12h": "720",
  "1d": "1D",
};

const SAMPLE_EMA_INDICATOR = `//@version=6
indicator("Chartheart EMA 20", overlay=true)
plot(ta.ema(close, 20), "EMA 20", color=color.orange, linewidth=2)`;

const SAMPLE_EMA_STRATEGY = `//@version=6
strategy("Chartheart EMA Cross", overlay=true, initial_capital=10000, default_qty_type=strategy.percent_of_equity, default_qty_value=10)
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")
plot(fast, "Fast EMA", color=color.orange)
plot(slow, "Slow EMA", color=color.blue)`;

interface PreviewContext {
  readonly symbol: string;
  readonly timeframe: PreviewTimeframe;
  readonly range: PreviewRange;
  readonly theme: PreviewTheme;
}

interface ChartBar {
  readonly timestampMs: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`Missing required preview element #${id}`);
  }
  return element as T;
}

const diagnostics = byId<HTMLDivElement>("diagnostics");
const statusElement = byId<HTMLSpanElement>("preview-status");
const loadingNote = byId<HTMLDivElement>("loading-note");
const previewError = byId<HTMLParagraphElement>("preview-error");
const contextLabel = byId<HTMLSpanElement>("diag-context");
const indicatorState = byId<HTMLSpanElement>("diag-indicator-state");
const strategyState = byId<HTMLSpanElement>("diag-strategy-state");
const plotCount = byId<HTMLSpanElement>("diag-plot-count");
const lastEma = byId<HTMLSpanElement>("diag-last-ema");
const tradeCount = byId<HTMLSpanElement>("diag-trade-count");
const barCount = byId<HTMLSpanElement>("diag-bar-count");
const lastClose = byId<HTMLSpanElement>("diag-last-close");
const loadedIndicator = byId<HTMLLIElement>("pinets-loaded-indicator");
const loadedStrategy = byId<HTMLLIElement>("pinets-loaded-strategy");
const scriptInput = byId<HTMLTextAreaElement>("script-input");
const scriptHint = byId<HTMLSpanElement>("script-hint");
const runButton = byId<HTMLButtonElement>("run-script");
const scriptError = byId<HTMLParagraphElement>("script-error");
const scriptStatus = byId<HTMLParagraphElement>("script-status");

function setStatus(text: string, tone: "ok" | "warn" | "err"): void {
  statusElement.textContent = text;
  statusElement.dataset.tone = tone;
}

function showPreviewError(message: string): void {
  previewError.textContent = message;
  previewError.hidden = false;
  diagnostics.dataset.state = "error";
}

function clearPreviewError(): void {
  previewError.textContent = "";
  previewError.hidden = true;
}

function showScriptError(message: string): void {
  scriptError.textContent = message;
  scriptError.hidden = false;
  scriptStatus.hidden = true;
  diagnostics.dataset.scriptState = "error";
  diagnostics.dataset.scriptError = message;
}

function showScriptStatus(message: string): void {
  scriptStatus.textContent = message;
  scriptStatus.hidden = false;
  scriptError.hidden = true;
  scriptError.textContent = "";
  diagnostics.dataset.scriptState = "success";
  diagnostics.dataset.scriptError = "";
}

function sanitizeErrorText(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Pine script failed.";
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 &&
        !line.startsWith("at ") &&
        !/^[A-Za-z0-9_.$]+@/.test(line),
    );
  let message = lines[0] ?? "Pine script failed.";
  message = message.replace(
    /(?:[A-Za-z]:\\[^\s"']+|\/(?:home|Users|app|tmp|var|opt|usr)\/[^\s"']+)/g,
    "[path]",
  );
  message = message.replace(/\s+/g, " ").trim();
  if (message.length === 0) {
    message = "Pine script failed.";
  }
  if (message.length > 280) {
    message = `${message.slice(0, 277)}...`;
  }
  return message;
}

function parseContext(): PreviewContext {
  const params = new URLSearchParams(window.location.search);
  const rawSymbol = (params.get("symbol") ?? "BTC-USD").trim().toUpperCase();
  const symbol =
    rawSymbol.length <= MAX_SYMBOL_LENGTH && SYMBOL_PATTERN.test(rawSymbol)
      ? rawSymbol
      : "BTC-USD";
  const rawTimeframe = params.get("timeframe") ?? "1h";
  const timeframe = (TIMEFRAMES as readonly string[]).includes(rawTimeframe)
    ? (rawTimeframe as PreviewTimeframe)
    : "1h";
  const rawRange = (params.get("range") ?? "1M").trim().toUpperCase();
  const range = (RANGES as readonly string[]).includes(rawRange)
    ? (rawRange as PreviewRange)
    : "1M";
  const theme: PreviewTheme = params.get("theme") === "light" ? "light" : "dark";
  return { symbol, timeframe, range, theme };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePositiveDecimal(value: unknown): number | null {
  if (
    typeof value !== "string" ||
    !/^(?:0|[1-9]\d{0,20})(?:\.\d{1,20})?$/.test(value)
  ) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseNonNegativeDecimal(value: unknown): number | null {
  if (
    typeof value !== "string" ||
    !/^(?:0|[1-9]\d{0,20})(?:\.\d{1,20})?$/.test(value)
  ) {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function validateBarsPayload(
  payload: unknown,
  expected: { readonly symbol: string; readonly timeframe: PreviewTimeframe },
): readonly ChartBar[] {
  if (
    !isRecord(payload) ||
    (payload.status !== "ready" && payload.status !== "empty") ||
    payload.symbol !== expected.symbol ||
    payload.timeframe !== expected.timeframe ||
    !Array.isArray(payload.bars) ||
    payload.bars.length > 5_000
  ) {
    throw new Error(
      "The chart data adapter returned an unexpected or invalid chart payload.",
    );
  }
  const bars: ChartBar[] = [];
  let previousTimestamp = -1;
  for (const entry of payload.bars) {
    if (!isRecord(entry) || typeof entry.timestampMs !== "number") {
      throw new Error("The chart data adapter returned a malformed bar.");
    }
    const { timestampMs } = entry;
    if (
      !Number.isInteger(timestampMs) ||
      timestampMs < 0 ||
      timestampMs <= previousTimestamp
    ) {
      throw new Error("The chart data adapter returned non-monotonic bars.");
    }
    const open = parsePositiveDecimal(entry.open);
    const high = parsePositiveDecimal(entry.high);
    const low = parsePositiveDecimal(entry.low);
    const close = parsePositiveDecimal(entry.close);
    const volume = parseNonNegativeDecimal(entry.volume);
    if (
      open === null ||
      high === null ||
      low === null ||
      close === null ||
      volume === null ||
      high < open ||
      high < close ||
      low > open ||
      low > close
    ) {
      throw new Error("The chart data adapter returned invalid OHLCV values.");
    }
    previousTimestamp = timestampMs;
    bars.push({ timestampMs, open, high, low, close, volume });
  }
  if (payload.status === "ready" && bars.length === 0) {
    throw new Error("The chart data adapter reported ready without bars.");
  }
  return bars;
}

async function fetchValidatedBars(
  context: PreviewContext,
): Promise<readonly ChartBar[]> {
  const params = new URLSearchParams({
    symbol: context.symbol,
    timeframe: context.timeframe,
    range: context.range,
  });
  const response = await fetch(`/api/market/chart/bars?${params.toString()}`, {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(
      `The chart data adapter request failed with HTTP ${String(response.status)}.`,
    );
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("The chart data adapter returned unreadable JSON.");
  }
  return validateBarsPayload(payload, context);
}

function filterBarsForRange(
  bars: readonly ChartBar[],
  range: BarRange,
): readonly ChartBar[] {
  let filtered = bars.filter((bar) => {
    if (range.from !== undefined && bar.timestampMs < range.from) {
      return false;
    }
    if (range.to !== undefined && bar.timestampMs > range.to) {
      return false;
    }
    return true;
  });
  if (
    range.limit !== undefined &&
    Number.isInteger(range.limit) &&
    range.limit > 0 &&
    filtered.length > range.limit
  ) {
    filtered = filtered.slice(filtered.length - range.limit);
  }
  return filtered;
}

function toOHLCV(bar: ChartBar): OHLCV {
  return {
    time: bar.timestampMs,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
  };
}

function createPreviewProvider(
  context: PreviewContext,
  bars: readonly ChartBar[],
): DataProvider {
  const velaTimeframe = VELA_TIMEFRAME[context.timeframe];
  return {
    info(): ProviderInfo {
      return {
        name: "chartheart",
        displayName: "Chartheart chart adapter",
        requiresApiKey: false,
        supportedTimeframes: [velaTimeframe],
        capabilities: { enumerate: true, stream: false, symbolInfo: true },
      };
    },
    listSymbols(): Promise<SymbolDescriptor[]> {
      return Promise.resolve([
        {
          ticker: context.symbol,
          description: `${context.symbol} validated chart data`,
          type: "crypto",
        },
      ]);
    },
    getSymbolInfo(ticker: string): Promise<SymbolInfo | undefined> {
      if (ticker !== context.symbol) {
        return Promise.resolve(undefined);
      }
      return Promise.resolve({
        ticker: context.symbol,
        description: `${context.symbol} validated chart data`,
        type: "crypto",
        currency: "USD",
        timezone: "Etc/UTC",
        session: "24x7",
        mintick: 0.01,
        timeframes: {
          finest: velaTimeframe,
          default: velaTimeframe,
          list: [velaTimeframe],
        },
        volume: true,
      });
    },
    getBars(
      ticker: string,
      timeframe: string,
      range: BarRange,
    ): Promise<OHLCV[]> {
      if (ticker !== context.symbol || timeframe !== velaTimeframe) {
        return Promise.resolve([]);
      }
      return Promise.resolve(filterBarsForRange(bars, range).map(toOHLCV));
    },
    subscribe(): () => void {
      return () => undefined;
    },
  };
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(message));
    }, timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        window.clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function suppressHandledIndicatorErrorLog<T>(
  task: () => Promise<T>,
): Promise<T> {
  const originalError = console.error;
  console.error = (...args: unknown[]): void => {
    const first = args[0];
    if (
      typeof first === "string" &&
      first.startsWith('[vela] indicator "') &&
      first.endsWith("failed:")
    ) {
      return;
    }
    originalError(...args);
  };
  try {
    return await task();
  } finally {
    console.error = originalError;
  }
}

async function waitForInspectTrades(
  readMarkers: () => number,
  timeoutMs = 1_500,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const markers = readMarkers();
    if (markers > 0 || Date.now() >= deadline) {
      return markers;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
}

type ScriptRunResult = Awaited<ReturnType<VelaWorkspace["chart"]["runScript"]>>;

function applyTheme(theme: PreviewTheme, workspace: VelaWorkspace | null): void {
  document.documentElement.dataset.theme = theme;
  document.body.dataset.theme = theme;
  diagnostics.dataset.theme = theme;
  if (workspace !== null) {
    try {
      workspace.setTheme(theme);
    } catch {
      // Theme switch is best-effort in the preview shell.
    }
  }
}

async function main(): Promise<void> {
  applyTheme(parseContext().theme, null);
  const initialContext = parseContext();
  diagnostics.dataset.symbol = initialContext.symbol;
  diagnostics.dataset.timeframe = initialContext.timeframe;
  diagnostics.dataset.range = initialContext.range;
  diagnostics.dataset.workerUrl = WORKER_PATH;
  contextLabel.textContent = `${initialContext.symbol} · ${initialContext.timeframe} · ${initialContext.range}`;
  setStatus("loading validated bars…", "warn");

  let bars: readonly ChartBar[];
  try {
    bars = await fetchValidatedBars(initialContext);
  } catch (error) {
    const message = sanitizeErrorText(error);
    loadingNote.textContent = "Chart data is unavailable.";
    showPreviewError(`Validated chart bars could not be loaded: ${message}`);
    setStatus("bars unavailable", "err");
    return;
  }

  if (bars.length === 0) {
    loadingNote.textContent = "The chart adapter returned no validated bars for this series.";
    showPreviewError("No validated bars were returned for this symbol, timeframe and range.");
    setStatus("empty series", "warn");
    return;
  }

  const lastBar = bars[bars.length - 1];
  diagnostics.dataset.bars = String(bars.length);
  diagnostics.dataset.lastClose = lastBar?.close.toFixed(2) ?? "";
  barCount.textContent = String(bars.length);
  lastClose.textContent = lastBar?.close.toFixed(2) ?? "—";
  contextLabel.textContent = `${initialContext.symbol} · ${initialContext.timeframe} · ${initialContext.range} · ${String(bars.length)} bars`;
  loadingNote.hidden = true;

  let activeTheme: PreviewTheme = initialContext.theme;
  let engine: PineWorkerEngine | null = null;
  const createEngine = (): PineWorkerEngine => {
    const next = new PineWorkerEngine({
      workerUrl: WORKER_URL,
      props: "all",
    });
    engine = next;
    return next;
  };
  const provider = createPreviewProvider(initialContext, bars);
  const workspace = new VelaWorkspace("#chart", {
    layout: false,
    symbol: `chartheart:${initialContext.symbol}`,
    timeframe: VELA_TIMEFRAME[initialContext.timeframe],
    bars: Math.max(bars.length, 25),
    live: false,
    theme: activeTheme,
    providers: { chartheart: () => provider },
    engines: { pine: createEngine },
    timezone: "Etc/UTC",
    persist: false,
    autofocus: false,
    topbar: { left: [], right: [] },
    bottombar: false,
    statusline: false,
    watermark: false,
    volume: false,
    drawingToolbar: false,
    symbolMenuFromKey: false,
  });

  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin) {
      return;
    }
    const data = event.data as { readonly type?: unknown; readonly theme?: unknown } | null;
    if (
      data !== null &&
      typeof data === "object" &&
      data.type === "chartheart:pinets-theme" &&
      (data.theme === "dark" || data.theme === "light")
    ) {
      activeTheme = data.theme;
      applyTheme(activeTheme, workspace);
    }
  });

  scriptInput.addEventListener("input", () => {
    scriptHint.textContent = `${String(scriptInput.value.length)} / ${String(MAX_SCRIPT_LENGTH)} chars`;
  });

  try {
    await withTimeout(
      workspace.chart.ready(),
      SAMPLE_TIMEOUT_MS,
      "The preview chart did not finish loading bars in time.",
    );
  } catch (error) {
    showPreviewError(`Preview chart initialization failed: ${sanitizeErrorText(error)}`);
    setStatus("chart failed", "err");
    return;
  }

  const chart = workspace.chart;
  const formatPlotNumber = (value: number | null): string =>
    value === null ? "—" : value.toFixed(2);

  let sampleFailed = false;
  try {
    indicatorState.dataset.state = "loading";
    indicatorState.textContent = "running";
    const indicatorResult = await withTimeout(
      chart.runScript(SAMPLE_EMA_INDICATOR, { language: "pine" }),
      SAMPLE_TIMEOUT_MS,
      "The sample Pine indicator timed out in the Web Worker.",
    );
    if (!indicatorResult.ok || indicatorResult.run === null) {
      throw new Error(
        `Sample indicator failed: ${sanitizeErrorText(indicatorResult.error)}`,
      );
    }
    const plotKeys = Object.keys(indicatorResult.run.plots);
    const preferredKey =
      plotKeys.find((key) => key.includes("EMA 20")) ?? plotKeys[0];
    const lastPlotValue =
      preferredKey === undefined
        ? null
        : (indicatorResult.run.plots[preferredKey] ?? null);
    plotCount.textContent = String(plotKeys.length);
    lastEma.textContent = formatPlotNumber(lastPlotValue);
    diagnostics.dataset.indicatorPlots = String(plotKeys.length);
    diagnostics.dataset.indicatorLastEma = formatPlotNumber(lastPlotValue);
    indicatorState.dataset.state = "loaded";
    indicatorState.textContent = "loaded";
    loadedIndicator.textContent = `Chartheart EMA 20 (indicator) — loaded · ${String(plotKeys.length)} plot(s)`;
    diagnostics.dataset.indicator = "Chartheart EMA 20";

    strategyState.dataset.state = "loading";
    strategyState.textContent = "running";
    const strategyResult = await withTimeout(
      chart.runScript(SAMPLE_EMA_STRATEGY, { language: "pine" }),
      SAMPLE_TIMEOUT_MS,
      "The sample Pine strategy timed out in the Web Worker.",
    );
    if (!strategyResult.ok || strategyResult.run === null) {
      throw new Error(
        `Sample strategy failed: ${sanitizeErrorText(strategyResult.error)}`,
      );
    }
    const trades = await withTimeout(
      strategyResult.run.trades(),
      SAMPLE_TIMEOUT_MS,
      "The sample strategy trade ledger timed out.",
    );
    const markers = await waitForInspectTrades(() => {
      try {
        const inspection = chart.inspect();
        const summary = inspection.indicators.find(
          (entry) => entry.id === strategyResult.run?.id,
        );
        return summary?.trades ?? inspection.totals.trades;
      } catch {
        return 0;
      }
    });
    tradeCount.textContent = String(trades.length);
    diagnostics.dataset.strategyTrades = String(trades.length);
    diagnostics.dataset.strategyMarkers = String(markers);
    diagnostics.dataset.strategy = "Chartheart EMA Cross";
    strategyState.dataset.state = "loaded";
    strategyState.textContent = "loaded";
    loadedStrategy.textContent = `Chartheart EMA Cross (strategy) — loaded · ${String(trades.length)} trade(s) / ${String(markers)} marker(s)`;
    diagnostics.dataset.state = "ready";
    setStatus(
      `ready · ${String(bars.length)} bars · ${String(trades.length)} trade markers · Pine worker active`,
      "ok",
    );
  } catch (error) {
    sampleFailed = true;
    diagnostics.dataset.state = "error";
    showPreviewError(sanitizeErrorText(error));
    setStatus("Pine preview failed", "err");
    if (indicatorState.dataset.state !== "loaded") {
      indicatorState.dataset.state = "error";
      indicatorState.textContent = "error";
    }
    if (strategyState.dataset.state !== "loaded") {
      strategyState.dataset.state = "error";
      strategyState.textContent = "error";
    }
  }
  if (!sampleFailed) {
    clearPreviewError();
  }

  let customRun: ScriptRunResult | null = null;

  const runCustomScript = async (): Promise<void> => {
    scriptError.hidden = true;
    scriptStatus.hidden = true;
    const source = scriptInput.value.trim();
    if (source.length === 0) {
      showScriptError("Enter a Pine v6 script before running.");
      return;
    }
    if (source.length > MAX_SCRIPT_LENGTH) {
      showScriptError(
        `Pine script is too long (maximum ${String(MAX_SCRIPT_LENGTH)} characters).`,
      );
      return;
    }
    runButton.disabled = true;
    diagnostics.dataset.scriptState = "running";
    diagnostics.dataset.scriptError = "";
    scriptStatus.textContent = "Running Pine script in the Web Worker…";
    scriptStatus.hidden = false;
    try {
      const result = await suppressHandledIndicatorErrorLog(() =>
        withTimeout(
          chart.runScript(source, { language: "pine" }),
          CUSTOM_TIMEOUT_MS,
          `Pine script timed out after ${String(CUSTOM_TIMEOUT_MS / 1_000)} seconds.`,
        ),
      );
      if (!result.ok || result.run === null) {
        showScriptError(sanitizeErrorText(result.error));
        return;
      }
      customRun?.remove();
      customRun = result;
      const plotKeys = Object.keys(result.run.plots);
      const tradeText =
        result.run.kind === "strategy"
          ? ` · ${String((await result.run.trades()).length)} trade(s)`
          : "";
      showScriptStatus(
        `Ran ${result.run.kind} "${result.run.title}" (${String(plotKeys.length)} plot(s)${tradeText}).`,
      );
    } catch (error) {
      const message = sanitizeErrorText(error);
      showScriptError(message);
      if (message.toLowerCase().includes("timed out")) {
        // The worker may still be spinning; replace only the worker engine so
        // the preview stays usable for subsequent scripts.
        try {
          engine?.terminate();
          const replacement = new PineWorkerEngine({
            workerUrl: WORKER_URL,
            props: "all",
          });
          engine = replacement;
          chart.registerEngine("pine", replacement);
        } catch {
          // Keep the error visible; the chart remains mounted.
        }
      }
    } finally {
      runButton.disabled = false;
    }
  };

  runButton.addEventListener("click", () => {
    void runCustomScript();
  });
  scriptInput.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (!runButton.disabled) {
        void runCustomScript();
      }
    }
  });

  try {
    window.parent.postMessage(
      {
        type: "chartheart:pinets-ready",
        symbol: initialContext.symbol,
        timeframe: initialContext.timeframe,
        range: initialContext.range,
        bars: bars.length,
      },
      window.location.origin,
    );
  } catch {
    // Parent postMessage is an optional hint only.
  }
}

void main().catch((error: unknown) => {
  const message = sanitizeErrorText(error);
  showPreviewError(`Pine preview failed to start: ${message}`);
  setStatus("preview failed", "err");
});
