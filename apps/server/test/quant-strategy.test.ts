/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles */
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  createLogger,
  quantChatBootstrapSchema,
  quantMessageSchema,
  quantStreamChunkSchema,
  type DestinationStream,
  type QuantApprovalDecisionRequest,
  type QuantApprovalResponse,
  type QuantBacktestResponse,
  type QuantStrategyPlan,
  type QuantStreamChunk,
} from "@chartheart/shared";
import {
  buildServer,
  createQuantToolRegistry,
} from "@chartheart/server";
import { MarketDataService } from "../src/marketdata/service.js";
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
import {
  createDeterministicQuantStub,
  createMemoryQuantChatStore,
  type MemoryQuantChatStore,
} from "./support/quant-fixtures.js";
import {
  createCapturingBacktestEnqueuer,
  createMemoryQuantStrategyStore,
  type MemoryQuantStrategyStore,
} from "./support/quant-strategy-fixtures.js";
import { createMarketFixtureTransport } from "./support/market-data-fixtures.js";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "../src/providers.js";

const ADMIN_EMAIL = "operator-strategy@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const CLOUD_KEY = "synthetic-strategy-cloud-key";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};
const NOW = "2026-12-26T10:00:00.000Z";

const STRATEGY_CODE = `//@version=6
strategy("Test EMA Cross", overlay=true, initial_capital=50000, default_qty_type=strategy.percent_of_equity, default_qty_value=10)
fast = ta.ema(close, input.int(9, "fast"))
slow = ta.ema(close, input.int(21, "slow"))
if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("Long")`;

const DRAFT_INPUT = {
  title: "EMA 9/21 cross",
  summary: "Long on EMA 9 cross above EMA 21 and close on cross below.",
  code: STRATEGY_CODE,
  symbol: "BTC-USD",
  timeframe: "1h",
  rangePreset: "1M",
  parameters: { fast: 9, slow: 21 },
  costModel: {
    commissionType: "percent",
    commissionPercent: 0.1,
    slippageTicks: 1,
  },
  initialCapital: "10000",
};

interface Harness {
  readonly app: FastifyInstance;
  readonly cookie: string;
  readonly csrf: string;
  readonly logs: string[];
  readonly quantStore: MemoryQuantChatStore;
  readonly strategyStore: MemoryQuantStrategyStore;
  readonly auditStore: MemoryAuditStore;
  readonly enqueuer: ReturnType<typeof createCapturingBacktestEnqueuer>;
  readonly marketDataService: MarketDataService;
  advanceMs(ms: number): void;
  setupSecondsession(): Promise<{ readonly cookie: string; readonly csrf: string }>;
  mutationHeaders(
    cookie?: string,
    csrf?: string,
  ): Record<string, string>;
  postChat(prompt?: string): Promise<{
    readonly status: number;
    readonly chunks: readonly QuantStreamChunk[];
  }>;
  decide(
    approvalId: string,
    decision: "approve" | "deny",
    proof: QuantApprovalDecisionRequest,
    cookie?: string,
    csrf?: string,
  ): Promise<{ readonly status: number; readonly body: Record<string, unknown> }>;
}

const harnesses: Harness[] = [];

afterEach(async () => {
  while (harnesses.length > 0) {
    await harnesses.pop()?.app.close();
  }
});

function modelListTransport(requests: ProviderHttpRequest[]): ProviderTransport {
  return {
    async request(input: ProviderHttpRequest): Promise<ProviderHttpResponse> {
      requests.push(input);
      return {
        status: 200,
        body: {
          object: "list",
          data: [{ id: "cloud-model", object: "model" }],
        },
      };
    },
  };
}

function parseSseBody(body: string): QuantStreamChunk[] {
  const chunks: QuantStreamChunk[] = [];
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
      continue;
    }
    chunks.push(quantStreamChunkSchema.parse(JSON.parse(payload)));
  }
  return chunks;
}

