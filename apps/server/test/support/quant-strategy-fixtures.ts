/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles */
import type {
  ApprovalBindingInput,
  ApproveWithBacktestInput,
  DecideApprovalInput,
  MarkBacktestFailedInput,
  MarkBacktestRunningInput,
  MarkBacktestSucceededInput,
  QuantApprovalRecord,
  QuantBacktestRecord,
  QuantBacktestSummaryRecord,
  QuantStrategyPlanRecord,
  QuantStrategyStore,
} from "@chartheart/db";
import type {
  BacktestRequest,
  BacktestResult,
} from "@chartheart/shared";

export interface MemoryQuantStrategyStore extends QuantStrategyStore {
  snapshotPlans(): readonly QuantStrategyPlanRecord[];
  snapshotApprovals(): readonly QuantApprovalRecord[];
  snapshotBacktests(): readonly QuantBacktestRecord[];
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function summaryFromRequest(request: BacktestRequest): QuantBacktestSummaryRecord["snapshot"] {
  return {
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
  };
}

function summaryFromRecord(record: QuantBacktestRecord): QuantBacktestSummaryRecord {
  return clone({
    id: record.id,
    planId: record.planId,
    approvalId: record.approvalId,
    runId: record.runId,
    threadId: record.threadId,
    operatorEmail: record.operatorEmail,
    status: record.status,
    planHash: record.planHash,
    requestHash: record.requestHash,
    symbol: record.symbol,
    timeframe: record.timeframe,
    rangePreset: record.rangePreset,
    parameters: record.parameters,
    costModel: record.costModel,
    initialCapital: record.initialCapital,
    snapshot: record.snapshot,
    createdAt: record.createdAt,
    startedAt: record.startedAt,
    completedAt: record.completedAt,
    result: record.result,
    errorCode: record.errorCode,
    errorMessage: record.errorMessage,
  });
}

export function createMemoryQuantStrategyStore(): MemoryQuantStrategyStore {
  const plans = new Map<string, QuantStrategyPlanRecord>();
  const approvals = new Map<string, QuantApprovalRecord>();
  const backtests = new Map<string, QuantBacktestRecord>();

  const approvalWithBacktest = (
    record: QuantApprovalRecord,
  ): QuantApprovalRecord => {
    const backtest = [...backtests.values()].find(
      (entry) => entry.approvalId === record.id,
    );
    return { ...record, backtestId: backtest?.id ?? null };
  };

  const bindingsMatch = (
    record: QuantApprovalRecord,
    input: ApprovalBindingInput,
  ): boolean =>
    record.operatorEmail === input.operatorEmail &&
    record.sessionHash === input.sessionHash &&
    record.planHash === input.planHash &&
    record.argsHash === input.argsHash &&
    record.runId === input.runId &&
    record.toolCallId === input.toolCallId;

  const buildBacktestRecord = (input: ApproveWithBacktestInput["backtest"]): QuantBacktestRecord => ({
    id: input.id,
    planId: input.planId,
    approvalId: input.approvalId,
    runId: input.runId,
    threadId: input.threadId,
    operatorEmail: input.operatorEmail,
    status: "queued",
    planHash: input.request.planHash,
    requestHash: input.requestHash,
    symbol: input.request.symbol,
    timeframe: input.request.timeframe,
    rangePreset: input.request.rangePreset,
    parameters: clone(input.request.parameters),
    costModel: clone(input.request.costModel),
    initialCapital: input.request.initialCapital,
    snapshot: summaryFromRequest(input.request),
    createdAt: input.createdAt,
    startedAt: null,
    completedAt: null,
    result: null,
    errorCode: null,
    errorMessage: null,
    request: clone(input.request),
    updatedAt: input.createdAt,
  });

  return {
    async createPlanWithApproval(input) {
      const plan: QuantStrategyPlanRecord = {
        ...clone(input.plan),
        parameters: clone(input.plan.parameters),
        costModel: clone(input.plan.costModel),
        snapshot: clone(input.plan.snapshot),
      };
      if (plans.has(plan.id)) {
        throw new Error("duplicate plan");
      }
      const approval: QuantApprovalRecord = {
        id: input.approval.id,
        planId: input.approval.planId,
        operatorEmail: input.approval.operatorEmail,
        sessionHash: input.approval.sessionHash,
        threadId: input.approval.threadId,
        runId: input.approval.runId,
        toolCallId: input.approval.toolCallId,
        toolName: input.approval.toolName,
        planHash: input.approval.planHash,
        argsHash: input.approval.argsHash,
        status: "pending",
        createdAt: input.approval.createdAt,
        expiresAt: input.approval.expiresAt,
        decidedAt: null,
        decidedBy: null,
        consumedAt: null,
        failureCode: null,
        updatedAt: input.approval.createdAt,
        backtestId: null,
      };
      plans.set(plan.id, clone(plan));
      approvals.set(approval.id, approval);
      return {
        plan: clone(plan),
        approval: approvalWithBacktest(approval),
      };
    },

    async getPlan(id) {
      const plan = plans.get(id);
      return plan === undefined ? null : clone(plan);
    },

    async getApproval(id) {
      const approval = approvals.get(id);
      return approval === undefined
        ? null
        : approvalWithBacktest(clone(approval));
    },

    async listApprovalsForThread(operatorEmail, threadId, limit = 50) {
      return [...approvals.values()]
        .filter(
          (entry) =>
            entry.operatorEmail === operatorEmail &&
            entry.threadId === threadId,
        )
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .slice(0, limit)
        .map((entry) => approvalWithBacktest(clone(entry)));
    },

    async listBacktestsForThread(operatorEmail, threadId, limit = 50) {
      return [...backtests.values()]
        .filter(
          (entry) =>
            entry.operatorEmail === operatorEmail &&
            entry.threadId === threadId,
        )
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .slice(0, limit)
        .map((entry) => summaryFromRecord(clone(entry)));
    },

    async expireApproval(id, now) {
      const record = approvals.get(id);
      if (
        record === undefined ||
        record.status !== "pending" ||
        Date.parse(record.expiresAt) > Date.parse(now)
      ) {
        return null;
      }
      const updated: QuantApprovalRecord = {
        ...record,
        status: "expired",
        updatedAt: now,
      };
      approvals.set(id, updated);
      return approvalWithBacktest(clone(updated));
    },

    async decideApproval(input: DecideApprovalInput) {
      const record = approvals.get(input.id);
      if (
        record === undefined ||
        record.status !== "pending" ||
        Date.parse(record.expiresAt) <= Date.parse(input.now) ||
        !bindingsMatch(record, input)
      ) {
        return null;
      }
      const updated: QuantApprovalRecord = {
        ...record,
        status: input.decision,
        decidedAt: input.now,
        decidedBy: input.decidedBy,
        updatedAt: input.now,
      };
      approvals.set(input.id, updated);
      return approvalWithBacktest(clone(updated));
    },

    async approveWithBacktest(input: ApproveWithBacktestInput) {
      const existing = approvals.get(input.id);
      if (
        existing === undefined ||
        existing.status !== "pending" ||
        Date.parse(existing.expiresAt) <= Date.parse(input.now) ||
        !bindingsMatch(existing, input)
      ) {
        return null;
      }
      if (
        [...backtests.values()].some(
          (entry) => entry.approvalId === input.id,
        )
      ) {
        return null;
      }
      const updatedApproval: QuantApprovalRecord = {
        ...existing,
        status: "approved",
        decidedAt: input.now,
        decidedBy: input.decidedBy,
        updatedAt: input.now,
      };
      const backtest = buildBacktestRecord(input.backtest);
      approvals.set(input.id, updatedApproval);
      backtests.set(backtest.id, backtest);
      return {
        approval: approvalWithBacktest(clone(updatedApproval)),
        backtest: summaryFromRecord(clone(backtest)),
      };
    },

    async markBacktestRunning(input: MarkBacktestRunningInput) {
      const backtest = backtests.get(input.backtestId);
      if (backtest === undefined || backtest.status !== "queued") {
        return null;
      }
      const approval = approvals.get(input.approvalId);
      if (approval === undefined || approval.status !== "approved") {
        return null;
      }
      const nextBacktest: QuantBacktestRecord = {
        ...backtest,
        status: "running",
        startedAt: input.now,
        updatedAt: input.now,
      };
      const nextApproval: QuantApprovalRecord = {
        ...approval,
        status: "consumed",
        consumedAt: input.now,
        updatedAt: input.now,
      };
      backtests.set(input.backtestId, nextBacktest);
      approvals.set(input.approvalId, nextApproval);
      return {
        approval: approvalWithBacktest(clone(nextApproval)),
        backtest: summaryFromRecord(clone(nextBacktest)),
      };
    },

    async markBacktestSucceeded(input: MarkBacktestSucceededInput) {
      const backtest = backtests.get(input.backtestId);
      if (backtest === undefined || backtest.status !== "running") {
        return null;
      }
      const result: BacktestResult = clone(input.result);
      const updated: QuantBacktestRecord = {
        ...backtest,
        status: "succeeded",
        result,
        errorCode: null,
        errorMessage: null,
        completedAt: input.now,
        updatedAt: input.now,
      };
      backtests.set(input.backtestId, updated);
      return clone(updated);
    },

    async markBacktestFailed(input: MarkBacktestFailedInput) {
      const backtest = backtests.get(input.backtestId);
      if (
        backtest === undefined ||
        (backtest.status !== "queued" && backtest.status !== "running")
      ) {
        return null;
      }
      const updated: QuantBacktestRecord = {
        ...backtest,
        status: "failed",
        errorCode: input.errorCode,
        errorMessage: input.errorMessage,
        completedAt: input.now,
        updatedAt: input.now,
      };
      backtests.set(input.backtestId, updated);
      const approval = approvals.get(input.approvalId);
      if (
        approval !== undefined &&
        (approval.status === "approved" || approval.status === "consumed")
      ) {
        approvals.set(input.approvalId, {
          ...approval,
          status: "failed",
          failureCode: input.errorCode,
          updatedAt: input.now,
        });
      }
      return clone(updated);
    },

    async getBacktest(id) {
      const record = backtests.get(id);
      return record === undefined ? null : clone(record);
    },

    snapshotPlans() {
      return [...plans.values()].map((entry) => clone(entry));
    },
    snapshotApprovals() {
      return [...approvals.values()].map((entry) =>
        approvalWithBacktest(clone(entry)),
      );
    },
    snapshotBacktests() {
      return [...backtests.values()].map((entry) => clone(entry));
    },
  };
}

export function createCapturingBacktestEnqueuer() {
  const jobs: Array<{
    readonly id: string;
    readonly payload: Record<string, unknown>;
  }> = [];
  return {
    jobs,
    enqueue: async ({
      id,
      payload,
    }: {
      readonly id: string;
      readonly payload: Record<string, unknown>;
    }): Promise<void> => {
      jobs.push({ id, payload: clone(payload) });
    },
  };
}
