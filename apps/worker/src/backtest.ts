import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { QuantStrategyStore } from "@chartheart/db";
import {
  BACKTEST_ENGINE_CONTRACT_VERSION,
  BACKTEST_ENGINE_RUNTIME,
  MAX_BACKTEST_OUTPUT_BYTES,
  PINETS_ENGINE_NAME,
  PINETS_ENGINE_VERSION,
  backtestJobPayloadSchema,
  backtestJobResultSchema,
  backtestRequestSchema,
  backtestResultSchema,
  backtestSpoolRequestSchema,
  backtestSpoolResultSchema,
  computeBacktestRequestHash,
  computeBacktestSnapshotIdentity,
  computeQuantPlanHash,
  type AuditStore,
  type BacktestJobResult,
  type BacktestRequest,
  type BacktestSpoolResult,
  type Logger,
} from "@chartheart/shared";

const SPOOL_DIRS = ["inbox", "running", "results", "cancel", "tmp"] as const;
const MAX_SPOOL_REQUEST_BYTES = 4 * 1024 * 1024;
const MAX_SPOOL_RESULT_BYTES = MAX_BACKTEST_OUTPUT_BYTES + 512 * 1024;

export class BacktestSpoolError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "BacktestSpoolError";
    this.code = code;
  }
}

export interface SpoolBacktestClientOptions {
  readonly spoolDir: string;
  readonly timeoutMs: number;
  readonly pollIntervalMs?: number;
}

export function ensureSpoolDirectories(spoolDir: string): void {
  for (const directory of SPOOL_DIRS) {
    mkdirSync(join(spoolDir, directory), { recursive: true, mode: 0o700 });
  }
}

function atomicWriteFile(targetPath: string, content: string): void {
  const directory = join(targetPath, "..");
  const tempPath = join(
    directory,
    `.tmp-${randomUUID()}-${Date.now().toString(36)}`,
  );
  writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
  renameSync(tempPath, targetPath);
}

function safeUnlink(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Cleanup is best-effort.
  }
}

export class SpoolBacktestClient {
  readonly #spoolDir: string;
  readonly #timeoutMs: number;
  readonly #pollIntervalMs: number;
  #running = false;

  constructor(options: SpoolBacktestClientOptions) {
    this.#spoolDir = options.spoolDir;
    this.#timeoutMs = Math.max(50, options.timeoutMs);
    this.#pollIntervalMs = Math.max(5, options.pollIntervalMs ?? 50);
  }

  get spoolDir(): string {
    return this.#spoolDir;
  }

  async run(input: {
    readonly backtestId: string;
    readonly requestHash: string;
    readonly request: BacktestRequest;
    readonly shouldCancel?: () => Promise<boolean>;
  }): Promise<BacktestSpoolResult> {
    if (this.#running) {
      throw new BacktestSpoolError(
        "sandbox_busy",
        "Backtest sandbox client is single-flight; another backtest is active.",
      );
    }
    this.#running = true;
    try {
      return await this.#runOnce(input);
    } finally {
      this.#running = false;
    }
  }

