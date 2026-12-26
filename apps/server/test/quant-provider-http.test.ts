import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  QUANT_CHAT_PATH,
  createLogger,
  quantChatBootstrapSchema,
  quantMessageSchema,
  quantStreamChunkSchema,
  type DestinationStream,
  type QuantStreamChunk,
} from "@chartheart/shared";
import {
  QUANT_APPROVAL_TOOL_NAMES,
  QUANT_AUTO_TOOL_NAMES,
  QUANT_FORBIDDEN_TOOL_NAMES,
  QUANT_POLICY_GUARD_TOOL_NAME,
  buildServer,
  createAiSdkModelFactory,
} from "@chartheart/server";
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
} from "./support/settings-fixtures.js";
import { createMemoryQuantChatStore } from "./support/quant-fixtures.js";

const ADMIN_EMAIL = "operator-quant-http@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};
const NOW = "2026-12-26T10:00:00.000Z";

interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | undefined;
  readonly body: unknown;
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const buffer =
      typeof chunk === "string"
        ? Buffer.from(chunk)
        : Buffer.from(chunk as Uint8Array);
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text.trim().length === 0 ? null : (JSON.parse(text) as unknown);
}

function writeOpenAiToolCallStream(
  response: ServerResponse,
  model: string,
  toolCalls: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly arguments: Record<string, unknown>;
  }>,
): void {
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
  });
  const base = {
    id: "chatcmpl-fixture",
    object: "chat.completion.chunk",
    created: 1_790_000_000,
    model,
  };
  const chunk = (delta: Record<string, unknown>, finishReason: string | null) =>
    `data: ${JSON.stringify({
      ...base,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`;
  response.write(chunk({ role: "assistant", content: "" }, null));
  response.write(
    chunk(
      {
        tool_calls: toolCalls.map((call, index) => ({
          index,
          id: call.id,
          type: "function",
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments),
          },
        })),
      },
      null,
    ),
  );
  response.write(
    `data: ${JSON.stringify({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
    })}\n\n`,
  );
  response.write("data: [DONE]\n\n");
  response.end();
}

function writeOpenAiStream(
  response: ServerResponse,
  model: string,
  text: string,
): void {
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
  });
  const base = {
    id: "chatcmpl-fixture",
    object: "chat.completion.chunk",
    created: 1_790_000_000,
    model,
  };
  const chunk = (delta: Record<string, unknown>, finishReason: string | null) =>
    `data: ${JSON.stringify({
      ...base,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`;
  response.write(chunk({ role: "assistant", content: "" }, null));
  const words = text.split(/(?<=\s)/u);
  for (const word of words) {
    response.write(chunk({ content: word }, null));
  }
  response.write(
    `data: ${JSON.stringify({
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 6, completion_tokens: 3, total_tokens: 9 },
    })}\n\n`,
  );
  response.write("data: [DONE]\n\n");
  response.end();
}

function parseSse(text: string): QuantStreamChunk[] {
  const chunks: QuantStreamChunk[] = [];
  for (const frame of text.split("\n\n")) {
    const payload = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trimStart())
      .join("\n");
    if (payload.trim().length === 0 || payload.trim() === "[DONE]") {
      continue;
    }
    chunks.push(quantStreamChunkSchema.parse(JSON.parse(payload)));
  }
  return chunks;
}

