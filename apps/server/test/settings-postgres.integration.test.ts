/* eslint-disable @typescript-eslint/require-await -- deterministic Promise-returning provider transport stubs */
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresAuditStore,
  createPostgresAuthStore,
  createPostgresSecretVaultStore,
  runMigrations,
  type DatabaseClient,
  type DatabasePool,
} from "@chartheart/db";
import { buildServer } from "@chartheart/server";
import {
  SESSION_COOKIE_NAME,
  createLogger,
  providerDeleteResponseSchema,
  providerSaveResponseSchema,
  providerSettingsResponseSchema,
  providerTestResponseSchema,
  type DestinationStream,
} from "@chartheart/shared";
import {
  TEST_ORIGIN,
  testAuthConfig,
} from "./support/auth-fixtures.js";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "../src/providers.js";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;
const ADMIN_EMAIL = "operator-settings@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};

function syntheticSecret(label: string): string {
  return [label, randomUUID().replaceAll("-", "")].join("-");
}

function createKeyringJson(
  activeVersion: number,
  keys: Readonly<Record<string, string>>,
): string {
  return JSON.stringify({ activeVersion, keys });
}

function deterministicKeyBytes(seed: number): Buffer {
  return Buffer.from(
    Array.from({ length: 32 }, (_, index) => (index * seed + 5) % 256),
  );
}

interface Harness {
  readonly app: FastifyInstance;
  readonly keyringPath: string;
  readonly logs: string[];
  readonly requests: ProviderHttpRequest[];
  readonly cookie: string;
  readonly csrf: string;
  writeKeyring(json: string): void;
}

