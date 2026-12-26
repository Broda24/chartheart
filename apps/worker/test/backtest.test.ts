/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import {
  backtestRequestSchema,
  backtestResultSchema,
  createLogger,
  type BacktestResult,
  type DestinationStream,
} from "@chartheart/shared";
import {
  SpoolBacktestClient,
  createBacktestJobHandler,
} from "@chartheart/worker";
import { createMemoryAuditStore } from "../../server/test/support/settings-fixtures.js";
import { createMemoryQuantStrategyStore } from "../../server/test/support/quant-strategy-fixtures.js";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const golden = JSON.parse(
  readFileSync(
    join(repoRoot, "addons", "pinets", "test", "fixtures", "golden-request.json"),
    "utf8",
  ),
) as {
  readonly request: unknown;
  readonly requestHash: string;
};
const goldenResult = JSON.parse(
  readFileSync(
    join(repoRoot, "addons", "pinets", "test", "fixtures", "golden-result.json"),
    "utf8",
  ),
) as BacktestResult;
const request = backtestRequestSchema.parse(golden.request);
const NOW = "2026-12-26T10:00:00.000Z";
const OPERATOR_EMAIL = "operator-worker@example.test";
const SESSION_HASH = "a".repeat(64);
const ARGS_HASH = "b".repeat(64);
const TOOL_CALL_ID = "call_worker_1";

async function seedApprovedBacktest(
  store: ReturnType<typeof createMemoryQuantStrategyStore>,
): Promise<void> {
  await store.createPlanWithApproval({
    plan: {
      id: request.planId,
      runId: request.runId,
      threadId: request.threadId,
      operatorEmail: OPERATOR_EMAIL,
      sessionHash: SESSION_HASH,
      toolCallId: TOOL_CALL_ID,
      toolName: "pine_draft",
      title: "Golden EMA Cross",
      summary: "Deterministic worker golden backtest.",
      code: request.code,
      symbol: request.symbol,
      timeframe: request.timeframe,
      rangePreset: request.rangePreset,
      planHash: request.planHash,
      argsHash: ARGS_HASH,
      parameters: request.parameters,
      costModel: request.costModel,
      initialCapital: request.initialCapital,
      snapshot: request.snapshot,
      createdAt: NOW,
      createdBy: `admin:${OPERATOR_EMAIL}`,
    },
    approval: {
      id: request.approvalId,
      planId: request.planId,
      operatorEmail: OPERATOR_EMAIL,
      sessionHash: SESSION_HASH,
      threadId: request.threadId,
      runId: request.runId,
      toolCallId: TOOL_CALL_ID,
      toolName: "pine_draft",
      planHash: request.planHash,
      argsHash: ARGS_HASH,
      createdAt: NOW,
      expiresAt: "2026-12-26T10:10:00.000Z",
    },
  });
  const approved = await store.approveWithBacktest({
    id: request.approvalId,
    operatorEmail: OPERATOR_EMAIL,
    sessionHash: SESSION_HASH,
    planHash: request.planHash,
    argsHash: ARGS_HASH,
    runId: request.runId,
    toolCallId: TOOL_CALL_ID,
    now: NOW,
    decidedBy: `admin:${OPERATOR_EMAIL}`,
    backtest: {
      id: request.backtestId,
      planId: request.planId,
      approvalId: request.approvalId,
      runId: request.runId,
      threadId: request.threadId,
      operatorEmail: OPERATOR_EMAIL,
      requestHash: golden.requestHash,
      request,
      createdAt: NOW,
    },
  });
  expect(approved?.backtest.status).toBe("queued");
}

function jobPayload() {
  return {
    schemaVersion: 1,
    backtestId: request.backtestId,
    approvalId: request.approvalId,
    planId: request.planId,
    planHash: request.planHash,
    requestHash: golden.requestHash,
  };
}

function silentLogger() {
  return createLogger({ level: "silent" });
}

function captureLogger(): { readonly logger: ReturnType<typeof createLogger>; readonly lines: string[] } {
  const lines: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      lines.push(line);
    },
  };
  return { logger: createLogger({ level: "info", destination }), lines };
}

