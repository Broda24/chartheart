import type { Pool } from "pg";
import type { ChartSavedLayoutDocument } from "@chartheart/shared";

export interface ChartLayoutRecord {
  readonly operatorEmail: string;
  readonly layoutId: string;
  readonly schemaVersion: number;
  readonly state: unknown;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface SaveChartLayoutInput {
  readonly operatorEmail: string;
  readonly layoutId: string;
  readonly schemaVersion: number;
  readonly state: ChartSavedLayoutDocument;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface ChartLayoutStore {
  listLayouts(operatorEmail: string): Promise<ChartLayoutRecord[]>;
  saveLayout(input: SaveChartLayoutInput): Promise<ChartLayoutRecord>;
  deleteLayout(operatorEmail: string, layoutId: string): Promise<boolean>;
}

interface ChartLayoutRow {
  operator_email: string;
  layout_id: string;
  schema_version: number;
  state: unknown;
  created_at: Date | string;
  updated_at: Date | string;
  updated_by: string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRow(row: ChartLayoutRow): ChartLayoutRecord {
  return {
    operatorEmail: row.operator_email,
    layoutId: row.layout_id,
    schemaVersion: row.schema_version,
    state: row.state,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    updatedBy: row.updated_by,
  };
}

export function createPostgresChartLayoutStore(pool: Pool): ChartLayoutStore {
  return {
    async listLayouts(operatorEmail: string): Promise<ChartLayoutRecord[]> {
      const result = await pool.query<ChartLayoutRow>(
        `SELECT operator_email, layout_id, schema_version, state,
                created_at, updated_at, updated_by
         FROM chart_layouts
         WHERE operator_email = $1
         ORDER BY updated_at DESC, layout_id ASC`,
        [operatorEmail],
      );
      return result.rows.map(mapRow);
    },

    async saveLayout(input: SaveChartLayoutInput): Promise<ChartLayoutRecord> {
      const result = await pool.query<ChartLayoutRow>(
        `INSERT INTO chart_layouts (
           operator_email, layout_id, schema_version, state,
           created_at, updated_at, updated_by
         )
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
         ON CONFLICT (operator_email, layout_id) DO UPDATE SET
           schema_version = EXCLUDED.schema_version,
           state = EXCLUDED.state,
           updated_at = EXCLUDED.updated_at,
           updated_by = EXCLUDED.updated_by
         RETURNING operator_email, layout_id, schema_version, state,
                   created_at, updated_at, updated_by`,
        [
          input.operatorEmail,
          input.layoutId,
          input.schemaVersion,
          JSON.stringify(input.state),
          input.createdAt,
          input.updatedAt,
          input.updatedBy,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("Chart layout save did not return a row");
      }
      return mapRow(row);
    },

    async deleteLayout(
      operatorEmail: string,
      layoutId: string,
    ): Promise<boolean> {
      const result = await pool.query(
        `DELETE FROM chart_layouts
         WHERE operator_email = $1 AND layout_id = $2`,
        [operatorEmail, layoutId],
      );
      return (result.rowCount ?? 0) > 0;
    },
  };
}