  async #runOnce(input: {
    readonly backtestId: string;
    readonly requestHash: string;
    readonly request: BacktestRequest;
    readonly shouldCancel?: () => Promise<boolean>;
  }): Promise<BacktestSpoolResult> {
    ensureSpoolDirectories(this.#spoolDir);
    const inboxPath = join(this.#spoolDir, "inbox", `${input.backtestId}.json`);
    const resultPath = join(
      this.#spoolDir,
      "results",
      `${input.backtestId}.json`,
    );
    const cancelPath = join(this.#spoolDir, "cancel", `${input.backtestId}`);
    const wrapper = backtestSpoolRequestSchema.parse({
      schemaVersion: 1,
      kind: "chartheart.backtest.request",
      backtestId: input.backtestId,
      requestHash: input.requestHash,
      request: input.request,
    });
    const payload = JSON.stringify(wrapper);
    if (Buffer.byteLength(payload, "utf8") > MAX_SPOOL_REQUEST_BYTES) {
      throw new BacktestSpoolError(
        "request_too_large",
        "Backtest request exceeded the spool size limit.",
      );
    }
    safeUnlink(resultPath);
    safeUnlink(cancelPath);
    atomicWriteFile(inboxPath, payload);

    const deadline = Date.now() + this.#timeoutMs;
    let keepCancelMarker = false;
    const cancelRequested = async (): Promise<boolean> => {
      if (input.shouldCancel === undefined) {
        return false;
      }
      try {
        return await input.shouldCancel();
      } catch {
        return false;
      }
    };
    try {
      for (;;) {
        if (await cancelRequested()) {
          try {
            atomicWriteFile(cancelPath, "kill_switch_active");
          } catch {
            // Best-effort cancellation marker.
          }
          keepCancelMarker = true;
          safeUnlink(inboxPath);
          throw new BacktestSpoolError(
            "kill_switch_active",
            "Backtest cancelled because the global Kill Switch is enabled.",
          );
        }
        if (existsSync(resultPath)) {
          const stats = statSync(resultPath);
          if (stats.size > MAX_SPOOL_RESULT_BYTES) {
            throw new BacktestSpoolError(
              "output_too_large",
              "Backtest sandbox output exceeded the size limit.",
            );
          }
          const text = readFileSync(resultPath, "utf8");
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            throw new BacktestSpoolError(
              "invalid_output",
              "Backtest sandbox returned malformed JSON.",
            );
          }
          const validated = backtestSpoolResultSchema.safeParse(parsed);
          if (!validated.success) {
            throw new BacktestSpoolError(
              "invalid_output",
              "Backtest sandbox output failed contract validation.",
            );
          }
          if (
            validated.data.backtestId !== input.backtestId ||
            validated.data.requestHash !== input.requestHash
          ) {
            throw new BacktestSpoolError(
              "invalid_output",
              "Backtest sandbox output does not match the request identity.",
            );
          }
          return validated.data;
        }
        if (Date.now() >= deadline) {
          try {
            atomicWriteFile(cancelPath, this.#timeoutMs.toString());
          } catch {
            // Best-effort cancellation marker.
          }
          keepCancelMarker = true;
          safeUnlink(inboxPath);
          throw new BacktestSpoolError(
            "timeout",
            "Backtest timed out in the isolated sandbox.",
          );
        }
        await delay(this.#pollIntervalMs);
      }
    } finally {
      safeUnlink(inboxPath);
      safeUnlink(resultPath);
      if (!keepCancelMarker) {
        safeUnlink(cancelPath);
      }
    }
  }
}

interface BacktestJobHandlerOptions {
  readonly store: QuantStrategyStore;
  readonly spool: SpoolBacktestClient;
  readonly auditStore: AuditStore;
  readonly logger: Logger;
  readonly clock: () => Date;
  readonly isKillSwitchPaused?: () => Promise<boolean>;
}

function safeIso(clock: () => Date): string {
  const now = clock();
  const ms = now.getTime();
  return Number.isFinite(ms) ? now.toISOString() : new Date(0).toISOString();
}

function cleanText(value: string, maxLength: number): string {
  const printable = [...value]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 0x20 || code === 0x7f ? " " : character;
    })
    .join("");
  return printable.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function messageForFailureCode(code: string, rawMessage: string): string {
  const safeRaw = cleanText(rawMessage, 240);
  switch (code) {
    case "timeout":
      return "Backtest timed out in the isolated sandbox.";
    case "cancelled":
      return "Backtest was cancelled in the isolated sandbox.";
    case "kill_switch_active":
      return "Backtest cancelled because the global Kill Switch is enabled. Request a fresh strategy draft and approval after re-enabling.";
    case "script_error":
      return safeRaw.length > 0
        ? `The Pine strategy failed in the isolated sandbox: ${safeRaw}`
        : "The Pine strategy failed in the isolated sandbox.";
    case "invalid_request":
      return "The backtest request was rejected by the isolated sandbox.";
    case "output_too_large":
      return "Backtest sandbox output exceeded the size limit.";
    case "engine_error":
      return "The backtest engine failed in the isolated sandbox.";
    case "request_too_large":
      return "Backtest request exceeded the spool size limit.";
    case "invalid_output":
      return "Backtest sandbox output failed validation.";
    case "invalid_result":
      return "Backtest result failed validation and was not accepted.";
    case "approval_not_approved":
      return "Approval is not approved; the backtest was not executed.";
    case "backtest_not_queued":
      return "Backtest job is not in a queued state; execution was refused.";
    case "request_integrity_failed":
      return "Backtest request failed integrity verification.";
    case "sandbox_busy":
      return "Backtest sandbox is busy; concurrency is limited to one run.";
    default:
      return safeRaw.length > 0
        ? `Backtest failed: ${safeRaw}`
        : "Backtest failed in the isolated sandbox.";
  }
}

export function createBacktestJobHandler(
  options: BacktestJobHandlerOptions,
): (
  payload: unknown,
  context: { readonly workerId: string; readonly paused?: boolean },
) => Promise<BacktestJobResult> {
  const { store, spool, auditStore, logger, clock, isKillSwitchPaused } = options;

  const killSwitchPaused = async (): Promise<boolean> => {
    if (isKillSwitchPaused === undefined) {
      return false;
    }
    try {
      return await isKillSwitchPaused();
    } catch {
      return false;
    }
  };

  const appendAudit = async (input: Parameters<AuditStore["append"]>[0]) => {
    try {
      await auditStore.append(input);
    } catch (error) {
      logger.error(
        {
          service: "worker",
          event: "quant.backtest.audit_failed",
          action: input.action,
          errorName: error instanceof Error ? error.name : "Error",
        },
        "could not append backtest audit event",
      );
    }
  };

  return async (rawPayload, context): Promise<BacktestJobResult> => {
    const startedAtMs = clock().getTime();
    const payload = backtestJobPayloadSchema.parse(rawPayload);
    const baseMetadata = {
      backtestId: payload.backtestId,
      approvalId: payload.approvalId,
      planId: payload.planId,
      planHash: payload.planHash,
    };

    const fail = async (
      code: string,
      rawMessage: string,
      extras: {
        readonly action?: "quant.backtest.failed" | "quant.backtest.cancelled";
        readonly outcome?: "failed" | "denied" | "cancelled";
        readonly status?: "failed" | "denied" | "aborted";
        readonly snapshotHash?: string;
        readonly symbol?: string;
        readonly timeframe?: string;
        readonly barCount?: number;
      } = {},
    ): Promise<never> => {
      const now = safeIso(clock);
      const message = cleanText(
        messageForFailureCode(code, rawMessage),
        400,
      );
      try {
        await store.markBacktestFailed({
          backtestId: payload.backtestId,
          approvalId: payload.approvalId,
          errorCode: code,
          errorMessage: message,
          now,
        });
      } catch (error) {
        logger.error(
          {
            service: "worker",
            event: "quant.backtest.persist_failed",
            backtestId: payload.backtestId,
            errorName: error instanceof Error ? error.name : "Error",
          },
          "could not persist backtest failure state",
        );
      }
      await appendAudit({
        actor: `worker:${context.workerId}`,
        action: extras.action ?? "quant.backtest.failed",
        provider: null,
        outcome: extras.outcome ?? "failed",
        occurredAt: now,
        metadata: {
          ...baseMetadata,
          ...(extras.snapshotHash === undefined
            ? {}
            : { snapshotHash: extras.snapshotHash }),
          ...(extras.symbol === undefined ? {} : { symbol: extras.symbol }),
          ...(extras.timeframe === undefined
            ? {}
            : { timeframe: extras.timeframe }),
          ...(extras.barCount === undefined ? {} : { barCount: extras.barCount }),
          failureCode: code,
          status: extras.status ?? "failed",
          durationMs: Math.max(0, clock().getTime() - startedAtMs),
        },
      });
      logger.warn(
        {
          service: "worker",
          event: "quant.backtest.failed",
          backtestId: payload.backtestId,
          failureCode: code,
        },
        "backtest job failed",
      );
      throw new Error(`${code}: ${message}`);
    };

    const cancelledExtras = {
      action: "quant.backtest.cancelled" as const,
      outcome: "cancelled" as const,
      status: "aborted" as const,
    };
    if (context.paused === true || (await killSwitchPaused())) {
      return fail(
        "kill_switch_active",
        "Backtest cancelled because the global Kill Switch is enabled.",
        cancelledExtras,
      );
    }

    const record = await store.getBacktest(payload.backtestId);
    if (record === null) {
      return fail("backtest_not_found", "Backtest record was not found.");
    }
    if (
      record.approvalId !== payload.approvalId ||
      record.planId !== payload.planId ||
      record.requestHash !== payload.requestHash ||
      record.planHash !== payload.planHash
    ) {
      return fail("request_integrity_failed", "Backtest payload does not match the stored record.", {
        snapshotHash: record.snapshot.snapshotHash,
        symbol: record.symbol,
        timeframe: record.timeframe,
        barCount: record.snapshot.barCount,
      });
    }
    const requestParsed = backtestRequestSchema.safeParse(record.request);
    if (!requestParsed.success) {
      return fail("request_integrity_failed", "Stored backtest request failed validation.", {
        snapshotHash: record.snapshot.snapshotHash,
        symbol: record.symbol,
        timeframe: record.timeframe,
        barCount: record.snapshot.barCount,
      });
    }
    const request = requestParsed.data;
    const requestHash = computeBacktestRequestHash(request);
    const expectedPlanHash = computeQuantPlanHash({
      code: request.code,
      symbol: request.symbol,
      timeframe: request.timeframe,
      rangePreset: request.rangePreset,
      snapshotId: request.snapshot.snapshotId,
      snapshotHash: request.snapshot.snapshotHash,
      parameters: request.parameters,
      costModel: request.costModel,
      initialCapital: request.initialCapital,
    });
    const expectedSnapshot = computeBacktestSnapshotIdentity({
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
      bars: request.snapshot.bars,
    });
    if (
      request.backtestId !== payload.backtestId ||
      request.approvalId !== payload.approvalId ||
      request.planId !== payload.planId ||
      request.planHash !== payload.planHash ||
      requestHash !== payload.requestHash ||
      expectedPlanHash !== request.planHash ||
      expectedSnapshot.snapshotHash !== request.snapshot.snapshotHash ||
      expectedSnapshot.snapshotId !== request.snapshot.snapshotId ||
      requestHash !== record.requestHash
    ) {
      return fail("request_integrity_failed", "Backtest request integrity verification failed.", {
        snapshotHash: record.snapshot.snapshotHash,
        symbol: record.symbol,
        timeframe: record.timeframe,
        barCount: record.snapshot.barCount,
      });
    }
    const approval = await store.getApproval(payload.approvalId);
    if (
      approval === null ||
      approval.status !== "approved" ||
      approval.operatorEmail !== record.operatorEmail ||
      approval.planId !== record.planId ||
      approval.planHash !== record.planHash ||
      approval.runId !== record.runId ||
      approval.backtestId !== record.id
    ) {
      return fail("approval_not_approved", "Approval is not reusable or still pending.", {
        outcome: "denied",
        status: "denied",
        snapshotHash: request.snapshot.snapshotHash,
        symbol: request.symbol,
        timeframe: request.timeframe,
        barCount: request.snapshot.barCount,
      });
    }

    if (await killSwitchPaused()) {
      return fail(
        "kill_switch_active",
        "Backtest cancelled because the global Kill Switch is enabled.",
        {
          ...cancelledExtras,
          snapshotHash: request.snapshot.snapshotHash,
          symbol: request.symbol,
          timeframe: request.timeframe,
          barCount: request.snapshot.barCount,
        },
      );
    }

    const nowRunning = safeIso(clock);
    let running;
    try {
      running = await store.markBacktestRunning({
        backtestId: payload.backtestId,
        approvalId: payload.approvalId,
        now: nowRunning,
      });
    } catch {
      running = null;
    }
    if (running === null) {
      const latestApproval = await store.getApproval(payload.approvalId);
      const code =
        latestApproval !== null &&
        (latestApproval.status === "consumed" ||
          latestApproval.status === "failed" ||
          latestApproval.status === "denied" ||
          latestApproval.status === "expired")
          ? "approval_not_approved"
          : "backtest_not_queued";
      return fail(code, "Backtest execution state transition was refused.", {
        outcome: "denied",
        status: "denied",
        snapshotHash: request.snapshot.snapshotHash,
        symbol: request.symbol,
        timeframe: request.timeframe,
        barCount: request.snapshot.barCount,
      });
    }
    await appendAudit({
      actor: `worker:${context.workerId}`,
      action: "quant.backtest.started",
      provider: null,
      outcome: "success",
      occurredAt: nowRunning,
      metadata: {
        ...baseMetadata,
        runId: request.runId,
        snapshotHash: request.snapshot.snapshotHash,
        symbol: request.symbol,
        timeframe: request.timeframe,
        barCount: request.snapshot.barCount,
        status: "started",
      },
    });

    let spoolResult: BacktestSpoolResult;
    try {
      spoolResult = await spool.run({
        backtestId: payload.backtestId,
        requestHash,
        request,
        shouldCancel: killSwitchPaused,
      });
    } catch (error) {
      const code =
        error instanceof BacktestSpoolError ? error.code : "sandbox_failed";
      const cancelled = code === "kill_switch_active";
      return fail(
        code,
        error instanceof Error ? error.message : "Backtest sandbox request failed.",
        {
          ...(cancelled ? cancelledExtras : {}),
          snapshotHash: request.snapshot.snapshotHash,
          symbol: request.symbol,
          timeframe: request.timeframe,
          barCount: request.snapshot.barCount,
        },
      );
    }
    if (spoolResult.status === "failed" || spoolResult.error !== null) {
      const failure = spoolResult.error ?? {
        code: "engine_error",
        message: "Backtest failed in the isolated sandbox.",
      };
      return fail(failure.code, failure.message, {
        snapshotHash: request.snapshot.snapshotHash,
        symbol: request.symbol,
        timeframe: request.timeframe,
        barCount: request.snapshot.barCount,
      });
    }
    const resultParsed = backtestResultSchema.safeParse(spoolResult.result);
    if (!resultParsed.success) {
      return fail("invalid_result", "Backtest result failed contract validation.", {
        snapshotHash: request.snapshot.snapshotHash,
        symbol: request.symbol,
        timeframe: request.timeframe,
        barCount: request.snapshot.barCount,
      });
    }
    const result = resultParsed.data;
    if (
      result.backtestId !== request.backtestId ||
      result.approvalId !== request.approvalId ||
      result.planId !== request.planId ||
      result.runId !== request.runId ||
      result.threadId !== request.threadId ||
      result.planHash !== request.planHash ||
      result.requestHash !== requestHash ||
      result.symbol !== request.symbol ||
      result.timeframe !== request.timeframe ||
      result.rangePreset !== request.rangePreset ||
      result.engine.name !== PINETS_ENGINE_NAME ||
      result.engine.version !== PINETS_ENGINE_VERSION ||
      result.engine.runtime !== BACKTEST_ENGINE_RUNTIME ||
      result.engine.contractVersion !== BACKTEST_ENGINE_CONTRACT_VERSION ||
      result.data.snapshotId !== request.snapshot.snapshotId ||
      result.data.snapshotHash !== request.snapshot.snapshotHash ||
      result.data.symbol !== request.symbol ||
      result.data.timeframe !== request.timeframe ||
      result.data.rangePreset !== request.rangePreset ||
      result.data.barCount !== request.snapshot.barCount ||
      result.data.earliestTimestampMs !== request.snapshot.earliestTimestampMs ||
      result.data.latestTimestampMs !== request.snapshot.latestTimestampMs
    ) {
      return fail("invalid_result", "Backtest result identity does not match the request.", {
        snapshotHash: request.snapshot.snapshotHash,
        symbol: request.symbol,
        timeframe: request.timeframe,
        barCount: request.snapshot.barCount,
      });
    }
    if (await killSwitchPaused()) {
      return fail(
        "kill_switch_active",
        "Backtest cancelled because the global Kill Switch is enabled.",
        {
          ...cancelledExtras,
          snapshotHash: request.snapshot.snapshotHash,
          symbol: request.symbol,
          timeframe: request.timeframe,
          barCount: request.snapshot.barCount,
        },
      );
    }
    const completedAt = safeIso(clock);
    let stored;
    try {
      stored = await store.markBacktestSucceeded({
        backtestId: payload.backtestId,
        result,
        now: completedAt,
      });
    } catch {
      stored = null;
    }
    if (stored === null) {
      return fail("backtest_not_running", "Backtest completion was refused by the store.", {
        snapshotHash: request.snapshot.snapshotHash,
        symbol: request.symbol,
        timeframe: request.timeframe,
        barCount: request.snapshot.barCount,
      });
    }
    const durationMs = Math.max(0, clock().getTime() - startedAtMs);
    await appendAudit({
      actor: `worker:${context.workerId}`,
      action: "quant.backtest.completed",
      provider: null,
      outcome: "success",
      occurredAt: completedAt,
      metadata: {
        ...baseMetadata,
        runId: request.runId,
        snapshotHash: request.snapshot.snapshotHash,
        symbol: request.symbol,
        timeframe: request.timeframe,
        barCount: request.snapshot.barCount,
        tradeCount: result.totalClosedTrades,
        engineVersion: result.engine.version,
        status: "completed",
        durationMs,
      },
    });
    logger.info(
      {
        service: "worker",
        event: "quant.backtest.completed",
        backtestId: payload.backtestId,
        engineVersion: result.engine.version,
        trades: result.trades.length,
        durationMs,
      },
      "backtest job completed",
    );
    return backtestJobResultSchema.parse({
      schemaVersion: 1,
      backtestId: payload.backtestId,
      approvalId: payload.approvalId,
      planHash: payload.planHash,
      requestHash: payload.requestHash,
      status: "succeeded",
    });
  };
}
