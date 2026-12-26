/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  SESSION_COOKIE_NAME,
  auditExportResponseSchema,
  auditListResponseSchema,
  controlStateResponseSchema,
  createLogger,
  killSwitchUpdateResponseSchema,
  providerControlUpdateResponseSchema,
  type CancelledBacktestRecord,
} from "@chartheart/shared";
import { buildServer, ControlService, createInMemoryControlStore } from "@chartheart/server";
import {
  TEST_ORIGIN,
  TEST_SETUP_TOKEN,
  createMemoryAuthStore,
  testAuthConfig,
} from "./support/auth-fixtures.js";
import {
  createMemoryAuditStore,
  createMemorySecretVaultStore,
  createTestKeyringMaterial,
  keyringReader,
  type MemoryAuditStore,
  type MemorySecretVaultStore,
} from "./support/settings-fixtures.js";

const ADMIN_EMAIL = "operator-control@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const WRONG_PASSWORD = "wrong-password-secret-value";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};
const NOW = "2026-12-26T10:00:00.000Z";

const apps: FastifyInstance[] = [];

afterEach(async () => {
  while (apps.length > 0) {
    await apps.pop()?.close();
  }
});

interface Harness {
  readonly app: FastifyInstance;
  readonly auditStore: MemoryAuditStore;
  readonly vaultStore: MemorySecretVaultStore;
  readonly controlStore: ReturnType<typeof createInMemoryControlStore>;
  readonly cookie: string;
  readonly csrf: string;
  readonly cancelled: CancelledBacktestRecord[];
  cancelCalls: number;
  advanceMs(ms: number): void;
  authHeaders(extra?: Record<string, string>): Record<string, string>;
}

function cancelRecord(): CancelledBacktestRecord {
  return {
    backtestId: randomUUID(),
    approvalId: randomUUID(),
    planId: randomUUID(),
    runId: randomUUID(),
    planHash: "a".repeat(64),
    snapshotHash: "b".repeat(64),
    symbol: "BTC-USD",
    timeframe: "1h",
    barCount: 120,
  };
}