const harnesses: Harness[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe.skipIf(databaseUrl === undefined)("Provider settings against real Postgres", () => {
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
    await pool.query(
      "TRUNCATE sessions, admin_users, login_throttles, vault_secrets, provider_configs, audit_events CASCADE",
    );
  });

  async function createHarness(
    transport: ProviderTransport,
    initialKeyring: string,
  ): Promise<Harness> {
    if (databaseUrl === undefined) {
      throw new Error("database URL is required");
    }
    const dir = mkdtempSync(join(tmpdir(), "chartheart-settings-pg-"));
    tempDirs.push(dir);
    const keyringPath = join(dir, "vault_keyring.json");
    writeFileSync(keyringPath, initialKeyring, "utf8");
    const lines: string[] = [];
    const destination: DestinationStream = {
      write(line: string): void {
        lines.push(line);
      },
    };
    const requests: ProviderHttpRequest[] = [];
    const wrappedTransport: ProviderTransport = {
      request(input): Promise<ProviderHttpResponse> {
        requests.push(input);
        return transport.request(input);
      },
    };
    let nowMs = Date.parse("2026-12-25T10:00:00.000Z");
    const app = buildServer({
      authStore: createPostgresAuthStore(pool),
      authConfig: testAuthConfig(),
      vaultStore: createPostgresSecretVaultStore(pool),
      auditStore: createPostgresAuditStore(pool),
      vaultKeyFile: keyringPath,
      providerTransport: wrappedTransport,
      clock: () => {
        nowMs += 1_000;
        return new Date(nowMs);
      },
      logger: createLogger({ level: "info", destination }),
      databaseCheck: async () => {
        await pool.query("SELECT 1");
        return true;
      },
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
    expect(cookie.startsWith(`${SESSION_COOKIE_NAME}=`)).toBe(true);
    const harness: Harness = {
      app,
      keyringPath,
      logs: lines,
      requests,
      cookie,
      csrf: login.json<{ csrfToken: string }>().csrfToken,
      writeKeyring(json: string): void {
        writeFileSync(keyringPath, json, "utf8");
      },
    };
    harnesses.push(harness);
    return harness;
  }

  function mutationHeaders(harness: Harness): Record<string, string> {
    return {
      ...MUTATION_HEADERS,
      cookie: harness.cookie,
      "x-csrf-token": harness.csrf,
    };
  }

  it("stores encrypted keys, tests with decrypted secrets, replaces, deletes and audits append-only rows", async () => {
    if (databaseUrl === undefined) {
      return;
    }
    const transport: ProviderTransport = {
      async request(): Promise<ProviderHttpResponse> {
        return {
          status: 200,
          body: { bars: [], symbol: "AAPL", next_page_token: null },
        };
      },
    };
    const harness = await createHarness(
      transport,
      createKeyringJson(1, { "1": deterministicKeyBytes(7).toString("base64") }),
    );
    const apiKey = syntheticSecret("postgres-alpaca-key");
    const apiSecret = syntheticSecret("postgres-alpaca-secret");

    const save = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: mutationHeaders(harness),
      payload: { credentials: { api_key: apiKey, api_secret: apiSecret } },
    });
    expect(save.statusCode).toBe(200);
    expect(providerSaveResponseSchema.parse(save.json()).result.outcome).toBe("created");
    expect(save.body).not.toContain(apiKey);
    expect(save.body).not.toContain(apiSecret);

    const stored = await pool.query<{
      secret_type: string;
      key_version: number;
      nonce: Buffer;
      ciphertext: Buffer;
      auth_tag: Buffer;
    }>(
      "SELECT secret_type, key_version, nonce, ciphertext, auth_tag FROM vault_secrets WHERE provider = 'alpaca' ORDER BY secret_type",
    );
    expect(stored.rows).toHaveLength(2);
    for (const row of stored.rows) {
      expect(row.key_version).toBe(1);
      expect(row.nonce.length).toBe(12);
      expect(row.auth_tag.length).toBe(16);
      expect(row.ciphertext.toString("utf8")).not.toContain(apiKey);
      expect(row.ciphertext.toString("utf8")).not.toContain(apiSecret);
      expect(row.ciphertext.toString("base64")).not.toContain(
        Buffer.from(apiKey).toString("base64"),
      );
      expect(row.ciphertext.toString("base64")).not.toContain(
        Buffer.from(apiSecret).toString("base64"),
      );
    }

    const get = await harness.app.inject({
      method: "GET",
      url: "/api/settings/providers",
      headers: { cookie: harness.cookie },
    });
    expect(get.statusCode).toBe(200);
    const listed = providerSettingsResponseSchema.parse(get.json());
    expect(listed.vault.state).toBe("ready");
    expect(listed.providers.find((provider) => provider.id === "alpaca")).toMatchObject({
      state: "configured",
      stored: { fields: ["api_key", "api_secret"], keyVersions: [1] },
    });
    expect(get.body).not.toContain(apiKey);
    expect(get.body).not.toContain(apiSecret);

    const tested = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: mutationHeaders(harness),
      payload: {},
    });
    expect(tested.statusCode).toBe(200);
    expect(providerTestResponseSchema.parse(tested.json()).result.outcome).toBe("success");
    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]?.headers["APCA-API-KEY-ID"]).toBe(apiKey);
    expect(harness.requests[0]?.headers["APCA-API-SECRET-KEY"]).toBe(apiSecret);
    expect(tested.body).not.toContain(apiKey);
    expect(tested.body).not.toContain(apiSecret);

    const beforeReplace = await pool.query<{ secret_type: string; ciphertext: Buffer; nonce: Buffer }>(
      "SELECT secret_type, ciphertext, nonce FROM vault_secrets WHERE provider = 'alpaca'",
    );
    const newKey = syntheticSecret("postgres-alpaca-key-new");
    const newSecret = syntheticSecret("postgres-alpaca-secret-new");
    const replace = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: mutationHeaders(harness),
      payload: { credentials: { api_key: newKey, api_secret: newSecret } },
    });
    expect(replace.statusCode).toBe(200);
    expect(providerSaveResponseSchema.parse(replace.json()).result.outcome).toBe("replaced");
    const afterReplace = await pool.query<{ secret_type: string; ciphertext: Buffer; nonce: Buffer }>(
      "SELECT secret_type, ciphertext, nonce FROM vault_secrets WHERE provider = 'alpaca'",
    );
    for (const row of afterReplace.rows) {
      const old = beforeReplace.rows.find((entry) => entry.secret_type === row.secret_type);
      expect(old?.ciphertext.equals(row.ciphertext)).toBe(false);
      expect(old?.nonce.equals(row.nonce)).toBe(false);
    }
    const testedAgain = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: mutationHeaders(harness),
      payload: {},
    });
    expect(providerTestResponseSchema.parse(testedAgain.json()).result.outcome).toBe("success");
    expect(harness.requests[1]?.headers["APCA-API-KEY-ID"]).toBe(newKey);
    expect(harness.requests[1]?.headers["APCA-API-SECRET-KEY"]).toBe(newSecret);

    const remove = await harness.app.inject({
      method: "DELETE",
      url: "/api/settings/providers/alpaca/credentials",
      headers: mutationHeaders(harness),
    });
    expect(remove.statusCode).toBe(200);
    expect(providerDeleteResponseSchema.parse(remove.json()).result.fields).toEqual([
      "api_key",
      "api_secret",
    ]);
    const remaining = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM vault_secrets WHERE provider = 'alpaca'",
    );
    expect(remaining.rows[0]?.count).toBe("0");
    const testedAfterDelete = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: mutationHeaders(harness),
      payload: {},
    });
    expect(providerTestResponseSchema.parse(testedAfterDelete.json()).result).toMatchObject({
      outcome: "failed",
      reason: "missing_credentials",
    });
    expect(harness.requests).toHaveLength(2);

    const audit = await pool.query<{
      actor: string;
      action: string;
      provider: string | null;
      outcome: string;
      metadata: Record<string, unknown>;
    }>(
      "SELECT actor, action, provider, outcome, metadata FROM audit_events WHERE action NOT LIKE 'auth.%' ORDER BY occurred_at ASC",
    );
    expect(
      audit.rows.map((row) => [row.action, row.provider, row.outcome, row.metadata]),
    ).toEqual([
      ["provider.credentials.saved", "alpaca", "created", { fields: ["api_key", "api_secret"] }],
      ["provider.connection.tested", "alpaca", "success", {}],
      ["provider.credentials.saved", "alpaca", "replaced", { fields: ["api_key", "api_secret"] }],
      ["provider.connection.tested", "alpaca", "success", {}],
      ["provider.credentials.deleted", "alpaca", "deleted", { fields: ["api_key", "api_secret"] }],
      [
        "provider.connection.tested",
        "alpaca",
        "failed",
        { reason: "missing_credentials" },
      ],
    ]);
    for (const row of audit.rows) {
      expect(row.actor).toBe(`admin:${ADMIN_EMAIL}`);
    }
    const auditText = JSON.stringify(audit.rows);
    for (const secret of [apiKey, apiSecret, newKey, newSecret]) {
      expect(auditText).not.toContain(secret);
      expect(harness.logs.join("\n")).not.toContain(secret);
    }

    await expect(
      pool.query("UPDATE audit_events SET outcome = 'tampered'"),
    ).rejects.toThrow(/append-only/i);
    await expect(pool.query("DELETE FROM audit_events")).rejects.toThrow(/append-only/i);
  });

  it("persists an OpenAI-compatible Base URL and tests it with the decrypted key fixture", async () => {
    const transport: ProviderTransport = {
      async request(): Promise<ProviderHttpResponse> {
        return {
          status: 200,
          body: { object: "list", data: [{ id: "fixture-model", object: "model" }] },
        };
      },
    };
    const material = deterministicKeyBytes(5).toString("base64");
    const harness = await createHarness(
      transport,
      createKeyringJson(1, { "1": material }),
    );
    const apiKey = syntheticSecret("postgres-openai-key");
    const save = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/openai_compatible/credentials",
      headers: mutationHeaders(harness),
      payload: {
        credentials: { api_key: apiKey },
        config: { base_url: "https://llm.fixture.test/v1/" },
      },
    });
    expect(save.statusCode).toBe(200);
    expect(providerSaveResponseSchema.parse(save.json()).provider.config).toEqual({
      baseUrl: "https://llm.fixture.test/v1",
    });
    const configRows = await pool.query<{
      base_url: string;
      last_tested_at: Date | null;
      models: readonly string[];
    }>(
      "SELECT base_url, last_tested_at, models FROM provider_configs WHERE provider = 'openai_compatible'",
    );
    expect(configRows.rows).toEqual([
      { base_url: "https://llm.fixture.test/v1", last_tested_at: null, models: [] },
    ]);

    const tested = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/openai_compatible/test",
      headers: mutationHeaders(harness),
      payload: {},
    });
    expect(tested.statusCode).toBe(200);
    expect(providerTestResponseSchema.parse(tested.json()).result.outcome).toBe("success");
    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]).toEqual({
      url: "https://llm.fixture.test/v1/models",
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${apiKey}`,
      },
    });
    expect(tested.body).not.toContain(apiKey);

    const configAfter = await pool.query<{
      base_url: string;
      last_test_outcome: string;
      last_test_reason: string | null;
      models: readonly string[];
    }>(
      "SELECT base_url, last_test_outcome, last_test_reason, models FROM provider_configs WHERE provider = 'openai_compatible'",
    );
    expect(configAfter.rows).toEqual([
      {
        base_url: "https://llm.fixture.test/v1",
        last_test_outcome: "success",
        last_test_reason: null,
        models: ["fixture-model"],
      },
    ]);
  });

  it("locks the vault on invalid keyring files and audits denied provider operations", async () => {
    const transport: ProviderTransport = {
      async request(): Promise<ProviderHttpResponse> {
        return { status: 200, body: { bars: [], symbol: "AAPL" } };
      },
    };
    const oldKey = deterministicKeyBytes(3);
    const keyringPathMaterial = createKeyringJson(1, {
      "1": oldKey.toString("base64"),
    });
    const harness = await createHarness(transport, keyringPathMaterial);
    const apiKey = syntheticSecret("postgres-locked-key");
    const apiSecret = syntheticSecret("postgres-locked-secret");
    const save = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: mutationHeaders(harness),
      payload: { credentials: { api_key: apiKey, api_secret: apiSecret } },
    });
    expect(save.statusCode).toBe(200);
    const before = await pool.query<{ secret_type: string; ciphertext: Buffer; nonce: Buffer; key_version: number }>(
      "SELECT secret_type, ciphertext, nonce, key_version FROM vault_secrets WHERE provider = 'alpaca' ORDER BY secret_type",
    );

    harness.writeKeyring("{invalid-keyring");
    const settings = await harness.app.inject({
      method: "GET",
      url: "/api/settings/providers",
      headers: { cookie: harness.cookie },
    });
    expect(settings.statusCode).toBe(200);
    const locked = providerSettingsResponseSchema.parse(settings.json());
    expect(locked.vault).toMatchObject({
      state: "locked",
      reason: "keyring_invalid",
      activeKeyVersion: null,
    });
    expect(locked.vault.message).toContain("Secret Vault is locked");
    expect(locked.providers.every((provider) => provider.state === "locked")).toBe(true);
    expect(settings.body).not.toContain(apiKey);
    expect(settings.body).not.toContain(apiSecret);

    const denied = await Promise.all([
      harness.app.inject({
        method: "PUT",
        url: "/api/settings/providers/alpaca/credentials",
        headers: mutationHeaders(harness),
        payload: { credentials: { api_key: apiKey, api_secret: apiSecret } },
      }),
      harness.app.inject({
        method: "POST",
        url: "/api/settings/providers/alpaca/test",
        headers: mutationHeaders(harness),
        payload: {},
      }),
      harness.app.inject({
        method: "DELETE",
        url: "/api/settings/providers/alpaca/credentials",
        headers: mutationHeaders(harness),
      }),
    ]);
    for (const response of denied) {
      expect(response.statusCode).toBe(423);
      expect(response.json()).toMatchObject({
        error: { code: "vault_locked" },
      });
      expect(response.body).not.toContain(apiKey);
      expect(response.body).not.toContain(apiSecret);
    }
    expect(harness.requests).toHaveLength(0);
    const afterDenied = await pool.query<{ secret_type: string; ciphertext: Buffer; nonce: Buffer; key_version: number }>(
      "SELECT secret_type, ciphertext, nonce, key_version FROM vault_secrets WHERE provider = 'alpaca' ORDER BY secret_type",
    );
    expect(afterDenied.rows).toEqual(before.rows);

    const health = await harness.app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);

    const audits = await pool.query<{
      action: string;
      provider: string | null;
      outcome: string;
      metadata: Record<string, unknown>;
    }>(
      "SELECT action, provider, outcome, metadata FROM audit_events WHERE action = 'vault.locked_denied' ORDER BY occurred_at ASC",
    );
    expect(audits.rows).toHaveLength(3);
    for (const row of audits.rows) {
      expect(row).toMatchObject({
        action: "vault.locked_denied",
        provider: "alpaca",
        outcome: "denied",
        metadata: { reason: "keyring_invalid" },
      });
    }
    expect(JSON.stringify(audits.rows)).not.toContain(apiKey);
    expect(harness.logs.join("\n")).not.toContain(apiKey);
    expect(harness.logs.join("\n")).not.toContain(apiSecret);

    const newKey = deterministicKeyBytes(11);
    harness.writeKeyring(createKeyringJson(2, { "2": newKey.toString("base64") }));
    const missingVersion = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: mutationHeaders(harness),
      payload: {},
    });
    expect(missingVersion.statusCode).toBe(423);
    const afterMissingVersion = await pool.query<{ ciphertext: Buffer }>(
      "SELECT ciphertext FROM vault_secrets WHERE provider = 'alpaca' ORDER BY secret_type",
    );
    expect(afterMissingVersion.rows).toEqual(
      before.rows.map((row) => ({ ciphertext: row.ciphertext })),
    );
    const replaceBlocked = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: mutationHeaders(harness),
      payload: {
        credentials: {
          api_key: syntheticSecret("postgres-blocked-key"),
          api_secret: syntheticSecret("postgres-blocked-secret"),
        },
      },
    });
    expect(replaceBlocked.statusCode).toBe(423);
    const stillBefore = await pool.query<{ ciphertext: Buffer }>(
      "SELECT ciphertext FROM vault_secrets WHERE provider = 'alpaca' ORDER BY secret_type",
    );
    expect(stillBefore.rows).toEqual(
      before.rows.map((row) => ({ ciphertext: row.ciphertext })),
    );
    const deleteRecovery = await harness.app.inject({
      method: "DELETE",
      url: "/api/settings/providers/alpaca/credentials",
      headers: mutationHeaders(harness),
    });
    expect(deleteRecovery.statusCode).toBe(200);
    const resavedKey = syntheticSecret("postgres-resaved-key");
    const resavedSecret = syntheticSecret("postgres-resaved-secret");
    const resave = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: mutationHeaders(harness),
      payload: {
        credentials: { api_key: resavedKey, api_secret: resavedSecret },
      },
    });
    expect(resave.statusCode).toBe(200);
    const resavedRows = await pool.query<{ key_version: number }>(
      "SELECT key_version FROM vault_secrets WHERE provider = 'alpaca'",
    );
    expect(resavedRows.rows).toEqual([{ key_version: 2 }, { key_version: 2 }]);
  });
});
