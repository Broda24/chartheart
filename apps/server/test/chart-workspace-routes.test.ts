/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles for async stores */
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type {
  ChartLayoutRecord,
  ChartLayoutStore,
  ChartWorkspaceRecord,
  ChartWorkspaceStore,
  SaveChartLayoutInput,
  SaveChartWorkspaceInput,
} from "@chartheart/db";
import {
  CHART_SAVED_LAYOUT_PATH,
  CHART_WORKSPACE_PATH,
  chartSavedLayoutDeleteResponseSchema,
  chartSavedLayoutListResponseSchema,
  chartSavedLayoutSaveResponseSchema,
  chartWorkspaceResponseSchema,
  chartWorkspaceSaveResponseSchema,
  createLogger,
  type ChartSavedLayoutDocument,
  type ChartWorkspaceState,
  type DestinationStream,
} from "@chartheart/shared";
import { buildServer } from "@chartheart/server";
import {
  createMemoryAuthStore,
  testAuthConfig,
  TEST_ORIGIN,
} from "./support/auth-fixtures.js";
import {
  createMemoryAuditStore,
  createMemorySecretVaultStore,
} from "./support/settings-fixtures.js";

const ADMIN_EMAIL = "operator-chart-workspace@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const NOW = "2026-12-25T10:00:00.000Z";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};

function validIndicators(): ChartWorkspaceState["indicators"] {
  return [
    {
      id: "ind-1",
      type: "sma",
      inputs: { length: 20 },
      hidden: false,
    },
  ];
}

function validCells(
  selection: ChartWorkspaceState["selection"],
): ChartWorkspaceState["cells"] {
  return [
    {
      id: "cell-1",
      selection,
      indicators: validIndicators(),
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
  ];
}

function validState(): ChartWorkspaceState {
  const selection = {
    symbol: "BTC-USD",
    timeframe: "1h" as const,
    rangePreset: "1M" as const,
  };
  const indicators = validIndicators();
  return {
    schemaVersion: 2,
    layout: "single",
    activeCellId: "cell-1",
    cells: validCells(selection),
    selection,
    panel: "watchlist",
    indicators,
    drawingsBySymbol: {
      "BTC-USD": {
        version: 1,
        drawings: [
          {
            id: "dw-1",
            type: "text",
            paneId: "price",
            anchors: [{ time: 1_798_000_000_000, price: 96_123.45 }],
            style: {
              lineColor: "#2962ff",
              lineWidth: 2,
              lineStyle: "solid",
            },
            text: {
              value: "synthetic-workspace-marker",
              size: "normal",
              hAlign: "left",
              vAlign: "top",
            },
            locked: false,
            visible: true,
            zIndex: 1,
            createdAt: 1_798_000_000_000,
          },
        ],
      },
    },
    drawingTools: { magnet: "weak", stay: false },
    watchlist: { selectedSymbol: "BTC-USD" },
  };
}

function validV1State() {
  return {
    schemaVersion: 1,
    layout: "single",
    selection: { symbol: "LINK-USD", timeframe: "4h", rangePreset: "3M" },
    panel: "objects",
    indicators: validIndicators(),
    drawingsBySymbol: {},
    drawingTools: { magnet: "off", stay: false },
    watchlist: { selectedSymbol: "LINK-USD" },
  };
}

function validSavedLayout(): ChartSavedLayoutDocument {
  return {
    schemaVersion: 1,
    id: "layout-grid",
    name: "Majors grid",
    layout: "grid",
    activeCellId: "cell-2",
    cells: validCells({
      symbol: "BTC-USD",
      timeframe: "1h",
      rangePreset: "1M",
    }).map((cell) =>
      cell.id === "cell-2"
        ? {
            ...cell,
            selection: { symbol: "ETH-USD", timeframe: "4h", rangePreset: "3M" },
            indicators: validIndicators(),
          }
        : cell,
    ),
  };
}

interface MemoryChartWorkspaceStore extends ChartWorkspaceStore {
  seed(
    operatorEmail: string,
    schemaVersion: number,
    state: unknown,
  ): void;
  snapshot(): readonly ChartWorkspaceRecord[];
}

function createMemoryChartWorkspaceStore(): MemoryChartWorkspaceStore {
  const records = new Map<string, ChartWorkspaceRecord>();
  return {
    async getWorkspace(operatorEmail: string) {
      const record = records.get(operatorEmail);
      return record === undefined
        ? null
        : { ...record, state: structuredClone(record.state) };
    },
    async saveWorkspace(input: SaveChartWorkspaceInput) {
      const record: ChartWorkspaceRecord = {
        operatorEmail: input.operatorEmail,
        schemaVersion: input.schemaVersion,
        state: structuredClone(input.state),
        updatedAt: input.updatedAt,
        updatedBy: input.updatedBy,
      };
      records.set(input.operatorEmail, record);
      return { ...record, state: structuredClone(record.state) };
    },
    seed(operatorEmail, schemaVersion, state) {
      records.set(operatorEmail, {
        operatorEmail,
        schemaVersion,
        state: structuredClone(state),
        updatedAt: NOW,
        updatedBy: `admin:${operatorEmail}`,
      });
    },
    snapshot() {
      return [...records.values()];
    },
  };
}

interface MemoryChartLayoutStore extends ChartLayoutStore {
  seed(
    operatorEmail: string,
    layoutId: string,
    schemaVersion: number,
    state: unknown,
  ): void;
  snapshot(): readonly ChartLayoutRecord[];
}

function createMemoryChartLayoutStore(): MemoryChartLayoutStore {
  const records = new Map<string, ChartLayoutRecord>();
  return {
    async listLayouts(operatorEmail: string) {
      return [...records.values()]
        .filter((record) => record.operatorEmail === operatorEmail)
        .sort(
          (left, right) =>
            right.updatedAt.localeCompare(left.updatedAt) ||
            left.layoutId.localeCompare(right.layoutId),
        )
        .map((record) => ({ ...record, state: structuredClone(record.state) }));
    },
    async saveLayout(input: SaveChartLayoutInput) {
      const key = `${input.operatorEmail}:${input.layoutId}`;
      const existing = records.get(key);
      const record: ChartLayoutRecord = {
        operatorEmail: input.operatorEmail,
        layoutId: input.layoutId,
        schemaVersion: input.schemaVersion,
        state: structuredClone(input.state),
        createdAt: existing?.createdAt ?? input.createdAt,
        updatedAt: input.updatedAt,
        updatedBy: input.updatedBy,
      };
      records.set(key, record);
      return { ...record, state: structuredClone(record.state) };
    },
    async deleteLayout(operatorEmail: string, layoutId: string) {
      return records.delete(`${operatorEmail}:${layoutId}`);
    },
    seed(operatorEmail, layoutId, schemaVersion, state) {
      records.set(`${operatorEmail}:${layoutId}`, {
        operatorEmail,
        layoutId,
        schemaVersion,
        state: structuredClone(state),
        createdAt: NOW,
        updatedAt: NOW,
        updatedBy: `admin:${operatorEmail}`,
      });
    },
    snapshot() {
      return [...records.values()];
    },
  };
}

interface Harness {
  readonly app: FastifyInstance;
  readonly store: MemoryChartWorkspaceStore;
  readonly layoutStore: MemoryChartLayoutStore;
  readonly auditStore: ReturnType<typeof createMemoryAuditStore>;
  readonly logs: string[];
  readonly cookie: string;
  readonly csrf: string;
  authHeaders(extra?: Record<string, string>): Record<string, string>;
}

const harnesses: Harness[] = [];
afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.app.close();
  }
});