async function createHarness(options: {
  readonly loginThrottle?: { readonly baseDelayMs: number; readonly maxDelayMs: number; readonly freeAttempts: number };
} = {}): Promise<Harness> {
  const keyring = createTestKeyringMaterial(1, [1]).json;
  const authStore = createMemoryAuthStore();
  const vaultStore = createMemorySecretVaultStore();
  const auditStore = createMemoryAuditStore();
  const controlStore = createInMemoryControlStore();
  const cancelled: CancelledBacktestRecord[] = [];
  let cancelCalls = 0;
  let nowMs = Date.parse(NOW);
  const clock = () => new Date(nowMs);
  const app = buildServer({
    authStore,
    authConfig: testAuthConfig({
      ...(options.loginThrottle === undefined
        ? {}
        : { loginThrottle: options.loginThrottle }),
    }),
    vaultStore,
    auditStore,
    auditQueryStore: auditStore,
    controlStore,
    cancelBacktests: async () => {
      cancelCalls += 1;
      cancelled.push(cancelRecord());
      return cancelled;
    },
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: keyringReader(keyring),
    clock,
    logger: createLogger({ level: "silent" }),
    databaseCheck: () => Promise.resolve(true),
  });
  apps.push(app);
  const setup = await app.inject({
    method: "POST",
    url: "/api/auth/setup",
    headers: MUTATION_HEADERS,
    payload: {
      setupToken: TEST_SETUP_TOKEN,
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
  expect(cookie.startsWith(`${SESSION_COOKIE_NAME}=`)).toBe(true);
  const csrf = login.json<{ csrfToken: string }>().csrfToken;
  const harness: Harness = {
    app,
    auditStore,
    vaultStore,
    controlStore,
    cookie,
    csrf,
    cancelled,
    get cancelCalls() {
      return cancelCalls;
    },
    set cancelCalls(value: number) {
      cancelCalls = value;
    },
    advanceMs(ms: number): void {
      nowMs += ms;
    },
    authHeaders(extra = {}) {
      return {
        ...MUTATION_HEADERS,
        cookie,
        "x-csrf-token": csrf,
        ...extra,
      };
    },
  };
  return harness;
}

describe("global Kill Switch and provider controls", () => {
  it("protects control routes with Admin auth, Origin, Sec-Fetch-Site and CSRF", async () => {
    const harness = await createHarness();
    expect(
      (await harness.app.inject({ method: "GET", url: "/api/control/state" }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await harness.app.inject({
          method: "POST",
          url: "/api/control/kill-switch",
          headers: MUTATION_HEADERS,
          payload: { paused: true },
        })
      ).statusCode,
    ).toBe(401);
    for (const headers of [
      { ...MUTATION_HEADERS, cookie: harness.cookie, "x-csrf-token": "wrong" },
      { cookie: harness.cookie, "x-csrf-token": harness.csrf },
      {
        origin: "https://evil.example",
        "sec-fetch-site": "same-origin",
        cookie: harness.cookie,
        "x-csrf-token": harness.csrf,
      },
      {
        origin: TEST_ORIGIN,
        "sec-fetch-site": "cross-site",
        cookie: harness.cookie,
        "x-csrf-token": harness.csrf,
      },
    ]) {
      const response = await harness.app.inject({
        method: "POST",
        url: "/api/control/kill-switch",
        headers,
        payload: { paused: true },
      });
      expect(response.statusCode).toBe(403);
    }
    expect(
      (
        await harness.app.inject({
          method: "GET",
          url: "/api/control/state",
          headers: { cookie: harness.cookie },
        })
      ).statusCode,
    ).toBe(200);
  });

  it("toggles the persistent global Kill Switch, audits transitions and cancellation, and aborts active runs", async () => {
    const harness = await createHarness();
    const initial = await harness.app.inject({
      method: "GET",
      url: "/api/control/state",
      headers: { cookie: harness.cookie },
    });
    expect(initial.statusCode).toBe(200);
    expect(controlStateResponseSchema.parse(initial.json())).toMatchObject({
      schemaVersion: 1,
      killSwitch: { paused: false },
      providers: [],
    });

    const enabled = await harness.app.inject({
      method: "POST",
      url: "/api/control/kill-switch",
      headers: harness.authHeaders(),
      payload: { paused: true },
    });
    expect(enabled.statusCode).toBe(200);
    const enabledBody = killSwitchUpdateResponseSchema.parse(enabled.json());
    expect(enabledBody).toMatchObject({
      schemaVersion: 1,
      killSwitch: { paused: true, updatedBy: `admin:${ADMIN_EMAIL}` },
      cancelledBacktests: 1,
    });
    expect(harness.cancelCalls).toBe(1);
    expect(await harness.controlStore.isKillSwitchPaused()).toBe(true);
    expect(enabledBody.killSwitch.updatedAt).toBe(NOW);

    const events = harness.auditStore.snapshotEvents();
    const enabledAudit = events.find(
      (event) => event.action === "kill_switch.enabled",
    );
    expect(enabledAudit).toMatchObject({
      actor: `admin:${ADMIN_EMAIL}`,
      provider: null,
      action: "kill_switch.enabled",
      outcome: "enabled",
      occurredAt: NOW,
      metadata: {
        state: "enabled",
        reason: "manual",
        cancelledBacktests: 1,
      },
    });
    const cancelledAudit = events.find(
      (event) => event.action === "quant.backtest.cancelled",
    );
    expect(cancelledAudit).toMatchObject({
      actor: `admin:${ADMIN_EMAIL}`,
      provider: null,
      outcome: "cancelled",
      metadata: {
        backtestId: harness.cancelled[0]?.backtestId,
        approvalId: harness.cancelled[0]?.approvalId,
        planHash: "a".repeat(64),
        snapshotHash: "b".repeat(64),
        symbol: "BTC-USD",
        timeframe: "1h",
        barCount: 120,
        failureCode: "kill_switch_active",
        status: "aborted",
      },
    });

    const disabled = await harness.app.inject({
      method: "POST",
      url: "/api/control/kill-switch",
      headers: harness.authHeaders(),
      payload: { paused: false },
    });
    expect(disabled.statusCode).toBe(200);
    expect(killSwitchUpdateResponseSchema.parse(disabled.json())).toMatchObject({
      killSwitch: { paused: false },
      cancelledBacktests: 0,
    });
    expect(await harness.controlStore.isKillSwitchPaused()).toBe(false);
    expect(
      harness.auditStore
        .snapshotEvents()
        .find((event) => event.action === "kill_switch.disabled"),
    ).toMatchObject({
      actor: `admin:${ADMIN_EMAIL}`,
      outcome: "disabled",
      metadata: { state: "disabled", reason: "manual" },
    });

    const invalid = await harness.app.inject({
      method: "POST",
      url: "/api/control/kill-switch",
      headers: harness.authHeaders(),
      payload: { paused: "yes" },
    });
    expect(invalid.statusCode).toBe(400);

    const service = new ControlService({
      controlStore: harness.controlStore,
      auditStore: harness.auditStore,
      clock: () => new Date(NOW),
      logger: createLogger({ level: "silent" }),
    });
    const controller = new AbortController();
    const unregister = service.registerAbortController(controller);
    await service.setKillSwitch("admin:test@example.test", true);
    expect(controller.signal.aborted).toBe(true);
    unregister();
  });

  it("disables and re-enables a provider without deleting encrypted credentials and audits both transitions", async () => {
    const harness = await createHarness();
    const secretKey = ["synthetic", "control", randomUUID()].join("-");
    const secretValue = ["synthetic", "control-secret", randomUUID()].join("-");
    const save = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: harness.authHeaders(),
      payload: {
        credentials: { api_key: secretKey, api_secret: secretValue },
      },
    });
    expect(save.statusCode).toBe(200);
    const storedBefore = harness.vaultStore.snapshotSecrets();

    const disabled = await harness.app.inject({
      method: "POST",
      url: "/api/control/providers/alpaca",
      headers: harness.authHeaders(),
      payload: { disabled: true },
    });
    expect(disabled.statusCode).toBe(200);
    const parsedDisabled = providerControlUpdateResponseSchema.parse(
      disabled.json(),
    );
    expect(parsedDisabled.control).toMatchObject({
      provider: "alpaca",
      disabled: true,
      updatedBy: `admin:${ADMIN_EMAIL}`,
    });
    expect(parsedDisabled.provider).toMatchObject({
      id: "alpaca",
      disabled: true,
      configured: true,
      stored: {
        fields: ["api_key", "api_secret"],
        keyVersions: [1],
      },
    });
    expect(parsedDisabled.provider.gaps.join(" ")).toContain(
      "Alpaca is disabled in Settings",
    );
    expect(harness.vaultStore.snapshotSecrets()).toEqual(storedBefore);
    expect(disabled.body).not.toContain(secretKey);
    expect(disabled.body).not.toContain(secretValue);

    const events = harness.auditStore.snapshotEvents();
    expect(
      events.find((event) => event.action === "provider.disabled"),
    ).toMatchObject({
      actor: `admin:${ADMIN_EMAIL}`,
      provider: "alpaca",
      outcome: "disabled",
      metadata: { state: "disabled", reason: "manual" },
    });

    const state = await harness.app.inject({
      method: "GET",
      url: "/api/control/state",
      headers: { cookie: harness.cookie },
    });
    expect(controlStateResponseSchema.parse(state.json()).providers).toEqual([
      expect.objectContaining({ provider: "alpaca", disabled: true }),
    ]);

    const enabled = await harness.app.inject({
      method: "POST",
      url: "/api/control/providers/alpaca",
      headers: harness.authHeaders(),
      payload: { disabled: false },
    });
    expect(enabled.statusCode).toBe(200);
    expect(providerControlUpdateResponseSchema.parse(enabled.json())).toMatchObject({
      provider: {
        id: "alpaca",
        disabled: false,
        configured: true,
        stored: { fields: ["api_key", "api_secret"] },
      },
      control: { provider: "alpaca", disabled: false },
    });
    expect(harness.vaultStore.snapshotSecrets()).toEqual(storedBefore);
    expect(
      harness.auditStore
        .snapshotEvents()
        .find((event) => event.action === "provider.enabled"),
    ).toMatchObject({
      actor: `admin:${ADMIN_EMAIL}`,
      provider: "alpaca",
      outcome: "enabled",
      metadata: { state: "enabled", reason: "manual" },
    });
    expect(JSON.stringify(harness.auditStore.snapshotEvents())).not.toContain(
      secretKey,
    );
    expect(JSON.stringify(harness.auditStore.snapshotEvents())).not.toContain(
      secretValue,
    );

    const unknown = await harness.app.inject({
      method: "POST",
      url: "/api/control/providers/unknown",
      headers: harness.authHeaders(),
      payload: { disabled: true },
    });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ error: { code: "unknown_provider" } });
    const invalidBody = await harness.app.inject({
      method: "POST",
      url: "/api/control/providers/alpaca",
      headers: harness.authHeaders(),
      payload: { disabled: "yes" },
    });
    expect(invalidBody.statusCode).toBe(400);
  });
});

