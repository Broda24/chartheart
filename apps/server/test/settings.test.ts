/* eslint-disable @typescript-eslint/require-await -- deterministic Promise-returning provider transport stubs */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  SESSION_COOKIE_NAME,
  createLogger,
  providerDeleteResponseSchema,
  providerSaveResponseSchema,
  providerSettingsResponseSchema,
  providerTestResponseSchema,
  type DestinationStream,
} from "@chartheart/shared";
import { buildServer } from "@chartheart/server";
import {
  TEST_ORIGIN,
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
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "../src/providers.js";
import {
  BEA_PROBE_FIXTURE,
  BLS_PROBE_FIXTURE,
  COINBASE_PROBE_FIXTURE,
  DERIBIT_TICKER_FIXTURE,
  FEAR_GREED_PROBE_FIXTURE,
  FED_H10_CSV_FIXTURE,
  RSS_FEED_FIXTURE,
  TREASURY_PROBE_FIXTURE,
} from "./support/provider-fixtures.js";

const ADMIN_EMAIL = "operator@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};
const OPENAI_COMPATIBLE_BODY = {
  object: "list",
  data: [{ id: "chartheart-fixture-model", object: "model" }],
};

function syntheticSecret(label: string): string {
  return [label, randomUUID().replaceAll("-", "")].join("-");
}

function apiKeyPayload(secret: string): Record<string, string> {
  return { api_key: secret };
}

function alpacaPayload(apiKey: string, apiSecret: string): Record<string, string> {
  return { api_key: apiKey, api_secret: apiSecret };
}

function captureLogs(): { lines: string[]; destination: DestinationStream } {
  const lines: string[] = [];
  return {
    lines,
    destination: {
      write(line: string): void {
        lines.push(line);
      },
    },
  };
}

interface HarnessOptions {
  readonly keyringJson?: string;
  readonly readKeyFile?: (path: string) => string;
  readonly vaultKeyFile?: string | null;
  readonly transport?: ProviderTransport;
  readonly clock?: () => Date;
  readonly captureLogs?: boolean;
}

interface TestHarness {
  readonly app: FastifyInstance;
  readonly vaultStore: MemorySecretVaultStore;
  readonly auditStore: MemoryAuditStore;
  readonly logs: string[];
  readonly cookie: string;
  readonly csrfToken: string;
  setKeyringJson(json: string): void;
}

const apps: FastifyInstance[] = [];

afterEach(async () => {
  while (apps.length > 0) {
    await apps.pop()?.close();
  }
});

async function createHarness(options: HarnessOptions = {}): Promise<TestHarness> {
  let keyringJson =
    options.keyringJson ?? createTestKeyringMaterial(1, [1]).json;
  const authStore = createMemoryAuthStore();
  const vaultStore = createMemorySecretVaultStore();
  const auditStore = createMemoryAuditStore();
  const capture = captureLogs();
  const logger = createLogger({
    level: "info",
    ...(options.captureLogs === false ? {} : { destination: capture.destination }),
  });
  const clock = options.clock ?? (() => new Date("2026-12-25T10:00:00.000Z"));
  const vaultKeyFile =
    options.vaultKeyFile === null
      ? undefined
      : (options.vaultKeyFile ?? "/run/secrets/chartheart_vault_keyring");
  const readKeyFile =
    options.readKeyFile ??
    ((path: string) => {
      keyringReader(keyringJson)(path);
      return keyringJson;
    });
  const app = buildServer({
    authStore,
    authConfig: testAuthConfig(),
    vaultStore,
    auditStore,
    ...(vaultKeyFile === undefined ? {} : { vaultKeyFile }),
    readKeyFile,
    ...(options.transport === undefined ? {} : { providerTransport: options.transport }),
    clock,
    logger,
    databaseCheck: () => Promise.resolve(true),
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
  auditStore.clear();
  return {
    app,
    vaultStore,
    auditStore,
    logs: capture.lines,
    cookie,
    csrfToken: login.json<{ csrfToken: string }>().csrfToken,
    setKeyringJson(json: string): void {
      keyringJson = json;
    },
  };
}

function authHeaders(harness: TestHarness, extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...MUTATION_HEADERS,
    cookie: harness.cookie,
    "x-csrf-token": harness.csrfToken,
    ...extra,
  };
}

describe("provider settings API and vault boundaries", () => {
  it("protects settings routes with authentication, Origin, Sec-Fetch-Site and CSRF", async () => {
    const harness = await createHarness();
    const unauth = await harness.app.inject({
      method: "GET",
      url: "/api/settings/providers",
    });
    expect(unauth.statusCode).toBe(401);

    const unauthMutation = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: MUTATION_HEADERS,
    });
    expect(unauthMutation.statusCode).toBe(401);

    const secret = syntheticSecret("validation-secret");
    const payload = {
      credentials: alpacaPayload(secret, syntheticSecret("validation-secret-two")),
    };
    for (const headers of [
      { ...MUTATION_HEADERS, cookie: harness.cookie, "x-csrf-token": "wrong-csrf" },
      { cookie: harness.cookie, "x-csrf-token": harness.csrfToken },
      {
        origin: "https://evil.example",
        "sec-fetch-site": "same-origin",
        cookie: harness.cookie,
        "x-csrf-token": harness.csrfToken,
      },
      {
        origin: TEST_ORIGIN,
        "sec-fetch-site": "cross-site",
        cookie: harness.cookie,
        "x-csrf-token": harness.csrfToken,
      },
    ]) {
      for (const [method, url, body] of [
        ["PUT", "/api/settings/providers/alpaca/credentials", payload],
        ["DELETE", "/api/settings/providers/alpaca/credentials", undefined],
        ["POST", "/api/settings/providers/alpaca/test", {}],
      ] as const) {
        const response = await harness.app.inject({
          method,
          url,
          headers,
          ...(body === undefined ? {} : { payload: body }),
        });
        expect(response.statusCode).toBe(403);
      }
    }
    expect(harness.vaultStore.snapshotSecrets()).toEqual([]);
    expect(harness.auditStore.snapshotEvents()).toEqual([]);
  });

  it("exposes the M1 provider registry with keyless, BYOK and optional-key capabilities and gaps", async () => {
    const harness = await createHarness();
    const response = await harness.app.inject({
      method: "GET",
      url: "/api/settings/providers",
      headers: { cookie: harness.cookie },
    });
    expect(response.statusCode).toBe(200);
    const settings = providerSettingsResponseSchema.parse(response.json());
    expect(settings.vault).toEqual({
      state: "ready",
      activeKeyVersion: 1,
      keyVersions: [1],
      reason: null,
      message: null,
    });
    const byId = Object.fromEntries(
      settings.providers.map((provider) => [provider.id, provider]),
    );
    expect(Object.keys(byId).sort()).toEqual(
      [
        "alpaca",
        "bea",
        "bls",
        "coinbase",
        "deepseek",
        "deribit",
        "fear_greed",
        "fed_h10",
        "ollama",
        "opencode_go",
        "openai_compatible",
        "rss",
        "treasury",
        "vllm",
      ].sort(),
    );
    expect(byId.coinbase).toMatchObject({
      authMode: "public",
      category: "market_data",
      testable: true,
      state: "available",
      configured: true,
      credentialFields: [],
      stored: { fields: [], keyVersions: [], updatedAt: null },
    });
    expect(byId.coinbase?.capabilities).toEqual([
      expect.objectContaining({
        id: "crypto_spot_market_data",
        state: "available",
        assetClasses: ["crypto"],
        delayTier: "real-time",
      }),
      expect.objectContaining({
        id: "crypto_candle_history",
        state: "gap",
        assetClasses: ["crypto"],
        delayTier: "real-time",
      }),
    ]);
    expect(byId.coinbase?.capabilities[0]?.historyDepth).toContain("Spot quote");
    expect(byId.coinbase?.gaps.join(" ")).toContain("M2");
    for (const id of [
      "treasury",
      "fed_h10",
      "rss",
      "fear_greed",
      "deribit",
    ] as const) {
      expect(byId[id]).toMatchObject({
        authMode: "public",
        state: "available",
        configured: true,
        credentialFields: [],
        testable: true,
      });
      expect(
        byId[id]?.capabilities.every((capability) => capability.state === "available"),
      ).toBe(true);
      expect(byId[id]?.capabilities[0]?.assetClasses.length ?? 0).toBeGreaterThan(0);
      expect(byId[id]?.capabilities[0]?.delayTier).not.toBeNull();
    }
    expect(byId.treasury?.capabilities[0]?.delayTier).toBe("eod");
    expect(byId.deribit?.capabilities.map((capability) => capability.id)).toEqual([
      "crypto_dvol",
      "crypto_perp_funding",
    ]);
    for (const id of ["bls", "bea"] as const) {
      expect(byId[id]).toMatchObject({
        authMode: "optional_key",
        state: "available",
        configured: true,
        testable: true,
      });
      expect(byId[id]?.credentialFields[0]).toMatchObject({
        name: "api_key",
        required: false,
      });
      expect(byId[id]?.gaps.join(" ")).toContain("optional API key is not configured");
      expect(byId[id]?.capabilities.every((capability) => capability.state === "available")).toBe(
        true,
      );
    }
    expect(byId.ollama).toMatchObject({
      authMode: "public",
      state: "missing_configuration",
      configured: false,
      testable: true,
      configFields: [{ name: "base_url", required: true }],
    });
    expect(byId.ollama?.capabilities[0]).toMatchObject({
      id: "local_ai",
      state: "gap",
    });
    expect(byId.vllm).toMatchObject({
      authMode: "optional_key",
      state: "missing_configuration",
      configured: false,
      testable: true,
    });
    expect(byId.deepseek).toMatchObject({
      state: "missing_credentials",
      configured: false,
      credentialFields: [{ name: "api_key", label: "API key", required: true }],
      models: [],
    });
    expect(byId.opencode_go).toMatchObject({
      state: "missing_credentials",
      configured: false,
      credentialFields: [{ name: "api_key", label: "API key", required: true }],
    });
    expect(byId.alpaca?.state).toBe("missing_credentials");
    expect(byId.alpaca?.gaps.join(" ")).toContain("not configured");
    expect(byId.openai_compatible?.state).toBe("missing_credentials");
    expect(byId.openai_compatible?.configFields[0]?.name).toBe("base_url");
    for (const provider of settings.providers) {
      expect(provider.capabilities.length).toBeGreaterThan(0);
      for (const capability of provider.capabilities) {
        expect(capability.assetClasses).toBeDefined();
        expect(capability.delayTier).toBeDefined();
        expect(capability.historyDepth).toBeDefined();
      }
      expect(JSON.stringify(provider)).not.toContain("apiKey");
      expect(JSON.stringify(provider)).not.toContain("masked");
    }
  });

  it("saves, stores, tests, replaces and deletes Alpaca credentials without exposing secrets", async () => {
    const requests: ProviderHttpRequest[] = [];
    const transport: ProviderTransport = {
      async request(input): Promise<ProviderHttpResponse> {
        requests.push(input);
        return {
          status: 200,
          body: { bars: [], symbol: "AAPL", next_page_token: null },
        };
      },
    };
    const harness = await createHarness({ transport });
    const apiKey = syntheticSecret("alpaca-key");
    const apiSecret = syntheticSecret("alpaca-secret");

    const save = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: authHeaders(harness),
      payload: { credentials: alpacaPayload(apiKey, apiSecret) },
    });
    expect(save.statusCode).toBe(200);
    const saved = providerSaveResponseSchema.parse(save.json());
    expect(saved.result).toEqual({
      outcome: "created",
      fields: ["api_key", "api_secret"],
      savedAt: "2026-12-25T10:00:00.000Z",
    });
    expect(saved.provider).toMatchObject({
      id: "alpaca",
      state: "configured",
      configured: true,
      stored: { fields: ["api_key", "api_secret"], keyVersions: [1] },
    });

    const stored = harness.vaultStore.snapshotSecrets();
    expect(stored).toHaveLength(2);
    for (const row of stored) {
      expect(row.keyVersion).toBe(1);
      expect(row.nonce.length).toBe(12);
      expect(row.authTag.length).toBe(16);
      expect(row.ciphertext.toString("utf8")).not.toContain(apiKey);
      expect(row.ciphertext.toString("utf8")).not.toContain(apiSecret);
      expect(row.ciphertext.toString("base64")).not.toContain(
        Buffer.from(apiKey).toString("base64"),
      );
      expect(row.authTag.toString("base64")).not.toContain(
        Buffer.from(apiSecret).toString("base64"),
      );
    }
    expect(new Set(stored.map((row) => row.nonce.toString("hex"))).size).toBe(2);

    const get = await harness.app.inject({
      method: "GET",
      url: "/api/settings/providers",
      headers: { cookie: harness.cookie },
    });
    expect(get.statusCode).toBe(200);
    expect(get.body).not.toContain(apiKey);
    expect(get.body).not.toContain(apiSecret);
    expect(save.body).not.toContain(apiKey);
    expect(save.body).not.toContain(apiSecret);

    const test = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(test.statusCode).toBe(200);
    const tested = providerTestResponseSchema.parse(test.json());
    expect(tested.result).toMatchObject({
      outcome: "success",
      reason: null,
      testedAt: "2026-12-25T10:00:00.000Z",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toEqual({
      url: "https://data.alpaca.markets/v2/stocks/AAPL/bars?timeframe=1Day&limit=1&feed=iex",
      method: "GET",
      headers: {
        accept: "application/json",
        "APCA-API-KEY-ID": apiKey,
        "APCA-API-SECRET-KEY": apiSecret,
      },
    });
    expect(test.body).not.toContain(apiKey);
    expect(test.body).not.toContain(apiSecret);

    const replacementKey = syntheticSecret("alpaca-key-new");
    const replacementSecret = syntheticSecret("alpaca-secret-new");
    const beforeReplace = new Map(
      stored.map((row) => [row.secretType, row]),
    );
    const replace = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: authHeaders(harness),
      payload: { credentials: alpacaPayload(replacementKey, replacementSecret) },
    });
    expect(replace.statusCode).toBe(200);
    const replaced = providerSaveResponseSchema.parse(replace.json());
    expect(replaced.result.outcome).toBe("replaced");
    expect(replace.body).not.toContain(replacementKey);
    expect(replace.body).not.toContain(replacementSecret);
    for (const row of harness.vaultStore.snapshotSecrets()) {
      const previous = beforeReplace.get(row.secretType);
      expect(previous?.ciphertext.equals(row.ciphertext)).toBe(false);
      expect(previous?.nonce.equals(row.nonce)).toBe(false);
    }
    const secondTest = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(secondTest.statusCode).toBe(200);
    expect(providerTestResponseSchema.parse(secondTest.json()).result.outcome).toBe(
      "success",
    );
    expect(requests).toHaveLength(2);
    expect(requests[1]?.headers["APCA-API-KEY-ID"]).toBe(replacementKey);
    expect(requests[1]?.headers["APCA-API-SECRET-KEY"]).toBe(replacementSecret);

    const remove = await harness.app.inject({
      method: "DELETE",
      url: "/api/settings/providers/alpaca/credentials",
      headers: authHeaders(harness),
    });
    expect(remove.statusCode).toBe(200);
    const deleted = providerDeleteResponseSchema.parse(remove.json());
    expect(deleted.result).toEqual({
      outcome: "deleted",
      fields: ["api_key", "api_secret"],
      deletedAt: "2026-12-25T10:00:00.000Z",
    });
    expect(deleted.provider).toMatchObject({
      state: "missing_credentials",
      configured: false,
      stored: { fields: [], keyVersions: [], updatedAt: null },
    });
    expect(harness.vaultStore.snapshotSecrets()).toEqual([]);

    const testAfterDelete = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(testAfterDelete.statusCode).toBe(200);
    expect(providerTestResponseSchema.parse(testAfterDelete.json()).result).toMatchObject({
      outcome: "failed",
      reason: "missing_credentials",
    });
    expect(requests).toHaveLength(2);

    const auditText = JSON.stringify(harness.auditStore.snapshotEvents());
    for (const secret of [
      apiKey,
      apiSecret,
      replacementKey,
      replacementSecret,
    ]) {
      expect(auditText).not.toContain(secret);
      expect(harness.logs.join("\n")).not.toContain(secret);
    }
    expect(
      harness.auditStore.snapshotEvents().map((event) => [event.action, event.outcome]),
    ).toEqual([
      ["provider.credentials.saved", "created"],
      ["provider.connection.tested", "success"],
      ["provider.credentials.saved", "replaced"],
      ["provider.connection.tested", "success"],
      ["provider.credentials.deleted", "deleted"],
      ["provider.connection.tested", "failed"],
    ]);
    expect(auditText).not.toContain("valid");
  });

  it("uses the configured Base URL and decrypted key for OpenAI-compatible contract tests", async () => {
    const requests: ProviderHttpRequest[] = [];
    let nextResponse: ProviderHttpResponse | Error = {
      status: 200,
      body: OPENAI_COMPATIBLE_BODY,
    };
    const transport: ProviderTransport = {
      async request(input): Promise<ProviderHttpResponse> {
        requests.push(input);
        if (nextResponse instanceof Error) {
          throw nextResponse;
        }
        return nextResponse;
      },
    };
    const harness = await createHarness({ transport });
    const apiKey = syntheticSecret("openai-key");
    const save = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/openai_compatible/credentials",
      headers: authHeaders(harness),
      payload: {
        credentials: apiKeyPayload(apiKey),
        config: { base_url: "https://llm.fixture.test/v1/" },
      },
    });
    expect(save.statusCode).toBe(200);
    const saved = providerSaveResponseSchema.parse(save.json());
    expect(saved.provider).toMatchObject({
      id: "openai_compatible",
      state: "configured",
      config: { baseUrl: "https://llm.fixture.test/v1" },
      models: [],
    });

    const test = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/openai_compatible/test",
      headers: authHeaders(harness),
      payload: {},
    });
    const testBody = providerTestResponseSchema.parse(test.json());
    expect(testBody.result.outcome).toBe("success");
    expect(testBody.provider.models).toEqual(["chartheart-fixture-model"]);
    const settingsAfterTest = await harness.app.inject({
      method: "GET",
      url: "/api/settings/providers",
      headers: { cookie: harness.cookie },
    });
    expect(
      providerSettingsResponseSchema
        .parse(settingsAfterTest.json())
        .providers.find((entry) => entry.id === "openai_compatible")?.models,
    ).toEqual(["chartheart-fixture-model"]);
    expect(requests[0]).toEqual({
      url: "https://llm.fixture.test/v1/models",
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${apiKey}`,
      },
    });
    expect(test.body).not.toContain(apiKey);

    const failures: Array<{
      readonly response: ProviderHttpResponse | Error;
      readonly reason: string;
    }> = [
      { response: { status: 401, body: { error: "nope" } }, reason: "invalid_credentials" },
      { response: { status: 403, body: { error: "nope" } }, reason: "invalid_credentials" },
      { response: { status: 429, body: {} }, reason: "rate_limited" },
      { response: { status: 503, body: {} }, reason: "provider_unavailable" },
      { response: { status: 200, body: { wrong: true } }, reason: "invalid_response" },
      { response: new Error("synthetic network failure"), reason: "network_error" },
    ];
    for (const failure of failures) {
      nextResponse = failure.response;
      const failedTest = await harness.app.inject({
        method: "POST",
        url: "/api/settings/providers/openai_compatible/test",
        headers: authHeaders(harness),
        payload: {},
      });
      expect(failedTest.statusCode).toBe(200);
      const parsed = providerTestResponseSchema.parse(failedTest.json());
      expect(parsed.result).toMatchObject({
        outcome: "failed",
        reason: failure.reason,
      });
      expect(parsed.provider.state).toBe("configured");
      expect(parsed.provider.lastTest).toMatchObject({
        outcome: "failed",
        reason: failure.reason,
      });
      expect(parsed.provider.gaps.join(" ")).toContain("Last connection test failed");
      expect(failedTest.body).not.toContain(apiKey);
    }
    const audit = harness.auditStore.snapshotEvents();
    expect(
      audit.filter((event) => event.action === "provider.connection.tested").map((event) => event.metadata.reason),
    ).toEqual([
      undefined,
      "invalid_credentials",
      "invalid_credentials",
      "rate_limited",
      "provider_unavailable",
      "invalid_response",
      "network_error",
    ]);
    expect(JSON.stringify(audit)).not.toContain(apiKey);
  });

  it("saves config-only local providers and discovers models through Test connection", async () => {
    const requests: ProviderHttpRequest[] = [];
    const transport: ProviderTransport = {
      async request(input): Promise<ProviderHttpResponse> {
        requests.push(input);
        return {
          status: 200,
          body: {
            object: "list",
            data: [{ id: "local-ollama-model", object: "model" }],
          },
        };
      },
    };
    const harness = await createHarness({ transport });
    const missingConfig = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/ollama/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(missingConfig.statusCode).toBe(200);
    expect(providerTestResponseSchema.parse(missingConfig.json()).result).toMatchObject({
      outcome: "failed",
      reason: "missing_configuration",
    });
    const rejectedCredentials = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/ollama/credentials",
      headers: authHeaders(harness),
      payload: { credentials: { api_key: syntheticSecret("ollama-unused") } },
    });
    expect(rejectedCredentials.statusCode).toBe(400);
    expect(rejectedCredentials.json()).toMatchObject({
      error: { code: "provider_not_configurable" },
    });

    const save = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/ollama/credentials",
      headers: authHeaders(harness),
      payload: { config: { base_url: "http://ollama.fixture.test:11434/v1/" } },
    });
    expect(save.statusCode).toBe(200);
    const saved = providerSaveResponseSchema.parse(save.json());
    expect(saved.provider).toMatchObject({
      id: "ollama",
      state: "available",
      configured: true,
      config: { baseUrl: "http://ollama.fixture.test:11434/v1" },
      models: [],
    });
    expect(saved.result).toMatchObject({ outcome: "replaced", fields: [] });
    expect(harness.auditStore.snapshotEvents().at(-1)).toMatchObject({
      action: "provider.configuration.saved",
      provider: "ollama",
      outcome: "replaced",
    });

    const test = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/ollama/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(test.statusCode).toBe(200);
    const tested = providerTestResponseSchema.parse(test.json());
    expect(tested.result.outcome).toBe("success");
    expect(tested.provider.models).toEqual(["local-ollama-model"]);
    expect(requests.at(-1)).toEqual({
      url: "http://ollama.fixture.test:11434/v1/models",
      method: "GET",
      headers: { accept: "application/json" },
    });
  });

  it("rejects invalid provider input without echoing values or touching the vault", async () => {
    const harness = await createHarness();
    const secret = syntheticSecret("input-secret");
    const badPayloads = [
      { credentials: { api_key: secret } },
      { credentials: alpacaPayload(secret, "bad value with spaces") },
      {
        credentials: alpacaPayload(secret, syntheticSecret("extra")),
        extra: true,
      },
      { credentials: { api_key: secret, unknown_field: "x" } },
      { config: { base_url: "https://llm.fixture.test/v1" } },
      { credentials: apiKeyPayload(secret), config: { base_url: "ftp://bad" } },
      { credentials: apiKeyPayload(secret), config: { base_url: "https://user:pw@bad.test" } },
    ];
    for (const payload of badPayloads) {
      const response = await harness.app.inject({
        method: "PUT",
        url: "/api/settings/providers/alpaca/credentials",
        headers: authHeaders(harness),
        payload,
      });
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain(secret);
    }
    const publicSave = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/coinbase/credentials",
      headers: authHeaders(harness),
      payload: { credentials: apiKeyPayload(secret) },
    });
    expect(publicSave.statusCode).toBe(400);
    expect(publicSave.json()).toMatchObject({
      error: { code: "provider_not_configurable" },
    });
    const unknown = await harness.app.inject({
      method: "GET",
      url: "/api/settings/providers",
      headers: { cookie: harness.cookie },
    });
    expect(unknown.statusCode).toBe(200);
    const badProvider = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/unknown/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(badProvider.statusCode).toBe(404);
    expect(badProvider.json()).toMatchObject({ error: { code: "unknown_provider" } });
    expect(harness.vaultStore.snapshotSecrets()).toEqual([]);
    expect(harness.auditStore.snapshotEvents()).toEqual([]);
  });

  it("fails closed when the keyring file is missing or invalid and audits denied operations", async () => {
    let requests = 0;
    const transport: ProviderTransport = {
      async request(): Promise<ProviderHttpResponse> {
        requests += 1;
        return { status: 200, body: { bars: [], symbol: "AAPL" } };
      },
    };
    const harness = await createHarness({ transport });
    const apiKey = syntheticSecret("locked-key");
    const apiSecret = syntheticSecret("locked-secret");
    const save = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: authHeaders(harness),
      payload: { credentials: alpacaPayload(apiKey, apiSecret) },
    });
    expect(save.statusCode).toBe(200);
    const before = harness.vaultStore.snapshotSecrets();

    harness.setKeyringJson("{not-valid-json");
    const settings = await harness.app.inject({
      method: "GET",
      url: "/api/settings/providers",
      headers: { cookie: harness.cookie },
    });
    expect(settings.statusCode).toBe(200);
    const lockedSettings = providerSettingsResponseSchema.parse(settings.json());
    expect(lockedSettings.vault).toMatchObject({
      state: "locked",
      activeKeyVersion: null,
      keyVersions: [],
      reason: "keyring_invalid",
    });
    expect(lockedSettings.vault.message).toContain("Secret Vault is locked");
    for (const provider of lockedSettings.providers) {
      expect(provider.state).toBe("locked");
      expect(provider.gaps.join(" ")).toContain("Secret Vault is locked");
    }

    const deniedSave = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: authHeaders(harness),
      payload: { credentials: alpacaPayload(apiKey, apiSecret) },
    });
    const deniedTest = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: authHeaders(harness),
      payload: {},
    });
    const deniedDelete = await harness.app.inject({
      method: "DELETE",
      url: "/api/settings/providers/alpaca/credentials",
      headers: authHeaders(harness),
    });
    for (const response of [deniedSave, deniedTest, deniedDelete]) {
      expect(response.statusCode).toBe(423);
      expect(response.json()).toMatchObject({
        error: { code: "vault_locked" },
      });
      expect(response.json<{ error: { message: string } }>().error.message).toContain(
        "Secret Vault is locked",
      );
      expect(response.body).not.toContain(apiKey);
      expect(response.body).not.toContain(apiSecret);
    }
    expect(requests).toBe(0);
    const after = harness.vaultStore.snapshotSecrets();
    expect(after).toHaveLength(before.length);
    for (const [index, row] of after.entries()) {
      expect(row.ciphertext.equals(before[index]?.ciphertext ?? Buffer.alloc(0))).toBe(true);
      expect(row.nonce.equals(before[index]?.nonce ?? Buffer.alloc(0))).toBe(true);
      expect(row.keyVersion).toBe(1);
    }
    const deniedEvents = harness.auditStore
      .snapshotEvents()
      .filter((event) => event.action === "vault.locked_denied");
    expect(deniedEvents).toHaveLength(3);
    for (const event of deniedEvents) {
      expect(event).toMatchObject({
        actor: `admin:${ADMIN_EMAIL}`,
        provider: "alpaca",
        outcome: "denied",
        metadata: { reason: "keyring_invalid" },
      });
    }
    expect(JSON.stringify(harness.auditStore.snapshotEvents())).not.toContain(apiKey);
    expect(harness.logs.join("\n")).not.toContain(apiKey);
    expect(harness.logs.join("\n")).not.toContain(apiSecret);
  });

  it("fails closed for missing key file configuration with a clear locked message", async () => {
    const harness = await createHarness({ vaultKeyFile: null });
    const settings = await harness.app.inject({
      method: "GET",
      url: "/api/settings/providers",
      headers: { cookie: harness.cookie },
    });
    expect(settings.statusCode).toBe(200);
    expect(settings.json()).toMatchObject({
      vault: {
        state: "locked",
        reason: "missing_key_file",
      },
    });
    expect(settings.json<{ vault: { message: string } }>().vault.message).toContain(
      "CHARTHEART_VAULT_KEY_FILE",
    );
    const denied = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/deepseek/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(denied.statusCode).toBe(423);
    expect(harness.auditStore.snapshotEvents()).toMatchObject([
      {
        action: "vault.locked_denied",
        provider: "deepseek",
        outcome: "denied",
        metadata: { reason: "missing_key_file" },
      },
    ]);
    const staticHealth = await harness.app.inject({ method: "GET", url: "/health" });
    expect(staticHealth.statusCode).toBe(200);
  });

  it("blocks unknown key versions and wrong keys without overwriting ciphertext, and allows delete recovery", async () => {
    const requests: ProviderHttpRequest[] = [];
    const transport: ProviderTransport = {
      async request(input): Promise<ProviderHttpResponse> {
        requests.push(input);
        return {
          status: 200,
          body: { bars: [], symbol: "AAPL" },
        };
      },
    };
    const harness = await createHarness({ transport });
    const apiKey = syntheticSecret("recovery-key");
    const apiSecret = syntheticSecret("recovery-secret");
    const saved = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: authHeaders(harness),
      payload: { credentials: alpacaPayload(apiKey, apiSecret) },
    });
    expect(saved.statusCode).toBe(200);
    const original = harness.vaultStore.snapshotSecrets();

    const newerKeyring = createTestKeyringMaterial(2, [2]);
    harness.setKeyringJson(newerKeyring.json);
    const settingsAfterMissingVersion = await harness.app.inject({
      method: "GET",
      url: "/api/settings/providers",
      headers: { cookie: harness.cookie },
    });
    const listed = providerSettingsResponseSchema.parse(settingsAfterMissingVersion.json());
    expect(listed.vault.state).toBe("ready");
    expect(listed.vault.activeKeyVersion).toBe(2);
    const alpaca = listed.providers.find((provider) => provider.id === "alpaca");
    expect(alpaca?.state).toBe("locked");
    expect(alpaca?.gaps.join(" ")).toContain("key version 1");

    const deniedTest = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(deniedTest.statusCode).toBe(423);
    expect(requests).toHaveLength(0);
    const deniedReplace = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: authHeaders(harness),
      payload: {
        credentials: alpacaPayload(
          syntheticSecret("replacement-key"),
          syntheticSecret("replacement-secret"),
        ),
      },
    });
    expect(deniedReplace.statusCode).toBe(423);
    expect(deniedReplace.json<{ error: { message: string } }>().error.message).toContain(
      "left unchanged",
    );
    const unchanged = harness.vaultStore.snapshotSecrets();
    for (const [index, row] of unchanged.entries()) {
      expect(row.ciphertext.equals(original[index]?.ciphertext ?? Buffer.alloc(0))).toBe(true);
      expect(row.keyVersion).toBe(1);
    }
    expect(
      harness.auditStore
        .snapshotEvents()
        .filter((event) => event.action === "vault.locked_denied")
        .map((event) => event.metadata.reason),
    ).toEqual(["unknown_key_version", "unknown_key_version"]);

    const remove = await harness.app.inject({
      method: "DELETE",
      url: "/api/settings/providers/alpaca/credentials",
      headers: authHeaders(harness),
    });
    expect(remove.statusCode).toBe(200);
    expect(harness.vaultStore.snapshotSecrets()).toEqual([]);

    const freshKey = syntheticSecret("fresh-key");
    const freshSecret = syntheticSecret("fresh-secret");
    const resave = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: authHeaders(harness),
      payload: { credentials: alpacaPayload(freshKey, freshSecret) },
    });
    expect(resave.statusCode).toBe(200);
    expect(providerSaveResponseSchema.parse(resave.json()).result.outcome).toBe("created");
    expect(harness.vaultStore.snapshotSecrets().every((row) => row.keyVersion === 2)).toBe(true);

    const wrongKeyJson = createTestKeyringMaterial(2, [2]).json;
    harness.setKeyringJson(wrongKeyJson);
    const beforeWrongKeyReplace = harness.vaultStore.snapshotSecrets();
    const wrongKeyTest = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(wrongKeyTest.statusCode).toBe(423);
    const wrongKeyReplace = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: authHeaders(harness),
      payload: {
        credentials: alpacaPayload(
          syntheticSecret("wrong-key-replacement"),
          syntheticSecret("wrong-key-replacement-secret"),
        ),
      },
    });
    expect(wrongKeyReplace.statusCode).toBe(423);
    expect(requests).toHaveLength(0);
    const afterWrongKey = harness.vaultStore.snapshotSecrets();
    expect(afterWrongKey).toHaveLength(beforeWrongKeyReplace.length);
    for (const [index, row] of afterWrongKey.entries()) {
      expect(
        row.ciphertext.equals(
          beforeWrongKeyReplace[index]?.ciphertext ?? Buffer.alloc(0),
        ),
      ).toBe(true);
      expect(row.nonce.equals(beforeWrongKeyReplace[index]?.nonce ?? Buffer.alloc(0))).toBe(
        true,
      );
    }
    const lastDenied = harness.auditStore
      .snapshotEvents()
      .filter((event) => event.action === "vault.locked_denied")
      .at(-1);
    expect(lastDenied?.metadata.reason).toBe("decryption_failed");
  });

  it("tests keyless sources through the settings API and normalizes rate limits and network failures", async () => {
    const requests: ProviderHttpRequest[] = [];
    let nextResponse: ProviderHttpResponse | Error = {
      status: 200,
      body: COINBASE_PROBE_FIXTURE,
    };
    const transport: ProviderTransport = {
      async request(input): Promise<ProviderHttpResponse> {
        requests.push(input);
        if (nextResponse instanceof Error) {
          throw nextResponse;
        }
        return nextResponse;
      },
    };
    const harness = await createHarness({ transport });

    const coinbaseTest = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/coinbase/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(coinbaseTest.statusCode).toBe(200);
    const coinbase = providerTestResponseSchema.parse(coinbaseTest.json());
    expect(coinbase.result).toMatchObject({
      outcome: "success",
      reason: null,
      retryable: false,
      retryAfterSeconds: null,
      retryGuidance: null,
    });
    expect(requests.at(-1)).toEqual({
      url: "https://api.coinbase.com/v2/prices/BTC-USD/spot",
      method: "GET",
      headers: { accept: "application/json" },
    });

    const providerFixtures: ReadonlyArray<{
      readonly provider: string;
      readonly response: ProviderHttpResponse;
      readonly expectedUrlPart: string;
    }> = [
      {
        provider: "treasury",
        response: { status: 200, body: TREASURY_PROBE_FIXTURE },
        expectedUrlPart: "api.fiscaldata.treasury.gov",
      },
      {
        provider: "fed_h10",
        response: { status: 200, body: FED_H10_CSV_FIXTURE },
        expectedUrlPart: "federalreserve.gov/datadownload/Output.aspx?rel=H10",
      },
      {
        provider: "rss",
        response: { status: 200, body: RSS_FEED_FIXTURE },
        expectedUrlPart: "federalreserve.gov/feeds/press_all.xml",
      },
      {
        provider: "fear_greed",
        response: { status: 200, body: FEAR_GREED_PROBE_FIXTURE },
        expectedUrlPart: "api.alternative.me/fng/",
      },
      {
        provider: "deribit",
        response: { status: 200, body: DERIBIT_TICKER_FIXTURE },
        expectedUrlPart: "deribit.com/api/v2/public/ticker",
      },
    ];
    for (const fixture of providerFixtures) {
      nextResponse = fixture.response;
      const response = await harness.app.inject({
        method: "POST",
        url: `/api/settings/providers/${fixture.provider}/test`,
        headers: authHeaders(harness),
        payload: {},
      });
      expect(response.statusCode).toBe(200);
      expect(providerTestResponseSchema.parse(response.json()).result.outcome).toBe(
        "success",
      );
      expect(requests.at(-1)?.url).toContain(fixture.expectedUrlPart);
    }

    nextResponse = { status: 200, body: BEA_PROBE_FIXTURE };
    const beaKey = syntheticSecret("bea-optional-key");
    const beaSave = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/bea/credentials",
      headers: authHeaders(harness),
      payload: { credentials: { api_key: beaKey } },
    });
    expect(beaSave.statusCode).toBe(200);
    expect(beaSave.body).not.toContain(beaKey);
    const beaSaved = providerSaveResponseSchema.parse(beaSave.json());
    expect(beaSaved.provider).toMatchObject({
      id: "bea",
      authMode: "optional_key",
      state: "configured",
      configured: true,
      stored: { fields: ["api_key"] },
    });
    expect(beaSaved.provider.gaps.join(" ")).not.toContain("optional API key is not configured");
    const beaTest = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/bea/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(beaTest.statusCode).toBe(200);
    expect(providerTestResponseSchema.parse(beaTest.json()).result.outcome).toBe(
      "success",
    );
    expect(requests.at(-1)?.url).toContain(`UserID=${beaKey}`);
    expect(beaTest.body).not.toContain(beaKey);

    nextResponse = {
      status: 429,
      body: { error: "slow down" },
      headers: { "retry-after": "12" },
    };
    const limitedTest = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/bea/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(limitedTest.statusCode).toBe(200);
    const limited = providerTestResponseSchema.parse(limitedTest.json());
    expect(limited.result).toMatchObject({
      outcome: "failed",
      reason: "rate_limited",
      retryable: true,
      retryAfterSeconds: 12,
      retryGuidance: "Wait 12 seconds before retrying.",
    });
    expect(limited.provider.lastTest).toMatchObject({
      outcome: "failed",
      reason: "rate_limited",
      retryable: true,
      retryGuidance: "Wait before retrying; the provider rate-limited the request.",
    });
    expect(limited.provider.gaps.join(" ")).toContain(
      "Last connection test failed: The provider is rate limiting requests. Try again later.",
    );
    expect(limitedTest.body).not.toContain(beaKey);

    nextResponse = new Error("synthetic network failure");
    const networkTest = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/bea/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(networkTest.statusCode).toBe(200);
    const network = providerTestResponseSchema.parse(networkTest.json());
    expect(network.result).toMatchObject({
      outcome: "failed",
      reason: "network_error",
      retryable: true,
      retryAfterSeconds: null,
      retryGuidance: "Check the app container network connection and retry.",
    });
    expect(networkTest.body).not.toContain(beaKey);

    const removeBea = await harness.app.inject({
      method: "DELETE",
      url: "/api/settings/providers/bea/credentials",
      headers: authHeaders(harness),
    });
    expect(removeBea.statusCode).toBe(200);
    const beaDeleted = providerDeleteResponseSchema.parse(removeBea.json());
    expect(beaDeleted.provider).toMatchObject({
      id: "bea",
      state: "available",
      configured: true,
      stored: { fields: [] },
    });
    expect(beaDeleted.provider.gaps.join(" ")).toContain(
      "BEA optional API key is not configured",
    );

    const emptyOptionalSave = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/bea/credentials",
      headers: authHeaders(harness),
      payload: { credentials: { api_key: "" } },
    });
    expect(emptyOptionalSave.statusCode).toBe(400);
    expect(emptyOptionalSave.json()).toMatchObject({
      error: { code: "validation_error" },
    });
    const auditText = JSON.stringify(harness.auditStore.snapshotEvents());
    expect(auditText).not.toContain(beaKey);
    expect(harness.logs.join("\n")).not.toContain(beaKey);
    expect(JSON.stringify(harness.vaultStore.snapshotSecrets())).not.toContain(beaKey);
  });

  it("saves, tests and deletes optional BLS keys and reports key-missing state before and after", async () => {
    const requests: ProviderHttpRequest[] = [];
    let nextResponse: ProviderHttpResponse = {
      status: 200,
      body: BLS_PROBE_FIXTURE,
    };
    const transport: ProviderTransport = {
      async request(input): Promise<ProviderHttpResponse> {
        requests.push(input);
        return nextResponse;
      },
    };
    const harness = await createHarness({ transport });
    const blsKey = syntheticSecret("bls-optional-key");

    const initial = await harness.app.inject({
      method: "GET",
      url: "/api/settings/providers",
      headers: { cookie: harness.cookie },
    });
    const initialBls = providerSettingsResponseSchema
      .parse(initial.json())
      .providers.find((provider) => provider.id === "bls");
    expect(initialBls).toMatchObject({
      authMode: "optional_key",
      state: "available",
      configured: true,
    });
    expect(initialBls?.gaps.join(" ")).toContain(
      "BLS optional API key is not configured; keyless requests use the public rate limit.",
    );

    const keylessTest = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/bls/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(keylessTest.statusCode).toBe(200);
    expect(providerTestResponseSchema.parse(keylessTest.json()).result.outcome).toBe(
      "success",
    );
    expect(requests.at(-1)).toMatchObject({
      url: "https://api.bls.gov/publicAPI/v1/timeseries/data/",
      method: "POST",
    });
    expect(requests.at(-1)?.body ?? "").not.toContain("registrationkey");

    const save = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/bls/credentials",
      headers: authHeaders(harness),
      payload: { credentials: { api_key: blsKey } },
    });
    expect(save.statusCode).toBe(200);
    expect(save.body).not.toContain(blsKey);
    expect(providerSaveResponseSchema.parse(save.json()).provider).toMatchObject({
      state: "configured",
      configured: true,
      stored: { fields: ["api_key"] },
    });

    const keyedTest = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/bls/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(keyedTest.statusCode).toBe(200);
    expect(providerTestResponseSchema.parse(keyedTest.json()).result.outcome).toBe(
      "success",
    );
    expect(requests.at(-1)?.url).toBe(
      "https://api.bls.gov/publicAPI/v2/timeseries/data/",
    );
    expect(requests.at(-1)?.body ?? "").toContain(blsKey);
    expect(keyedTest.body).not.toContain(blsKey);

    nextResponse = {
      status: 200,
      body: {
        status: "REQUEST_NOT_PROCESSED",
        message: [`Invalid registrationkey ${blsKey}`],
      },
    };
    const invalidKeyTest = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/bls/test",
      headers: authHeaders(harness),
      payload: {},
    });
    expect(invalidKeyTest.statusCode).toBe(200);
    const invalidKey = providerTestResponseSchema.parse(invalidKeyTest.json());
    expect(invalidKey.result).toMatchObject({
      outcome: "failed",
      reason: "invalid_credentials",
    });
    expect(invalidKeyTest.body).not.toContain(blsKey);

    const remove = await harness.app.inject({
      method: "DELETE",
      url: "/api/settings/providers/bls/credentials",
      headers: authHeaders(harness),
    });
    expect(remove.statusCode).toBe(200);
    const removed = providerDeleteResponseSchema.parse(remove.json());
    expect(removed.provider).toMatchObject({
      state: "available",
      configured: true,
      stored: { fields: [] },
    });
    expect(removed.provider.gaps.join(" ")).toContain(
      "BLS optional API key is not configured",
    );
    expect(JSON.stringify(harness.auditStore.snapshotEvents())).not.toContain(blsKey);
    expect(harness.logs.join("\n")).not.toContain(blsKey);
  });
});