async function createHarness(
  draftInput: Record<string, unknown> = DRAFT_INPUT,
): Promise<Harness> {
  const logs: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      logs.push(line);
    },
  };
  const logger = createLogger({ level: "info", destination });
  let nowMs = Date.parse(NOW);
  const clock = () => new Date(nowMs);
  const authStore = createMemoryAuthStore();
  const auditStore = createMemoryAuditStore();
  const vaultStore = createMemorySecretVaultStore();
  const quantStore = createMemoryQuantChatStore();
  const strategyStore = createMemoryQuantStrategyStore();
  const enqueuer = createCapturingBacktestEnqueuer();
  const stub = createDeterministicQuantStub({
    turns: [
      {
        toolCalls: [
          {
            toolCallId: "call_fixture_strategy_1",
            toolName: "pine_draft",
            input: draftInput,
          },
        ],
      },
      { text: "Strategy draft ready for Admin approval." },
    ],
  });
  const keyringJson = createTestKeyringMaterial(1, [1]).json;
  const fixtureRequests: ProviderHttpRequest[] = [];
  const marketFixture = createMarketFixtureTransport();
  const marketDataService = new MarketDataService({
    clock,
    logger,
    transport: marketFixture.transport,
    vaultStore,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: keyringReader(keyringJson),
  });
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
    providerTransport: modelListTransport(fixtureRequests),
    quantChatStore: quantStore,
    quantStrategyStore: strategyStore,
    enqueueBacktestJob: enqueuer.enqueue,
    quantModelFactory: stub.factory,
    marketDataService,
    clock,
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
  const save = await app.inject({
    method: "PUT",
    url: "/api/settings/providers/openai_compatible/credentials",
    headers: {
      ...MUTATION_HEADERS,
      cookie,
      "x-csrf-token": csrf,
    },
    payload: {
      credentials: { api_key: CLOUD_KEY },
      config: { base_url: "http://fixture.test/cloud/v1" },
    },
  });
  expect(save.statusCode).toBe(200);
  const test = await app.inject({
    method: "POST",
    url: "/api/settings/providers/openai_compatible/test",
    headers: {
      ...MUTATION_HEADERS,
      cookie,
      "x-csrf-token": csrf,
    },
    payload: {},
  });
  expect(test.statusCode).toBe(200);

  const harness: Harness = {
    app,
    cookie,
    csrf,
    logs,
    quantStore,
    strategyStore,
    auditStore,
    enqueuer,
    marketDataService,
    advanceMs(ms: number): void {
      nowMs += ms;
    },
    async setupSecondsession() {
      const secondLogin = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: MUTATION_HEADERS,
        payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(secondLogin.statusCode).toBe(200);
      return {
        cookie:
          String(secondLogin.headers["set-cookie"] ?? "").split(";")[0] ?? "",
        csrf: secondLogin.json<{ csrfToken: string }>().csrfToken,
      };
    },
    mutationHeaders(
      cookieValue = cookie,
      csrfValue = csrf,
    ): Record<string, string> {
      return {
        ...MUTATION_HEADERS,
        cookie: cookieValue,
        "x-csrf-token": csrfValue,
      };
    },
    async postChat(prompt = "Draft an EMA 9/21 strategy for BTC-USD 1h.") {
      const response = await app.inject({
        method: "POST",
        url: "/api/quant/chat",
        headers: {
          ...harness.mutationHeaders(),
          "content-type": "application/json",
        },
        payload: {
          message: {
            id: "11111111-1111-4111-8111-111111111111",
            role: "user",
            parts: [{ type: "text", text: prompt }],
          },
          selection: {
            mode: "explicit",
            provider: "openai_compatible",
            model: "cloud-model",
          },
          chartContext: {
            symbol: "BTC-USD",
            timeframe: "1h",
            rangePreset: "1M",
          },
        },
      });
      return {
        status: response.statusCode,
        chunks: parseSseBody(response.body),
      };
    },
    async decide(approvalId, decision, proof, cookieValue, csrfValue) {
      const response = await app.inject({
        method: "POST",
        url: `/api/quant/approvals/${approvalId}/${decision}`,
        headers: {
          ...harness.mutationHeaders(cookieValue, csrfValue),
          "content-type": "application/json",
        },
        payload: proof,
      });
      return {
        status: response.statusCode,
        body: response.json<Record<string, unknown>>(),
      };
    },
  };
  harnesses.push(harness);
  return harness;
}

