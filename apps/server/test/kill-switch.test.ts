/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  DAILY_BRIEF_GENERATE_PATH,
  DAILY_BRIEF_PATH,
  QUANT_CHAT_PATH,
  backtestRequestSchema,
  createLogger,
  dailyBriefCurrentResponseSchema,
  quantMessageSchema,
} from "@chartheart/shared";
import {
  buildServer,
  createInMemoryControlStore,
  createQuantToolRegistry,
  hashApprovalSession,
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
  type MemorySecretVaultStore,
} from "./support/settings-fixtures.js";
import {
  createDeterministicQuantStub,
  createMemoryQuantChatStore,
  type DeterministicQuantStub,
} from "./support/quant-fixtures.js";
import { createMemoryQuantDailyBriefStore } from "./support/daily-brief-fixtures.js";
import {
  createCapturingBacktestEnqueuer,
  createMemoryQuantStrategyStore,
} from "./support/quant-strategy-fixtures.js";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "../src/providers.js";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const golden = JSON.parse(
  readFileSync(
    `${repoRoot}/addons/pinets/test/fixtures/golden-request.json`,
    "utf8",
  ),
) as { readonly request: unknown };

const ADMIN_EMAIL = "operator-kill-switch@example.test";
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
  readonly quantStore: ReturnType<typeof createMemoryQuantChatStore>;
  readonly dailyBriefStore: ReturnType<typeof createMemoryQuantDailyBriefStore>;
  readonly strategyStore: ReturnType<typeof createMemoryQuantStrategyStore>;
  readonly enqueuer: ReturnType<typeof createCapturingBacktestEnqueuer>;
  readonly stub: DeterministicQuantStub;
  readonly authStore: ReturnType<typeof createMemoryAuthStore>;
  readonly requests: ProviderHttpRequest[];
  readonly cookie: string;
  readonly csrf: string;
  authHeaders(extra?: Record<string, string>): Record<string, string>;
}

