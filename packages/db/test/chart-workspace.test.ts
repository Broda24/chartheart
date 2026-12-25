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
  const indicators = [
    {
      id: "ind-1",
      type: "sma" as const,
      inputs: { length: 20 },
      hidden: false,
    },
  ];
  return {
    schemaVersion: 2,
    layout: "single",
    activeCellId: "cell-1",
    cells: [
      {
        id: "cell-1",
        selection: {
          symbol,
          timeframe: "1h",
          rangePreset: "1M",
        },
        indicators,
      },
      {
        id: "cell-2",
        selection: { symbol: "ETH-USD", timeframe: "1h", rangePreset: "1M" },
        indicators: [],
      },
      {
        id: "cell-3",
        selection: { symbol: "SOL-USD", timeframe: "1h", rangePreset: "1M" },
        indicators: [],
      },
      {
        id: "cell-4",
        selection: { symbol: "BTC-USD", timeframe: "4h", rangePreset: "1M" },
        indicators: [],
      },
    ],
    selection: {
      symbol,
      timeframe: "1h",
      rangePreset: "1M",
    },
    panel: "objects",
    indicators,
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
    expect(ids).toContain("0012_expand_chart_layouts");
    expect(ids).toContain("0013_contract_chart_layouts");
    expect(ids.indexOf("0010_expand_chart_workspace")).toBeLessThan(
      ids.indexOf("0011_contract_chart_workspace"),
    );
    expect(ids.indexOf("0012_expand_chart_layouts")).toBeLessThan(
      ids.indexOf("0013_contract_chart_layouts"),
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

  it("publishes saved chart layout migrations with strict constraints", () => {
    const expand = MIGRATIONS.find(
      (migration) => migration.id === "0012_expand_chart_layouts",
    );
    const contract = MIGRATIONS.find(
      (migration) => migration.id === "0013_contract_chart_layouts",
    );
    expect(expand?.phase).toBe("expand");
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS chart_layouts/);
    expect(expand?.sql).toMatch(/PRIMARY KEY \(operator_email, layout_id\)/);
    expect(expand?.sql).toMatch(/REFERENCES admin_users\(email\) ON DELETE CASCADE/);
    expect(expand?.sql).toMatch(/CREATE INDEX IF NOT EXISTS chart_layouts_operator_updated_idx/);
    expect(contract?.phase).toBe("contract");
    expect(contract?.sql).toMatch(/chart_layouts_operator_email_check/);
    expect(contract?.sql).toMatch(/chart_layouts_layout_id_check/);
    expect(contract?.sql).toMatch(/chart_layouts_schema_version_check/);
    expect(contract?.sql).toMatch(/chart_layouts_state_check/);
    expect(contract?.sql).toMatch(/chart_layouts_timestamps_check/);
    expect(contract?.sql).toMatch(/chart_layouts_updated_by_check/);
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

  it("maps saved chart layout rows and issues list/upsert/delete queries", async () => {
    const calls: Array<{ readonly text: string; readonly values: readonly unknown[] }> = [];
    const recordRow = {
      operator_email: "operator@example.test",
      layout_id: "layout-majors",
      schema_version: 1,
      state: { schemaVersion: 1, id: "layout-majors" },
      created_at: new Date("2026-12-25T10:00:00.000Z"),
      updated_at: new Date("2026-12-25T10:05:00.000Z"),
      updated_by: "admin:operator@example.test",
    };
    const pool = {
      async query(text: string, values: readonly unknown[]) {
        calls.push({ text, values });
        if (text.includes("SELECT operator_email")) {
          return { rows: [recordRow] };
        }
        if (text.includes("INSERT INTO chart_layouts")) {
          return { rows: [recordRow] };
        }
        if (text.includes("DELETE FROM chart_layouts")) {
          return { rows: [], rowCount: 1 };
        }
        return { rows: [] };
      },
    } as unknown as Pool;
    const { createPostgresChartLayoutStore } = await import("@chartheart/db");
    const store = createPostgresChartLayoutStore(pool);
    const listed = await store.listLayouts("operator@example.test");
    expect(listed).toEqual([
      {
        operatorEmail: "operator@example.test",
        layoutId: "layout-majors",
        schemaVersion: 1,
        state: { schemaVersion: 1, id: "layout-majors" },
        createdAt: "2026-12-25T10:00:00.000Z",
        updatedAt: "2026-12-25T10:05:00.000Z",
        updatedBy: "admin:operator@example.test",
      },
    ]);
    expect(calls[0]?.values).toEqual(["operator@example.test"]);

    const state = {
      schemaVersion: 1 as const,
      id: "layout-majors",
      name: "Majors",
      layout: "grid" as const,
      activeCellId: "cell-1" as const,
      cells: [],
    };
    const saved = await store.saveLayout({
      operatorEmail: "operator@example.test",
      layoutId: "layout-majors",
      schemaVersion: 1,
      state,
      createdAt: "2026-12-25T10:00:00.000Z",
      updatedAt: "2026-12-25T10:05:00.000Z",
      updatedBy: "admin:operator@example.test",
    });
    expect(saved.layoutId).toBe("layout-majors");
    expect(calls[1]?.text).toContain("$4::jsonb");
    expect(calls[1]?.values[3]).toBe(JSON.stringify(state));
    expect(calls[1]?.values[4]).toBe("2026-12-25T10:00:00.000Z");
    await expect(store.deleteLayout("operator@example.test", "layout-majors")).resolves.toBe(true);
    expect(calls[2]?.values).toEqual(["operator@example.test", "layout-majors"]);
  });
});