async function createHarness(): Promise<Harness> {
  const logs: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      logs.push(line);
    },
  };
  const logger = createLogger({ level: "info", destination });
  const authStore = createMemoryAuthStore();
  const store = createMemoryChartWorkspaceStore();
  const layoutStore = createMemoryChartLayoutStore();
  const auditStore = createMemoryAuditStore();
  const app = buildServer({
    authStore,
    authConfig: testAuthConfig(),
    vaultStore: createMemorySecretVaultStore(),
    auditStore,
    chartWorkspaceStore: store,
    chartLayoutStore: layoutStore,
    clock: () => new Date(NOW),
    logger,
    databaseCheck: () => Promise.resolve(true),
  });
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
  expect(setup.statusCode).toBe(201);
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: MUTATION_HEADERS,
    payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(login.statusCode).toBe(200);
  const cookie = String(login.headers["set-cookie"] ?? "").split(";")[0] ?? "";
  const csrf = login.json<{ csrfToken: string }>().csrfToken;
  auditStore.clear();
  const harness: Harness = {
    app,
    store,
    layoutStore,
    auditStore,
    logs,
    cookie,
    csrf,
    authHeaders(extra = {}) {
      return {
        ...MUTATION_HEADERS,
        cookie,
        "x-csrf-token": csrf,
        ...extra,
      };
    },
  };
  harnesses.push(harness);
  return harness;
}