describe("Audit Log viewer API, export and auth event coverage", () => {
  it("audits setup, failed/throttled/successful login, logout and logout-all without credentials", async () => {
    const harness = await createHarness({
      loginThrottle: { baseDelayMs: 1_000, maxDelayMs: 5_000, freeAttempts: 1 },
    });
    harness.auditStore.clear();
    const failedOne = await harness.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: MUTATION_HEADERS,
      payload: { email: ADMIN_EMAIL, password: WRONG_PASSWORD },
    });
    expect(failedOne.statusCode).toBe(401);
    const failedTwo = await harness.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: MUTATION_HEADERS,
      payload: { email: ADMIN_EMAIL, password: WRONG_PASSWORD },
    });
    expect(failedTwo.statusCode).toBe(401);
    const throttled = await harness.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: MUTATION_HEADERS,
      payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(throttled.statusCode).toBe(429);

    // Advance past the throttle window and log in again.
    harness.advanceMs(2_000);
    const login = await harness.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: {
        ...MUTATION_HEADERS,
        ...(harness.cookie === "" ? {} : { cookie: harness.cookie }),
      },
      payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    const freshCookie =
      String(login.headers["set-cookie"] ?? "").split(";")[0] ?? "";
    const freshCsrf = login.json<{ csrfToken: string }>().csrfToken;

    const logout = await harness.app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: {
        ...MUTATION_HEADERS,
        cookie: freshCookie,
        "x-csrf-token": freshCsrf,
      },
      payload: {},
    });
    expect(logout.statusCode).toBe(200);

    const loginAgain = await harness.app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: MUTATION_HEADERS,
      payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(loginAgain.statusCode).toBe(200);
    const cookie2 = String(loginAgain.headers["set-cookie"] ?? "").split(";")[0] ?? "";
    const csrf2 = loginAgain.json<{ csrfToken: string }>().csrfToken;
    const logoutAll = await harness.app.inject({
      method: "POST",
      url: "/api/auth/logout-all",
      headers: {
        ...MUTATION_HEADERS,
        cookie: cookie2,
        "x-csrf-token": csrf2,
      },
      payload: {},
    });
    expect(logoutAll.statusCode).toBe(200);

    const events = harness.auditStore.snapshotEvents();
    const actions = events.map((event) => `${event.action}:${event.outcome}`);
    expect(actions).toContain("auth.login.failed:failed");
    expect(actions).toContain("auth.login.throttled:denied");
    expect(actions).toContain("auth.login.succeeded:success");
    expect(actions).toContain("auth.logout:success");
    expect(actions).toContain("auth.logout_all:success");
    const serialized = JSON.stringify(events);
    for (const secret of [ADMIN_PASSWORD, WRONG_PASSWORD, TEST_SETUP_TOKEN]) {
      expect(serialized).not.toContain(secret);
    }
    expect(
      events.find((event) => event.action === "auth.login.failed")?.metadata,
    ).toEqual({ failureCode: "invalid_credentials" });
    expect(
      events.find((event) => event.action === "auth.login.throttled")?.metadata,
    ).toEqual({ failureCode: "too_many_attempts" });
    // Setup event was cleared before the failed login attempts; verify it is
    // emitted on a fresh harness.
    const fresh = await createHarness();
    expect(
      fresh.auditStore
        .snapshotEvents()
        .map((event) => event.action),
    ).toEqual(["auth.setup.completed", "auth.login.succeeded"]);
  });

  it("filters, paginates and exports audit events with attachment headers and no mutation APIs", async () => {
    const harness = await createHarness();
    // Seed one provider event so provider/action filters are exercised.
    const auditKey = ["synthetic", "audit-key", randomUUID()].join("-");
    const auditSecret = ["synthetic", "audit-secret", randomUUID()].join("-");
    const save = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: harness.authHeaders(),
      payload: {
        credentials: {
          api_key: auditKey,
          api_secret: auditSecret,
        },
      },
    });
    expect(save.statusCode).toBe(200);

    const unauth = await harness.app.inject({
      method: "GET",
      url: "/api/audit/events",
    });
    expect(unauth.statusCode).toBe(401);
    const unauthExport = await harness.app.inject({
      method: "GET",
      url: "/api/audit/export",
    });
    expect(unauthExport.statusCode).toBe(401);

    const listed = await harness.app.inject({
      method: "GET",
      url: "/api/audit/events?category=auth&limit=1&offset=0",
      headers: { cookie: harness.cookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.headers["cache-control"]).toBe("no-store");
    const page = auditListResponseSchema.parse(listed.json());
    expect(page.total).toBe(2);
    expect(page.limit).toBe(1);
    expect(page.offset).toBe(0);
    expect(page.events).toHaveLength(1);
    expect(page.events[0]).toMatchObject({
      actor: `admin:${ADMIN_EMAIL}`,
    });
    expect(["auth.login.succeeded", "auth.setup.completed"]).toContain(
      page.events[0]?.action,
    );

    const secondPage = await harness.app.inject({
      method: "GET",
      url: "/api/audit/events?category=auth&limit=1&offset=1",
      headers: { cookie: harness.cookie },
    });
    const secondPageBody = auditListResponseSchema.parse(secondPage.json());
    expect(new Set([page.events[0]?.action, secondPageBody.events[0]?.action])).toEqual(
      new Set(["auth.login.succeeded", "auth.setup.completed"]),
    );
    const successfulAuth = await harness.app.inject({
      method: "GET",
      url: "/api/audit/events?category=auth&outcome=success",
      headers: { cookie: harness.cookie },
    });
    expect(auditListResponseSchema.parse(successfulAuth.json()).total).toBe(1);

    const providerFilter = await harness.app.inject({
      method: "GET",
      url: "/api/audit/events?category=provider&provider=alpaca&outcome=created",
      headers: { cookie: harness.cookie },
    });
    const providerEvents = auditListResponseSchema.parse(providerFilter.json());
    expect(providerEvents.total).toBe(1);
    expect(providerEvents.events[0]).toMatchObject({
      action: "provider.credentials.saved",
      provider: "alpaca",
      outcome: "created",
      metadata: { fields: ["api_key", "api_secret"] },
    });

    const ranged = await harness.app.inject({
      method: "GET",
      url: `/api/audit/events?from=${encodeURIComponent("2026-12-26T09:59:59.000Z")}&to=${encodeURIComponent("2026-12-26T10:00:01.000Z")}`,
      headers: { cookie: harness.cookie },
    });
    expect(auditListResponseSchema.parse(ranged.json()).total).toBe(3);

    for (const query of [
      "?category=unknown",
      "?limit=0",
      "?limit=201",
      "?from=not-a-date",
      `?from=${encodeURIComponent("2026-12-27T00:00:00.000Z")}&to=${encodeURIComponent("2026-12-26T00:00:00.000Z")}`,
    ]) {
      const invalid = await harness.app.inject({
        method: "GET",
        url: `/api/audit/events${query}`,
        headers: { cookie: harness.cookie },
      });
      expect(invalid.statusCode).toBe(400);
    }

    const exported = await harness.app.inject({
      method: "GET",
      url: "/api/audit/export?category=provider&provider=alpaca",
      headers: { cookie: harness.cookie },
    });
    expect(exported.statusCode).toBe(200);
    expect(exported.headers["content-type"]).toContain("application/json");
    expect(exported.headers["cache-control"]).toBe("no-store");
    expect(exported.headers["content-disposition"]).toMatch(
      /^attachment; filename="chartheart-audit-[A-Za-z0-9_-]+\.json"$/,
    );
    const exportBody = auditExportResponseSchema.parse(exported.json());
    expect(exportBody.count).toBe(1);
    expect(exportBody.truncated).toBe(false);
    expect(exportBody.filters).toEqual({ category: "provider", provider: "alpaca" });
    expect(exportBody.events[0]?.action).toBe("provider.credentials.saved");
    expect(exported.body).not.toContain(auditKey);
    expect(exported.body).not.toContain(auditSecret);
    expect(exported.body).not.toContain(ADMIN_PASSWORD);

    // No update/delete HTTP APIs exist for the Audit Log.
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      const mutation = await harness.app.inject({
        method,
        url: "/api/audit/events",
        headers: harness.authHeaders(),
        payload: {},
      });
      expect([401, 403, 404, 405]).toContain(mutation.statusCode);
    }
  });
});
