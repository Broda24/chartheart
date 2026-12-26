import type { Pool, PoolClient } from "pg";
import type {
  BacktestRequest,
  BacktestResult,
  QuantApprovalStatus,
  QuantBacktestSnapshot,
  QuantBacktestSnapshotSummary,
  QuantBacktestStatus,
  QuantCostModel,
  QuantStrategyParameters,
} from "@chartheart/shared";

export interface QuantStrategyPlanRecord {
  readonly id: string;
  readonly runId: string;
  readonly threadId: string | null;
  readonly operatorEmail: string;
  readonly sessionHash: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly title: string;
  readonly summary: string;
  readonly code: string;
  readonly symbol: string;
  readonly timeframe: string;
  readonly rangePreset: string;
  readonly planHash: string;
  readonly argsHash: string;
  readonly parameters: QuantStrategyParameters;
  readonly costModel: QuantCostModel;
  readonly initialCapital: string;
  readonly snapshot: QuantBacktestSnapshot;
  readonly createdAt: string;
  readonly createdBy: string;
}

export interface QuantApprovalRecord {
  readonly id: string;
  readonly planId: string;
  readonly operatorEmail: string;
  readonly sessionHash: string;
  readonly threadId: string | null;
  readonly runId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly planHash: string;
  readonly argsHash: string;
  readonly status: QuantApprovalStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly consumedAt: string | null;
  readonly failureCode: string | null;
  readonly updatedAt: string;
  readonly backtestId: string | null;
}

