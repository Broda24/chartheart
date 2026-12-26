import { createHash, randomUUID } from "node:crypto";
import type {
  QuantApprovalRecord,
  QuantBacktestRecord,
  QuantBacktestSummaryRecord,
  QuantStrategyPlanRecord,
  QuantStrategyStore,
} from "@chartheart/db";
import {
  KILL_SWITCH_ACTIVE_CODE,
  KILL_SWITCH_ACTIVE_MESSAGE,
  MAX_BACKTEST_BARS,
  QUANT_APPROVAL_TTL_MS,
  QUANT_STRATEGY_DRAFT_TOOL_NAME,
  backtestRequestSchema,
  backtestResultSchema,
  computeBacktestRequestHash,
  computeBacktestSnapshotIdentity,
  computeQuantPlanHash,
  quantApprovalDecisionRequestSchema,
  quantApprovalSchema,
  quantBacktestSchema,
  quantBacktestSnapshotSchema,
  quantChartContextSchema,
  quantCostModelSchema,
  quantInitialCapitalSchema,
  quantStrategyDraftInputSchema,
  quantStrategyParametersSchema,
  quantStrategyPlanSchema,
  type AuditStore,
  type BacktestJobPayload,
  type BacktestRequest,
  type BacktestResult,
  type Logger,
  type QuantApproval,
  type QuantApprovalDecisionRequest,
  type QuantBacktest,
  type QuantChartContext,
  type QuantStrategyDraftInput,
  type QuantStrategyPlan,
} from "@chartheart/shared";
import type { MarketDataService } from "../marketdata/service.js";
import type { RunControl } from "../control.js";
import { QuantHttpError } from "./errors.js";

export const DEFAULT_STRATEGY_COST_MODEL = {
  commissionType: "percent" as const,
  commissionPercent: 0,
  slippageTicks: 0,
};

export const DEFAULT_STRATEGY_INITIAL_CAPITAL = "10000";

export interface QuantBacktestJobEnqueuer {
  (input: {
    readonly id: string;
    readonly payload: BacktestJobPayload;
  }): Promise<void>;
}

export interface QuantStrategyServiceOptions {
  readonly store: QuantStrategyStore;
  readonly auditStore: AuditStore;
  readonly clock: () => Date;
  readonly logger: Logger;
  readonly marketDataService?: MarketDataService;
  readonly enqueueBacktestJob?: QuantBacktestJobEnqueuer;
  readonly control?: RunControl;
}

export interface QuantStrategyDraftResult {
  readonly ok: boolean;
  readonly plan?: QuantStrategyPlan;
  readonly code?:
    | "invalid_arguments"
    | "dependency_unavailable"
    | "data_unavailable"
    | "unsupported_symbol"
    | "invalid_output"
    | "tool_failed";
  readonly message?: string;
}

function safeIso(clock: () => Date): string {
  const now = clock();
  const ms = now.getTime();
  return Number.isFinite(ms) ? now.toISOString() : new Date(0).toISOString();
}

export function hashApprovalSession(sessionId: string): string {
  return createHash("sha256")
    .update(`chartheart-approval-session:${sessionId}`, "utf8")
    .digest("hex");
}

function cleanMessage(message: string, maxLength = 300): string {
  return message.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function mapApproval(record: QuantApprovalRecord): QuantApproval {
  return quantApprovalSchema.parse({
    schemaVersion: 1,
    id: record.id,
    planId: record.planId,
    runId: record.runId,
    threadId: record.threadId,
    toolCallId: record.toolCallId,
    toolName: record.toolName,
    planHash: record.planHash,
    argsHash: record.argsHash,
    status: record.status,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    decidedAt: record.decidedAt,
    decidedBy: record.decidedBy,
    consumedAt: record.consumedAt,
    failureCode: record.failureCode,
    backtestId: record.backtestId,
  });
}

function snapshotSummaryFromRecord(
  record: Pick<
    QuantStrategyPlanRecord | QuantBacktestSummaryRecord,
    "snapshot"
  >,
) {
  const snapshot = record.snapshot;
  return {
    snapshotId: snapshot.snapshotId,
    snapshotHash: snapshot.snapshotHash,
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
    barCount: snapshot.barCount,
    earliestTimestampMs: snapshot.earliestTimestampMs,
    latestTimestampMs: snapshot.latestTimestampMs,
  };
}

function parseResult(
  raw: unknown,
  logger: Logger,
): BacktestResult | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const parsed = backtestResultSchema.safeParse(raw);
  if (!parsed.success) {
    logger.warn(
      {
        service: "app",
        event: "quant.backtest.invalid_persisted_result",
        issueCount: parsed.error.issues.length,
      },
      "persisted backtest result failed validation",
    );
    return null;
  }
  return parsed.data;
}