interface HttpHarness {
  readonly app: FastifyInstance;
  readonly baseUrl: string;
  readonly fixtureBaseUrl: string;
  readonly cookie: string;
  readonly csrf: string;
  readonly logs: string[];
  readonly auditStore: MemoryAuditStore;
  readonly requests: RecordedRequest[];
  mutationHeaders(extra?: Record<string, string>): Record<string, string>;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function createHttpHarness(): Promise<HttpHarness> {
  const requests: RecordedRequest[] = [];
  const fixtureServer = createServer((request, response) => {
    void (async () => {
      const path = request.url ?? "/";
      if (request.method === "GET" && path.endsWith("/models")) {
        requests.push({
          method: "GET",
          path,
          authorization: request.headers.authorization,
          body: null,
        });
        if (
          typeof request.headers.authorization !== "string" ||
          !request.headers.authorization.startsWith("Bearer ")
        ) {
          response.writeHead(401, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: { message: "missing key" } }));
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            object: "list",
            data: [{ id: "fixture-real-model", object: "model" }],
          }),
        );
        return;
      }
      if (request.method === "POST" && path.endsWith("/chat/completions")) {
        const body = await readJson(request);
        requests.push({
          method: "POST",
          path,
          authorization: request.headers.authorization,
          body,
        });
        const record =
          typeof body === "object" && body !== null
            ? (body as Record<string, unknown>)
            : {};
        const model =
          typeof record.model === "string" ? record.model : "fixture-real-model";
        const messages = Array.isArray(record.messages) ? record.messages : [];
        const serializedMessages = JSON.stringify(messages);
        const hasToolResult = messages.some(
          (message) =>
            typeof message === "object" &&
            message !== null &&
            (message as { role?: unknown }).role === "tool",
        );
        if (serializedMessages.includes("Trigger forbidden tool")) {
          if (hasToolResult) {
            writeOpenAiStream(response, model, "Fixture handled blocked tool call.");
          } else {
            writeOpenAiToolCallStream(response, model, [
              {
                id: "call_fixture_forbidden",
                name: "settings_update",
                arguments: { setting: "api_key" },
              },
              {
                id: "call_fixture_secret",
                name: "secrets_read",
                arguments: { key: "api_key" },
              },
            ]);
          }
          return;
        }
        writeOpenAiStream(response, model, "Hello from fixture.");
        return;
      }
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "not found" } }));
    })().catch(() => {
      if (!response.headersSent) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "fixture error" } }));
      }
    });
  });
  await new Promise<void>((resolveListen) => {
    fixtureServer.listen(0, "127.0.0.1", () => resolveListen());
  });
  const fixtureAddress = fixtureServer.address();
  if (typeof fixtureAddress !== "object" || fixtureAddress === null) {
    throw new Error("AI fixture server did not bind");
  }
  const fixtureBaseUrl = `http://127.0.0.1:${String(fixtureAddress.port)}`;

  const logs: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      logs.push(line);
    },
  };
  const logger = createLogger({ level: "info", destination });
  const quantStore = createMemoryQuantChatStore();
  const auditStore = createMemoryAuditStore();
  const keyringJson = createTestKeyringMaterial(1, [1]).json;
  const app = buildServer({
    authStore: createMemoryAuthStore(),
    authConfig: testAuthConfig(),
    vaultStore: createMemorySecretVaultStore(),
    auditStore,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: keyringReader(keyringJson),
    quantChatStore: quantStore,
    quantModelFactory: createAiSdkModelFactory(),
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
  const appAddress = app.server.address();
  if (typeof appAddress !== "object" || appAddress === null) {
    throw new Error("Quant HTTP test app did not bind");
  }
  const harness: HttpHarness = {
    app,
    baseUrl: `http://127.0.0.1:${String(appAddress.port)}`,
    fixtureBaseUrl,
    cookie,
    csrf,
    logs,
    auditStore,
    requests,
    mutationHeaders(extra = {}) {
      return {
        ...MUTATION_HEADERS,
        cookie,
        "x-csrf-token": csrf,
        ...extra,
      };
    },
  };
  cleanups.push(async () => {
    await app.close();
    await new Promise<void>((resolveClose) => {
      fixtureServer.closeAllConnections();
      fixtureServer.close(() => resolveClose());
    });
  });
  return harness;
}

async function configureProvider(
  harness: HttpHarness,
  provider: "openai_compatible" | "deepseek",
): Promise<string> {
  const apiKey = ["synthetic", provider, "real", randomUUID()].join("-");
  const baseUrl =
    provider === "deepseek"
      ? `${harness.fixtureBaseUrl}/deepseek`
      : `${harness.fixtureBaseUrl}/v1`;
  const save = await harness.app.inject({
    method: "PUT",
    url: `/api/settings/providers/${provider}/credentials`,
    headers: harness.mutationHeaders(),
    payload: {
      credentials: { api_key: apiKey },
      config: { base_url: baseUrl },
    },
  });
  expect(save.statusCode).toBe(200);
  const test = await harness.app.inject({
    method: "POST",
    url: `/api/settings/providers/${provider}/test`,
    headers: harness.mutationHeaders(),
    payload: {},
  });
  expect(test.statusCode).toBe(200);
  expect(test.json()).toMatchObject({
    result: { outcome: "success" },
    provider: { models: ["fixture-real-model"] },
  });
  return apiKey;
}

async function configureAndChat(
  harness: HttpHarness,
  provider: "openai_compatible" | "deepseek",
): Promise<{
  readonly responseText: string;
  readonly requests: readonly RecordedRequest[];
  readonly apiKey: string;
}> {
  const apiKey = await configureProvider(harness, provider);
  const response = await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
    method: "POST",
    headers: {
      ...MUTATION_HEADERS,
      cookie: harness.cookie,
      "x-csrf-token": harness.csrf,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      message: {
        id: randomUUID(),
        role: "user",
        parts: [{ type: "text", text: "Hello via real AI SDK provider" }],
      },
      selection: {
        mode: "explicit",
        provider,
        model: "fixture-real-model",
      },
    }),
  });
  expect(response.status).toBe(200);
  const responseText = await response.text();
  const chunks = parseSse(responseText);
  expect(chunks.some((chunk) => chunk.type === "error")).toBe(false);
  expect(
    chunks
      .filter(
        (chunk): chunk is Extract<QuantStreamChunk, { type: "text-delta" }> =>
          chunk.type === "text-delta",
      )
      .map((chunk) => chunk.delta)
      .join(""),
  ).toBe("Hello from fixture.");
  expect(responseText).not.toContain(apiKey);
  expect(harness.logs.join("\n")).not.toContain(apiKey);

  const bootstrap = quantChatBootstrapSchema.parse(
    await (
      await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
        headers: { cookie: harness.cookie },
      })
    ).json(),
  );
  const assistant = bootstrap.messages.find(
    (message) => message.role === "assistant",
  );
  expect(assistant?.metadata).toMatchObject({
    status: "complete",
    provider,
    model: "fixture-real-model",
    finishReason: "stop",
    usage: { inputTokens: 6, outputTokens: 3 },
  });
  const assistantParts = quantMessageSchema.parse(assistant).parts;
  expect(assistantParts).toContainEqual({
    type: "text",
    text: "Hello from fixture.",
  });
  const providerPart = assistantParts.find(
    (part) => part.type === "data-quant-provider",
  );
  expect(providerPart).toMatchObject({
    type: "data-quant-provider",
    data: { provider, model: "fixture-real-model" },
  });
  return { responseText, requests: harness.requests, apiKey };
}

