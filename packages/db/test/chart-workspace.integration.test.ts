import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresChartLayoutStore,
  createPostgresChartWorkspaceStore,
  runMigrations,
  type DatabaseClient,
  type DatabasePool,
} from "@chartheart/db";
import type { ChartSavedLayoutDocument, ChartWorkspaceState } from "@chartheart/shared";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;

function makeState(symbol: string): ChartWorkspaceState {
  return {
    schemaVersion: 2,
    layout: "single",
    activeCellId: "cell-1",
    cells: [
      {
        id: "cell-1",
        selection: { symbol, timeframe: "1h", rangePreset: "1M" },
        indicators: [
          { id: "ind-1", type: "rsi", inputs: { length: 14 }, hidden: false },
        ],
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
      await pool.query("TRUNCATE chart_workspaces, chart_layouts, admin_users CASCADE");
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
        schemaVersion: 2,
        state: firstState,
        updatedAt: "2026-12-25T10:00:00.000Z",
        updatedBy: "admin:operator-chart-workspace@example.test",
      });
      expect(first.state).toEqual(firstState);
      expect(first.updatedBy).toBe("admin:operator-chart-workspace@example.test");

      const secondState = makeState("LINK-USD");
      await store.saveWorkspace({
        operatorEmail: "operator-chart-workspace@example.test",
        schemaVersion: 2,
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

    it("persists, isolates and deletes named saved chart layouts", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const store = createPostgresChartLayoutStore(pool);
      const email = "operator-chart-workspace@example.test";
      expect(await store.listLayouts(email)).toEqual([]);
      const state = makeState("BTC-USD");
      const document: ChartSavedLayoutDocument = {
        schemaVersion: 1,
        id: "layout-grid",
        name: "Grid majors",
        layout: "grid",
        activeCellId: "cell-2",
        cells: state.cells,
      };
      const saved = await store.saveLayout({
        operatorEmail: email,
        layoutId: document.id,
        schemaVersion: 1,
        state: document,
        createdAt: "2026-12-25T10:00:00.000Z",
        updatedAt: "2026-12-25T10:00:00.000Z",
        updatedBy: `admin:${email}`,
      });
      expect(saved).toMatchObject({
        layoutId: "layout-grid",
        schemaVersion: 1,
        state: document,
        createdAt: "2026-12-25T10:00:00.000Z",
        updatedAt: "2026-12-25T10:00:00.000Z",
      });
      const updatedDoc = { ...document, name: "Grid majors v2" };
      const updated = await store.saveLayout({
        operatorEmail: email,
        layoutId: document.id,
        schemaVersion: 1,
        state: updatedDoc,
        createdAt: "2026-12-25T10:10:00.000Z",
        updatedAt: "2026-12-25T10:10:00.000Z",
        updatedBy: `admin:${email}`,
      });
      expect(updated.createdAt).toBe("2026-12-25T10:00:00.000Z");
      expect(updated.updatedAt).toBe("2026-12-25T10:10:00.000Z");
      expect(updated.state).toEqual(updatedDoc);
      expect(await store.listLayouts(email)).toHaveLength(1);
      expect(await store.listLayouts("other-operator@example.test")).toEqual([]);
      await expect(store.deleteLayout(email, "layout-grid")).resolves.toBe(true);
      await expect(store.deleteLayout(email, "layout-grid")).resolves.toBe(false);
      expect(await store.listLayouts(email)).toEqual([]);
      await expect(
        pool.query(
          `INSERT INTO chart_layouts (operator_email, layout_id, schema_version, state, created_at, updated_at, updated_by)
           VALUES ($1, 'bad id', 1, '{}'::jsonb, now(), now(), 'admin:test')`,
          [email],
        ),
      ).rejects.toThrow();
    });
  },
);