function mapBacktest(
  record: QuantBacktestSummaryRecord | QuantBacktestRecord,
  logger: Logger,
): QuantBacktest {
  return quantBacktestSchema.parse({
    schemaVersion: 1,
    id: record.id,
    approvalId: record.approvalId,
    planId: record.planId,
    runId: record.runId,
    threadId: record.threadId,
    status: record.status,
    planHash: record.planHash,
    requestHash: record.requestHash,
    symbol: record.symbol,
    timeframe: record.timeframe,
    rangePreset: record.rangePreset,
    parameters: record.parameters,
    costModel: record.costModel,
    initialCapital: record.initialCapital,
    snapshot: snapshotSummaryFromRecord(record),
    createdAt: record.createdAt,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    result: parseResult(record.result, logger),
    error:
      record.errorCode === null || record.errorMessage === null
        ? null
        : {
            code: record.errorCode,
            message: record.errorMessage,
          },
  });
}

export class QuantStrategyService {
  readonly #store: QuantStrategyStore;
  readonly #auditStore: AuditStore;
  readonly #clock: () => Date;
  readonly #logger: Logger;
  readonly #marketDataService: MarketDataService | undefined;
  readonly #enqueueBacktestJob: QuantBacktestJobEnqueuer | undefined;
  readonly #control: RunControl | undefined;

  constructor(options: QuantStrategyServiceOptions) {
    this.#store = options.store;
    this.#auditStore = options.auditStore;
    this.#clock = options.clock;
    this.#logger = options.logger;
    this.#marketDataService = options.marketDataService;
    this.#enqueueBacktestJob = options.enqueueBacktestJob;
    this.#control = options.control;
  }

