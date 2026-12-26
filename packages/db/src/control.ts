import type { Pool, PoolClient } from "pg";
import {
  providerIdSchema,
  type CancelledBacktestRecord,
  type ControlStore,
  type KillSwitchState,
  type ProviderControlState,
  type ProviderId,
} from "@chartheart/shared";
import { insertAuditEvent } from "./audit.js";

interface KillSwitchRow {
  paused: boolean;
  updated_at: Date | string;
  updated_by: string;
}

interface ProviderControlRow {
  provider: string;
  disabled: boolean;
  updated_at: Date | string;
  updated_by: string;
}

interface CancelledBacktestRow {
  id: string;
  approval_id: string;
  plan_id: string;
  run_id: string;
  plan_hash: string;
  snapshot_hash: string;
  symbol: string;
  timeframe: string;
  bar_count: number;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapKillSwitchRow(row: KillSwitchRow): KillSwitchState {
  return {
    paused: row.paused,
    updatedAt: toIso(row.updated_at),
    updatedBy: row.updated_by,
  };
}

function mapProviderControlRow(row: ProviderControlRow): ProviderControlState {
  return {
    provider: providerIdSchema.parse(row.provider),
    disabled: row.disabled,
    updatedAt: toIso(row.updated_at),
    updatedBy: row.updated_by,
  };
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

export function createPostgresControlStore(pool: Pool): ControlStore {
  return Object.freeze({
    async getKillSwitch(): Promise<KillSwitchState> {
      const result = await pool.query<KillSwitchRow>(
        `SELECT paused, updated_at, updated_by
         FROM kill_switch_state
         WHERE id = 1`,
      );
      const row = result.rows[0];
      if (row === undefined) {
        return {
          paused: false,
          updatedAt: new Date(0).toISOString(),
          updatedBy: "system",
        };
      }
      return mapKillSwitchRow(row);
    },

    async setKillSwitch(input: {
      readonly paused: boolean;
      readonly updatedBy: string;
      readonly now: string;
    }): Promise<KillSwitchState> {
      const result = await pool.query<KillSwitchRow>(
        `INSERT INTO kill_switch_state (id, paused, updated_at, updated_by)
         VALUES (1, $1, $2, $3)
         ON CONFLICT (id) DO UPDATE
         SET paused = EXCLUDED.paused,
             updated_at = EXCLUDED.updated_at,
             updated_by = EXCLUDED.updated_by
         RETURNING paused, updated_at, updated_by`,
        [input.paused, input.now, input.updatedBy],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("Postgres did not return the updated Kill Switch state");
      }
      return mapKillSwitchRow(row);
    },

    async listProviderControls(): Promise<readonly ProviderControlState[]> {
      const result = await pool.query<ProviderControlRow>(
        `SELECT provider, disabled, updated_at, updated_by
         FROM provider_controls
         ORDER BY provider ASC`,
      );
      return result.rows.map(mapProviderControlRow);
    },

    async setProviderDisabled(input: {
      readonly provider: ProviderId;
      readonly disabled: boolean;
      readonly updatedBy: string;
      readonly now: string;
    }): Promise<ProviderControlState> {
      const provider = providerIdSchema.parse(input.provider);
      const result = await pool.query<ProviderControlRow>(
        `INSERT INTO provider_controls (provider, disabled, updated_at, updated_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (provider) DO UPDATE
         SET disabled = EXCLUDED.disabled,
             updated_at = EXCLUDED.updated_at,
             updated_by = EXCLUDED.updated_by
         RETURNING provider, disabled, updated_at, updated_by`,
        [provider, input.disabled, input.now, input.updatedBy],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("Postgres did not return the updated provider control");
      }
      return mapProviderControlRow(row);
    },

    async isKillSwitchPaused(): Promise<boolean> {
      const result = await pool.query<{ paused: boolean }>(
        "SELECT paused FROM kill_switch_state WHERE id = 1",
      );
      return result.rows[0]?.paused === true;
    },

    async isProviderDisabled(provider: ProviderId): Promise<boolean> {
      const parsed = providerIdSchema.parse(provider);
      const result = await pool.query<{ disabled: boolean }>(
        "SELECT disabled FROM provider_controls WHERE provider = $1",
        [parsed],
      );
      return result.rows[0]?.disabled === true;
    },
  });
}

async function cancelBacktestsWithClient(
  client: PoolClient,
  now: string,
): Promise<CancelledBacktestRecord[]> {
  const rows = await client.query<CancelledBacktestRow>(
    `SELECT id,
            approval_id,
            plan_id,
            run_id,
            request->>'planHash' AS plan_hash,
            request->'snapshot'->>'snapshotHash' AS snapshot_hash,
            request->>'symbol' AS symbol,
            request->>'timeframe' AS timeframe,
            (request->'snapshot'->>'barCount')::integer AS bar_count
     FROM quant_backtests
     WHERE status IN ('queued', 'running')
     ORDER BY created_at ASC, id ASC
     FOR UPDATE`,
  );
  if (rows.rows.length === 0) {
    return [];
  }
  const records: CancelledBacktestRecord[] = rows.rows.map((row) => ({
    backtestId: row.id,
    approvalId: row.approval_id,
    planId: row.plan_id,
    runId: row.run_id,
    planHash: row.plan_hash,
    snapshotHash: row.snapshot_hash,
    symbol: row.symbol,
    timeframe: row.timeframe,
    barCount: row.bar_count,
  }));
  const backtestIds = records.map((record) => record.backtestId);
  const approvalIds = records.map((record) => record.approvalId);
  const errorMessage =
    "Backtest cancelled because the global Kill Switch is enabled. Request a fresh strategy draft and approval after re-enabling.";
  await client.query(
    `UPDATE quant_backtests
     SET status = 'failed',
         error_code = 'kill_switch_active',
         error_message = $2,
         completed_at = $3,
         updated_at = $3
     WHERE id = ANY($1::uuid[])
       AND status IN ('queued', 'running')`,
    [backtestIds, errorMessage, now],
  );
  await client.query(
    `UPDATE quant_approvals
     SET status = 'failed',
         failure_code = 'kill_switch_active',
         updated_at = $2
     WHERE id = ANY($1::uuid[])
       AND status IN ('approved', 'consumed')`,
    [approvalIds, now],
  );
  await client.query(
    `UPDATE jobs
     SET status = 'failed',
         last_error = 'kill_switch_active',
         locked_at = NULL,
         locked_by = NULL,
         completed_at = $2,
         updated_at = $2
     WHERE type = 'backtest_run'
       AND status IN ('queued', 'running')
       AND payload->>'backtestId' = ANY($1::text[])`,
    [backtestIds, now],
  );
  return records;
}

/**
 * Best-effort cancellation of queued/running backtests when the global Kill
 * Switch is enabled. Rows become terminal failed with an explicit
 * `kill_switch_active` error code; approvals are marked failed so a fresh
 * approval is required after re-enabling.
 */
export async function cancelBacktestsForKillSwitch(
  pool: Pool,
  now: string,
): Promise<CancelledBacktestRecord[]> {
  return withTransaction(pool, (client) =>
    cancelBacktestsWithClient(client, now),
  );
}

export interface ApplyKillSwitchInput {
  readonly paused: boolean;
  readonly actor: string;
  readonly now: string;
}

export interface ApplyKillSwitchResult {
  readonly state: KillSwitchState;
  readonly cancelledBacktests: readonly CancelledBacktestRecord[];
}

/**
 * Transactional Kill Switch transition used by the CLI: persists the state,
 * cancels queued/running backtests when pausing, and appends the transition
 * plus cancellation audit events.
 */
export async function applyKillSwitch(
  pool: Pool,
  input: ApplyKillSwitchInput,
): Promise<ApplyKillSwitchResult> {
  return withTransaction(pool, async (client) => {
    const stateResult = await client.query<KillSwitchRow>(
      `INSERT INTO kill_switch_state (id, paused, updated_at, updated_by)
       VALUES (1, $1, $2, $3)
       ON CONFLICT (id) DO UPDATE
       SET paused = EXCLUDED.paused,
           updated_at = EXCLUDED.updated_at,
           updated_by = EXCLUDED.updated_by
       RETURNING paused, updated_at, updated_by`,
      [input.paused, input.now, input.actor],
    );
    const stateRow = stateResult.rows[0];
    if (stateRow === undefined) {
      throw new Error("Postgres did not return the updated Kill Switch state");
    }
    const state = mapKillSwitchRow(stateRow);
    const cancelledBacktests = input.paused
      ? await cancelBacktestsWithClient(client, input.now)
      : [];
    await insertAuditEvent(client, {
      actor: input.actor,
      action: input.paused ? "kill_switch.enabled" : "kill_switch.disabled",
      provider: null,
      outcome: input.paused ? "enabled" : "disabled",
      occurredAt: input.now,
      metadata: {
        state: input.paused ? "enabled" : "disabled",
        reason: "manual",
        ...(input.paused
          ? { cancelledBacktests: cancelledBacktests.length }
          : {}),
      },
    });
    for (const record of cancelledBacktests) {
      await insertAuditEvent(client, {
        actor: input.actor,
        action: "quant.backtest.cancelled",
        provider: null,
        outcome: "cancelled",
        occurredAt: input.now,
        metadata: {
          backtestId: record.backtestId,
          approvalId: record.approvalId,
          planId: record.planId,
          runId: record.runId,
          planHash: record.planHash,
          snapshotHash: record.snapshotHash,
          symbol: record.symbol,
          timeframe: record.timeframe,
          barCount: record.barCount,
          failureCode: "kill_switch_active",
          status: "aborted",
        },
      });
    }
    return { state, cancelledBacktests };
  });
}