async function createHarness(
  options: { readonly delayMs?: number } = {},
): Promise<Harness> {
  const keyring = createTestKeyringMaterial(1, [1]).json;
  const authStore = createMemoryAuthStore();
  const vaultStore = createMemorySecretVaultStore();
  const auditStore = createMemoryAuditStore();
  const controlStore = createInMemoryControlStore();
  const quantStore = createMemoryQuantChatStore();
  const dailyBriefStore = createMemoryQuantDailyBriefStore();
  const strategyStore = createMemoryQuantStrategyStore();
  const enqueuer = createCapturingBacktestEnqueuer();
  const stub = createDeterministicQuantStub({
    ...(options.delayMs === undefined ? {} : { delayMs: options.delayMs }),
  });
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
    quantDailyBriefStore: dailyBriefStore,
    quantStrategyStore: strategyStore,
    enqueueBacktestJob: enqueuer.enqueue,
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
    quantStore,
    dailyBriefStore,
    strategyStore,
    enqueuer,
    stub,
    authStore,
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

async function enableKillSwitch(harness: Harness): Promise<void> {
  const response = await harness.app.inject({
    method: "POST",
    url: "/api/control/kill-switch",
    headers: harness.authHeaders(),
    payload: { paused: true },
  });
  expect(response.statusCode).toBe(200);
}

async function configureOpenAiCompatible(harness: Harness): Promise<void> {
  const key = ["synthetic", "kill-switch", randomUUID()].join("-");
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
}

describe("global Kill Switch blocking and abort behaviour", () => {
  it("blocks new Quant chat, Daily Brief generation and approval backtest enqueue with explicit errors and audits", async () => {
    const harness = await createHarness();
    await enableKillSwitch(harness);
    const auditCountAfterEnable = harness.auditStore.snapshotEvents().length;

    const chat = await harness.app.inject({
      method: "POST",
      url: QUANT_CHAT_PATH,
      headers: harness.authHeaders(),
      payload: {
        message: {
          id: randomUUID(),
          role: "user",
          parts: [{ type: "text", text: "Should be blocked" }],
        },
        selection: { mode: "auto" },
      },
    });
    expect(chat.statusCode).toBe(423);
    expect(chat.json()).toMatchObject({
      error: { code: "kill_switch_active" },
    });
    expect(harness.stub.calls).toHaveLength(0);
    expect(harness.quantStore.snapshotThreads()).toEqual([]);

    const currentBrief = await harness.app.inject({
      method: "GET",
      url: DAILY_BRIEF_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(currentBrief.statusCode).toBe(200);
    const unavailable = dailyBriefCurrentResponseSchema.parse(currentBrief.json());
    expect(unavailable).toMatchObject({
      status: "unavailable",
      brief: null,
    });
    expect(unavailable.reason).toContain("Kill Switch");
    const generateBrief = await harness.app.inject({
      method: "POST",
      url: DAILY_BRIEF_GENERATE_PATH,
      headers: harness.authHeaders(),
      payload: { action: "generate" },
    });
    expect(generateBrief.statusCode).toBe(423);
    expect(generateBrief.json()).toMatchObject({
      error: { code: "kill_switch_active" },
    });

    const request = backtestRequestSchema.parse(golden.request);
    const session = harness.authStore.snapshotSessions().at(-1);
    if (session === undefined) {
      throw new Error("No session recorded");
    }
    await harness.strategyStore.createPlanWithApproval({
      plan: {
        id: request.planId,
        runId: request.runId,
        threadId: null,
        operatorEmail: ADMIN_EMAIL,
        sessionHash: hashApprovalSession(session.id),
        toolCallId: "call_kill_switch",
        toolName: "pine_draft",
        title: "Blocked plan",
        summary: "Blocked by kill switch.",
        code: request.code,
        symbol: request.symbol,
        timeframe: request.timeframe,
        rangePreset: request.rangePreset,
        planHash: request.planHash,
        argsHash: "a".repeat(64),
        parameters: request.parameters,
        costModel: request.costModel,
        initialCapital: request.initialCapital,
        snapshot: request.snapshot,
        createdAt: NOW,
        createdBy: `admin:${ADMIN_EMAIL}`,
      },
      approval: {
        id: request.approvalId,
        planId: request.planId,
        operatorEmail: ADMIN_EMAIL,
        sessionHash: hashApprovalSession(session.id),
        threadId: null,
        runId: request.runId,
        toolCallId: "call_kill_switch",
        toolName: "pine_draft",
        planHash: request.planHash,
        argsHash: "a".repeat(64),
        createdAt: NOW,
        expiresAt: "2026-12-26T10:10:00.000Z",
      },
    });
    const approve = await harness.app.inject({
      method: "POST",
      url: `/api/quant/approvals/${request.approvalId}/approve`,
      headers: harness.authHeaders(),
      payload: {
        planHash: request.planHash,
        argsHash: "a".repeat(64),
        runId: request.runId,
        toolCallId: "call_kill_switch",
      },
    });
    expect(approve.statusCode).toBe(423);
    expect(approve.json()).toMatchObject({
      error: { code: "kill_switch_active" },
    });
    expect(harness.enqueuer.jobs).toEqual([]);
    expect(await harness.strategyStore.getApproval(request.approvalId)).toMatchObject({
      status: "pending",
    });

    const events = harness.auditStore.snapshotEvents().slice(auditCountAfterEnable);
    expect(events.map((event) => event.action)).toEqual([
      "quant.run.blocked",
      "quant.daily_brief.blocked",
      "quant.backtest.blocked",
    ]);
    for (const event of events) {
      expect(event.outcome).toBe("denied");
      expect(event.metadata.failureCode).toBe("kill_switch_active");
    }
  });

  it("blocks Quant tool execution while the Kill Switch is active and audits quant.tool.blocked", async () => {
    const auditStore = createMemoryAuditStore();
    const registry = createQuantToolRegistry();
    const session = registry.createSession({
      runId: randomUUID(),
      actor: `admin:${ADMIN_EMAIL}`,
      provider: "deepseek",
      model: "deepseek-flash",
      mode: "auto",
      clock: () => new Date(NOW),
      logger: createLogger({ level: "silent" }),
      auditStore,
      dependencies: {},
      chartContext: null,
      getStep: () => 0,
      onReceipt: () => undefined,
      isKillSwitchPaused: async () => true,
    });
    const envelope = await session.runReadOnlyTool({
      name: "market_snapshot",
      input: {},
      toolCallId: "call_blocked_tool",
    });
    expect(envelope.data).toBeNull();
    expect(envelope.error).toEqual({
      code: "kill_switch_active",
      message: "The global Kill Switch is active; tool execution is blocked.",
    });
    expect(auditStore.snapshotEvents()).toMatchObject([
      {
        actor: `admin:${ADMIN_EMAIL}`,
        action: "quant.tool.blocked",
        provider: "deepseek",
        outcome: "denied",
        metadata: {
          toolName: "market_snapshot",
          status: "denied",
        },
      },
    ]);
  });

  it("aborts an active Quant chat run best-effort and persists an aborted audit outcome", async () => {
    const harness = await createHarness({ delayMs: 5_000 });
    await configureOpenAiCompatible(harness);
    // Use a real listening socket for the SSE stream so the abort path is
    // exercised end to end.
    await harness.app.listen({ host: "127.0.0.1", port: 0 });
    const address = harness.app.server.address();
    if (typeof address !== "object" || address === null) {
      throw new Error("test server did not bind");
    }
    const baseUrl = `http://127.0.0.1:${String(address.port)}`;
    const startedAt = Date.now();
    const streamPromise = fetch(`${baseUrl}${QUANT_CHAT_PATH}`, {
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
          parts: [{ type: "text", text: "Long running research" }],
        },
        selection: {
          mode: "explicit",
          provider: "openai_compatible",
          model: "fixture-model",
        },
      }),
    });
    const deadline = Date.now() + 5_000;
    while (harness.stub.calls.length === 0) {
      if (Date.now() >= deadline) {
        throw new Error("stub model was not called");
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const kill = await harness.app.inject({
      method: "POST",
      url: "/api/control/kill-switch",
      headers: harness.authHeaders(),
      payload: { paused: true },
    });
    expect(kill.statusCode).toBe(200);
    const streamResponse = await streamPromise;
    await streamResponse.text();
    expect(streamResponse.status).toBe(200);
    expect(Date.now() - startedAt).toBeLessThan(3_000);
    let messages = harness.quantStore.snapshotMessages();
    for (let attempt = 0; attempt < 80 && messages.length < 2; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      messages = harness.quantStore.snapshotMessages();
    }
    expect(messages).toHaveLength(2);
    const assistant = quantMessageSchema.parse(messages[1]?.document);
    expect(assistant.metadata).toMatchObject({
      status: "aborted",
      provider: "openai_compatible",
      model: "fixture-model",
    });
    expect(assistant.metadata?.error).toContain("Kill Switch");
    const failedRun = harness.auditStore
      .snapshotEvents()
      .filter((event) => event.action === "quant.run.failed")
      .at(-1);
    expect(failedRun).toMatchObject({
      outcome: "failed",
      metadata: {
        status: "aborted",
        failureCode: "kill_switch_active",
      },
    });
  });
});