describe("chart workspace persistence routes", () => {
  it("requires an Admin session and enforces Origin plus CSRF on saves", async () => {
    const harness = await createHarness();
    const state = validState();
    expect(
      (await harness.app.inject({ method: "GET", url: CHART_WORKSPACE_PATH })).statusCode,
    ).toBe(401);
    expect(
      (
        await harness.app.inject({
          method: "PUT",
          url: CHART_WORKSPACE_PATH,
          headers: MUTATION_HEADERS,
          payload: state,
        })
      ).statusCode,
    ).toBe(401);

    const missingOrigin = await harness.app.inject({
      method: "PUT",
      url: CHART_WORKSPACE_PATH,
      headers: { cookie: harness.cookie, "x-csrf-token": harness.csrf },
      payload: state,
    });
    expect(missingOrigin.statusCode).toBe(403);
    expect(missingOrigin.json()).toMatchObject({
      error: { code: "forbidden_origin" },
    });

    const missingCsrf = await harness.app.inject({
      method: "PUT",
      url: CHART_WORKSPACE_PATH,
      headers: { ...MUTATION_HEADERS, cookie: harness.cookie },
      payload: state,
    });
    expect(missingCsrf.statusCode).toBe(403);
    expect(missingCsrf.json()).toMatchObject({
      error: { code: "invalid_csrf_token" },
    });

    const invalidCsrf = await harness.app.inject({
      method: "PUT",
      url: CHART_WORKSPACE_PATH,
      headers: harness.authHeaders({ "x-csrf-token": "wrong-token" }),
      payload: state,
    });
    expect(invalidCsrf.statusCode).toBe(403);
    expect(harness.store.snapshot()).toEqual([]);
    expect(harness.auditStore.snapshotEvents()).toEqual([]);
  });

  it("starts empty, validates workspace state strictly and persists with an audit event", async () => {
    const harness = await createHarness();
    const empty = await harness.app.inject({
      method: "GET",
      url: CHART_WORKSPACE_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(empty.statusCode).toBe(200);
    const emptyBody = chartWorkspaceResponseSchema.parse(empty.json());
    expect(emptyBody).toMatchObject({
      schemaVersion: 2,
      status: "empty",
      state: null,
      updatedAt: null,
      reason: null,
      storedSchemaVersion: null,
    });

    const state = validState();
    for (const payload of [
      { ...state, schemaVersion: 3 },
      { ...state, extraField: true },
      { ...state, layout: "2x2" },
      { ...state, selection: { ...state.selection, timeframe: "2m" } },
      { ...state, activeCellId: "cell-2" },
      { ...state, cells: state.cells.slice(0, 3) },
      {
        ...state,
        indicators: [
          { id: "ind-1", type: "not-a-vela-indicator", inputs: {}, hidden: false },
        ],
      },
      {
        ...state,
        drawingsBySymbol: {
          "BTC-USD": { version: 1, drawings: [{ id: "broken" }] },
        },
      },
    ]) {
      const response = await harness.app.inject({
        method: "PUT",
        url: CHART_WORKSPACE_PATH,
        headers: harness.authHeaders(),
        payload,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        error: { code: "validation_error" },
      });
    }
    expect(harness.store.snapshot()).toEqual([]);
    expect(harness.auditStore.snapshotEvents()).toEqual([]);

    const saved = await harness.app.inject({
      method: "PUT",
      url: CHART_WORKSPACE_PATH,
      headers: harness.authHeaders(),
      payload: state,
    });
    expect(saved.statusCode).toBe(200);
    const savedBody = chartWorkspaceSaveResponseSchema.parse(saved.json());
    expect(savedBody).toMatchObject({
      schemaVersion: 2,
      status: "saved",
      updatedAt: NOW,
      state,
    });
    expect(harness.store.snapshot()).toHaveLength(1);
    expect(harness.store.snapshot()[0]).toMatchObject({
      operatorEmail: ADMIN_EMAIL,
      schemaVersion: 2,
      updatedBy: `admin:${ADMIN_EMAIL}`,
    });
    expect(harness.auditStore.snapshotEvents()).toMatchObject([
      {
        actor: `admin:${ADMIN_EMAIL}`,
        action: "chart.workspace.saved",
        provider: null,
        outcome: "replaced",
        occurredAt: NOW,
      },
    ]);
    for (const line of harness.logs) {
      expect(line).not.toContain("synthetic-workspace-marker");
    }
    expect(JSON.stringify(harness.auditStore.snapshotEvents())).not.toContain(
      "synthetic-workspace-marker",
    );

    const loaded = await harness.app.inject({
      method: "GET",
      url: CHART_WORKSPACE_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(loaded.statusCode).toBe(200);
    expect(chartWorkspaceResponseSchema.parse(loaded.json())).toMatchObject({
      schemaVersion: 2,
      status: "ok",
      state,
      updatedAt: NOW,
      reason: null,
      storedSchemaVersion: null,
    });
  });

  it("returns a safe invalid fallback response for corrupted or unsupported persisted state", async () => {
    const harness = await createHarness();
    harness.store.seed(ADMIN_EMAIL, 7, validState());
    const unsupported = await harness.app.inject({
      method: "GET",
      url: CHART_WORKSPACE_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(unsupported.statusCode).toBe(200);
    expect(chartWorkspaceResponseSchema.parse(unsupported.json())).toEqual({
      schemaVersion: 2,
      status: "invalid",
      state: null,
      updatedAt: NOW,
      reason: "unsupported_schema_version",
      storedSchemaVersion: 7,
    });

    harness.store.seed(ADMIN_EMAIL, 1, {
      schemaVersion: 1,
      layout: "single",
      selection: { symbol: "BTC-USD", timeframe: "1h", rangePreset: "1M" },
      indicators: "corrupted",
    });
    const corrupted = await harness.app.inject({
      method: "GET",
      url: CHART_WORKSPACE_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(corrupted.statusCode).toBe(200);
    expect(chartWorkspaceResponseSchema.parse(corrupted.json())).toEqual({
      schemaVersion: 2,
      status: "invalid",
      state: null,
      updatedAt: NOW,
      reason: "invalid_state",
      storedSchemaVersion: null,
    });
    expect(corrupted.body).not.toContain("corrupted");
    expect(corrupted.body).not.toContain("synthetic-workspace-marker");
    expect(harness.logs.join("\n")).not.toContain("synthetic-workspace-marker");
  });

  it("migrates validated v1 workspace state on read and save while rejecting corrupt v1", async () => {
    const harness = await createHarness();
    harness.store.seed(ADMIN_EMAIL, 1, validV1State());
    const loaded = await harness.app.inject({
      method: "GET",
      url: CHART_WORKSPACE_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(loaded.statusCode).toBe(200);
    const body = chartWorkspaceResponseSchema.parse(loaded.json());
    expect(body).toMatchObject({
      schemaVersion: 2,
      status: "ok",
      updatedAt: NOW,
      reason: null,
      storedSchemaVersion: null,
    });
    expect(body.state).toMatchObject({
      schemaVersion: 2,
      layout: "single",
      activeCellId: "cell-1",
      selection: { symbol: "LINK-USD", timeframe: "4h", rangePreset: "3M" },
      panel: "objects",
      watchlist: { selectedSymbol: "LINK-USD" },
    });
    expect(body.state?.cells).toHaveLength(4);
    expect(body.state?.cells[0]?.selection.symbol).toBe("LINK-USD");
    expect(body.state?.cells[1]?.selection.symbol).toBe("ETH-USD");

    const saved = await harness.app.inject({
      method: "PUT",
      url: CHART_WORKSPACE_PATH,
      headers: harness.authHeaders(),
      payload: validV1State(),
    });
    expect(saved.statusCode).toBe(200);
    const savedBody = chartWorkspaceSaveResponseSchema.parse(saved.json());
    expect(savedBody.schemaVersion).toBe(2);
    expect(savedBody.state.cells).toHaveLength(4);
    expect(harness.store.snapshot()[0]?.schemaVersion).toBe(2);

    harness.store.seed(ADMIN_EMAIL, 1, { schemaVersion: 1, layout: "single" });
    const corrupt = await harness.app.inject({
      method: "GET",
      url: CHART_WORKSPACE_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(chartWorkspaceResponseSchema.parse(corrupt.json())).toMatchObject({
      schemaVersion: 2,
      status: "invalid",
      reason: "invalid_state",
      storedSchemaVersion: null,
    });
  });

  it("saves, lists, validates, falls back on corrupt saved layouts, audits and deletes", async () => {
    const harness = await createHarness();
    const document = validSavedLayout();
    expect(
      (await harness.app.inject({ method: "GET", url: CHART_SAVED_LAYOUT_PATH }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await harness.app.inject({
          method: "PUT",
          url: `${CHART_SAVED_LAYOUT_PATH}/${document.id}`,
          headers: MUTATION_HEADERS,
          payload: document,
        })
      ).statusCode,
    ).toBe(401);

    const missingOrigin = await harness.app.inject({
      method: "PUT",
      url: `${CHART_SAVED_LAYOUT_PATH}/${document.id}`,
      headers: { cookie: harness.cookie, "x-csrf-token": harness.csrf },
      payload: document,
    });
    expect(missingOrigin.statusCode).toBe(403);
    const missingCsrf = await harness.app.inject({
      method: "PUT",
      url: `${CHART_SAVED_LAYOUT_PATH}/${document.id}`,
      headers: { ...MUTATION_HEADERS, cookie: harness.cookie },
      payload: document,
    });
    expect(missingCsrf.statusCode).toBe(403);

    const emptyList = await harness.app.inject({
      method: "GET",
      url: CHART_SAVED_LAYOUT_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(emptyList.statusCode).toBe(200);
    expect(chartSavedLayoutListResponseSchema.parse(emptyList.json())).toEqual({
      schemaVersion: 1,
      layouts: [],
      invalidCount: 0,
    });

    for (const payload of [
      { ...document, id: "other-id" },
      { ...document, layout: "2x2" },
      { ...document, cells: document.cells.slice(0, 3) },
      { ...document, extra: true },
      { ...document, name: "   " },
    ]) {
      const response = await harness.app.inject({
        method: "PUT",
        url: `${CHART_SAVED_LAYOUT_PATH}/${document.id}`,
        headers: harness.authHeaders(),
        payload,
      });
      expect(response.statusCode).toBe(400);
    }
    const badPath = await harness.app.inject({
      method: "PUT",
      url: `${CHART_SAVED_LAYOUT_PATH}/bad%20id`,
      headers: harness.authHeaders(),
      payload: document,
    });
    expect(badPath.statusCode).toBe(400);

    const saved = await harness.app.inject({
      method: "PUT",
      url: `${CHART_SAVED_LAYOUT_PATH}/${document.id}`,
      headers: harness.authHeaders(),
      payload: document,
    });
    expect(saved.statusCode).toBe(200);
    const savedBody = chartSavedLayoutSaveResponseSchema.parse(saved.json());
    expect(savedBody).toMatchObject({
      schemaVersion: 1,
      status: "saved",
      layout: {
        ...document,
        createdAt: NOW,
        updatedAt: NOW,
      },
    });
    expect(harness.auditStore.snapshotEvents()).toMatchObject([
      {
        actor: `admin:${ADMIN_EMAIL}`,
        action: "chart.layout.saved",
        outcome: "created",
        occurredAt: NOW,
        metadata: { layoutId: document.id, layout: "grid", cellCount: 4 },
      },
    ]);

    const replaced = await harness.app.inject({
      method: "PUT",
      url: `${CHART_SAVED_LAYOUT_PATH}/${document.id}`,
      headers: harness.authHeaders(),
      payload: { ...document, name: "Renamed grid" },
    });
    expect(replaced.statusCode).toBe(200);
    expect(
      chartSavedLayoutSaveResponseSchema.parse(replaced.json()).layout.name,
    ).toBe("Renamed grid");
    expect(harness.auditStore.snapshotEvents().at(-1)).toMatchObject({
      action: "chart.layout.saved",
      outcome: "replaced",
    });

    harness.layoutStore.seed(ADMIN_EMAIL, "corrupt-layout", 1, {
      schemaVersion: 1,
      layout: "grid",
      extra: "synthetic-saved-layout-marker",
    });
    harness.layoutStore.seed(ADMIN_EMAIL, "future-layout", 9, validSavedLayout());
    const listed = await harness.app.inject({
      method: "GET",
      url: CHART_SAVED_LAYOUT_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(listed.statusCode).toBe(200);
    const listBody = chartSavedLayoutListResponseSchema.parse(listed.json());
    expect(listBody.layouts).toHaveLength(1);
    expect(listBody.layouts[0]).toMatchObject({
      id: document.id,
      name: "Renamed grid",
    });
    expect(listBody.invalidCount).toBe(2);
    expect(listed.body).not.toContain("synthetic-saved-layout-marker");
    expect(harness.logs.join("\n")).not.toContain(
      "synthetic-saved-layout-marker",
    );

    const deleted = await harness.app.inject({
      method: "DELETE",
      url: `${CHART_SAVED_LAYOUT_PATH}/${document.id}`,
      headers: harness.authHeaders(),
    });
    expect(deleted.statusCode).toBe(200);
    expect(chartSavedLayoutDeleteResponseSchema.parse(deleted.json())).toEqual({
      schemaVersion: 1,
      status: "deleted",
      id: document.id,
    });
    expect(harness.auditStore.snapshotEvents().at(-1)).toMatchObject({
      action: "chart.layout.deleted",
      outcome: "deleted",
      metadata: { layoutId: document.id },
    });
    const missing = await harness.app.inject({
      method: "DELETE",
      url: `${CHART_SAVED_LAYOUT_PATH}/${document.id}`,
      headers: harness.authHeaders(),
    });
    expect(missing.statusCode).toBe(404);
  });
});
