import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  AUDIT_ACTIONS,
  AUDIT_EXPORT_MAX_EVENTS,
  AUDIT_QUERY_MAX_LIMIT,
  AUDIT_RETENTION_MAX_DAYS,
  AUDIT_RETENTION_MIN_DAYS,
  auditCategoryForAction,
  auditEventInputSchema,
  auditEventRecordSchema,
  type AuditEventInput,
  type AuditEventRecord,
  type AuditQueryFilters,
  type AuditQueryStore,
  type AuditStore,
} from "@chartheart/shared";

function queryWith(
  executor: Pool | PoolClient,
  text: string,
  values: readonly unknown[],
): Promise<unknown> {
  return (executor as Pool).query(text, [...values]);
}

export async function insertAuditEvent(
  executor: Pool | PoolClient,
  input: AuditEventInput,
): Promise<void> {
  const parsed = auditEventInputSchema.parse(input);
  await queryWith(
    executor,
    `INSERT INTO audit_events (
       id, occurred_at, actor, action, provider, outcome, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      randomUUID(),
      parsed.occurredAt,
      parsed.actor,
      parsed.action,
      parsed.provider,
      parsed.outcome,
      JSON.stringify(parsed.metadata ?? {}),
    ],
  );
}

/**
 * Insert-only Postgres Audit Log repository. The returned store intentionally
 * exposes no update or delete methods; the database trigger additionally blocks
 * UPDATE/DELETE on audit_events.
 */
export function createPostgresAuditStore(pool: Pool): AuditStore {
  return Object.freeze({
    async append(input: AuditEventInput): Promise<void> {
      await insertAuditEvent(pool, input);
    },
  });
}

interface AuditRow {
  id: string;
  occurred_at: Date | string;
  actor: string;
  action: string;
  provider: string | null;
  outcome: string;
  metadata: unknown;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapAuditRow(row: AuditRow): AuditEventRecord {
  return auditEventRecordSchema.parse({
    id: row.id,
    actor: row.actor,
    action: row.action,
    provider: row.provider,
    outcome: row.outcome,
    occurredAt: toIso(row.occurred_at),
    metadata: row.metadata ?? {},
  });
}

interface WhereClause {
  readonly text: string;
  readonly values: unknown[];
}

function buildWhere(filters: AuditQueryFilters): WhereClause {
  const clauses: string[] = [];
  const values: unknown[] = [];
  const add = (clause: string, value: unknown): void => {
    values.push(value);
    clauses.push(clause.replace("$?", `$${String(values.length)}`));
  };

  if (filters.category !== undefined) {
    const actions = AUDIT_ACTIONS.filter(
      (action) => auditCategoryForAction(action) === filters.category,
    );
    if (actions.length === 0) {
      clauses.push("false");
    } else {
      add("action = ANY($?::text[])", actions);
    }
  }
  if (filters.action !== undefined) {
    add("action = $?", filters.action);
  }
  if (filters.provider !== undefined) {
    add("provider = $?", filters.provider);
  }
  if (filters.outcome !== undefined) {
    add("outcome = $?", filters.outcome);
  }
  if (filters.from !== undefined) {
    add("occurred_at >= $?::timestamptz", filters.from);
  }
  if (filters.to !== undefined) {
    add("occurred_at <= $?::timestamptz", filters.to);
  }
  return {
    text: clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`,
    values,
  };
}

const AUDIT_COLUMNS = `
  id, occurred_at, actor, action, provider, outcome, metadata
`;

/**
 * Read-only query/export repository for the Audit Log. It exposes no update or
 * delete operations.
 */
