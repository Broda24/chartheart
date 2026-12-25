import type { Pool } from "pg";
import type { ChartWorkspaceState } from "@chartheart/shared";

export interface ChartWorkspaceRecord {
  readonly operatorEmail: string;
  readonly schemaVersion: number;
  readonly state: unknown;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface SaveChartWorkspaceInput {
  readonly operatorEmail: string;
  readonly schemaVersion: number;
  readonly state: ChartWorkspaceState;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface ChartWorkspaceStore {
  getWorkspace(operatorEmail: string): Promise<ChartWorkspaceRecord | null>;
  saveWorkspace(input: SaveChartWorkspaceInput): Promise<ChartWorkspaceRecord>;
}

interface ChartWorkspaceRow {
  operator_email: string;
  schema_version: number;
  state: unknown;
  updated_at: Date | string;
  updated_by: string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRow(row: ChartWorkspaceRow): ChartWorkspaceRecord {
  return {
    operatorEmail: row.operator_email,
    schemaVersion: row.schema_version,
    state: row.state,
    updatedAt: toIso(row.updated_at),
    updatedBy: row.updated_by,
  };
}

export function createPostgresChartWorkspaceStore(
  pool: Pool,
): ChartWorkspaceStore {
  return {
    async getWorkspace(
      operatorEmail: string,
    ): Promise<ChartWorkspaceRecord | null> {
      const result = await pool.query<ChartWorkspaceRow>(
        `SELECT operator_email, schema_version, state, updated_at, updated_by
         FROM chart_workspaces
         WHERE operator_email = $1`,
        [operatorEmail],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapRow(row);
    },

    async saveWorkspace(
      input: SaveChartWorkspaceInput,
    ): Promise<ChartWorkspaceRecord> {
      const result = await pool.query<ChartWorkspaceRow>(
        `INSERT INTO chart_workspaces (
           operator_email, schema_version, state, updated_at, updated_by
         )
         VALUES ($1, $2, $3::jsonb, $4, $5)
         ON CONFLICT (operator_email) DO UPDATE SET
           schema_version = EXCLUDED.schema_version,
           state = EXCLUDED.state,
           updated_at = EXCLUDED.updated_at,
           updated_by = EXCLUDED.updated_by
         RETURNING operator_email, schema_version, state, updated_at, updated_by`,
        [
          input.operatorEmail,
          input.schemaVersion,
          JSON.stringify(input.state),
          input.updatedAt,
          input.updatedBy,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("Chart workspace save did not return a row");
      }
      return mapRow(row);
    },
  };
}
