import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresAuditStore,
  createPostgresAuthStore,
  createPostgresChartWorkspaceStore,
  runMigrations,
  type DatabaseClient,
  type DatabasePool,
} from "@chartheart/db";
import {
  CHART_WORKSPACE_PATH,
  chartWorkspaceResponseSchema,
  chartWorkspaceSaveResponseSchema,
  createLogger,
  type ChartWorkspaceState,
} from "@chartheart/shared";
import { buildServer } from "@chartheart/server";
import { TEST_ORIGIN, testAuthConfig } from "./support/auth-fixtures.js";
import {
  createMemorySecretVaultStore,
} from "./support/settings-fixtures.js";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;
const ADMIN_EMAIL = "operator-chart-workspace-pg@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};

function makeState(symbol = "BTC-USD"): ChartWorkspaceState {
  return {
    schemaVersion: 1,
    layout: "single",
    selection: { symbol, timeframe: "1h", rangePreset: "1M" },
    panel: "news",
    indicators: [
      { id: "ind-1", type: "bollinger-bands", inputs: { length: 20, mult: 2 }, hidden: false },
    ],
    drawingsBySymbol: {
      [symbol]: {
        version: 1,
        drawings: [],
      },
    },
    drawingTools: { magnet: "off", stay: false },
    watchlist: { selectedSymbol: symbol },
  };
}

describe.skipIf(databaseUrl === undefined)(
  "chart workspace API against real Postgres",
  () => {
    let pool: DatabasePool;
    let lockPool: DatabasePool;
    let lockClient: DatabaseClient;
    const apps: FastifyInstance[] = [];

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
      while (apps.length > 0) {
        await apps.pop()?.close();
      }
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
      await pool.query("TRUNCATE chart_workspaces, admin_users, sessions, audit_events CASCADE");
    });

    async function createHarness(options: { readonly setupAdmin?: boolean } = {}) {
      const app = buildServer({
        authStore: createPostgresAuthStore(pool),
        authConfig: testAuthConfig(),
        vaultStore: createMemorySecretVaultStore(),
        auditStore: createPostgresAuditStore(pool),
        chartWorkspaceStore: createPostgresChartWorkspaceStore(pool),
        clock: () => new Date("2026-12-25T10:00:00.000Z"),
        logger: createLogger({ level: "silent" }),
        databaseCheck: async () => {
          await pool.query("SELECT 1");
          return true;
        },
      });
      apps.push(app);
      const setup = await app.inject({
        method: "POST",
        url: "/api/auth/setup",
        headers: MUTATION_HEADERS,
        payload: {
          setupToken: "test-setup-token-0123456789",
          email: ADMIN_EMAIL,
          password: ADMIN_PASSWORD,
        },
      });
      expect(setup.statusCode).toBe(options.setupAdmin === false ? 409 : 201);
      const login = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: MUTATION_HEADERS,
        payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(login.statusCode).toBe(200);
      const cookie = String(login.headers["set-cookie"] ?? "").split(";")[0] ?? "";
      const csrf = login.json<{ csrfToken: string }>().csrfToken;
      return {
        app,
        cookie,
        csrf,
        headers: {
          ...MUTATION_HEADERS,
          cookie,
          "x-csrf-token": csrf,
        },
      };
    }

    it("persists workspace state across app restarts and returns safe invalid fallbacks", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const first = await createHarness();
      const empty = await first.app.inject({
        method: "GET",
        url: CHART_WORKSPACE_PATH,
        headers: { cookie: first.cookie },
      });
      expect(chartWorkspaceResponseSchema.parse(empty.json()).status).toBe("empty");

      const state = makeState();
      const save = await first.app.inject({
        method: "PUT",
        url: CHART_WORKSPACE_PATH,
        headers: first.headers,
        payload: state,
      });
      expect(save.statusCode).toBe(200);
      expect(chartWorkspaceSaveResponseSchema.parse(save.json()).state).toEqual(state);

      const audit = await pool.query<{ action: string; outcome: string }>(
        "SELECT action, outcome FROM audit_events ORDER BY occurred_at",
      );
      expect(audit.rows).toEqual([
        { action: "chart.workspace.saved", outcome: "replaced" },
      ]);

      await first.app.close();
      apps.pop();

      const second = await createHarness({ setupAdmin: false });
      const loaded = await second.app.inject({
        method: "GET",
        url: CHART_WORKSPACE_PATH,
        headers: { cookie: second.cookie },
      });
      expect(loaded.statusCode).toBe(200);
      expect(chartWorkspaceResponseSchema.parse(loaded.json())).toMatchObject({
        status: "ok",
        state,
        updatedAt: "2026-12-25T10:00:00.000Z",
      });

      await pool.query(
        `UPDATE chart_workspaces
         SET schema_version = 9, state = '{"broken": true}'::jsonb
         WHERE operator_email = $1`,
        [ADMIN_EMAIL],
      );
      const unsupported = await second.app.inject({
        method: "GET",
        url: CHART_WORKSPACE_PATH,
        headers: { cookie: second.cookie },
      });
      expect(chartWorkspaceResponseSchema.parse(unsupported.json())).toMatchObject({
        status: "invalid",
        reason: "unsupported_schema_version",
        storedSchemaVersion: 9,
        state: null,
      });

      await pool.query(
        `UPDATE chart_workspaces
         SET schema_version = 1, state = '{"schemaVersion":1,"layout":"single"}'::jsonb
         WHERE operator_email = $1`,
        [ADMIN_EMAIL],
      );
      const corrupted = await second.app.inject({
        method: "GET",
        url: CHART_WORKSPACE_PATH,
        headers: { cookie: second.cookie },
      });
      expect(chartWorkspaceResponseSchema.parse(corrupted.json())).toMatchObject({
        status: "invalid",
        reason: "invalid_state",
        state: null,
      });
    });
  },
);
