import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresChartWorkspaceStore,
  runMigrations,
  type DatabaseClient,
  type DatabasePool,
} from "@chartheart/db";
import type { ChartWorkspaceState } from "@chartheart/shared";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;

function makeState(symbol: string): ChartWorkspaceState {
  return {
    schemaVersion: 1,
    layout: "single",
    selection: { symbol, timeframe: "1h", rangePreset: "1M" },
    panel: "data",
    indicators: [
      { id: "ind-1", type: "rsi", inputs: { length: 14 }, hidden: false },
    ],
    drawingsBySymbol: {
      [symbol]: {
        version: 1,
        drawings: [
          {
            id: "dw-1",
            type: "hline",
            paneId: "price",
            anchors: [{ time: 1_798_000_000_000, price: 96_123.45 }],
            style: { lineColor: "#2962ff", lineWidth: 2, lineStyle: "solid" },
            locked: false,
            visible: true,
            zIndex: 1,
            createdAt: 1_798_000_000_000,
          },
        ],
      },
    },
    drawingTools: { magnet: "strong", stay: true },
    watchlist: { selectedSymbol: symbol },
  };
}

describe.skipIf(databaseUrl === undefined)(
  "Postgres chart workspace store integration",
  () => {
    let pool: DatabasePool;
    let lockPool: DatabasePool;
    let lockClient: DatabaseClient;

    beforeAll(async () => {
      if (databaseUrl === undefined) {
        return;
      }
      lockPool = createDatabasePool(databaseUrl, { max: 1 });
      lockClient = await lockPool.connect();
      await lockClient.query("SELECT pg_advisory_lock(20261225, 25)");
      pool = createDatabasePool(databaseUrl, { max: 4 });
      await runMigrations(pool);
    });

    afterAll(async () => {
      await pool?.end();
      if (lockClient !== undefined) {
        await lockClient.query("SELECT pg_advisory_unlock(20261225, 25)");
        lockClient.release();
      }
      await lockPool?.end();
    });

    beforeEach(async () => {
      if (databaseUrl === undefined) {
        return;
      }
      await pool.query("TRUNCATE chart_workspaces, admin_users CASCADE");
      await pool.query(
        `INSERT INTO admin_users (id, email, password_hash, password_updated_at, created_at)
         VALUES (1, 'operator-chart-workspace@example.test', 'synthetic-hash', now(), now())`,
      );
    });

    it("persists, overwrites and isolates per-operator chart workspace documents", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const store = createPostgresChartWorkspaceStore(pool);
      expect(await store.getWorkspace("operator-chart-workspace@example.test")).toBeNull();

      const firstState = makeState("BTC-USD");
      const first = await store.saveWorkspace({
        operatorEmail: "operator-chart-workspace@example.test",
        schemaVersion: 1,
        state: firstState,
        updatedAt: "2026-12-25T10:00:00.000Z",
        updatedBy: "admin:operator-chart-workspace@example.test",
      });
      expect(first.state).toEqual(firstState);
      expect(first.updatedBy).toBe("admin:operator-chart-workspace@example.test");

      const secondState = makeState("LINK-USD");
      await store.saveWorkspace({
        operatorEmail: "operator-chart-workspace@example.test",
        schemaVersion: 1,
        state: secondState,
        updatedAt: "2026-12-25T10:05:00.000Z",
        updatedBy: "admin:operator-chart-workspace@example.test",
      });
      const loaded = await store.getWorkspace(
        "operator-chart-workspace@example.test",
      );
      expect(loaded?.state).toEqual(secondState);
      expect(loaded?.updatedAt).toBe("2026-12-25T10:05:00.000Z");
      expect(await store.getWorkspace("other-operator@example.test")).toBeNull();
    });

    it("rejects invalid schema versions or non-object state at the database boundary", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      await expect(
        pool.query(
          `INSERT INTO chart_workspaces (operator_email, schema_version, state, updated_at, updated_by)
           VALUES ($1, 0, '{}'::jsonb, now(), 'admin:test')`,
          ["operator-chart-workspace@example.test"],
        ),
      ).rejects.toThrow();
      await expect(
        pool.query(
          `INSERT INTO chart_workspaces (operator_email, schema_version, state, updated_at, updated_by)
           VALUES ($1, 1, '[]'::jsonb, now(), 'admin:test')`,
          ["operator-chart-workspace@example.test"],
        ),
      ).rejects.toThrow();
    });
  },
);