export interface QuantBacktestSummaryRecord {
  readonly id: string;
  readonly planId: string;
  readonly approvalId: string;
  readonly runId: string;
  readonly threadId: string | null;
  readonly operatorEmail: string;
  readonly status: QuantBacktestStatus;
  readonly planHash: string;
  readonly requestHash: string;
  readonly symbol: string;
  readonly timeframe: string;
  readonly rangePreset: string;
  readonly parameters: QuantStrategyParameters;
  readonly costModel: QuantCostModel;
  readonly initialCapital: string;
  readonly snapshot: QuantBacktestSnapshotSummary;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly result: BacktestResult | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

export interface QuantBacktestRecord extends QuantBacktestSummaryRecord {
  readonly request: BacktestRequest;
  readonly updatedAt: string;
}

export interface CreateQuantStrategyPlanInput {
  readonly id: string;
  readonly runId: string;
  readonly threadId: string | null;
  readonly operatorEmail: string;
  readonly sessionHash: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly title: string;
  readonly summary: string;
  readonly code: string;
  readonly symbol: string;
  readonly timeframe: string;
  readonly rangePreset: string;
  readonly planHash: string;
  readonly argsHash: string;
  readonly parameters: QuantStrategyParameters;
  readonly costModel: QuantCostModel;
  readonly initialCapital: string;
  readonly snapshot: QuantBacktestSnapshot;
  readonly createdAt: string;
  readonly createdBy: string;
}

export interface CreateQuantApprovalInput {
  readonly id: string;
  readonly planId: string;
  readonly operatorEmail: string;
  readonly sessionHash: string;
  readonly threadId: string | null;
  readonly runId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly planHash: string;
  readonly argsHash: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface ApprovalBindingInput {
  readonly id: string;
  readonly operatorEmail: string;
  readonly sessionHash: string;
  readonly planHash: string;
  readonly argsHash: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly now: string;
  readonly decidedBy: string;
}

export interface DecideApprovalInput extends ApprovalBindingInput {
  readonly decision: "approved" | "denied";
}

export interface CreateBacktestInput {
  readonly id: string;
  readonly planId: string;
  readonly approvalId: string;
  readonly runId: string;
  readonly threadId: string | null;
  readonly operatorEmail: string;
  readonly requestHash: string;
  readonly request: BacktestRequest;
  readonly createdAt: string;
}

export interface ApproveWithBacktestInput extends ApprovalBindingInput {
  readonly backtest: CreateBacktestInput;
}

export interface MarkBacktestRunningInput {
  readonly backtestId: string;
  readonly approvalId: string;
  readonly now: string;
}

export interface MarkBacktestSucceededInput {
  readonly backtestId: string;
  readonly result: BacktestResult;
  readonly now: string;
}

export interface MarkBacktestFailedInput {
  readonly backtestId: string;
  readonly approvalId: string;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly now: string;
}

export interface QuantStrategyStore {
  createPlanWithApproval(input: {
    readonly plan: CreateQuantStrategyPlanInput;
    readonly approval: CreateQuantApprovalInput;
  }): Promise<{
    readonly plan: QuantStrategyPlanRecord;
    readonly approval: QuantApprovalRecord;
  }>;
  getPlan(id: string): Promise<QuantStrategyPlanRecord | null>;
  getApproval(id: string): Promise<QuantApprovalRecord | null>;
  listApprovalsForThread(
    operatorEmail: string,
    threadId: string,
    limit?: number,
  ): Promise<QuantApprovalRecord[]>;
  listBacktestsForThread(
    operatorEmail: string,
    threadId: string,
    limit?: number,
  ): Promise<QuantBacktestSummaryRecord[]>;
  expireApproval(id: string, now: string): Promise<QuantApprovalRecord | null>;
  decideApproval(
    input: DecideApprovalInput,
  ): Promise<QuantApprovalRecord | null>;
  approveWithBacktest(
    input: ApproveWithBacktestInput,
  ): Promise<{
    readonly approval: QuantApprovalRecord;
    readonly backtest: QuantBacktestSummaryRecord;
  } | null>;
  markBacktestRunning(
    input: MarkBacktestRunningInput,
  ): Promise<{
    readonly approval: QuantApprovalRecord;
    readonly backtest: QuantBacktestSummaryRecord;
  } | null>;
  markBacktestSucceeded(
    input: MarkBacktestSucceededInput,
  ): Promise<QuantBacktestRecord | null>;
  markBacktestFailed(
    input: MarkBacktestFailedInput,
  ): Promise<QuantBacktestRecord | null>;
  getBacktest(id: string): Promise<QuantBacktestRecord | null>;
}

interface PlanRow {
  id: string;
  run_id: string;
  thread_id: string | null;
  operator_email: string;
  session_hash: string;
  tool_call_id: string;
  tool_name: string;
  title: string;
  summary: string;
  code: string;
  symbol: string;
  timeframe: string;
  range_preset: string;
  plan_hash: string;
  args_hash: string;
  parameters: unknown;
  cost_model: unknown;
  initial_capital: string;
  snapshot: unknown;
  created_at: Date | string;
  created_by: string;
}

interface ApprovalRow {
  id: string;
  plan_id: string;
  operator_email: string;
  session_hash: string;
  thread_id: string | null;
  run_id: string;
  tool_call_id: string;
  tool_name: string;
  plan_hash: string;
  args_hash: string;
  status: string;
  created_at: Date | string;
  expires_at: Date | string;
  decided_at: Date | string | null;
  decided_by: string | null;
  consumed_at: Date | string | null;
  failure_code: string | null;
  updated_at: Date | string;
  backtest_id?: string | null;
}

interface BacktestRow {
  id: string;
  plan_id: string;
  approval_id: string;
  run_id: string;
  thread_id: string | null;
  operator_email: string;
  status: string;
  request_hash: string;
  request: unknown;
  result: unknown;
  error_code: string | null;
  error_message: string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  updated_at: Date | string;
}

interface BacktestSummaryRow {
  id: string;
  plan_id: string;
  approval_id: string;
  run_id: string;
  thread_id: string | null;
  operator_email: string;
  status: string;
  request_hash: string;
  request_summary: unknown;
  result: unknown;
  error_code: string | null;
  error_message: string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toIsoOrNull(value: Date | string | null): string | null {
  return value === null ? null : toIso(value);
}

const PLAN_COLUMNS = `
  id, run_id, thread_id, operator_email, session_hash, tool_call_id,
  tool_name, title, summary, code, symbol, timeframe, range_preset,
  plan_hash, args_hash, parameters, cost_model, initial_capital, snapshot,
  created_at, created_by
`;

const APPROVAL_COLUMNS = `
  a.id, a.plan_id, a.operator_email, a.session_hash, a.thread_id, a.run_id,
  a.tool_call_id, a.tool_name, a.plan_hash, a.args_hash, a.status,
  a.created_at, a.expires_at, a.decided_at, a.decided_by, a.consumed_at,
  a.failure_code, a.updated_at, b.id AS backtest_id
`;

const BACKTEST_COLUMNS = `
  id, plan_id, approval_id, run_id, thread_id, operator_email, status,
  request_hash, request, result, error_code, error_message, created_at,
  started_at, completed_at, updated_at
`;

const BACKTEST_SUMMARY_COLUMNS = `
  b.id, b.plan_id, b.approval_id, b.run_id, b.thread_id, b.operator_email,
  b.status, b.request_hash,
  (b.request - 'snapshot') || jsonb_build_object('snapshot', (b.request -> 'snapshot') - 'bars') AS request_summary,
  b.result, b.error_code, b.error_message, b.created_at, b.started_at,
  b.completed_at
`;

function mapPlanRow(row: PlanRow): QuantStrategyPlanRecord {
  return {
    id: row.id,
    runId: row.run_id,
    threadId: row.thread_id,
    operatorEmail: row.operator_email,
    sessionHash: row.session_hash,
    toolCallId: row.tool_call_id,
    toolName: row.tool_name,
    title: row.title,
    summary: row.summary,
    code: row.code,
    symbol: row.symbol,
    timeframe: row.timeframe,
    rangePreset: row.range_preset,
    planHash: row.plan_hash,
    argsHash: row.args_hash,
    parameters: row.parameters as QuantStrategyParameters,
    costModel: row.cost_model as QuantCostModel,
    initialCapital: row.initial_capital,
    snapshot: row.snapshot as QuantBacktestSnapshot,
    createdAt: toIso(row.created_at),
    createdBy: row.created_by,
  };
}

function mapApprovalRow(row: ApprovalRow): QuantApprovalRecord {
  return {
    id: row.id,
    planId: row.plan_id,
    operatorEmail: row.operator_email,
    sessionHash: row.session_hash,
    threadId: row.thread_id,
    runId: row.run_id,
    toolCallId: row.tool_call_id,
    toolName: row.tool_name,
    planHash: row.plan_hash,
    argsHash: row.args_hash,
    status: row.status as QuantApprovalStatus,
    createdAt: toIso(row.created_at),
    expiresAt: toIso(row.expires_at),
    decidedAt: toIsoOrNull(row.decided_at),
    decidedBy: row.decided_by,
    consumedAt: toIsoOrNull(row.consumed_at),
    failureCode: row.failure_code,
    updatedAt: toIso(row.updated_at),
    backtestId: row.backtest_id ?? null,
  };
}

type BacktestRequestSummary = Omit<BacktestRequest, "snapshot"> & {
  readonly snapshot: QuantBacktestSnapshotSummary;
};

function summaryFromRequest(request: BacktestRequestSummary | BacktestRequest): QuantBacktestSummaryRecord["snapshot"] {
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

function mapBacktestSummary(
  row: BacktestSummaryRow,
): QuantBacktestSummaryRecord {
  const request = row.request_summary as BacktestRequestSummary;
  return {
    id: row.id,
    planId: row.plan_id,
    approvalId: row.approval_id,
    runId: row.run_id,
    threadId: row.thread_id,
    operatorEmail: row.operator_email,
    status: row.status as QuantBacktestStatus,
    planHash: request.planHash,
    requestHash: row.request_hash,
    symbol: request.symbol,
    timeframe: request.timeframe,
    rangePreset: request.rangePreset,
    parameters: request.parameters,
    costModel: request.costModel,
    initialCapital: request.initialCapital,
    snapshot: summaryFromRequest(request),
    createdAt: toIso(row.created_at),
    startedAt: toIsoOrNull(row.started_at),
    completedAt: toIsoOrNull(row.completed_at),
    result: row.result as BacktestResult | null,
    errorCode: row.error_code,
    errorMessage: row.error_message,
  };
}

function mapBacktestRow(row: BacktestRow): QuantBacktestRecord {
  const request = row.request as BacktestRequest;
  return {
    ...mapBacktestSummary({
      id: row.id,
      plan_id: row.plan_id,
      approval_id: row.approval_id,
      run_id: row.run_id,
      thread_id: row.thread_id,
      operator_email: row.operator_email,
      status: row.status,
      request_hash: row.request_hash,
      request_summary: request,
      result: row.result,
      error_code: row.error_code,
      error_message: row.error_message,
      created_at: row.created_at,
      started_at: row.started_at,
      completed_at: row.completed_at,
    }),
    request,
    updatedAt: toIso(row.updated_at),
  };
}

function approvalSelectWithBacktest(whereClause: string): string {
  return `SELECT ${APPROVAL_COLUMNS}
          FROM quant_approvals a
          LEFT JOIN quant_backtests b ON b.approval_id = a.id
          WHERE ${whereClause}`;
}

async function withTransaction<T>(
  pool: Pool,
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function createPostgresQuantStrategyStore(
  pool: Pool,
): QuantStrategyStore {
  return {
    async createPlanWithApproval(input) {
      return withTransaction(pool, async (client) => {
        const planResult = await client.query<PlanRow>(
          `INSERT INTO quant_strategy_plans (
             id, run_id, thread_id, operator_email, session_hash, tool_call_id,
             tool_name, title, summary, code, symbol, timeframe, range_preset,
             plan_hash, args_hash, parameters, cost_model, initial_capital,
             snapshot, created_at, created_by
           )
           VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11, $12, $13,
             $14, $15, $16::jsonb, $17::jsonb, $18,
             $19::jsonb, $20, $21
           )
           RETURNING ${PLAN_COLUMNS}`,
          [
            input.plan.id,
            input.plan.runId,
            input.plan.threadId,
            input.plan.operatorEmail,
            input.plan.sessionHash,
            input.plan.toolCallId,
            input.plan.toolName,
            input.plan.title,
            input.plan.summary,
            input.plan.code,
            input.plan.symbol,
            input.plan.timeframe,
            input.plan.rangePreset,
            input.plan.planHash,
            input.plan.argsHash,
            JSON.stringify(input.plan.parameters),
            JSON.stringify(input.plan.costModel),
            input.plan.initialCapital,
            JSON.stringify(input.plan.snapshot),
            input.plan.createdAt,
            input.plan.createdBy,
          ],
        );
        const planRow = planResult.rows[0];
        if (planRow === undefined) {
          throw new Error("Quant strategy plan insert returned no row");
        }
        const approvalResult = await client.query<ApprovalRow>(
          `INSERT INTO quant_approvals (
             id, plan_id, operator_email, session_hash, thread_id, run_id,
             tool_call_id, tool_name, plan_hash, args_hash, status, created_at,
             expires_at, decided_at, decided_by, consumed_at, failure_code,
             updated_at
           )
           VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, 'pending', $11,
             $12, NULL, NULL, NULL, NULL,
             $11
           )
           RETURNING ${APPROVAL_COLUMNS.replaceAll("a.", "").replace(", b.id AS backtest_id", ", NULL::uuid AS backtest_id")}`,
          [
            input.approval.id,
            input.approval.planId,
            input.approval.operatorEmail,
            input.approval.sessionHash,
            input.approval.threadId,
            input.approval.runId,
            input.approval.toolCallId,
            input.approval.toolName,
            input.approval.planHash,
            input.approval.argsHash,
            input.approval.createdAt,
            input.approval.expiresAt,
          ],
        );
        const approvalRow = approvalResult.rows[0];
        if (approvalRow === undefined) {
          throw new Error("Quant approval insert returned no row");
        }
        return {
          plan: mapPlanRow(planRow),
          approval: mapApprovalRow({ ...approvalRow, backtest_id: null }),
        };
      });
    },

    async getPlan(id) {
      const result = await pool.query<PlanRow>(
        `SELECT ${PLAN_COLUMNS} FROM quant_strategy_plans WHERE id = $1`,
        [id],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapPlanRow(row);
    },

    async getApproval(id) {
      const result = await pool.query<ApprovalRow>(
        approvalSelectWithBacktest("a.id = $1"),
        [id],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapApprovalRow(row);
    },

    async listApprovalsForThread(operatorEmail, threadId, limit = 50) {
      const result = await pool.query<ApprovalRow>(
        `${approvalSelectWithBacktest(
          "a.operator_email = $1 AND a.thread_id = $2",
        )}
         ORDER BY a.created_at DESC
         LIMIT $3`,
        [operatorEmail, threadId, Math.max(1, Math.min(50, limit))],
      );
      return result.rows.map(mapApprovalRow);
    },

    async listBacktestsForThread(operatorEmail, threadId, limit = 50) {
      const result = await pool.query<BacktestSummaryRow>(
        `SELECT ${BACKTEST_SUMMARY_COLUMNS}
         FROM quant_backtests b
         WHERE b.operator_email = $1 AND b.thread_id = $2
         ORDER BY b.created_at DESC
         LIMIT $3`,
        [operatorEmail, threadId, Math.max(1, Math.min(50, limit))],
      );
      return result.rows.map(mapBacktestSummary);
    },

    async expireApproval(id, now) {
      const result = await pool.query<ApprovalRow>(
        `WITH updated AS (
           UPDATE quant_approvals
           SET status = 'expired', updated_at = $2
           WHERE id = $1 AND status = 'pending' AND expires_at <= $2
           RETURNING *
         )
         SELECT ${APPROVAL_COLUMNS.replaceAll("a.", "updated.").replace(", b.id AS backtest_id", ", NULL::uuid AS backtest_id")}
         FROM updated`,
        [id, now],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapApprovalRow({ ...row, backtest_id: null });
    },

    async decideApproval(input) {
      const result = await pool.query<ApprovalRow>(
        `WITH updated AS (
           UPDATE quant_approvals
           SET status = $8,
               decided_at = $9,
               decided_by = $10,
               updated_at = $9
           WHERE id = $1
             AND status = 'pending'
             AND expires_at > $9
             AND operator_email = $2
             AND session_hash = $3
             AND plan_hash = $4
             AND args_hash = $5
             AND run_id = $6
             AND tool_call_id = $7
           RETURNING *
         )
         SELECT ${APPROVAL_COLUMNS.replaceAll("a.", "updated.").replace(", b.id AS backtest_id", ", b.id AS backtest_id")}
         FROM updated
         LEFT JOIN quant_backtests b ON b.approval_id = updated.id`,
        [
          input.id,
          input.operatorEmail,
          input.sessionHash,
          input.planHash,
          input.argsHash,
          input.runId,
          input.toolCallId,
          input.decision,
          input.now,
          input.decidedBy,
        ],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapApprovalRow(row);
    },

    async approveWithBacktest(input) {
      return withTransaction(pool, async (client) => {
        const approvalResult = await client.query<ApprovalRow>(
          `WITH updated AS (
             UPDATE quant_approvals
             SET status = 'approved',
                 decided_at = $8,
                 decided_by = $9,
                 updated_at = $8
             WHERE id = $1
               AND status = 'pending'
               AND expires_at > $8
               AND operator_email = $2
               AND session_hash = $3
               AND plan_hash = $4
               AND args_hash = $5
               AND run_id = $6
               AND tool_call_id = $7
             RETURNING *
           )
           SELECT ${APPROVAL_COLUMNS.replaceAll("a.", "updated.").replace(", b.id AS backtest_id", ", NULL::uuid AS backtest_id")}
           FROM updated
           LEFT JOIN quant_backtests b ON b.approval_id = updated.id`,
          [
            input.id,
            input.operatorEmail,
            input.sessionHash,
            input.planHash,
            input.argsHash,
            input.runId,
            input.toolCallId,
            input.now,
            input.decidedBy,
          ],
        );
        const approvalRow = approvalResult.rows[0];
        if (approvalRow === undefined) {
          return null;
        }
        const backtestInput = input.backtest;
        const backtestResult = await client.query<BacktestSummaryRow>(
          `WITH inserted AS (
             INSERT INTO quant_backtests (
               id, plan_id, approval_id, run_id, thread_id, operator_email,
               status, request_hash, request, result, error_code, error_message,
               created_at, started_at, completed_at, updated_at
             )
             VALUES (
               $1, $2, $3, $4, $5, $6,
               'queued', $7, $8::jsonb, NULL, NULL, NULL,
               $9, NULL, NULL, $9
             )
             RETURNING *
           )
           SELECT ${BACKTEST_SUMMARY_COLUMNS.replaceAll("b.", "inserted.")}
           FROM inserted`,
          [
            backtestInput.id,
            backtestInput.planId,
            backtestInput.approvalId,
            backtestInput.runId,
            backtestInput.threadId,
            backtestInput.operatorEmail,
            backtestInput.requestHash,
            JSON.stringify(backtestInput.request),
            backtestInput.createdAt,
          ],
        );
        const backtestRow = backtestResult.rows[0];
        if (backtestRow === undefined) {
          throw new Error("Quant backtest insert returned no row");
        }
        return {
          approval: mapApprovalRow({
            ...approvalRow,
            backtest_id: backtestInput.id,
          }),
          backtest: mapBacktestSummary(backtestRow),
        };
      });
    },

    async markBacktestRunning(input) {
      return withTransaction(pool, async (client) => {
        const backtestResult = await client.query<BacktestRow>(
          `UPDATE quant_backtests
           SET status = 'running', started_at = $2, updated_at = $2
           WHERE id = $1 AND status = 'queued'
           RETURNING ${BACKTEST_COLUMNS}`,
          [input.backtestId, input.now],
        );
        const backtestRow = backtestResult.rows[0];
        if (backtestRow === undefined) {
          return null;
        }
        const approvalResult = await client.query<ApprovalRow>(
          `WITH updated AS (
             UPDATE quant_approvals
             SET status = 'consumed', consumed_at = $2, updated_at = $2
             WHERE id = $1 AND status = 'approved'
             RETURNING *
           )
           SELECT ${APPROVAL_COLUMNS.replaceAll("a.", "updated.").replace(", b.id AS backtest_id", ", b.id AS backtest_id")}
           FROM updated
           LEFT JOIN quant_backtests b ON b.approval_id = updated.id`,
          [input.approvalId, input.now],
        );
        const approvalRow = approvalResult.rows[0];
        if (approvalRow === undefined) {
          throw new Error("Approval was not approved when starting backtest");
        }
        const request = backtestRow.request as BacktestRequest;
        const summaryRequest: BacktestRequestSummary = {
          ...request,
          snapshot: summaryFromRequest(request),
        };
        return {
          approval: mapApprovalRow({
            ...approvalRow,
            backtest_id: input.backtestId,
          }),
          backtest: mapBacktestSummary({
            id: backtestRow.id,
            plan_id: backtestRow.plan_id,
            approval_id: backtestRow.approval_id,
            run_id: backtestRow.run_id,
            thread_id: backtestRow.thread_id,
            operator_email: backtestRow.operator_email,
            status: backtestRow.status,
            request_hash: backtestRow.request_hash,
            request_summary: summaryRequest,
            result: backtestRow.result,
            error_code: backtestRow.error_code,
            error_message: backtestRow.error_message,
            created_at: backtestRow.created_at,
            started_at: backtestRow.started_at,
            completed_at: backtestRow.completed_at,
          }),
        };
      });
    },

    async markBacktestSucceeded(input) {
      const result = await pool.query<BacktestRow>(
        `UPDATE quant_backtests
         SET status = 'succeeded',
             result = $2::jsonb,
             error_code = NULL,
             error_message = NULL,
             completed_at = $3,
             updated_at = $3
         WHERE id = $1 AND status = 'running'
         RETURNING ${BACKTEST_COLUMNS}`,
        [input.backtestId, JSON.stringify(input.result), input.now],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapBacktestRow(row);
    },

    async markBacktestFailed(input) {
      const result = await pool.query<BacktestRow>(
        `UPDATE quant_backtests
         SET status = 'failed',
             error_code = $2,
             error_message = $3,
             completed_at = $4,
             updated_at = $4
         WHERE id = $1 AND status IN ('queued', 'running')
         RETURNING ${BACKTEST_COLUMNS}`,
        [input.backtestId, input.errorCode, input.errorMessage, input.now],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      await pool.query(
        `UPDATE quant_approvals
         SET status = 'failed', failure_code = $2, updated_at = $3
         WHERE id = $1 AND status IN ('approved', 'consumed')`,
        [input.approvalId, input.errorCode, input.now],
      );
      return mapBacktestRow(row);
    },

    async getBacktest(id) {
      const result = await pool.query<BacktestRow>(
        `SELECT ${BACKTEST_COLUMNS} FROM quant_backtests WHERE id = $1`,
        [id],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapBacktestRow(row);
    },
  };
}
