/* eslint-disable @typescript-eslint/require-await -- synchronous fake pool for store mapping tests */
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import {
  MIGRATIONS,
  createPostgresChartWorkspaceStore,
  planMigrations,
  type SaveChartWorkspaceInput,
} from "@chartheart/db";
import type { ChartWorkspaceState } from "@chartheart/shared";

function validState(symbol = "BTC-USD"): ChartWorkspaceState {
  return {
    schemaVersion: 1,
    layout: "single",
    selection: {
      symbol,
      timeframe: "1h",
      rangePreset: "1M",
    },
    panel: "objects",
    indicators: [
      {
        id: "ind-1",
        type: "sma",
        inputs: { length: 20 },
        hidden: false,
      },
    ],
    drawingsBySymbol: {
      [symbol]: {
        version: 1,
        drawings: [],
      },
    },
    drawingTools: { magnet: "weak", stay: true },
    watchlist: { selectedSymbol: symbol },
  };
}

describe("chart workspace migrations and Postgres store", () => {
  it("publishes ordered expand/contract migrations for per-Operator chart state", () => {
    const ids = MIGRATIONS.map((migration) => migration.id);
    expect(ids).toContain("0010_expand_chart_workspace");
    expect(ids).toContain("0011_contract_chart_workspace");
    expect(ids.indexOf("0010_expand_chart_workspace")).toBeLessThan(
      ids.indexOf("0011_contract_chart_workspace"),
    );
    expect(planMigrations(new Set(ids))).toEqual([]);

    const expand = MIGRATIONS.find(
      (migration) => migration.id === "0010_expand_chart_workspace",
    );
    const contract = MIGRATIONS.find(
      (migration) => migration.id === "0011_contract_chart_workspace",
    );
    expect(expand?.phase).toBe("expand");
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS chart_workspaces/);
    expect(expand?.sql).toMatch(/operator_email text PRIMARY KEY/);
    expect(expand?.sql).toMatch(/REFERENCES admin_users\(email\)/);
    expect(expand?.sql).toMatch(/schema_version integer NOT NULL/);
    expect(expand?.sql).toMatch(/state jsonb NOT NULL/);
    expect(expand?.sql).toMatch(/updated_at timestamptz NOT NULL/);
    expect(expand?.sql).toMatch(/updated_by text NOT NULL/);
    expect(expand?.sql).toMatch(/CREATE INDEX IF NOT EXISTS chart_workspaces_updated_at_idx/);

    expect(contract?.phase).toBe("contract");
    expect(contract?.sql).toMatch(/chart_workspaces_operator_email_check/);
    expect(contract?.sql).toMatch(/chart_workspaces_schema_version_check/);
    expect(contract?.sql).toMatch(/chart_workspaces_state_check/);
    expect(contract?.sql).toMatch(/jsonb_typeof\(state\) = 'object'/);
    expect(contract?.sql).toMatch(/chart_workspaces_updated_by_check/);
    expect(contract?.sql).toMatch(/IF NOT EXISTS/);
  });

  it("serializes state into JSONB and maps persisted rows", async () => {
    const state = validState();
    const calls: Array<{ readonly text: string; readonly values: readonly unknown[] }> = [];
    const pool = {
      async query(text: string, values: readonly unknown[]) {
        calls.push({ text, values });
        if (text.includes("INSERT INTO chart_workspaces")) {
          const input = values as readonly [
            string,
            number,
            string,
            string,
            string,
          ];
          return {
            rows: [
              {
                operator_email: input[0],
                schema_version: input[1],
                state: JSON.parse(input[2]) as unknown,
                updated_at: input[3],
                updated_by: input[4],
              },
            ],
          };
        }
        if (text.includes("SELECT operator_email")) {
          return {
            rows: [
              {
                operator_email: "operator@example.test",
                schema_version: 1,
                state,
                updated_at: new Date("2026-12-25T10:00:00.000Z"),
                updated_by: "admin:operator@example.test",
              },
            ],
          };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    const store = createPostgresChartWorkspaceStore(pool);
    const savedInput: SaveChartWorkspaceInput = {
      operatorEmail: "operator@example.test",
      schemaVersion: 1,
      state,
      updatedAt: "2026-12-25T10:00:00.000Z",
      updatedBy: "admin:operator@example.test",
    };
    const saved = await store.saveWorkspace(savedInput);
    expect(saved).toEqual({
      operatorEmail: "operator@example.test",
      schemaVersion: 1,
      state,
      updatedAt: "2026-12-25T10:00:00.000Z",
      updatedBy: "admin:operator@example.test",
    });
    expect(calls[0]?.text).toContain("$3::jsonb");
    expect(JSON.parse(String(calls[0]?.values[2]))).toEqual(state);

    const loaded = await store.getWorkspace("operator@example.test");
    expect(loaded).toEqual({
      operatorEmail: "operator@example.test",
      schemaVersion: 1,
      state,
      updatedAt: "2026-12-25T10:00:00.000Z",
      updatedBy: "admin:operator@example.test",
    });
    expect(calls[1]?.values).toEqual(["operator@example.test"]);
  });
});