  async #appendAudit(
    input: Parameters<AuditStore["append"]>[0],
  ): Promise<void> {
    try {
      await this.#auditStore.append(input);
    } catch (error) {
      this.#logger.error(
        {
          service: "app",
          event: "quant.strategy.audit_failed",
          action: input.action,
          errorName: error instanceof Error ? error.name : "Error",
        },
        "could not append Quant strategy audit event",
      );
    }
  }

  async #auditRejected(input: {
    readonly actor: string;
    readonly approval: QuantApprovalRecord | null;
    readonly failureCode: string;
    readonly approvalId?: string;
    readonly planId?: string;
    readonly runId?: string;
    readonly planHash?: string;
    readonly argsHash?: string;
    readonly backtestId?: string | null;
  }): Promise<void> {
    const occurredAt = safeIso(this.#clock);
    await this.#appendAudit({
      actor: input.actor,
      action: "quant.approval.rejected",
      provider: null,
      outcome: "denied",
      occurredAt,
      metadata: {
        failureCode: input.failureCode,
        ...(input.approval === null
          ? {}
          : {
              approvalId: input.approval.id,
              planId: input.approval.planId,
              runId: input.approval.runId,
              planHash: input.approval.planHash,
              argsHash: input.approval.argsHash,
              toolCallId: input.approval.toolCallId,
              toolName: input.approval.toolName,
              ...(input.approval.backtestId === null
                ? {}
                : { backtestId: input.approval.backtestId }),
            }),
        ...(input.approvalId === undefined
          ? {}
          : { approvalId: input.approvalId }),
        ...(input.planId === undefined ? {} : { planId: input.planId }),
        ...(input.runId === undefined ? {} : { runId: input.runId }),
        ...(input.planHash === undefined ? {} : { planHash: input.planHash }),
        ...(input.argsHash === undefined ? {} : { argsHash: input.argsHash }),
        ...(input.backtestId === undefined || input.backtestId === null
          ? {}
          : { backtestId: input.backtestId }),
      },
    });
  }

  async draftStrategy(input: {
    readonly actor: string;
    readonly operatorEmail: string;
    readonly sessionId: string;
    readonly threadId: string | null;
    readonly runId: string;
    readonly toolCallId: string;
    readonly argsHash: string;
    readonly provider: Parameters<AuditStore["append"]>[0]["provider"];
    readonly rawInput: QuantStrategyDraftInput;
    readonly chartContext: QuantChartContext | null;
  }): Promise<QuantStrategyDraftResult> {
    if (this.#control !== undefined && (await this.#control.isKillSwitchPaused())) {
      return {
        ok: false,
        code: "dependency_unavailable",
        message: KILL_SWITCH_ACTIVE_MESSAGE,
      };
    }
    const parsedInput = quantStrategyDraftInputSchema.safeParse(input.rawInput);
    if (!parsedInput.success) {
      return {
        ok: false,
        code: "invalid_arguments",
        message: "Strategy draft arguments failed validation.",
      };
    }
    const draft = parsedInput.data;
    const selection = quantChartContextSchema.safeParse({
      symbol: draft.symbol ?? input.chartContext?.symbol,
      timeframe: draft.timeframe ?? input.chartContext?.timeframe,
      rangePreset: draft.rangePreset ?? input.chartContext?.rangePreset,
    });
    if (!selection.success) {
      return {
        ok: false,
        code: "invalid_arguments",
        message:
          "Strategy draft requires a valid symbol, timeframe and range preset (or an active chart context).",
      };
    }
    if (this.#marketDataService === undefined) {
      return {
        ok: false,
        code: "dependency_unavailable",
        message:
          "Strategy snapshots are unavailable because the market data service is not configured.",
      };
    }
    let instrument;
    try {
      const resolved = await this.#marketDataService.resolveChartInstrument(
        selection.data.symbol,
      );
      if (!resolved.ok) {
        const unsupported = resolved.error.reason === "unsupported_symbol";
        return {
          ok: false,
          code: unsupported ? "unsupported_symbol" : "data_unavailable",
          message: resolved.error.message,
        };
      }
      instrument = resolved.instrument;
    } catch {
      return {
        ok: false,
        code: "data_unavailable",
        message: "The strategy symbol could not be resolved.",
      };
    }
    let lookup;
    try {
      lookup = await this.#marketDataService.getChartHistory(
        instrument,
        selection.data.timeframe,
        { rangePreset: selection.data.rangePreset },
      );
    } catch {
      return {
        ok: false,
        code: "data_unavailable",
        message: "The validated chart snapshot could not be loaded.",
      };
    }
    if (!lookup.ok) {
      return {
        ok: false,
        code:
          lookup.error.reason === "unsupported_symbol"
            ? "unsupported_symbol"
            : "data_unavailable",
        message: lookup.error.message,
      };
    }
    const history = lookup.history;
    if (
      history.status !== "ready" ||
      history.bars.length === 0 ||
      history.snapshotId === null ||
      history.snapshotHash === null
    ) {
      return {
        ok: false,
        code: "data_unavailable",
        message: `No validated ${selection.data.timeframe} bars were returned for ${selection.data.symbol}; no strategy plan was created.`,
      };
    }
    const bars = history.bars.slice(-MAX_BACKTEST_BARS);
    const firstBar = bars[0];
    const lastBar = bars[bars.length - 1];
    if (firstBar === undefined || lastBar === undefined) {
      return {
        ok: false,
        code: "data_unavailable",
        message: "The validated snapshot contained no usable bars.",
      };
    }
    const identity = computeBacktestSnapshotIdentity({
      symbol: history.symbol,
      timeframe: history.timeframe,
      rangePreset: selection.data.rangePreset,
      source: history.source,
      sourceLabel: history.sourceLabel,
      venue: history.venue,
      precision: history.precision,
      currency: history.currency,
      tickSize: history.tickSize,
      delayTier: history.delayTier,
      asOf: history.asOf,
      fetchedAt: history.fetchedAt,
      dataOrigin: history.dataOrigin,
      demoLabel: history.demoLabel,
      bars,
    });
    const snapshotParsed = quantBacktestSnapshotSchema.safeParse({
      snapshotId: identity.snapshotId,
      snapshotHash: identity.snapshotHash,
      symbol: history.symbol,
      timeframe: history.timeframe,
      rangePreset: selection.data.rangePreset,
      source: history.source,
      sourceLabel: history.sourceLabel,
      venue: history.venue,
      precision: history.precision,
      currency: history.currency,
      tickSize: history.tickSize,
      delayTier: history.delayTier,
      asOf: history.asOf,
      fetchedAt: history.fetchedAt,
      dataOrigin: history.dataOrigin,
      demoLabel: history.demoLabel,
      barCount: bars.length,
      earliestTimestampMs: firstBar.timestampMs,
      latestTimestampMs: lastBar.timestampMs,
      bars,
    });
    if (!snapshotParsed.success) {
      return {
        ok: false,
        code: "invalid_output",
        message: "The validated snapshot failed the backtest contract check.",
      };
    }
    const parameters = quantStrategyParametersSchema.parse(draft.parameters ?? {});
    const costModel = quantCostModelSchema.parse(
      draft.costModel ?? DEFAULT_STRATEGY_COST_MODEL,
    );
    const initialCapital = quantInitialCapitalSchema.parse(
      draft.initialCapital ?? DEFAULT_STRATEGY_INITIAL_CAPITAL,
    );
    const planHash = computeQuantPlanHash({
      code: draft.code,
      symbol: history.symbol,
      timeframe: history.timeframe,
      rangePreset: selection.data.rangePreset,
      snapshotId: snapshotParsed.data.snapshotId,
      snapshotHash: snapshotParsed.data.snapshotHash,
      parameters,
      costModel,
      initialCapital,
    });
    const planId = randomUUID();
    const approvalId = randomUUID();
    const createdAt = safeIso(this.#clock);
    const expiresAt = new Date(
      this.#clock().getTime() + QUANT_APPROVAL_TTL_MS,
    ).toISOString();
    const sessionHash = hashApprovalSession(input.sessionId);
    let stored;
    try {
      stored = await this.#store.createPlanWithApproval({
        plan: {
          id: planId,
          runId: input.runId,
          threadId: input.threadId,
          operatorEmail: input.operatorEmail,
          sessionHash,
          toolCallId: input.toolCallId,
          toolName: QUANT_STRATEGY_DRAFT_TOOL_NAME,
          title: draft.title,
          summary: draft.summary,
          code: draft.code,
          symbol: history.symbol,
          timeframe: history.timeframe,
          rangePreset: selection.data.rangePreset,
          planHash,
          argsHash: input.argsHash,
          parameters,
          costModel,
          initialCapital,
          snapshot: snapshotParsed.data,
          createdAt,
          createdBy: input.actor,
        },
        approval: {
          id: approvalId,
          planId,
          operatorEmail: input.operatorEmail,
          sessionHash,
          threadId: input.threadId,
          runId: input.runId,
          toolCallId: input.toolCallId,
          toolName: QUANT_STRATEGY_DRAFT_TOOL_NAME,
          planHash,
          argsHash: input.argsHash,
          createdAt,
          expiresAt,
        },
      });
    } catch (error) {
      this.#logger.error(
        {
          service: "app",
          event: "quant.strategy.persist_failed",
          errorName: error instanceof Error ? error.name : "Error",
        },
        "could not persist Quant strategy plan and approval request",
      );
      return {
        ok: false,
        code: "tool_failed",
        message: "The strategy plan and approval request could not be stored.",
      };
    }
    const plan = quantStrategyPlanSchema.parse({
      schemaVersion: 1,
      planId: stored.plan.id,
      runId: stored.plan.runId,
      threadId: stored.plan.threadId,
      toolCallId: stored.plan.toolCallId,
      toolName: QUANT_STRATEGY_DRAFT_TOOL_NAME,
      title: stored.plan.title,
      summary: stored.plan.summary,
      code: stored.plan.code,
      symbol: stored.plan.symbol,
      timeframe: stored.plan.timeframe,
      rangePreset: stored.plan.rangePreset,
      parameters: stored.plan.parameters,
      costModel: stored.plan.costModel,
      initialCapital: stored.plan.initialCapital,
      snapshot: snapshotSummaryFromRecord(stored.plan),
      planHash: stored.plan.planHash,
      argsHash: stored.plan.argsHash,
      createdAt: stored.plan.createdAt,
      approval: mapApproval(stored.approval),
    });
    await this.#appendAudit({
      actor: input.actor,
      action: "quant.approval.requested",
      provider: input.provider,
      outcome: "created",
      occurredAt: createdAt,
      metadata: {
        runId: input.runId,
        toolCallId: input.toolCallId,
        toolName: QUANT_STRATEGY_DRAFT_TOOL_NAME,
        argsHash: input.argsHash,
        planHash,
        planId,
        approvalId,
        snapshotHash: plan.snapshot.snapshotHash,
        symbol: plan.symbol,
        timeframe: plan.timeframe,
        barCount: plan.snapshot.barCount,
        codeChars: draft.code.length,
      },
    });
    return { ok: true, plan };
  }
  async listForThread(
    operatorEmail: string,
    threadId: string,
  ): Promise<{
    readonly approvals: QuantApproval[];
    readonly backtests: QuantBacktest[];
  }> {
    const nowIso = safeIso(this.#clock);
    const approvals = await this.#store.listApprovalsForThread(
      operatorEmail,
      threadId,
    );
    const resolvedApprovals: QuantApproval[] = [];
    for (const record of approvals) {
      let current = record;
      if (record.status === "pending" && Date.parse(record.expiresAt) <= Date.parse(nowIso)) {
        const expired = await this.#store.expireApproval(record.id, nowIso);
        if (expired !== null) {
          current = expired;
          await this.#appendAudit({
            actor: `admin:${operatorEmail}`,
            action: "quant.approval.expired",
            provider: null,
            outcome: "failed",
            occurredAt: nowIso,
            metadata: {
              approvalId: current.id,
              planId: current.planId,
              runId: current.runId,
              planHash: current.planHash,
              argsHash: current.argsHash,
              toolCallId: current.toolCallId,
              toolName: current.toolName,
              failureCode: "approval_expired",
              status: "failed",
            },
          });
        }
      }
      try {
        resolvedApprovals.push(mapApproval(current));
      } catch (error) {
        this.#logger.warn(
          {
            service: "app",
            event: "quant.approval.invalid_record",
            errorName: error instanceof Error ? error.name : "Error",
          },
          "skipped invalid persisted approval record",
        );
      }
    }
    const backtestRecords = await this.#store.listBacktestsForThread(
      operatorEmail,
      threadId,
    );
    const backtests: QuantBacktest[] = [];
    for (const record of backtestRecords) {
      try {
        backtests.push(mapBacktest(record, this.#logger));
      } catch (error) {
        this.#logger.warn(
          {
            service: "app",
            event: "quant.backtest.invalid_record",
            errorName: error instanceof Error ? error.name : "Error",
          },
          "skipped invalid persisted backtest record",
        );
      }
    }
    return { approvals: resolvedApprovals, backtests };
  }

  async #loadBoundApproval(input: {
    readonly actor: string;
    readonly operatorEmail: string;
    readonly sessionId: string;
    readonly approvalId: string;
  }): Promise<QuantApprovalRecord> {
    const record = await this.#store.getApproval(input.approvalId);
    if (record === null) {
      throw new QuantHttpError(404, "approval_not_found", "Approval request not found.");
    }
    if (record.operatorEmail !== input.operatorEmail) {
      await this.#auditRejected({
        actor: input.actor,
        approval: record,
        failureCode: "user_mismatch",
      });
      throw new QuantHttpError(
        403,
        "approval_binding_mismatch",
        "Approval request is bound to a different Admin user.",
      );
    }
    if (record.sessionHash !== hashApprovalSession(input.sessionId)) {
      await this.#auditRejected({
        actor: input.actor,
        approval: record,
        failureCode: "session_mismatch",
      });
      throw new QuantHttpError(
        403,
        "approval_binding_mismatch",
        "Approval request is bound to a different session.",
      );
    }
    return record;
  }

  async #expireIfNeeded(
    record: QuantApprovalRecord,
    actor: string,
  ): Promise<QuantApprovalRecord> {
    if (record.status !== "pending") {
      return record;
    }
    const nowMs = this.#clock().getTime();
    const expiresMs = Date.parse(record.expiresAt);
    if (!Number.isFinite(expiresMs) || nowMs < expiresMs) {
      return record;
    }
    const nowIso = new Date(nowMs).toISOString();
    const expired = await this.#store.expireApproval(record.id, nowIso);
    if (expired !== null) {
      await this.#appendAudit({
        actor,
        action: "quant.approval.expired",
        provider: null,
        outcome: "failed",
        occurredAt: nowIso,
        metadata: {
          approvalId: expired.id,
          planId: expired.planId,
          runId: expired.runId,
          planHash: expired.planHash,
          argsHash: expired.argsHash,
          toolCallId: expired.toolCallId,
          toolName: expired.toolName,
          failureCode: "approval_expired",
          status: "failed",
        },
      });
      return expired;
    }
    return (await this.#store.getApproval(record.id)) ?? record;
  }

  async getApprovalView(input: {
    readonly operatorEmail: string;
    readonly sessionId: string;
    readonly approvalId: string;
  }): Promise<{
    readonly approval: QuantApproval;
    readonly backtest: QuantBacktest | null;
  }> {
    const actor = `admin:${input.operatorEmail}`;
    const bound = await this.#loadBoundApproval({
      actor,
      operatorEmail: input.operatorEmail,
      sessionId: input.sessionId,
      approvalId: input.approvalId,
    });
    const record = await this.#expireIfNeeded(bound, actor);
    let backtest: QuantBacktest | null = null;
    if (record.backtestId !== null) {
      const found = await this.#store.getBacktest(record.backtestId);
      if (found !== null && found.operatorEmail === input.operatorEmail) {
        backtest = mapBacktest(found, this.#logger);
      }
    }
    return { approval: mapApproval(record), backtest };
  }

  async getBacktestView(input: {
    readonly operatorEmail: string;
    readonly backtestId: string;
  }): Promise<QuantBacktest> {
    const record = await this.#store.getBacktest(input.backtestId);
    if (record === null) {
      throw new QuantHttpError(404, "backtest_not_found", "Backtest not found.");
    }
    if (record.operatorEmail !== input.operatorEmail) {
      throw new QuantHttpError(
        403,
        "backtest_binding_mismatch",
        "Backtest is bound to a different Admin user.",
      );
    }
    return mapBacktest(record, this.#logger);
  }

  async decideApproval(input: {
    readonly actor: string;
    readonly operatorEmail: string;
    readonly sessionId: string;
    readonly approvalId: string;
    readonly decision: "approve" | "deny";
    readonly proof: QuantApprovalDecisionRequest;
  }): Promise<{
    readonly approval: QuantApproval;
    readonly backtest: QuantBacktest | null;
  }> {
    const proof = quantApprovalDecisionRequestSchema.parse(input.proof);
    const record = await this.#loadBoundApproval({
      actor: input.actor,
      operatorEmail: input.operatorEmail,
      sessionId: input.sessionId,
      approvalId: input.approvalId,
    });
    const proofChecks: readonly {
      readonly mismatch: boolean;
      readonly failureCode: string;
      readonly message: string;
    }[] = [
      {
        mismatch: record.planHash !== proof.planHash,
        failureCode: "plan_hash_mismatch",
        message: "Approval proof does not match the bound plan hash.",
      },
      {
        mismatch: record.argsHash !== proof.argsHash,
        failureCode: "args_hash_mismatch",
        message: "Approval proof does not match the bound tool arguments.",
      },
      {
        mismatch: record.runId !== proof.runId,
        failureCode: "run_mismatch",
        message: "Approval proof does not match the bound run.",
      },
      {
        mismatch: record.toolCallId !== proof.toolCallId,
        failureCode: "tool_call_mismatch",
        message: "Approval proof does not match the bound tool call.",
      },
    ];
    for (const check of proofChecks) {
      if (check.mismatch) {
        await this.#auditRejected({
          actor: input.actor,
          approval: record,
          failureCode: check.failureCode,
        });
        throw new QuantHttpError(403, "approval_binding_mismatch", check.message);
      }
    }
    const nowMs = this.#clock().getTime();
    const nowIso = new Date(nowMs).toISOString();
    const current = await this.#expireIfNeeded(record, input.actor);
    if (current.status === "pending" && nowMs >= Date.parse(current.expiresAt)) {
      await this.#auditRejected({
        actor: input.actor,
        approval: current,
        failureCode: "approval_expired",
      });
      throw new QuantHttpError(
        410,
        "approval_expired",
        "Approval expired before a decision was made. Request a fresh strategy draft.",
      );
    }
    if (current.status === "expired") {
      await this.#auditRejected({
        actor: input.actor,
        approval: current,
        failureCode: "approval_expired",
      });
      throw new QuantHttpError(
        410,
        "approval_expired",
        "Approval expired before a decision was made. Request a fresh strategy draft.",
      );
    }
    if (current.status === "denied") {
      await this.#auditRejected({
        actor: input.actor,
        approval: current,
        failureCode: "approval_denied",
      });
      throw new QuantHttpError(
        409,
        "approval_denied",
        "Approval was denied and cannot be reused.",
      );
    }
    if (current.status === "consumed") {
      await this.#auditRejected({
        actor: input.actor,
        approval: current,
        failureCode: "approval_used",
      });
      throw new QuantHttpError(
        409,
        "approval_consumed",
        "Approval was already consumed and cannot be reused.",
      );
    }
    if (current.status === "failed") {
      await this.#auditRejected({
        actor: input.actor,
        approval: current,
        failureCode: "approval_failed",
      });
      throw new QuantHttpError(
        409,
        "approval_failed",
        "Approval belongs to a failed backtest and cannot be reused.",
      );
    }
    if (current.status === "approved") {
      await this.#auditRejected({
        actor: input.actor,
        approval: current,
        failureCode: "approval_used",
      });
      throw new QuantHttpError(
        409,
        "approval_already_decided",
        "Approval was already approved and cannot be reused.",
      );
    }
    if (input.decision === "deny") {
      const denied = await this.#store.decideApproval({
        id: current.id,
        operatorEmail: input.operatorEmail,
        sessionHash: hashApprovalSession(input.sessionId),
        planHash: proof.planHash,
        argsHash: proof.argsHash,
        runId: proof.runId,
        toolCallId: proof.toolCallId,
        decision: "denied",
        now: nowIso,
        decidedBy: input.actor,
      });
      if (denied === null) {
        return this.#throwStateChanged(input.actor, current, "approval_state_changed");
      }
      await this.#appendAudit({
        actor: input.actor,
        action: "quant.approval.denied",
        provider: null,
        outcome: "denied",
        occurredAt: nowIso,
        metadata: {
          approvalId: denied.id,
          planId: denied.planId,
          runId: denied.runId,
          toolCallId: denied.toolCallId,
          toolName: denied.toolName,
          planHash: denied.planHash,
          argsHash: denied.argsHash,
          decision: "deny",
          status: "denied",
        },
      });
      return { approval: mapApproval(denied), backtest: null };
    }
    if (this.#control !== undefined && (await this.#control.isKillSwitchPaused())) {
      await this.#appendAudit({
        actor: input.actor,
        action: "quant.backtest.blocked",
        provider: null,
        outcome: "denied",
        occurredAt: nowIso,
        metadata: {
          approvalId: current.id,
          planId: current.planId,
          ...(current.backtestId === null
            ? {}
            : { backtestId: current.backtestId }),
          runId: current.runId,
          planHash: current.planHash,
          argsHash: current.argsHash,
          toolCallId: current.toolCallId,
          toolName: current.toolName,
          failureCode: KILL_SWITCH_ACTIVE_CODE,
          status: "denied",
        },
      });
      throw new QuantHttpError(
        423,
        KILL_SWITCH_ACTIVE_CODE,
        "The global Kill Switch is active. Backtests are paused; re-enable it manually and request a fresh approval.",
      );
    }
    if (this.#enqueueBacktestJob === undefined) {
      await this.#auditRejected({
        actor: input.actor,
        approval: current,
        failureCode: "queue_unavailable",
      });
      throw new QuantHttpError(
        503,
        "backtest_queue_unavailable",
        "The server backtest queue is not configured.",
      );
    }
    const plan = await this.#store.getPlan(current.planId);
    if (plan === null) {
      await this.#auditRejected({
        actor: input.actor,
        approval: current,
        failureCode: "plan_missing",
      });
      throw new QuantHttpError(
        500,
        "approval_plan_missing",
        "The strategy plan bound to this approval is missing.",
      );
    }
    const expectedPlanHash = computeQuantPlanHash({
      code: plan.code,
      symbol: plan.symbol,
      timeframe: plan.timeframe,
      rangePreset: plan.rangePreset,
      snapshotId: plan.snapshot.snapshotId,
      snapshotHash: plan.snapshot.snapshotHash,
      parameters: plan.parameters,
      costModel: plan.costModel,
      initialCapital: plan.initialCapital,
    });
    const expectedSnapshot = computeBacktestSnapshotIdentity({
      symbol: plan.snapshot.symbol,
      timeframe: plan.snapshot.timeframe,
      rangePreset: plan.snapshot.rangePreset,
      source: plan.snapshot.source,
      sourceLabel: plan.snapshot.sourceLabel,
      venue: plan.snapshot.venue,
      precision: plan.snapshot.precision,
      currency: plan.snapshot.currency,
      tickSize: plan.snapshot.tickSize,
      delayTier: plan.snapshot.delayTier,
      asOf: plan.snapshot.asOf,
      fetchedAt: plan.snapshot.fetchedAt,
      dataOrigin: plan.snapshot.dataOrigin,
      demoLabel: plan.snapshot.demoLabel,
      bars: plan.snapshot.bars,
    });
    if (
      expectedPlanHash !== current.planHash ||
      expectedPlanHash !== plan.planHash ||
      plan.argsHash !== current.argsHash ||
      expectedSnapshot.snapshotHash !== plan.snapshot.snapshotHash
    ) {
      await this.#auditRejected({
        actor: input.actor,
        approval: current,
        failureCode: "plan_integrity_mismatch",
      });
      throw new QuantHttpError(
        409,
        "plan_integrity_mismatch",
        "Stored strategy plan does not match the approved hash.",
      );
    }
    const backtestId = randomUUID();
    const requestParsed = backtestRequestSchema.safeParse({
      schemaVersion: 1,
      backtestId,
      approvalId: current.id,
      planId: plan.id,
      runId: current.runId,
      threadId: current.threadId,
      planHash: current.planHash,
      code: plan.code,
      parameters: plan.parameters,
      symbol: plan.symbol,
      timeframe: plan.timeframe,
      rangePreset: plan.rangePreset,
      initialCapital: plan.initialCapital,
      costModel: plan.costModel,
      snapshot: plan.snapshot,
    });
    if (!requestParsed.success) {
      await this.#auditRejected({
        actor: input.actor,
        approval: current,
        failureCode: "backtest_request_invalid",
      });
      throw new QuantHttpError(
        409,
        "backtest_request_invalid",
        "The approved backtest request failed contract validation.",
      );
    }
    const request: BacktestRequest = requestParsed.data;
    const requestHash = computeBacktestRequestHash(request);
    const approved = await this.#store.approveWithBacktest({
      id: current.id,
      operatorEmail: input.operatorEmail,
      sessionHash: hashApprovalSession(input.sessionId),
      planHash: proof.planHash,
      argsHash: proof.argsHash,
      runId: proof.runId,
      toolCallId: proof.toolCallId,
      now: nowIso,
      decidedBy: input.actor,
      backtest: {
        id: backtestId,
        planId: plan.id,
        approvalId: current.id,
        runId: current.runId,
        threadId: current.threadId,
        operatorEmail: input.operatorEmail,
        requestHash,
        request,
        createdAt: nowIso,
      },
    });
    if (approved === null) {
      const latest = (await this.#store.getApproval(current.id)) ?? current;
      if (latest.status === "pending") {
        await this.#expireIfNeeded(latest, input.actor);
      }
      return this.#throwStateChanged(input.actor, latest, "approval_state_changed");
    }
    const payload: BacktestJobPayload = {
      schemaVersion: 1,
      backtestId,
      approvalId: current.id,
      planId: plan.id,
      planHash: current.planHash,
      requestHash,
    };
    try {
      await this.#enqueueBacktestJob({ id: backtestId, payload });
    } catch (error) {
      this.#logger.error(
        {
          service: "app",
          event: "quant.backtest.enqueue_failed",
          backtestId,
          errorName: error instanceof Error ? error.name : "Error",
        },
        "could not enqueue backtest job",
      );
      await this.#store
        .markBacktestFailed({
          backtestId,
          approvalId: current.id,
          errorCode: "queue_failed",
          errorMessage:
            "The approved backtest could not be queued. Request a fresh draft and approval.",
          now: safeIso(this.#clock),
        })
        .catch(() => undefined);
      await this.#appendAudit({
        actor: input.actor,
        action: "quant.backtest.failed",
        provider: null,
        outcome: "failed",
        occurredAt: safeIso(this.#clock),
        metadata: {
          backtestId,
          approvalId: current.id,
          planId: plan.id,
          runId: current.runId,
          planHash: current.planHash,
          snapshotHash: plan.snapshot.snapshotHash,
          failureCode: "queue_failed",
          status: "failed",
        },
      });
      throw new QuantHttpError(
        503,
        "backtest_queue_failed",
        "The approved backtest could not be queued. Request a fresh strategy draft.",
      );
    }
    await this.#appendAudit({
      actor: input.actor,
      action: "quant.approval.approved",
      provider: null,
      outcome: "success",
      occurredAt: nowIso,
      metadata: {
        approvalId: approved.approval.id,
        planId: approved.approval.planId,
        backtestId,
        runId: approved.approval.runId,
        toolCallId: approved.approval.toolCallId,
        toolName: approved.approval.toolName,
        planHash: approved.approval.planHash,
        argsHash: approved.approval.argsHash,
        snapshotHash: plan.snapshot.snapshotHash,
        symbol: plan.symbol,
        timeframe: plan.timeframe,
        barCount: plan.snapshot.barCount,
        decision: "approve",
        status: "started",
      },
    });
    await this.#appendAudit({
      actor: input.actor,
      action: "quant.backtest.queued",
      provider: null,
      outcome: "created",
      occurredAt: nowIso,
      metadata: {
        backtestId,
        approvalId: current.id,
        planId: plan.id,
        runId: current.runId,
        planHash: current.planHash,
        snapshotHash: plan.snapshot.snapshotHash,
        symbol: plan.symbol,
        timeframe: plan.timeframe,
        barCount: plan.snapshot.barCount,
        status: "started",
      },
    });
    return {
      approval: mapApproval(approved.approval),
      backtest: mapBacktest(approved.backtest, this.#logger),
    };
  }

  async #throwStateChanged(
    actor: string,
    record: QuantApprovalRecord,
    failureCode: string,
  ): Promise<never> {
    await this.#auditRejected({
      actor,
      approval: record,
      failureCode,
    });
    if (record.status === "expired") {
      throw new QuantHttpError(
        410,
        "approval_expired",
        "Approval expired before a decision was made. Request a fresh strategy draft.",
      );
    }
    if (record.status === "denied") {
      throw new QuantHttpError(409, "approval_denied", "Approval was denied and cannot be reused.");
    }
    throw new QuantHttpError(
      409,
      "approval_state_changed",
      "Approval is no longer pending and cannot be reused.",
    );
  }
}

export function createQuantStrategyAuditMessage(code: string): string {
  return cleanMessage(`Quant strategy action rejected (${code}).`, 200);
}
