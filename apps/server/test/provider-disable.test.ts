/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  QUANT_CHAT_PATH,
  createLogger,
  providerTestResponseSchema,
  quantChatBootstrapSchema,
} from "@chartheart/shared";
import {
  buildServer,
  createInMemoryControlStore,
} from "@chartheart/server";
import { ProviderSettingsService } from "../src/settings.js";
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
import {
  createDeterministicQuantStub,
  createMemoryQuantChatStore,
  type DeterministicQuantStub,
} from "./support/quant-fixtures.js";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "../src/providers.js";

const ADMIN_EMAIL = "operator-disable@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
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
  readonly stub: DeterministicQuantStub;
  readonly requests: ProviderHttpRequest[];
  readonly cookie: string;
  readonly csrf: string;
  authHeaders(extra?: Record<string, string>): Record<string, string>;
}

async function createHarness(): Promise<Harness> {
  const keyring = createTestKeyringMaterial(1, [1]).json;
  const authStore = createMemoryAuthStore();
  const vaultStore = createMemorySecretVaultStore();
  const auditStore = createMemoryAuditStore();
  const controlStore = createInMemoryControlStore();
  const quantStore = createMemoryQuantChatStore();
  const stub = createDeterministicQuantStub();
  const requests: ProviderHttpRequest[] = [];
  const transport: ProviderTransport = {
    async request(input): Promise<ProviderHttpResponse> {
      requests.push(input);
      return {
        status: 200,
        body: {
          object: "list",
          data: [{ id: "fixture-model", object: "model" }],
        },
      };
    },
  };
  const app = buildServer({
    authStore,
    authConfig: testAuthConfig(),
    vaultStore,
    auditStore,
    controlStore,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: keyringReader(keyring),
    providerTransport: transport,
    quantChatStore: quantStore,
    quantModelFactory: stub.factory,
    clock: () => new Date(NOW),
    logger: createLogger({ level: "silent" }),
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
  const csrf = login.json<{ csrfToken: string }>().csrfToken;
  auditStore.clear();
  return {
    app,
    auditStore,
    vaultStore,
    controlStore,
    stub,
    requests,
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
}

async function configureOpenAiCompatible(harness: Harness): Promise<void> {
  const key = ["synthetic", "disable-cloud", randomUUID()].join("-");
  const save = await harness.app.inject({
    method: "PUT",
    url: "/api/settings/providers/openai_compatible/credentials",
    headers: harness.authHeaders(),
    payload: {
      credentials: { api_key: key },
      config: { base_url: "http://fixture.test/v1" },
    },
  });
  expect(save.statusCode).toBe(200);
  const test = await harness.app.inject({
    method: "POST",
    url: "/api/settings/providers/openai_compatible/test",
    headers: harness.authHeaders(),
    payload: {},
  });
  expect(test.statusCode).toBe(200);
  expect(providerTestResponseSchema.parse(test.json()).result.outcome).toBe(
    "success",
  );
}

async function configureOllama(harness: Harness): Promise<void> {
  const save = await harness.app.inject({
    method: "PUT",
    url: "/api/settings/providers/ollama/credentials",
    headers: harness.authHeaders(),
    payload: { config: { base_url: "http://localhost:11434/v1" } },
  });
  expect(save.statusCode).toBe(200);
  const test = await harness.app.inject({
    method: "POST",
    url: "/api/settings/providers/ollama/test",
    headers: harness.authHeaders(),
    payload: {},
  });
  expect(test.statusCode).toBe(200);
  expect(providerTestResponseSchema.parse(test.json()).result.outcome).toBe(
    "success",
  );
}

describe("per-provider disable at runtime", () => {
  it("blocks connection tests and runtime provider calls for disabled providers without deleting credentials", async () => {
    const harness = await createHarness();
    const alpacaKey = ["synthetic", "disable-alpaca", randomUUID()].join("-");
    const alpacaSecret = ["synthetic", "disable-secret", randomUUID()].join("-");
    const save = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/alpaca/credentials",
      headers: harness.authHeaders(),
      payload: {
        credentials: {
          api_key: alpacaKey,
          api_secret: alpacaSecret,
        },
      },
    });
    expect(save.statusCode).toBe(200);
    const before = harness.requests.length;

    const disable = await harness.app.inject({
      method: "POST",
      url: "/api/control/providers/alpaca",
      headers: harness.authHeaders(),
      payload: { disabled: true },
    });
    expect(disable.statusCode).toBe(200);
    const testBlocked = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: harness.authHeaders(),
      payload: {},
    });
    expect(testBlocked.statusCode).toBe(409);
    expect(testBlocked.json()).toMatchObject({
      error: { code: "provider_disabled" },
    });
    expect(harness.requests.length).toBe(before);

    const service = new ProviderSettingsService({
      vaultStore: harness.vaultStore,
      auditStore: harness.auditStore,
      clock: () => new Date(NOW),
      vaultKeyFile: "/run/secrets/test_keyring",
      readKeyFile: keyringReader(createTestKeyringMaterial(1, [1]).json),
      transport: {
        request: async () => {
          throw new Error("transport must not be called while disabled");
        },
      },
      controlStore: harness.controlStore,
    });
    await expect(
      service.getProviderRuntime(`admin:${ADMIN_EMAIL}`, "alpaca"),
    ).rejects.toMatchObject({ statusCode: 409, code: "provider_disabled" });
    expect(harness.vaultStore.snapshotSecrets()).toHaveLength(2);

    const enable = await harness.app.inject({
      method: "POST",
      url: "/api/control/providers/alpaca",
      headers: harness.authHeaders(),
      payload: { disabled: false },
    });
    expect(enable.statusCode).toBe(200);
    const testAllowed = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/alpaca/test",
      headers: harness.authHeaders(),
      payload: {},
    });
    expect(testAllowed.statusCode).toBe(200);
    expect(harness.requests.length).toBe(before + 1);
  });

  it("excludes disabled AI providers from Auto/Local-only, blocks explicit selection with provider_disabled and never falls back to cloud", async () => {
    const harness = await createHarness();
    await configureOpenAiCompatible(harness);
    await configureOllama(harness);
    const requestCountBefore = harness.stub.calls.length;

    const disableOllama = await harness.app.inject({
      method: "POST",
      url: "/api/control/providers/ollama",
      headers: harness.authHeaders(),
      payload: { disabled: true },
    });
    expect(disableOllama.statusCode).toBe(200);
    const bootstrap = await harness.app.inject({
      method: "GET",
      url: QUANT_CHAT_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(bootstrap.statusCode).toBe(200);
    const parsed = quantChatBootstrapSchema.parse(bootstrap.json());
    const ollama = parsed.catalog.providers.find(
      (provider) => provider.id === "ollama",
    );
    expect(ollama).toMatchObject({
      disabled: true,
      available: false,
      configured: true,
    });
    expect(parsed.catalog.localOnly).toBeNull();
    expect(
      parsed.catalog.models.some((option) => option.provider === "ollama"),
    ).toBe(false);
    expect(parsed.catalog.auto?.provider).toBe("openai_compatible");

    const localOnly = await harness.app.inject({
      method: "POST",
      url: QUANT_CHAT_PATH,
      headers: harness.authHeaders(),
      payload: {
        message: {
          id: randomUUID(),
          role: "user",
          parts: [{ type: "text", text: "Local research" }],
        },
        selection: { mode: "local_only" },
      },
    });
    expect(localOnly.statusCode).toBe(409);
    expect(localOnly.json()).toMatchObject({
      error: { code: "local_provider_unavailable" },
    });
    expect(harness.stub.calls.length).toBe(requestCountBefore);

    const disableCloud = await harness.app.inject({
      method: "POST",
      url: "/api/control/providers/openai_compatible",
      headers: harness.authHeaders(),
      payload: { disabled: true },
    });
    expect(disableCloud.statusCode).toBe(200);
    const explicit = await harness.app.inject({
      method: "POST",
      url: QUANT_CHAT_PATH,
      headers: harness.authHeaders(),
      payload: {
        message: {
          id: randomUUID(),
          role: "user",
          parts: [{ type: "text", text: "Cloud research" }],
        },
        selection: {
          mode: "explicit",
          provider: "openai_compatible",
          model: "fixture-model",
        },
      },
    });
    expect(explicit.statusCode).toBe(409);
    expect(explicit.json()).toMatchObject({
      error: { code: "provider_disabled" },
    });
    expect(harness.stub.calls.length).toBe(requestCountBefore);
    expect(
      harness.auditStore
        .snapshotEvents()
        .filter((event) => event.action === "quant.run.blocked")
        .at(-1),
    ).toMatchObject({
      provider: "openai_compatible",
      outcome: "denied",
      metadata: {
        failureCode: "provider_disabled",
        status: "denied",
        mode: "explicit",
        model: "fixture-model",
      },
    });

    const bootstrapAllDisabled = await harness.app.inject({
      method: "GET",
      url: QUANT_CHAT_PATH,
      headers: { cookie: harness.cookie },
    });
    const parsedAll = quantChatBootstrapSchema.parse(bootstrapAllDisabled.json());
    expect(parsedAll.catalog.auto).toBeNull();
    expect(parsedAll.catalog.localOnly).toBeNull();
    expect(parsedAll.catalog.models).toEqual([]);
  });
});
