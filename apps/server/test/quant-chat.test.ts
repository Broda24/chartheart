/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles */
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  QUANT_CHAT_PATH,
  QUANT_CHAT_THREADS_PATH,
  createLogger,
  quantChatBootstrapSchema,
  quantMessageSchema,
  quantStreamChunkSchema,
  quantThreadCreateResponseSchema,
  type DestinationStream,
  type QuantChatRequest,
  type QuantStreamChunk,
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
import {
  createDeterministicQuantStub,
  createMemoryQuantChatStore,
  type DeterministicQuantStubOptions,
  type MemoryQuantChatStore,
} from "./support/quant-fixtures.js";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "../src/providers.js";

const ADMIN_EMAIL = "operator-quant@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};
const NOW = "2026-12-26T10:00:00.000Z";

interface Harness {
  readonly app: FastifyInstance;
  readonly baseUrl: string;
  readonly cookie: string;
  readonly csrf: string;
  readonly logs: string[];
  readonly quantStore: MemoryQuantChatStore;
  readonly auditStore: MemoryAuditStore;
  readonly vaultStore: MemorySecretVaultStore;
  readonly stub: ReturnType<typeof createDeterministicQuantStub>;
  readonly fixtureRequests: ProviderHttpRequest[];
  setKeyringJson(json: string): void;
  mutationHeaders(extra?: Record<string, string>): Record<string, string>;
  configureOpenAiCompatible(input?: {
    readonly key?: string;
    readonly baseUrl?: string;
    readonly test?: boolean;
  }): Promise<void>;
  configureOllama(input: {
    readonly baseUrl: string;
    readonly test?: boolean;
  }): Promise<void>;
  configureVllm(input: {
    readonly baseUrl: string;
    readonly key?: string;
    readonly test?: boolean;
  }): Promise<void>;
  configureDeepseek(input: {
    readonly key: string;
    readonly baseUrl?: string;
    readonly test?: boolean;
  }): Promise<void>;
}

const harnesses: Harness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.app.close();
  }
});

function createModelFixtureTransport(
  requests: ProviderHttpRequest[],
): ProviderTransport {
  return {
    async request(input): Promise<ProviderHttpResponse> {
      requests.push(input);
      const authorization = input.headers.authorization ?? "";
      if (authorization.toLowerCase().includes("invalid")) {
        return { status: 401, body: { error: { message: "invalid api key" } } };
      }
      const url = input.url;
      const model =
        url.includes("/ollama/")
          ? "local-ollama-model"
          : url.includes("/vllm/")
            ? "local-vllm-model"
            : url.includes("/opencode/")
              ? "opencode-model"
              : url.includes("api.deepseek.com")
                ? "deepseek-flash"
                : "cloud-model";
      return {
        status: 200,
        body: {
          object: "list",
          data: [{ id: model, object: "model" }],
        },
      };
    },
  };
}