describe("Quant chat with real AI SDK 7 provider instances over HTTP", () => {
  it("streams through an OpenAI-compatible endpoint with decrypted BYOK auth and no secret leaks", async () => {
    const harness = await createHttpHarness();
    const result = await configureAndChat(harness, "openai_compatible");
    const chatRequest = result.requests.find(
      (request) => request.method === "POST",
    );
    expect(chatRequest?.path).toBe("/v1/chat/completions");
    expect(chatRequest?.authorization).toBe(`Bearer ${result.apiKey}`);
    const body = chatRequest?.body as {
      readonly model?: string;
      readonly messages?: readonly unknown[];
      readonly stream?: boolean;
    };
    expect(body.model).toBe("fixture-real-model");
    expect(body.stream).toBe(true);
    expect(JSON.stringify(body.messages)).toContain(
      "Hello via real AI SDK provider",
    );
    expect(JSON.stringify(body)).not.toContain(result.apiKey);
  });

  it("streams through the dedicated DeepSeek provider instance with base URL override", async () => {
    const harness = await createHttpHarness();
    const result = await configureAndChat(harness, "deepseek");
    const chatRequest = result.requests.find(
      (request) => request.method === "POST",
    );
    expect(chatRequest?.path).toBe("/deepseek/chat/completions");
    expect(chatRequest?.authorization).toBe(`Bearer ${result.apiKey}`);
    const body = chatRequest?.body as {
      readonly model?: string;
      readonly stream?: boolean;
    };
    expect(body.model).toBe("fixture-real-model");
    expect(body.stream).toBe(true);
  });

  it("advertises only read-only auto tools and audits forbidden tool calls over real HTTP streaming", async () => {
    const harness = await createHttpHarness();
    const apiKey = `synthetic-forbidden-${randomUUID()}`;
    const save = await harness.app.inject({
      method: "PUT",
      url: "/api/settings/providers/openai_compatible/credentials",
      headers: harness.mutationHeaders(),
      payload: {
        credentials: { api_key: apiKey },
        config: { base_url: `${harness.fixtureBaseUrl}/v1` },
      },
    });
    expect(save.statusCode).toBe(200);
    const test = await harness.app.inject({
      method: "POST",
      url: "/api/settings/providers/openai_compatible/test",
      headers: harness.mutationHeaders(),
      payload: {},
    });
    expect(test.statusCode).toBe(200);

    const prompt = "Trigger forbidden tool and keep the answer safe.";
    const response = await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
      method: "POST",
      headers: {
        ...MUTATION_HEADERS,
        cookie: harness.cookie,
        "x-csrf-token": harness.csrf,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        message: {
          id: randomUUID(),
          role: "user",
          parts: [{ type: "text", text: prompt }],
        },
        selection: {
          mode: "explicit",
          provider: "openai_compatible",
          model: "fixture-real-model",
        },
      }),
    });
    expect(response.status).toBe(200);
    const responseText = await response.text();
    const chunks = parseSse(responseText);
    expect(chunks.some((chunk) => chunk.type === "error")).toBe(false);
    expect(
      chunks
        .filter(
          (chunk): chunk is Extract<QuantStreamChunk, { type: "text-delta" }> =>
            chunk.type === "text-delta",
        )
        .map((chunk) => chunk.delta)
        .join(""),
    ).toBe("Fixture handled blocked tool call.");
    const receipts = chunks.filter(
      (
        chunk,
      ): chunk is Extract<
        QuantStreamChunk,
        { type: "data-quant-tool-receipt" }
      > => chunk.type === "data-quant-tool-receipt",
    );
    expect(receipts).toHaveLength(2);
    const blockedByName = new Map(
      receipts.map((chunk) => [chunk.data.toolName, chunk.data]),
    );
    for (const toolName of ["settings_update", "secrets_read"]) {
      const receipt = blockedByName.get(toolName);
      expect(receipt).toMatchObject({
        toolName,
        toolClass: "forbidden",
        status: "blocked",
        argsSummary: "arguments redacted (1 key)",
        error: { code: "forbidden_tool" },
      });
      expect(receipt?.argsHash).toMatch(/^[0-9a-f]{64}$/);
    }
    const planCards = chunks.filter(
      (chunk) => chunk.type === "data-quant-plan-card",
    );
    const finalPlanCard = planCards.at(-1)?.data;
    expect(finalPlanCard).toMatchObject({ status: "blocked" });
    expect(
      finalPlanCard?.steps.map((step) => step.toolName).sort(),
    ).toEqual(["secrets_read", "settings_update"]);

    const chatRequests = harness.requests.filter(
      (request) =>
        request.method === "POST" && request.path.endsWith("/chat/completions"),
    );
    expect(chatRequests).toHaveLength(2);
    for (const request of chatRequests) {
      const body = request.body as {
        readonly tools?: ReadonlyArray<{
          readonly name?: string;
          readonly function?: { readonly name?: string };
        }>;
      };
      const names = (body.tools ?? [])
        .map((tool) => tool.function?.name ?? tool.name ?? "")
        .filter((name) => name.length > 0)
        .sort();
      expect(names).toEqual([...QUANT_AUTO_TOOL_NAMES, "pine_draft"].sort());
      expect(names).not.toContain(QUANT_POLICY_GUARD_TOOL_NAME);
      for (const name of QUANT_FORBIDDEN_TOOL_NAMES) {
        expect(names).not.toContain(name);
      }
      for (const name of QUANT_APPROVAL_TOOL_NAMES) {
        if (name !== "pine_draft") {
          expect(names).not.toContain(name);
        }
      }
    }

    const auditEvents = harness.auditStore.snapshotEvents();
    const blockedSettings = auditEvents.find(
      (event) =>
        event.action === "quant.tool.blocked" &&
        event.metadata.toolName === "settings_update",
    );
    expect(blockedSettings).toMatchObject({
      action: "quant.tool.blocked",
      outcome: "denied",
      metadata: {
        toolName: "settings_update",
        toolClass: "forbidden",
        status: "denied",
        toolCallId: "call_fixture_forbidden",
        model: "fixture-real-model",
        mode: "explicit",
      },
    });
    const blockedSecrets = auditEvents.find(
      (event) =>
        event.action === "quant.tool.blocked" &&
        event.metadata.toolName === "secrets_read",
    );
    expect(blockedSecrets).toMatchObject({
      action: "quant.tool.blocked",
      outcome: "denied",
      metadata: {
        toolName: "secrets_read",
        toolClass: "forbidden",
        status: "denied",
        toolCallId: "call_fixture_secret",
      },
    });
    const auditText = JSON.stringify(auditEvents);
    expect(auditText).not.toContain(apiKey);
    expect(auditText).not.toContain(prompt);
    expect(responseText).not.toContain(apiKey);
    expect(harness.logs.join("\n")).not.toContain(apiKey);
    expect(harness.logs.join("\n")).not.toContain(prompt);

    const bootstrap = quantChatBootstrapSchema.parse(
      await (
        await fetch(`${harness.baseUrl}${QUANT_CHAT_PATH}`, {
          headers: { cookie: harness.cookie },
        })
      ).json(),
    );
    const assistant = bootstrap.messages.find(
      (message) => message.role === "assistant",
    );
    expect(assistant?.metadata).toMatchObject({
      status: "complete",
      provider: "openai_compatible",
      model: "fixture-real-model",
    });
    const parts = quantMessageSchema.parse(assistant).parts;
    const receiptPart = parts.find(
      (part) => part.type === "data-quant-tool-receipt",
    );
    expect(receiptPart).toMatchObject({
      type: "data-quant-tool-receipt",
      data: { toolName: "settings_update", status: "blocked" },
    });
    const planPart = parts.find(
      (part) => part.type === "data-quant-plan-card",
    );
    expect(planPart).toMatchObject({
      type: "data-quant-plan-card",
      data: { status: "blocked" },
    });
    expect(parts).toContainEqual({
      type: "text",
      text: "Fixture handled blocked tool call.",
    });
  });
});
