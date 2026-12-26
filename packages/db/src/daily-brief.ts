import type { Pool } from "pg";

export interface QuantDailyBriefRecord {
  readonly snapshotHash: string;
  readonly runId: string;
  readonly snapshot: unknown;
  readonly revision: number;
  readonly provider: string;
  readonly providerLabel: string;
  readonly model: string;
  readonly mode: string;
  readonly local: boolean;
  readonly status: string;
  readonly title: string;
  readonly markdown: string;
  readonly citations: unknown;
  readonly gaps: unknown;
  readonly toolCalls: unknown;
  readonly durationMs: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly replacedAt: string | null;
  readonly updatedBy: string;
}

export interface SaveQuantDailyBriefInput {
  readonly snapshotHash: string;
  readonly runId: string;
  readonly snapshot: unknown;
  readonly provider: string;
  readonly providerLabel: string;
  readonly model: string;
  readonly mode: string;
  readonly local: boolean;
  readonly status: "ready";
  readonly title: string;
  readonly markdown: string;
  readonly citations: unknown;
  readonly gaps: unknown;
  readonly toolCalls: unknown;
  readonly durationMs: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly now: string;
  readonly updatedBy: string;
}

export interface QuantDailyBriefSaveResult {
  readonly record: QuantDailyBriefRecord;
  readonly outcome: "created" | "replaced";
}

export interface QuantDailyBriefStore {
  getBySnapshotHash(
    snapshotHash: string,
  ): Promise<QuantDailyBriefRecord | null>;
  save(input: SaveQuantDailyBriefInput): Promise<QuantDailyBriefSaveResult>;
}

interface DailyBriefRow {
  snapshot_hash: string;
  run_id: string;
  snapshot: unknown;
  revision: number;
  provider: string;
  provider_label: string;
  model: string;
  mode: string;
  local: boolean;
  status: string;
  title: string;
  markdown: string;
  citations: unknown;
  gaps: unknown;
  tool_calls: unknown;
  duration_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
  created_at: Date | string;
  updated_at: Date | string;
  replaced_at: Date | string | null;
  updated_by: string;
}

const COLUMNS = `
  snapshot_hash,
  run_id,
  snapshot,
  revision,
  provider,
  provider_label,
  model,
  mode,
  local,
  status,
  title,
  markdown,
  citations,
  gaps,
  tool_calls,
  duration_ms,
  input_tokens,
  output_tokens,
  created_at,
  updated_at,
  replaced_at,
  updated_by
`;

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function mapRow(row: DailyBriefRow): QuantDailyBriefRecord {
  return {
    snapshotHash: row.snapshot_hash,
    runId: row.run_id,
    snapshot: row.snapshot,
    revision: row.revision,
    provider: row.provider,
    providerLabel: row.provider_label,
    model: row.model,
    mode: row.mode,
    local: row.local,
    status: row.status,
    title: row.title,
    markdown: row.markdown,
    citations: row.citations,
    gaps: row.gaps,
    toolCalls: row.tool_calls,
    durationMs: row.duration_ms,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    replacedAt: row.replaced_at === null ? null : toIso(row.replaced_at),
    updatedBy: row.updated_by,
  };
}

/**
 * One active brief per validated Market Pulse snapshot content hash.
 * Regeneration replaces that row atomically, increments `revision` and keeps
 * the original `created_at`; the previous run remains in the append-only
 * Audit Log metadata (without brief content).
 */
export function createPostgresQuantDailyBriefStore(
  pool: Pool,
): QuantDailyBriefStore {
  return {
    async getBySnapshotHash(
      snapshotHash: string,
    ): Promise<QuantDailyBriefRecord | null> {
      const result = await pool.query<DailyBriefRow>(
        `SELECT ${COLUMNS}
         FROM quant_daily_briefs
         WHERE snapshot_hash = $1`,
        [snapshotHash],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapRow(row);
    },

    async save(
      input: SaveQuantDailyBriefInput,
    ): Promise<QuantDailyBriefSaveResult> {
      const result = await pool.query<DailyBriefRow>(
        `INSERT INTO quant_daily_briefs (
           snapshot_hash, run_id, snapshot, revision, provider, provider_label,
           model, mode, local, status, title, markdown, citations, gaps,
           tool_calls, duration_ms, input_tokens, output_tokens, created_at,
           updated_at, replaced_at, updated_by
         )
         VALUES (
           $1, $2, $3::jsonb, 1, $4, $5,
           $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb,
           $14::jsonb, $15, $16, $17, $18,
           $18, NULL, $19
         )
         ON CONFLICT (snapshot_hash) DO UPDATE SET
           run_id = EXCLUDED.run_id,
           snapshot = EXCLUDED.snapshot,
           revision = quant_daily_briefs.revision + 1,
           provider = EXCLUDED.provider,
           provider_label = EXCLUDED.provider_label,
           model = EXCLUDED.model,
           mode = EXCLUDED.mode,
           local = EXCLUDED.local,
           status = EXCLUDED.status,
           title = EXCLUDED.title,
           markdown = EXCLUDED.markdown,
           citations = EXCLUDED.citations,
           gaps = EXCLUDED.gaps,
           tool_calls = EXCLUDED.tool_calls,
           duration_ms = EXCLUDED.duration_ms,
           input_tokens = EXCLUDED.input_tokens,
           output_tokens = EXCLUDED.output_tokens,
           updated_at = EXCLUDED.updated_at,
           replaced_at = EXCLUDED.updated_at,
           updated_by = EXCLUDED.updated_by
         RETURNING ${COLUMNS}`,
        [
          input.snapshotHash,
          input.runId,
          JSON.stringify(input.snapshot),
          input.provider,
          input.providerLabel,
          input.model,
          input.mode,
          input.local,
          input.status,
          input.title,
          input.markdown,
          JSON.stringify(input.citations),
          JSON.stringify(input.gaps),
          JSON.stringify(input.toolCalls),
          input.durationMs,
          input.inputTokens,
          input.outputTokens,
          input.now,
          input.updatedBy,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("Daily brief save did not return a row");
      }
      const record = mapRow(row);
      return {
        record,
        outcome: record.revision === 1 ? "created" : "replaced",
      };
    },
  };
}