async function createHarness(
  options: {
    readonly stub?: DeterministicQuantStubOptions;
    readonly keyringJson?: string;
  } = {},
): Promise<Harness> {
  const logs: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      logs.push(line);
    },
  };
  const logger = createLogger({ level: "info", destination });
  const authStore = createMemoryAuthStore();
  const auditStore = createMemoryAuditStore();
  const vaultStore = createMemorySecretVaultStore();
  const quantStore = createMemoryQuantChatStore();
  const stub = createDeterministicQuantStub(options.stub);
  let keyringJson =
    options.keyringJson ?? createTestKeyringMaterial(1, [1]).json;
  const fixtureRequests: ProviderHttpRequest[] = [];
  const app = buildServer({
    authStore,
    authConfig: testAuthConfig(),
    vaultStore,
    auditStore,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: (path: string) => {
      keyringReader(keyringJson)(path);
      return keyringJson;
    },
    providerTransport: createModelFixtureTransport(fixtureRequests),
    quantChatStore: quantStore,
    quantModelFactory: stub.factory,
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
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("Quant test server did not bind");
  }
  const harness: Harness = {
    app,
    baseUrl: `http://127.0.0.1:${String(address.port)}`,
    cookie,
    csrf,
    logs,
    quantStore,
    auditStore,
    vaultStore,
    stub,
    fixtureRequests,
    setKeyringJson(json: string): void {
      keyringJson = json;
    },
    mutationHeaders(extra = {}) {
      return {
        ...MUTATION_HEADERS,
        cookie,
        "x-csrf-token": csrf,
        ...extra,
      };
    },
    async configureOpenAiCompatible(input = {}) {
      const baseUrl = input.baseUrl ?? "http://fixture.test/cloud/v1";
      const key = input.key ?? "synthetic-quant-cloud-key";
      const save = await app.inject({
        method: "PUT",
        url: "/api/settings/providers/openai_compatible/credentials",
        headers: harness.mutationHeaders(),
        payload: {
          credentials: { api_key: key },
          config: { base_url: baseUrl },
        },
      });
      expect(save.statusCode).toBe(200);
      if (input.test !== false) {
        const test = await app.inject({
          method: "POST",
          url: "/api/settings/providers/openai_compatible/test",
          headers: harness.mutationHeaders(),
          payload: {},
        });
        expect(test.statusCode).toBe(200);
      }
    },
    async configureOllama(input) {
      const save = await app.inject({
        method: "PUT",
        url: "/api/settings/providers/ollama/credentials",
        headers: harness.mutationHeaders(),
        payload: { config: { base_url: input.baseUrl } },
      });
      expect(save.statusCode).toBe(200);
      if (input.test !== false) {
        const test = await app.inject({
          method: "POST",
          url: "/api/settings/providers/ollama/test",
          headers: harness.mutationHeaders(),
          payload: {},
        });
        expect(test.statusCode).toBe(200);
      }
    },
    async configureVllm(input) {
      const save = await app.inject({
        method: "PUT",
        url: "/api/settings/providers/vllm/credentials",
        headers: harness.mutationHeaders(),
        payload: {
          ...(input.key === undefined
            ? {}
            : { credentials: { api_key: input.key } }),
          config: { base_url: input.baseUrl },
        },
      });
      expect(save.statusCode).toBe(200);
      if (input.test !== false) {
        const test = await app.inject({
          method: "POST",
          url: "/api/settings/providers/vllm/test",
          headers: harness.mutationHeaders(),
          payload: {},
        });
        expect(test.statusCode).toBe(200);
      }
    },
    async configureDeepseek(input) {
      const save = await app.inject({
        method: "PUT",
        url: "/api/settings/providers/deepseek/credentials",
        headers: harness.mutationHeaders(),
        payload: {
          credentials: { api_key: input.key },
          ...(input.baseUrl === undefined
            ? {}
            : { config: { base_url: input.baseUrl } }),
        },
      });
      expect(save.statusCode).toBe(200);
      if (input.test === true) {
        const test = await app.inject({
          method: "POST",
          url: "/api/settings/providers/deepseek/test",
          headers: harness.mutationHeaders(),
          payload: {},
        });
        expect(test.statusCode).toBe(200);
      }
    },
  };
  harnesses.push(harness);
  return harness;
}

function userMessage(text: string, id = randomUUID()) {
  return {
    id,
    role: "user" as const,
    parts: [{ type: "text" as const, text }],
  };
}

interface SseResult {
  readonly status: number;
  readonly headers: Headers;
  readonly chunks: readonly QuantStreamChunk[];
  readonly done: boolean;
  readonly body: string;
  readonly json: unknown;
}

function parseSseBody(body: string): {
  readonly chunks: QuantStreamChunk[];
  readonly done: boolean;
} {
  const chunks: QuantStreamChunk[] = [];
  let done = false;
  for (const frame of body.split("\n\n")) {
    const dataLines = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trimStart());
    if (dataLines.length === 0) {
      continue;
    }
    const payload = dataLines.join("\n");
    if (payload.trim() === "[DONE]") {
      done = true;
      continue;
    }
    const parsed = quantStreamChunkSchema.parse(JSON.parse(payload));
    chunks.push(parsed);
  }
  return { chunks, done };
}

async function postChat(
  harness: Harness,
  body: QuantChatRequest | Record<string, unknown>,
  options: { readonly signal?: AbortSignal } = {},
): Promise<SseResult> {
  const response = await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
    method: "POST",
    headers: {
      ...MUTATION_HEADERS,
      cookie: harness.cookie,
      "x-csrf-token": harness.csrf,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  const text = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const parsed = parseSseBody(text);
    return {
      status: response.status,
      headers: response.headers,
      chunks: parsed.chunks,
      done: parsed.done,
      body: text,
      json: null,
    };
  }
  const json = parseJsonOrNull(text);
  return {
    status: response.status,
    headers: response.headers,
    chunks: [],
    done: false,
    body: text,
    json,
  };
}

