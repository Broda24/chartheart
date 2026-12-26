import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BacktestEngineError,
  MAX_TRADES,
  computeSnapshotIdentity,
  runBacktest,
} from "../engine.mjs";
import { createSandboxSupervisor } from "../sandbox.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const goldenRequest = JSON.parse(
  readFileSync(join(here, "fixtures", "golden-request.json"), "utf8"),
);
const goldenResult = JSON.parse(
  readFileSync(join(here, "fixtures", "golden-result.json"), "utf8"),
);

function canonicalize(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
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

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function makeTradeCapRequest() {
  const bars = [];
  for (let index = 0; index < 5000; index += 1) {
    const open = 100 + (index % 100);
    const close = open + (index % 2 === 0 ? 1 : -1);
    bars.push({
      timestampMs: 1_798_000_000_000 + index * 3_600_000,
      open: open.toFixed(2),
      high: (Math.max(open, close) + 1).toFixed(2),
      low: (Math.min(open, close) - 1).toFixed(2),
      close: close.toFixed(2),
      volume: "10",
    });
  }
  const snapshotMaterial = {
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
    asOf: "2026-12-25T10:00:00.000Z",
    fetchedAt: "2026-12-25T10:00:01.000Z",
    dataOrigin: "provider",
    demoLabel: null,
    bars,
  };
  const snapshotHash = sha256(canonicalJson(snapshotMaterial));
  const snapshot = {
    snapshotId: `sha256:${snapshotHash}`,
    snapshotHash,
    ...snapshotMaterial,
    barCount: bars.length,
    earliestTimestampMs: bars[0].timestampMs,
    latestTimestampMs: bars[bars.length - 1].timestampMs,
  };
  const code = `//@version=6
strategy("Many Trades", overlay=true, pyramiding=4, default_qty_type=strategy.fixed, default_qty_value=1, process_orders_on_close=true)
if bar_index % 2 == 0
    strategy.entry("L1", strategy.long)
    strategy.entry("L2", strategy.long)
    strategy.entry("L3", strategy.long)
    strategy.entry("L4", strategy.long)
if bar_index % 2 == 1
    strategy.close_all()`;
  const request = {
    schemaVersion: 1,
    backtestId: "66666666-6666-4666-8666-666666666666",
    approvalId: "77777777-7777-4777-8777-777777777777",
    planId: "88888888-8888-4888-8888-888888888888",
    runId: "99999999-9999-4999-8999-999999999999",
    threadId: null,
    planHash: sha256(
      canonicalJson({
        code,
        symbol: "BTC-USD",
        timeframe: "1h",
        rangePreset: "1M",
        snapshotId: snapshot.snapshotId,
        snapshotHash: snapshot.snapshotHash,
        parameters: {},
        costModel: {
          commissionType: "percent",
          commissionPercent: 0,
          slippageTicks: 0,
        },
        initialCapital: "10000",
      }),
    ),
    code,
    parameters: {},
    symbol: "BTC-USD",
    timeframe: "1h",
    rangePreset: "1M",
    initialCapital: "10000",
    costModel: {
      commissionType: "percent",
      commissionPercent: 0,
      slippageTicks: 0,
    },
    snapshot,
  };
  return { request, requestHash: sha256(canonicalJson(request)) };
}

test("deterministic golden EMA cross backtest matches exact metrics, trades, equity and snapshot hash", async () => {
  const first = await runBacktest(
    goldenRequest.request,
    goldenRequest.requestHash,
  );
  const second = await runBacktest(
    structuredClone(goldenRequest.request),
    goldenRequest.requestHash,
  );
  assert.deepEqual(first, second);
  assert.deepEqual(first, goldenResult);
  assert.equal(first.schemaVersion, 1);
  assert.equal(first.kind, "server_backtest");
  assert.deepEqual(first.engine, {
    name: "pinets",
    version: "0.13.2",
    runtime: "pinets-broker-emulator",
    contractVersion: 1,
  });
  assert.equal(first.data.snapshotHash, goldenRequest.request.snapshot.snapshotHash);
  assert.equal(
    computeSnapshotIdentity(goldenRequest.request.snapshot).snapshotHash,
    goldenRequest.request.snapshot.snapshotHash,
  );
  assert.equal(first.equityCurve.length, 140);
  assert.equal(first.trades.length, 3);
  assert.equal(first.metrics.netProfit, "249.63");
  assert.equal(first.metrics.finalEquity, "10249.63");
  assert.equal(first.metrics.maxDrawdown.amount, "198.32");
  assert.equal(first.metrics.winRate, 66.67);
  assert.equal(first.metrics.profitFactor, 11.0159);
  assert.equal(first.metrics.sharpe, 10.6734);
  assert.equal(first.metrics.sortino, 17.7414);
  assert.equal(first.metrics.cagrPercent, 373.4788);
  assert.equal(first.trades[0].id, "trade_1");
  assert.equal(first.trades[0].side, "long");
  assert.equal(first.trades[0].entryPrice, "103.86");
  assert.equal(first.trades[0].exitPrice, "106.75");
  assert.equal(first.trades[0].pnl, "64.43");
  assert.match(first.parityNote, /parity is not guaranteed/i);
  assert.match(first.disclaimer, /not a TradingView parity guarantee/i);
  assert.match(first.disclaimer, /not investment advice/i);
  assert.ok(first.assumptions.length >= 4);
  assert.ok(first.warnings.some((warning) => warning.includes("open position")));
});

test("validates request bounds, hashes and script rules", async () => {
  const tooManyBars = structuredClone(goldenRequest.request);
  const bar = tooManyBars.snapshot.bars[0];
  while (tooManyBars.snapshot.bars.length < 5001) {
    tooManyBars.snapshot.bars.push({ ...bar });
  }
  await assert.rejects(
    () => runBacktest(tooManyBars, goldenRequest.requestHash),
    (error) => error instanceof BacktestEngineError && error.code === "invalid_request",
  );
  await assert.rejects(
    () => runBacktest(goldenRequest.request, "0".repeat(64)),
    (error) => error instanceof BacktestEngineError && error.code === "invalid_request",
  );
  const tampered = structuredClone(goldenRequest.request);
  tampered.snapshot.bars[10].close = "999.99";
  tampered.requestHash = goldenRequest.requestHash;
  await assert.rejects(
    () => runBacktest(tampered, goldenRequest.requestHash),
    (error) => error instanceof BacktestEngineError && error.code === "invalid_request",
  );
  const multiSymbol = structuredClone(goldenRequest.request);
  multiSymbol.code = `${multiSymbol.code}\nvalue = request.security("AAPL", "1D", close)`;
  const multiHash = sha256(canonicalJson(multiSymbol));
  await assert.rejects(
    () => runBacktest(multiSymbol, multiHash),
    (error) => error instanceof BacktestEngineError && error.code === "invalid_request",
  );
});

test("caps the emitted trade ledger at 9000 trades and flags truncation", async () => {
  const { request, requestHash } = makeTradeCapRequest();
  const result = await runBacktest(request, requestHash);
  assert.equal(result.trades.length, MAX_TRADES);
  assert.equal(result.tradesTruncated, true);
  assert.ok(result.totalClosedTrades > MAX_TRADES);
  assert.equal(result.metrics.totalTrades, result.totalClosedTrades);
  assert.ok(result.warnings.some((warning) => warning.includes("9000")));
  assert.equal(result.equityCurve.length, 5000);
});

test("spool sandbox processes one isolated request and enforces timeout and cancellation", async () => {
  const root = mkdtempSync(join(tmpdir(), "chartheart-sandbox-test-"));
  try {
    const spoolDir = join(root, "spool");
    mkdirSync(join(spoolDir, "inbox"), { recursive: true });
    const supervisor = createSandboxSupervisor({
      spoolDir,
      timeoutMs: 30_000,
      pollIntervalMs: 10,
      logger: () => undefined,
    });
    const inboxPath = join(
      spoolDir,
      "inbox",
      `${goldenRequest.request.backtestId}.json`,
    );
    writeFileSync(
      inboxPath,
      JSON.stringify({
        schemaVersion: 1,
        kind: "chartheart.backtest.request",
        backtestId: goldenRequest.request.backtestId,
        requestHash: goldenRequest.requestHash,
        request: goldenRequest.request,
      }),
    );
    assert.equal(await supervisor.processOne(), true);
    const resultFile = JSON.parse(
      readFileSync(
        join(spoolDir, "results", `${goldenRequest.request.backtestId}.json`),
        "utf8",
      ),
    );
    assert.equal(resultFile.status, "succeeded");
    assert.equal(resultFile.requestHash, goldenRequest.requestHash);
    assert.deepEqual(resultFile.result, goldenResult);
    assert.equal(await supervisor.processOne(), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  const timeoutRoot = mkdtempSync(join(tmpdir(), "chartheart-sandbox-timeout-"));
  try {
    const spoolDir = join(timeoutRoot, "spool");
    mkdirSync(join(spoolDir, "inbox"), { recursive: true });
    const sleeper = join(timeoutRoot, "sleeper.mjs");
    writeFileSync(sleeper, "setTimeout(() => {}, 10000);\n");
    const supervisor = createSandboxSupervisor({
      spoolDir,
      timeoutMs: 150,
      pollIntervalMs: 10,
      childScript: sleeper,
      logger: () => undefined,
    });
    writeFileSync(
      join(spoolDir, "inbox", `${goldenRequest.request.backtestId}.json`),
      JSON.stringify({
        schemaVersion: 1,
        kind: "chartheart.backtest.request",
        backtestId: goldenRequest.request.backtestId,
        requestHash: goldenRequest.requestHash,
        request: goldenRequest.request,
      }),
    );
    const startedAt = Date.now();
    assert.equal(await supervisor.processOne(), true);
    assert.ok(Date.now() - startedAt < 3000);
    const resultFile = JSON.parse(
      readFileSync(
        join(spoolDir, "results", `${goldenRequest.request.backtestId}.json`),
        "utf8",
      ),
    );
    assert.equal(resultFile.status, "failed");
    assert.equal(resultFile.error.code, "timeout");
  } finally {
    rmSync(timeoutRoot, { recursive: true, force: true });
  }
});

test("spool sandbox handles cancellation markers and invalid requests without executing", async () => {
  const root = mkdtempSync(join(tmpdir(), "chartheart-sandbox-cancel-"));
  try {
    const spoolDir = join(root, "spool");
    mkdirSync(join(spoolDir, "inbox"), { recursive: true });
    mkdirSync(join(spoolDir, "cancel"), { recursive: true });
    const supervisor = createSandboxSupervisor({
      spoolDir,
      timeoutMs: 5_000,
      pollIntervalMs: 10,
      logger: () => undefined,
    });
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    writeFileSync(
      join(spoolDir, "inbox", `${id}.json`),
      JSON.stringify({
        schemaVersion: 1,
        kind: "chartheart.backtest.request",
        backtestId: id,
        requestHash: goldenRequest.requestHash,
        request: goldenRequest.request,
      }),
    );
    writeFileSync(join(spoolDir, "cancel", id), "cancel");
    assert.equal(await supervisor.processOne(), true);
    assert.throws(() =>
      readFileSync(join(spoolDir, "results", `${id}.json`), "utf8"),
    );

    const invalidId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    writeFileSync(
      join(spoolDir, "inbox", `${invalidId}.json`),
      JSON.stringify({ schemaVersion: 1, kind: "chartheart.backtest.request" }),
    );
    assert.equal(await supervisor.processOne(), true);
    const invalidResult = JSON.parse(
      readFileSync(join(spoolDir, "results", `${invalidId}.json`), "utf8"),
    );
    assert.equal(invalidResult.status, "failed");
    assert.equal(invalidResult.error.code, "invalid_request");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("sandbox child gets only the minimal non-secret environment and processes one request at a time", async () => {
  const root = mkdtempSync(join(tmpdir(), "chartheart-sandbox-env-"));
  const previous = process.env.SYNTHETIC_ADDON_TEST_SECRET;
  process.env.SYNTHETIC_ADDON_TEST_SECRET = "synthetic-secret-must-not-leak";
  try {
    const spoolDir = join(root, "spool");
    mkdirSync(join(spoolDir, "inbox"), { recursive: true });
    const envReporter = join(root, "env-reporter.mjs");
    writeFileSync(
      envReporter,
      `import { readFileSync } from "node:fs";
const wrapper = JSON.parse(readFileSync(process.argv[2], "utf8"));
const payload = {
  schemaVersion: 1,
  kind: "chartheart.backtest.result",
  backtestId: wrapper.backtestId,
  requestHash: wrapper.requestHash,
  status: "failed",
  result: null,
  error: { code: "engine_error", message: Object.keys(process.env).sort().join(",") },
};
process.stdout.write("__CHARTHEART_RESULT__" + JSON.stringify(payload) + "\\n");
`,
    );
    const supervisor = createSandboxSupervisor({
      spoolDir,
      timeoutMs: 5_000,
      pollIntervalMs: 10,
      childScript: envReporter,
      logger: () => undefined,
    });
    const id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const wrapper = JSON.stringify({
      schemaVersion: 1,
      kind: "chartheart.backtest.request",
      backtestId: id,
      requestHash: goldenRequest.requestHash,
      request: goldenRequest.request,
    });
    writeFileSync(join(spoolDir, "inbox", `${id}.json`), wrapper);
    assert.equal(await supervisor.processOne(), true);
    const result = JSON.parse(
      readFileSync(join(spoolDir, "results", `${id}.json`), "utf8"),
    );
    const envKeys = result.error.message.split(",");
    assert.ok(envKeys.includes("NODE_ENV"));
    assert.ok(envKeys.includes("HOME"));
    for (const key of envKeys) {
      assert.ok(
        ["HOME", "NODE_ENV", "PATH", "TMPDIR"].includes(key),
        `unexpected child env key: ${key}`,
      );
    }
    assert.ok(!envKeys.includes("SYNTHETIC_ADDON_TEST_SECRET"));

    writeFileSync(join(spoolDir, "inbox", "first.json"), wrapper);
    writeFileSync(join(spoolDir, "inbox", "second.json"), wrapper);
    assert.equal(await supervisor.processOne(), true);
    assert.match(
      readFileSync(join(spoolDir, "results", "first.json"), "utf8"),
      /engine_error/,
    );
    assert.throws(() =>
      readFileSync(join(spoolDir, "results", "second.json"), "utf8"),
    );
    assert.match(readFileSync(join(spoolDir, "inbox", "second.json"), "utf8"), /backtest/);
    assert.equal(await supervisor.processOne(), true);
    assert.match(
      readFileSync(join(spoolDir, "results", "second.json"), "utf8"),
      /engine_error/,
    );
    assert.throws(() => readFileSync(join(spoolDir, "inbox", "second.json"), "utf8"));
  } finally {
    if (previous === undefined) {
      delete process.env.SYNTHETIC_ADDON_TEST_SECRET;
    } else {
      process.env.SYNTHETIC_ADDON_TEST_SECRET = previous;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