async function draftPlan(harness: Harness): Promise<QuantStrategyPlan> {
  const result = await harness.postChat();
  expect(result.status).toBe(200);
  const plans = result.chunks
    .filter(
      (
        chunk,
      ): chunk is Extract<QuantStreamChunk, { type: "data-quant-strategy-plan" }> =>
        chunk.type === "data-quant-strategy-plan",
    )
    .map((chunk) => chunk.data);
  expect(plans).toHaveLength(1);
  const receipt = result.chunks.find(
    (chunk) =>
      chunk.type === "data-quant-tool-receipt" &&
      chunk.data.toolName === "pine_draft",
  );
  expect(receipt).toMatchObject({
    type: "data-quant-tool-receipt",
    data: {
      toolName: "pine_draft",
      toolClass: "approval",
      status: "success",
      error: null,
    },
  });
  expect(receipt?.type === "data-quant-tool-receipt" && receipt.data.argsSummary).not.toContain(
    "strategy.entry",
  );
  return plans[0]!;
}

function proofFor(plan: QuantStrategyPlan): QuantApprovalDecisionRequest {
  return {
    planHash: plan.planHash,
    argsHash: plan.argsHash,
    runId: plan.runId,
    toolCallId: plan.toolCallId,
  };
}

describe("Quant strategy draft and Approval Gate", () => {
  it("drafts a Pine strategy plan and pending one-time approval bound to session, run, tool call, args and plan hash", async () => {
    const harness = await createHarness();
    const plan = await draftPlan(harness);
    expect(plan.toolName).toBe("pine_draft");
    expect(plan.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.argsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(plan.code).toContain('strategy("Test EMA Cross"');
    expect(plan.parameters).toEqual({ fast: 9, slow: 21 });
    expect(plan.costModel).toEqual({
      commissionType: "percent",
      commissionPercent: 0.1,
      slippageTicks: 1,
    });
    expect(plan.initialCapital).toBe("10000");
    expect(plan.snapshot.barCount).toBeGreaterThan(0);
    expect(plan.snapshot.snapshotId).toBe(`sha256:${plan.snapshot.snapshotHash}`);
    expect(plan.approval.status).toBe("pending");
    expect(Date.parse(plan.approval.expiresAt) - Date.parse(plan.approval.createdAt)).toBe(
      600_000,
    );
    expect(harness.enqueuer.jobs).toHaveLength(0);
    expect(harness.strategyStore.snapshotPlans()).toHaveLength(1);
    expect(harness.strategyStore.snapshotApprovals()).toHaveLength(1);
    expect(harness.strategyStore.snapshotBacktests()).toHaveLength(0);

    const audit = harness.auditStore.snapshotEvents();
    expect(audit.map((event) => event.action)).toContain("quant.approval.requested");
    expect(audit.map((event) => event.action)).toContain("quant.tool.completed");
    const requested = audit.find((event) => event.action === "quant.approval.requested");
    expect(requested?.metadata).toMatchObject({
      planHash: plan.planHash,
      approvalId: plan.approval.id,
      toolName: "pine_draft",
    });
    expect(JSON.stringify(audit)).not.toContain("strategy.entry");
    expect(JSON.stringify(audit)).not.toContain(CLOUD_KEY);

    const persisted = harness.quantStore.snapshotMessages();
    const assistant = quantMessageSchema.parse(persisted[1]?.document);
    expect(
      assistant.parts.some((part) => part.type === "data-quant-strategy-plan"),
    ).toBe(true);
    expect(JSON.stringify(assistant)).not.toContain(CLOUD_KEY);

    const reload = await harness.app.inject({
      method: "GET",
      url: "/api/quant/chat",
      headers: { cookie: harness.cookie },
    });
    expect(reload.statusCode).toBe(200);
    const bootstrap = quantChatBootstrapSchema.parse(reload.json());
    expect(bootstrap.approvals).toHaveLength(1);
    expect(bootstrap.backtests).toEqual([]);
    expect(bootstrap.approvals?.[0]?.status).toBe("pending");
    expect(JSON.stringify(bootstrap)).not.toContain(CLOUD_KEY);
  });

  it("rejects mismatched plan/args/run/toolCallId/session/user bindings and audits without executing", async () => {
    const harness = await createHarness();
    const plan = await draftPlan(harness);
    const validProof = proofFor(plan);
    const mismatches: Array<[string, QuantApprovalDecisionRequest, string]> = [
      ["planHash", { ...validProof, planHash: "0".repeat(64) }, "plan_hash_mismatch"],
      ["argsHash", { ...validProof, argsHash: "1".repeat(64) }, "args_hash_mismatch"],
      [
        "runId",
        { ...validProof, runId: "99999999-9999-4999-8999-999999999999" },
        "run_mismatch",
      ],
      [
        "toolCallId",
        { ...validProof, toolCallId: "call_other_tool" },
        "tool_call_mismatch",
      ],
    ];
    for (const [label, proof, failureCode] of mismatches) {
      const response = await harness.decide(plan.approval.id, "approve", proof);
      expect(response.status, label).toBe(403);
      expect(response.body.error).toMatchObject({
        code: "approval_binding_mismatch",
      });
      const rejected = harness.auditStore
        .snapshotEvents()
        .filter((event) => event.action === "quant.approval.rejected");
      expect(rejected.at(-1)?.metadata.failureCode).toBe(failureCode);
    }
    const second = await harness.setupSecondsession();
    const sessionMismatch = await harness.decide(
      plan.approval.id,
      "approve",
      validProof,
      second.cookie,
      second.csrf,
    );
    expect(sessionMismatch.status).toBe(403);
    expect(
      harness.auditStore
        .snapshotEvents()
        .filter((event) => event.action === "quant.approval.rejected")
        .at(-1)?.metadata.failureCode,
    ).toBe("session_mismatch");

    const stored = harness.strategyStore.snapshotApprovals()[0]!;
    expect(stored.sessionHash).toMatch(/^[0-9a-f]{64}$/);
    expect(harness.enqueuer.jobs).toHaveLength(0);
    expect(harness.strategyStore.snapshotApprovals()[0]?.status).toBe("pending");

    // Direct service check for a different Admin user binding.
    const { QuantStrategyService } = await import("@chartheart/server");
    const service = new QuantStrategyService({
      store: harness.strategyStore,
      auditStore: harness.auditStore,
      clock: () => new Date(NOW),
      logger: createLogger({ level: "silent" }),
      marketDataService: harness.marketDataService,
      enqueueBacktestJob: harness.enqueuer.enqueue,
    });
    await expect(
      service.decideApproval({
        actor: "admin:other@example.test",
        operatorEmail: "other@example.test",
        sessionId: "session-other",
        approvalId: plan.approval.id,
        decision: "approve",
        proof: validProof,
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: "approval_binding_mismatch" });
    expect(
      harness.auditStore
        .snapshotEvents()
        .filter((event) => event.action === "quant.approval.rejected")
        .at(-1)?.metadata.failureCode,
    ).toBe("user_mismatch");
    expect(harness.enqueuer.jobs).toHaveLength(0);
  });

  it("approves once, queues a bound backtest job and rejects reuse or denial after approval", async () => {
    const harness = await createHarness();
    const plan = await draftPlan(harness);
    const proof = proofFor(plan);
    const response = await harness.decide(plan.approval.id, "approve", proof);
    expect(response.status).toBe(200);
    const parsed = response.body as unknown as QuantApprovalResponse;
    expect(parsed.approval.status).toBe("approved");
    expect(parsed.approval.backtestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(parsed.backtest?.status).toBe("queued");
    expect(parsed.backtest?.id).toBe(parsed.approval.backtestId);
    expect(parsed.backtest?.symbol).toBe("BTC-USD");
    expect(parsed.backtest?.timeframe).toBe("1h");
    expect(parsed.backtest?.planHash).toBe(plan.planHash);
    expect(parsed.backtest?.requestHash).toMatch(/^[0-9a-f]{64}$/);
    expect(parsed.backtest?.snapshot.snapshotHash).toBe(plan.snapshot.snapshotHash);

    expect(harness.enqueuer.jobs).toHaveLength(1);
    const job = harness.enqueuer.jobs[0]!;
    expect(job.id).toBe(parsed.backtest?.id);
    expect(job.payload).toMatchObject({
      schemaVersion: 1,
      backtestId: parsed.backtest?.id,
      approvalId: plan.approval.id,
      planId: plan.planId,
      planHash: plan.planHash,
      requestHash: parsed.backtest?.requestHash,
    });
    const storedBacktest = harness.strategyStore.snapshotBacktests()[0]!;
    expect(storedBacktest.request.code).toContain("strategy(");
    expect(storedBacktest.request.initialCapital).toBe("10000");
    expect(storedBacktest.request.snapshot.bars.length).toBe(plan.snapshot.barCount);
    expect(storedBacktest.request.snapshot.snapshotHash).toBe(plan.snapshot.snapshotHash);

    const replay = await harness.decide(plan.approval.id, "approve", proof);
    expect(replay.status).toBe(409);
    expect(replay.body.error).toMatchObject({ code: "approval_already_decided" });
    const denyAfter = await harness.decide(plan.approval.id, "deny", proof);
    expect(denyAfter.status).toBe(409);
    expect(harness.enqueuer.jobs).toHaveLength(1);

    const auditActions = harness.auditStore.snapshotEvents().map((event) => event.action);
    expect(auditActions).toContain("quant.approval.approved");
    expect(auditActions).toContain("quant.backtest.queued");
    expect(
      harness.auditStore
        .snapshotEvents()
        .filter((event) => event.action === "quant.approval.rejected")
        .at(-1)?.metadata.failureCode,
    ).toBe("approval_used");

    const approvalView = await harness.app.inject({
      method: "GET",
      url: `/api/quant/approvals/${plan.approval.id}`,
      headers: { cookie: harness.cookie },
    });
    expect(approvalView.statusCode).toBe(200);
    expect(approvalView.json<QuantApprovalResponse>().backtest?.status).toBe("queued");
    const backtestView = await harness.app.inject({
      method: "GET",
      url: `/api/quant/backtests/${parsed.backtest!.id}`,
      headers: { cookie: harness.cookie },
    });
    expect(backtestView.statusCode).toBe(200);
    expect(backtestView.json<QuantBacktestResponse>().backtest.id).toBe(
      parsed.backtest?.id,
    );
    const missing = await harness.app.inject({
      method: "GET",
      url: "/api/quant/backtests/00000000-0000-4000-8000-000000000000",
      headers: { cookie: harness.cookie },
    });
    expect(missing.statusCode).toBe(404);
    const unauthenticated = await harness.app.inject({
      method: "GET",
      url: `/api/quant/approvals/${plan.approval.id}`,
    });
    expect(unauthenticated.statusCode).toBe(401);
    const badCsrf = await harness.app.inject({
      method: "POST",
      url: `/api/quant/approvals/${plan.approval.id}/approve`,
      headers: {
        ...MUTATION_HEADERS,
        cookie: harness.cookie,
        "x-csrf-token": "wrong",
        "content-type": "application/json",
      },
      payload: proof,
    });
    expect(badCsrf.statusCode).toBe(403);
  });

  it("denies explicitly without queueing and rejects later approval", async () => {
    const harness = await createHarness();
    const plan = await draftPlan(harness);
    const proof = proofFor(plan);
    const denied = await harness.decide(plan.approval.id, "deny", proof);
    expect(denied.status).toBe(200);
    const parsed = denied.body as unknown as QuantApprovalResponse;
    expect(parsed.approval.status).toBe("denied");
    expect(parsed.approval.decidedBy).toBe(`admin:${ADMIN_EMAIL}`);
    expect(parsed.backtest).toBeNull();
    expect(harness.enqueuer.jobs).toHaveLength(0);
    const reuse = await harness.decide(plan.approval.id, "approve", proof);
    expect(reuse.status).toBe(409);
    expect(reuse.body.error).toMatchObject({ code: "approval_denied" });
    expect(harness.enqueuer.jobs).toHaveLength(0);
    expect(harness.auditStore.snapshotEvents().map((event) => event.action)).toContain(
      "quant.approval.denied",
    );
  });

  it("expires pending approvals after ten minutes and refuses queued execution", async () => {
    const harness = await createHarness();
    const plan = await draftPlan(harness);
    const proof = proofFor(plan);
    harness.advanceMs(10 * 60 * 1000 + 1);
    const expired = await harness.decide(plan.approval.id, "approve", proof);
    expect(expired.status).toBe(410);
    expect(expired.body.error).toMatchObject({ code: "approval_expired" });
    expect(harness.strategyStore.snapshotApprovals()[0]?.status).toBe("expired");
    expect(harness.enqueuer.jobs).toHaveLength(0);
    const actions = harness.auditStore.snapshotEvents().map((event) => event.action);
    expect(actions).toContain("quant.approval.expired");
    expect(actions).toContain("quant.approval.rejected");
    const deniedAfterExpiry = await harness.decide(plan.approval.id, "deny", proof);
    expect(deniedAfterExpiry.status).toBe(410);
  });

  it("validates Pine script format, parameter bounds and single-symbol restrictions", async () => {
    const harness = await createHarness({
      ...DRAFT_INPUT,
      code: `${STRATEGY_CODE}\nvalue = request.security("AAPL", "1D", close)`,
    });
    const result = await harness.postChat();
    expect(result.status).toBe(200);
    expect(harness.strategyStore.snapshotPlans()).toHaveLength(0);
    expect(harness.strategyStore.snapshotApprovals()).toHaveLength(0);
    const receipt = result.chunks.find(
      (chunk) =>
        chunk.type === "data-quant-tool-receipt" &&
        chunk.data.toolName === "pine_draft",
    );
    expect(receipt).toMatchObject({
      type: "data-quant-tool-receipt",
      data: { toolClass: "approval", status: "error" },
    });
    expect(result.chunks.some((chunk) => chunk.type === "data-quant-strategy-plan")).toBe(
      false,
    );
  });

  it("keeps the policy registry strict for approval tools and exposes only the draft tool in chat", () => {
    const registry = createQuantToolRegistry();
    const session = registry.createSession({
      runId: "11111111-1111-4111-8111-111111111111",
      actor: `admin:${ADMIN_EMAIL}`,
      provider: "openai_compatible",
      model: "cloud-model",
      mode: "explicit",
      clock: () => new Date(NOW),
      logger: createLogger({ level: "silent" }),
      auditStore: createMemoryAuditStore(),
      dependencies: {},
      chartContext: null,
      getStep: () => 0,
      onReceipt: () => undefined,
      includeApprovalTools: true,
    });
    const names = Object.keys(session.aiSdkTools);
    expect(names).toContain("pine_draft");
    expect(names).not.toContain("backtest_run");
    expect(names).not.toContain("watchlist_add");
  });
});