function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function textFromChunks(chunks: readonly QuantStreamChunk[]): string {
  return chunks
    .filter(
      (chunk): chunk is Extract<QuantStreamChunk, { type: "text-delta" }> =>
        chunk.type === "text-delta",
    )
    .map((chunk) => chunk.delta)
    .join("");
}

describe("Quant chat API, provider routing and persistence", () => {
  it("requires the Admin session, Origin and CSRF, and exposes a validated bootstrap", async () => {
    const harness = await createHarness();
    const unauth = await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`);
    expect(unauth.status).toBe(401);
    const unauthPost = await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
      method: "POST",
      headers: MUTATION_HEADERS,
      body: JSON.stringify({
        message: userMessage("hello"),
        selection: { mode: "auto" },
      }),
    });
    expect(unauthPost.status).toBe(401);
    const missingCsrf = await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
      method: "POST",
      headers: { ...MUTATION_HEADERS, cookie: harness.cookie },
      body: JSON.stringify({
        message: userMessage("hello"),
        selection: { mode: "auto" },
      }),
    });
    expect(missingCsrf.status).toBe(403);
    const wrongOrigin = await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        "sec-fetch-site": "same-origin",
        cookie: harness.cookie,
        "x-csrf-token": harness.csrf,
      },
      body: JSON.stringify({
        message: userMessage("hello"),
        selection: { mode: "auto" },
      }),
    });
    expect(wrongOrigin.status).toBe(403);
    const missingThreadCsrf = await fetch(
      `${harness.baseUrl}${QUANT_CHAT_THREADS_PATH}`,
      {
        method: "POST",
        headers: { ...MUTATION_HEADERS, cookie: harness.cookie },
        body: "{}",
      },
    );
    expect(missingThreadCsrf.status).toBe(403);
    expect(harness.quantStore.snapshotThreads()).toEqual([]);

    const response = await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
      headers: { cookie: harness.cookie },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const bootstrap = quantChatBootstrapSchema.parse(await response.json());
    expect(bootstrap.schemaVersion).toBe(1);
    expect(bootstrap.thread).toBeNull();
    expect(bootstrap.messages).toEqual([]);
    expect(bootstrap.invalidMessageCount).toBe(0);
    expect(bootstrap.catalog.providers.map((provider) => provider.id).sort()).toEqual(
      ["deepseek", "ollama", "openai_compatible", "opencode_go", "vllm"].sort(),
    );
    expect(bootstrap.catalog.models).toEqual([]);
    expect(bootstrap.catalog.auto).toBeNull();
    expect(bootstrap.catalog.localOnly).toBeNull();
  });

  it("streams through the explicitly selected provider, persists validated UIMessages/data parts and survives reload", async () => {
    const harness = await createHarness({
      stub: { chunks: ["Deterministic ", "stream ", "answer."] },
    });
    const apiKey = ["synthetic", "quant", "cloud", "key"].join("-");
    await harness.configureOpenAiCompatible({ key: apiKey });
    const messageId = randomUUID();
    const result = await postChat(harness, {
      message: userMessage("Explain the BTC setup.", messageId),
      selection: {
        mode: "explicit",
        provider: "openai_compatible",
        model: "cloud-model",
      },
    });
    expect(result.status).toBe(200);
    expect(result.headers.get("content-type")).toContain("text/event-stream");
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(result.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    expect(result.done).toBe(true);
    expect(result.chunks[0]).toMatchObject({ type: "start" });
    expect(result.chunks.some((chunk) => chunk.type === "data-quant-provider")).toBe(
      true,
    );
    expect(result.chunks.some((chunk) => chunk.type === "finish")).toBe(true);
    expect(textFromChunks(result.chunks)).toBe("Deterministic stream answer.");
    expect(result.body).not.toContain(apiKey);
    expect(result.body).not.toContain("synthetic-quant-cloud-key");

    expect(harness.stub.calls).toHaveLength(1);
    const call = harness.stub.calls[0];
    expect(call?.input).toMatchObject({
      provider: "openai_compatible",
      providerLabel: "OpenAI-compatible",
      model: "cloud-model",
      apiKey,
      baseUrl: "http://fixture.test/cloud/v1",
    });
    expect(call?.apiKeyPresent).toBe(true);
    const promptJson = JSON.stringify(call?.prompts ?? []);
    expect(promptJson).toContain("Explain the BTC setup.");
    expect(promptJson).not.toContain(apiKey);
    expect(promptJson).not.toContain("vault");
    expect(promptJson).not.toContain("audit_events");

    const threads = harness.quantStore.snapshotThreads();
    expect(threads).toHaveLength(1);
    const messages = harness.quantStore.snapshotMessages(threads[0]?.id);
    expect(messages).toHaveLength(2);
    const storedUser = quantMessageSchema.parse(messages[0]?.document);
    const storedAssistant = quantMessageSchema.parse(messages[1]?.document);
    expect(storedUser).toMatchObject({
      id: messageId,
      role: "user",
      parts: [{ type: "text", text: "Explain the BTC setup." }],
    });
    expect(storedAssistant.role).toBe("assistant");
    expect(storedAssistant.id).not.toBe(messageId);
    expect(storedAssistant.metadata).toMatchObject({
      status: "complete",
      provider: "openai_compatible",
      providerLabel: "OpenAI-compatible",
      model: "cloud-model",
      mode: "explicit",
      local: false,
      error: null,
      finishReason: "stop",
      usage: { inputTokens: 5, outputTokens: 7 },
    });
    expect(storedAssistant.parts).toEqual([
      {
        type: "data-quant-provider",
        id: `quant-provider-${storedAssistant.id}`,
        data: {
          provider: "openai_compatible",
          providerLabel: "OpenAI-compatible",
          model: "cloud-model",
          mode: "explicit",
          local: false,
        },
      },
      { type: "text", text: "Deterministic stream answer." },
    ]);

    const reload = await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
      headers: { cookie: harness.cookie },
    });
    expect(reload.status).toBe(200);
    const bootstrap = quantChatBootstrapSchema.parse(await reload.json());
    expect(bootstrap.thread?.id).toBe(threads[0]?.id);
    expect(bootstrap.messages).toEqual([storedUser, storedAssistant]);
    expect(bootstrap.invalidMessageCount).toBe(0);

    const audit = harness.auditStore.snapshotEvents();
    expect(audit.at(-1)).toMatchObject({
      actor: `admin:${ADMIN_EMAIL}`,
      action: "quant.chat.completed",
      provider: "openai_compatible",
      outcome: "success",
      metadata: { model: "cloud-model", mode: "explicit" },
    });
    const auditJson = JSON.stringify(audit);
    expect(auditJson).not.toContain(apiKey);
    expect(auditJson).not.toContain("Explain the BTC setup.");
    const logs = harness.logs.join("\n");
    expect(logs).not.toContain(apiKey);
    expect(logs).not.toContain("Explain the BTC setup.");
  });

  it("Auto mode uses only configured providers and stops on provider failure without switching", async () => {
    const harness = await createHarness({
      stub: {
        chunks: ["DeepSeek ", "answer."],
      },
    });
    const deepseekKey = "synthetic-deepseek-key";
    const cloudKey = "synthetic-cloud-key";
    await harness.configureDeepseek({ key: deepseekKey });
    await harness.configureOpenAiCompatible({ key: cloudKey });

    const auto = await postChat(harness, {
      message: userMessage("Auto routing check"),
      selection: { mode: "auto" },
    });
    expect(auto.status).toBe(200);
    expect(auto.chunks.some((chunk) => chunk.type === "error")).toBe(false);
    expect(textFromChunks(auto.chunks)).toBe("DeepSeek answer.");
    expect(harness.stub.calls).toHaveLength(1);
    expect(harness.stub.calls[0]?.input).toMatchObject({
      provider: "deepseek",
      model: "deepseek-flash",
      baseUrl: "https://api.deepseek.com",
    });
    const bootstrapAfterAuto = quantChatBootstrapSchema.parse(
      await (
        await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
          headers: { cookie: harness.cookie },
        })
      ).json(),
    );
    expect(
      bootstrapAfterAuto.messages.find((message) => message.role === "assistant")
        ?.metadata,
    ).toMatchObject({
      provider: "deepseek",
      model: "deepseek-flash",
      mode: "auto",
      local: false,
      status: "complete",
    });

    const failingHarness = await createHarness({
      stub: {
        failWith: (input) =>
          input.provider === "deepseek"
            ? Object.assign(new Error("401 invalid synthetic-deepseek-key"), {
                statusCode: 401,
              })
            : null,
      },
    });
    await failingHarness.configureDeepseek({ key: deepseekKey });
    await failingHarness.configureOpenAiCompatible({ key: cloudKey });
    const failed = await postChat(failingHarness, {
      message: userMessage("This should fail on DeepSeek."),
      selection: { mode: "auto" },
    });
    expect(failed.status).toBe(200);
    const errorChunk = failed.chunks.find((chunk) => chunk.type === "error");
    expect(errorChunk).toMatchObject({
      type: "error",
      errorText:
        "DeepSeek rejected the API key. Check the key in Settings and try again.",
    });
    expect(failed.body).not.toContain(deepseekKey);
    expect(failed.body).not.toContain("401 invalid");
    expect(failingHarness.stub.calls).toHaveLength(1);
    expect(failingHarness.stub.calls[0]?.input.provider).toBe("deepseek");
    const failedMessages = failingHarness.quantStore.snapshotMessages();
    expect(failedMessages).toHaveLength(2);
    const failedAssistant = quantMessageSchema.parse(
      failedMessages[1]?.document,
    );
    expect(failedAssistant.metadata).toMatchObject({
      status: "error",
      provider: "deepseek",
      model: "deepseek-flash",
      mode: "auto",
      error:
        "DeepSeek rejected the API key. Check the key in Settings and try again.",
    });
    expect(JSON.stringify(failedMessages)).not.toContain(deepseekKey);
    expect(JSON.stringify(failedMessages)).not.toContain(cloudKey);
    expect(failingHarness.auditStore.snapshotEvents().at(-1)).toMatchObject({
      action: "quant.chat.failed",
      provider: "deepseek",
      outcome: "failed",
      metadata: { model: "deepseek-flash", mode: "auto" },
    });
    expect(failingHarness.logs.join("\n")).not.toContain(deepseekKey);
    expect(failingHarness.logs.join("\n")).not.toContain("401 invalid");
  });

  it("Local-only never falls back to a cloud provider and uses only Ollama or vLLM", async () => {
    const harness = await createHarness({
      stub: { chunks: ["Local ", "answer."] },
    });
    const cloudKey = "synthetic-cloud-key";
    await harness.configureOpenAiCompatible({ key: cloudKey });

    const noLocal = await postChat(harness, {
      message: userMessage("No local provider configured"),
      selection: { mode: "local_only" },
    });
    expect(noLocal.status).toBe(409);
    expect(noLocal.json).toMatchObject({
      error: { code: "local_provider_unavailable" },
    });
    expect(noLocal.body).toContain("never falls back");
    expect(harness.stub.calls).toHaveLength(0);
    expect(harness.quantStore.snapshotThreads()).toEqual([]);

    await harness.configureOllama({
      baseUrl: "http://fixture.test/ollama/v1",
    });
    const local = await postChat(harness, {
      message: userMessage("Local-only check"),
      selection: { mode: "local_only" },
    });
    expect(local.status).toBe(200);
    expect(textFromChunks(local.chunks)).toBe("Local answer.");
    expect(harness.stub.calls).toHaveLength(1);
    expect(harness.stub.calls[0]?.input).toMatchObject({
      provider: "ollama",
      model: "local-ollama-model",
      baseUrl: "http://fixture.test/ollama/v1",
      apiKey: null,
    });
    expect(harness.stub.calls[0]?.apiKeyPresent).toBe(false);
    const messages = harness.quantStore.snapshotMessages();
    const assistant = quantMessageSchema.parse(messages.at(-1)?.document);
    expect(assistant.metadata).toMatchObject({
      provider: "ollama",
      model: "local-ollama-model",
      mode: "local_only",
      local: true,
      status: "complete",
    });

    const failingLocalHarness = await createHarness({
      stub: {
        failWith: (input) =>
          input.provider === "ollama"
            ? Object.assign(new Error("500 local outage"), { statusCode: 500 })
            : null,
      },
    });
    await failingLocalHarness.configureOpenAiCompatible({ key: cloudKey });
    await failingLocalHarness.configureOllama({
      baseUrl: "http://fixture.test/ollama/v1",
    });
    const failed = await postChat(failingLocalHarness, {
      message: userMessage("Local failure must stop"),
      selection: { mode: "local_only" },
    });
    expect(failed.status).toBe(200);
    expect(failed.chunks.find((chunk) => chunk.type === "error")).toMatchObject({
      errorText:
        "Ollama returned an error (HTTP 500). Check the provider status and try again.",
    });
    expect(failingLocalHarness.stub.calls).toHaveLength(1);
    expect(failingLocalHarness.stub.calls[0]?.input.provider).toBe("ollama");
    expect(failingLocalHarness.stub.calls.some((call) => call.input.provider === "openai_compatible")).toBe(false);
    const failedAssistant = quantMessageSchema.parse(
      failingLocalHarness.quantStore.snapshotMessages().at(-1)?.document,
    );
    expect(failedAssistant.metadata).toMatchObject({
      provider: "ollama",
      mode: "local_only",
      local: true,
      status: "error",
    });
  });

  it("returns explicit missing, invalid, vault-locked and validation errors without leaking secrets", async () => {
    const harness = await createHarness();
    const noProvider = await postChat(harness, {
      message: userMessage("Nobody configured"),
      selection: { mode: "auto" },
    });
    expect(noProvider.status).toBe(409);
    expect(noProvider.json).toMatchObject({
      error: { code: "ai_provider_unavailable" },
    });

    const unconfiguredExplicit = await postChat(harness, {
      message: userMessage("Not configured"),
      selection: {
        mode: "explicit",
        provider: "openai_compatible",
        model: "cloud-model",
      },
    });
    expect(unconfiguredExplicit.status).toBe(409);
    expect(unconfiguredExplicit.json).toMatchObject({
      error: { code: "provider_not_configured" },
    });

    await harness.configureOpenAiCompatible();
    const invalidModel = await postChat(harness, {
      message: userMessage("Unknown model"),
      selection: {
        mode: "explicit",
        provider: "openai_compatible",
        model: "not-a-model",
      },
    });
    expect(invalidModel.status).toBe(400);
    expect(invalidModel.json).toMatchObject({
      error: { code: "invalid_model_selection" },
    });

    for (const payload of [
      { message: { ...userMessage("bad"), id: "not-a-uuid" }, selection: { mode: "auto" } },
      {
        message: {
          id: randomUUID(),
          role: "user",
          parts: [{ type: "data-quant-provider", id: "x", data: {} }],
        },
        selection: { mode: "auto" },
      },
      {
        message: userMessage("x".repeat(8_001)),
        selection: { mode: "auto" },
      },
      {
        message: userMessage("extra field"),
        selection: { mode: "auto" },
        extra: true,
      },
    ]) {
      const response = await postChat(harness, payload);
      expect(response.status).toBe(400);
      expect(response.json).toMatchObject({
        error: { code: "validation_error" },
      });
    }
    expect(harness.quantStore.snapshotThreads()).toEqual([]);

    const locked = await createHarness();
    await locked.configureOpenAiCompatible();
    locked.setKeyringJson("{invalid-keyring");
    const beforeCalls = locked.stub.calls.length;
    const lockedResponse = await postChat(locked, {
      message: userMessage("Locked vault"),
      selection: {
        mode: "explicit",
        provider: "openai_compatible",
        model: "cloud-model",
      },
    });
    expect(lockedResponse.status).toBe(423);
    expect(lockedResponse.json).toMatchObject({
      error: { code: "vault_locked" },
    });
    expect(locked.stub.calls.length).toBe(beforeCalls);
    expect(locked.auditStore.snapshotEvents().at(-1)).toMatchObject({
      action: "vault.locked_denied",
      provider: "openai_compatible",
      outcome: "denied",
    });
  });

  it("handles client disconnects/aborts cleanly and persists the interrupted partial answer", async () => {
    const harness = await createHarness({
      stub: {
        chunks: ["Part one ", "part two ", "part three ", "part four ", "done."],
        delayMs: 60,
      },
    });
    await harness.configureOpenAiCompatible();
    const controller = new AbortController();
    const response = await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
      method: "POST",
      headers: {
        ...MUTATION_HEADERS,
        cookie: harness.cookie,
        "x-csrf-token": harness.csrf,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        message: userMessage("Interrupt me"),
        selection: {
          mode: "explicit",
          provider: "openai_compatible",
          model: "cloud-model",
        },
      }),
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    if (response.body === null) {
      throw new Error("Quant stream response had no body");
    }
    const reader: ReadableStreamDefaultReader<Uint8Array> =
      response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("text-delta")) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      text += decoder.decode(value, { stream: true });
    }
    controller.abort();
    await reader.cancel().catch(() => undefined);

    let messages = harness.quantStore.snapshotMessages();
    for (let attempt = 0; attempt < 80 && messages.length < 2; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      messages = harness.quantStore.snapshotMessages();
    }
    expect(messages).toHaveLength(2);
    const assistant = quantMessageSchema.parse(messages[1]?.document);
    expect(assistant.role).toBe("assistant");
    expect(assistant.metadata).toMatchObject({
      status: "aborted",
      error: "The response was interrupted before completion.",
      provider: "openai_compatible",
      model: "cloud-model",
    });
    const partialText = assistant.parts
      .filter(
        (part): part is { type: "text"; text: string } => part.type === "text",
      )
      .map((part) => part.text)
      .join("");
    expect(partialText.length).toBeGreaterThan(0);
    expect("Part one part two part three part four done.").toContain(
      partialText,
    );
    expect(harness.auditStore.snapshotEvents().at(-1)).toMatchObject({
      action: "quant.chat.failed",
      provider: "openai_compatible",
      outcome: "failed",
    });
    expect(harness.logs.join("\n")).not.toContain("Interrupt me");
  });

  it("skips invalid persisted messages, manages threads and requires validated UIMessage data", async () => {
    const harness = await createHarness();
    await harness.configureDeepseek({ key: "synthetic-deepseek-key" });
    const created = await harness.app.inject({
      method: "POST",
      url: QUANT_CHAT_THREADS_PATH,
      headers: harness.mutationHeaders(),
      payload: {},
    });
    expect(created.statusCode).toBe(201);
    const thread = quantThreadCreateResponseSchema.parse(created.json()).thread;
    const validId = randomUUID();
    harness.quantStore.seedMessage({
      id: validId,
      threadId: thread.id,
      operatorEmail: ADMIN_EMAIL,
      role: "user",
      document: {
        id: validId,
        role: "user",
        metadata: { createdAt: NOW, status: "complete" },
        parts: [{ type: "text", text: "Persisted valid message" }],
      },
    });
    const corruptId = randomUUID();
    harness.quantStore.seedMessage({
      id: corruptId,
      threadId: thread.id,
      operatorEmail: ADMIN_EMAIL,
      role: "assistant",
      document: {
        id: corruptId,
        role: "assistant",
        parts: [{ type: "text", text: "synthetic-secret-corrupt-document" }],
        metadata: { createdAt: NOW, unknownField: "leak" },
        extra: "corrupt",
      },
    });
    const bootstrapResponse = await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
      headers: { cookie: harness.cookie },
    });
    expect(bootstrapResponse.status).toBe(200);
    const bootstrapText = await bootstrapResponse.text();
    const bootstrap = quantChatBootstrapSchema.parse(JSON.parse(bootstrapText));
    expect(bootstrap.thread?.id).toBe(thread.id);
    expect(bootstrap.messages).toHaveLength(1);
    expect(bootstrap.messages[0]?.id).toBe(validId);
    expect(bootstrap.invalidMessageCount).toBe(1);
    expect(bootstrapText).not.toContain(
      "synthetic-secret-corrupt-document",
    );
    expect(harness.logs.join("\n")).not.toContain(
      "synthetic-secret-corrupt-document",
    );

    const unknownThread = await postChat(harness, {
      threadId: randomUUID(),
      message: userMessage("Unknown thread"),
      selection: { mode: "auto" },
    });
    expect(unknownThread.status).toBe(404);
    expect(unknownThread.json).toMatchObject({
      error: { code: "thread_not_found" },
    });
  });
});