async function answerSpoolRequest(
  spoolDir: string,
  options: {
    readonly result: unknown;
    readonly status?: "succeeded" | "failed";
    readonly error?: { readonly code: string; readonly message: string };
  },
): Promise<void> {
  const inbox = join(spoolDir, "inbox", `${request.backtestId}.json`);
  const deadline = Date.now() + 3_000;
  while (!existsSync(inbox)) {
    if (Date.now() >= deadline) {
      throw new Error("worker did not write the spool request");
    }
    await delay(10);
  }
  const wrapper = JSON.parse(readFileSync(inbox, "utf8")) as {
    readonly requestHash: string;
    readonly backtestId: string;
  };
  await delay(20);
  mkdirSync(join(spoolDir, "results"), { recursive: true });
  writeFileSync(
    join(spoolDir, "results", `${request.backtestId}.json`),
    JSON.stringify({
      schemaVersion: 1,
      kind: "chartheart.backtest.result",
      backtestId: wrapper.backtestId,
      requestHash: wrapper.requestHash,
      status: options.status ?? "succeeded",
      result: options.status === "failed" ? null : options.result,
      error: options.status === "failed" ? options.error : null,
    }),
  );
}

describe("backtest_run worker handler", () => {
  it("executes through the spool sandbox, validates the golden result and persists it with audit", async () => {
    const root = mkdtempSync(join(tmpdir(), "chartheart-worker-backtest-"));
    try {
      const spoolDir = join(root, "spool");
      const store = createMemoryQuantStrategyStore();
      const auditStore = createMemoryAuditStore();
      const { logger, lines } = captureLogger();
      await seedApprovedBacktest(store);
      const spool = new SpoolBacktestClient({
        spoolDir,
        timeoutMs: 5_000,
        pollIntervalMs: 10,
      });
      const handler = createBacktestJobHandler({
        store,
        spool,
        auditStore,
        logger,
        clock: () => new Date(NOW),
      });
      const responder = answerSpoolRequest(spoolDir, { result: goldenResult });
      const jobResult = await handler(jobPayload(), { workerId: "worker-test" });
      await responder;
      expect(jobResult).toEqual({
        schemaVersion: 1,
        backtestId: request.backtestId,
        approvalId: request.approvalId,
        planHash: request.planHash,
        requestHash: golden.requestHash,
        status: "succeeded",
      });
      const stored = await store.getBacktest(request.backtestId);
      expect(stored?.status).toBe("succeeded");
      expect(backtestResultSchema.parse(stored?.result)).toEqual(goldenResult);
      const approval = await store.getApproval(request.approvalId);
      expect(approval?.status).toBe("consumed");
      expect(approval?.consumedAt).toBe(NOW);
      expect(approval?.backtestId).toBe(request.backtestId);
      const actions = auditStore.snapshotEvents().map((event) => event.action);
      expect(actions).toContain("quant.backtest.started");
      expect(actions).toContain("quant.backtest.completed");
      const completed = auditStore
        .snapshotEvents()
        .find((event) => event.action === "quant.backtest.completed");
      expect(completed?.metadata).toMatchObject({
        backtestId: request.backtestId,
        approvalId: request.approvalId,
        planHash: request.planHash,
        snapshotHash: request.snapshot.snapshotHash,
        engineVersion: "0.13.2",
        tradeCount: 3,
        status: "completed",
      });
      expect(JSON.stringify(auditStore.snapshotEvents())).not.toContain("strategy.entry");
      expect(lines.join("\n")).not.toContain("strategy.entry");
      expect(existsSync(join(spoolDir, "inbox", `${request.backtestId}.json`))).toBe(false);
      expect(existsSync(join(spoolDir, "results", `${request.backtestId}.json`))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("times out in the spool and marks the backtest and approval failed with audit", async () => {
    const root = mkdtempSync(join(tmpdir(), "chartheart-worker-timeout-"));
    try {
      const spoolDir = join(root, "spool");
      const store = createMemoryQuantStrategyStore();
      const auditStore = createMemoryAuditStore();
      await seedApprovedBacktest(store);
      const spool = new SpoolBacktestClient({
        spoolDir,
        timeoutMs: 80,
        pollIntervalMs: 10,
      });
      const handler = createBacktestJobHandler({
        store,
        spool,
        auditStore,
        logger: silentLogger(),
        clock: () => new Date(NOW),
      });
      await expect(handler(jobPayload(), { workerId: "worker-test" })).rejects.toThrow(
        /timeout/,
      );
      const stored = await store.getBacktest(request.backtestId);
      expect(stored?.status).toBe("failed");
      expect(stored?.errorCode).toBe("timeout");
      expect(stored?.errorMessage).toContain("timed out");
      const approval = await store.getApproval(request.approvalId);
      expect(approval?.status).toBe("failed");
      expect(approval?.failureCode).toBe("timeout");
      const failed = auditStore
        .snapshotEvents()
        .find((event) => event.action === "quant.backtest.failed");
      expect(failed?.outcome).toBe("failed");
      expect(failed?.metadata.failureCode).toBe("timeout");
      const cancelMarker = join(spoolDir, "cancel", request.backtestId);
      expect(existsSync(cancelMarker)).toBe(true);
      expect(readFileSync(cancelMarker, "utf8")).toBe("80");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("writes the spool cancel marker and maps Kill Switch cancellation to failed rows and audit", async () => {
    const root = mkdtempSync(join(tmpdir(), "chartheart-worker-kill-switch-"));
    try {
      const spoolDir = join(root, "spool");
      const store = createMemoryQuantStrategyStore();
      const auditStore = createMemoryAuditStore();
      await seedApprovedBacktest(store);
      const spool = new SpoolBacktestClient({
        spoolDir,
        timeoutMs: 5_000,
        pollIntervalMs: 10,
      });
      let checks = 0;
      const handler = createBacktestJobHandler({
        store,
        spool,
        auditStore,
        logger: silentLogger(),
        clock: () => new Date(NOW),
        isKillSwitchPaused: async () => {
          checks += 1;
          return checks >= 4;
        },
      });
      await expect(handler(jobPayload(), { workerId: "worker-test" })).rejects.toThrow(
        /kill_switch_active/,
      );
      const cancelMarker = join(spoolDir, "cancel", request.backtestId);
      expect(existsSync(cancelMarker)).toBe(true);
      expect(readFileSync(cancelMarker, "utf8")).toBe("kill_switch_active");
      expect(existsSync(join(spoolDir, "inbox", `${request.backtestId}.json`))).toBe(
        false,
      );
      const stored = await store.getBacktest(request.backtestId);
      expect(stored).toMatchObject({
        status: "failed",
        errorCode: "kill_switch_active",
        result: null,
      });
      expect(stored?.errorMessage).toContain("Kill Switch");
      const approval = await store.getApproval(request.approvalId);
      expect(approval).toMatchObject({
        status: "failed",
        failureCode: "kill_switch_active",
      });
      const cancelled = auditStore
        .snapshotEvents()
        .find((event) => event.action === "quant.backtest.cancelled");
      expect(cancelled).toMatchObject({
        outcome: "cancelled",
        provider: null,
        metadata: {
          backtestId: request.backtestId,
          approvalId: request.approvalId,
          failureCode: "kill_switch_active",
          status: "aborted",
        },
      });
      expect(
        auditStore
          .snapshotEvents()
          .some((event) => event.action === "quant.backtest.completed"),
      ).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses to start a claimed backtest while the Kill Switch is already active", async () => {
    const root = mkdtempSync(join(tmpdir(), "chartheart-worker-paused-"));
    try {
      const spoolDir = join(root, "spool");
      const store = createMemoryQuantStrategyStore();
      const auditStore = createMemoryAuditStore();
      await seedApprovedBacktest(store);
      const spool = new SpoolBacktestClient({
        spoolDir,
        timeoutMs: 1_000,
        pollIntervalMs: 10,
      });
      const handler = createBacktestJobHandler({
        store,
        spool,
        auditStore,
        logger: silentLogger(),
        clock: () => new Date(NOW),
        isKillSwitchPaused: async () => true,
      });
      await expect(handler(jobPayload(), { workerId: "worker-test" })).rejects.toThrow(
        /kill_switch_active/,
      );
      expect(existsSync(join(spoolDir, "inbox", `${request.backtestId}.json`))).toBe(
        false,
      );
      expect(await store.getBacktest(request.backtestId)).toMatchObject({
        status: "failed",
        errorCode: "kill_switch_active",
      });
      expect(await store.getApproval(request.approvalId)).toMatchObject({
        status: "failed",
        failureCode: "kill_switch_active",
      });
      const cancelled = auditStore
        .snapshotEvents()
        .find((event) => event.action === "quant.backtest.cancelled");
      expect(cancelled?.outcome).toBe("cancelled");
      expect(cancelled?.metadata.status).toBe("aborted");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves the spool cancel marker in place when the spool client itself is cancelled", async () => {
    const root = mkdtempSync(join(tmpdir(), "chartheart-spool-cancel-"));
    try {
      const spoolDir = join(root, "spool");
      const spool = new SpoolBacktestClient({
        spoolDir,
        timeoutMs: 5_000,
        pollIntervalMs: 10,
      });
      await expect(
        spool.run({
          backtestId: request.backtestId,
          requestHash: golden.requestHash,
          request,
          shouldCancel: async () => true,
        }),
      ).rejects.toMatchObject({ code: "kill_switch_active" });
      const cancelMarker = join(spoolDir, "cancel", request.backtestId);
      expect(existsSync(cancelMarker)).toBe(true);
      expect(readFileSync(cancelMarker, "utf8")).toBe("kill_switch_active");
      expect(existsSync(join(spoolDir, "inbox", `${request.backtestId}.json`))).toBe(
        false,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects invalid result output and approval replay without reusing a consumed approval", async () => {
    const root = mkdtempSync(join(tmpdir(), "chartheart-worker-invalid-"));
    try {
      const spoolDir = join(root, "spool");
      const store = createMemoryQuantStrategyStore();
      const auditStore = createMemoryAuditStore();
      await seedApprovedBacktest(store);
      const spool = new SpoolBacktestClient({
        spoolDir,
        timeoutMs: 2_000,
        pollIntervalMs: 10,
      });
      const handler = createBacktestJobHandler({
        store,
        spool,
        auditStore,
        logger: silentLogger(),
        clock: () => new Date(NOW),
      });
      const tampered = {
        ...structuredClone(goldenResult),
        requestHash: "f".repeat(64),
      };
      const responder = answerSpoolRequest(spoolDir, { result: tampered });
      await expect(handler(jobPayload(), { workerId: "worker-test" })).rejects.toThrow(
        /invalid_result/,
      );
      await responder;
      const stored = await store.getBacktest(request.backtestId);
      expect(stored?.status).toBe("failed");
      expect(stored?.result).toBeNull();
      expect(stored?.errorCode).toBe("invalid_result");
      expect(auditStore.snapshotEvents().some((event) => event.action === "quant.backtest.completed")).toBe(
        false,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    const replayRoot = mkdtempSync(join(tmpdir(), "chartheart-worker-replay-"));
    try {
      const spoolDir = join(replayRoot, "spool");
      const store = createMemoryQuantStrategyStore();
      const auditStore = createMemoryAuditStore();
      await seedApprovedBacktest(store);
      const spool = new SpoolBacktestClient({
        spoolDir,
        timeoutMs: 1_000,
        pollIntervalMs: 10,
      });
      const handler = createBacktestJobHandler({
        store,
        spool,
        auditStore,
        logger: silentLogger(),
        clock: () => new Date(NOW),
      });
      const consumed = await store.markBacktestRunning({
        backtestId: request.backtestId,
        approvalId: request.approvalId,
        now: NOW,
      });
      expect(consumed?.approval.status).toBe("consumed");
      await expect(handler(jobPayload(), { workerId: "worker-test" })).rejects.toThrow(
        /approval_not_approved/,
      );
      expect(existsSync(join(spoolDir, "inbox", `${request.backtestId}.json`))).toBe(false);
      const failed = auditStore
        .snapshotEvents()
        .find((event) => event.action === "quant.backtest.failed");
      expect(failed?.outcome).toBe("denied");
      expect(failed?.metadata.failureCode).toBe("approval_not_approved");
    } finally {
      rmSync(replayRoot, { recursive: true, force: true });
    }
  });
});