export function createPostgresAuditQueryStore(pool: Pool): AuditQueryStore {
  return Object.freeze({
    async list(
      filters: AuditQueryFilters,
      limit: number,
      offset: number,
    ): Promise<{
      readonly events: readonly AuditEventRecord[];
      readonly total: number;
    }> {
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > AUDIT_QUERY_MAX_LIMIT
      ) {
        throw new Error(`Audit query limit must be between 1 and ${String(AUDIT_QUERY_MAX_LIMIT)}`);
      }
      if (!Number.isInteger(offset) || offset < 0) {
        throw new Error("Audit query offset must be a non-negative integer");
      }
      const where = buildWhere(filters);
      const countResult = await pool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM audit_events ${where.text}`,
        where.values,
      );
      const total = Number.parseInt(countResult.rows[0]?.total ?? "0", 10);
      const rows = await pool.query<AuditRow>(
        `SELECT ${AUDIT_COLUMNS}
         FROM audit_events
         ${where.text}
         ORDER BY occurred_at DESC, id DESC
         LIMIT $${String(where.values.length + 1)}
         OFFSET $${String(where.values.length + 2)}`,
        [...where.values, limit, offset],
      );
      return {
        events: rows.rows.map(mapAuditRow),
        total: Number.isFinite(total) ? total : 0,
      };
    },

    async exportEvents(
      filters: AuditQueryFilters,
      limit: number,
    ): Promise<{
      readonly events: readonly AuditEventRecord[];
      readonly truncated: boolean;
    }> {
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > AUDIT_EXPORT_MAX_EVENTS
      ) {
        throw new Error(
          `Audit export limit must be between 1 and ${String(AUDIT_EXPORT_MAX_EVENTS)}`,
        );
      }
      const where = buildWhere(filters);
      const rows = await pool.query<AuditRow>(
        `SELECT ${AUDIT_COLUMNS}
         FROM audit_events
         ${where.text}
         ORDER BY occurred_at DESC, id DESC
         LIMIT $${String(where.values.length + 1)}`,
        [...where.values, limit + 1],
      );
      const truncated = rows.rows.length > limit;
      return {
        events: rows.rows.slice(0, limit).map(mapAuditRow),
        truncated,
      };
    },
  });
}

/**
 * Controlled retention path: calls the database function that temporarily
 * enables the retention delete flag for the duration of the transaction. The
 * ordinary UPDATE/DELETE trigger remains active for every other statement.
 */
export async function pruneAuditEvents(
  pool: Pool,
  cutoff: string,
): Promise<number> {
  const cutoffMs = Date.parse(cutoff);
  if (!Number.isFinite(cutoffMs)) {
    throw new Error("Audit retention cutoff must be a valid ISO timestamp");
  }
  const result = await pool.query<{ deleted: number }>(
    "SELECT chartheart_prune_audit_events($1::timestamptz) AS deleted",
    [new Date(cutoffMs).toISOString()],
  );
  const deleted = result.rows[0]?.deleted ?? 0;
  return typeof deleted === "number" && Number.isFinite(deleted)
    ? Math.max(0, Math.trunc(deleted))
    : 0;
}

export interface RunAuditRetentionOptions {
  readonly days: number;
  readonly now: Date | string;
  readonly actor: string;
  readonly auditStore?: AuditStore;
}

export interface AuditRetentionResult {
  readonly retentionDays: number;
  readonly cutoff: string;
  readonly prunedCount: number;
}

export async function runAuditRetention(
  pool: Pool,
  options: RunAuditRetentionOptions,
): Promise<AuditRetentionResult> {
  const days = options.days;
  if (
    !Number.isInteger(days) ||
    days < AUDIT_RETENTION_MIN_DAYS ||
    days > AUDIT_RETENTION_MAX_DAYS
  ) {
    throw new Error(
      `Audit retention days must be an integer between ${String(AUDIT_RETENTION_MIN_DAYS)} and ${String(AUDIT_RETENTION_MAX_DAYS)}`,
    );
  }
  const nowMs = new Date(options.now).getTime();
  if (!Number.isFinite(nowMs)) {
    throw new Error("Audit retention clock returned an invalid timestamp");
  }
  const nowIso = new Date(nowMs).toISOString();
  const cutoff = new Date(nowMs - days * 86_400_000).toISOString();
  const prunedCount = await pruneAuditEvents(pool, cutoff);
  const auditStore = options.auditStore ?? createPostgresAuditStore(pool);
  await auditStore.append({
    actor: options.actor,
    action: "audit.retention.pruned",
    provider: null,
    outcome: "pruned",
    occurredAt: nowIso,
    metadata: {
      retentionDays: days,
      cutoff,
      prunedCount,
      reason: "retention_window",
    },
  });
  return { retentionDays: days, cutoff, prunedCount };
}
