import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  DAILY_BRIEF_GENERATE_PATH,
  DAILY_BRIEF_PATH,
  createLogger,
  dailyBriefCurrentResponseSchema,
  dailyBriefGenerateResponseSchema,
  type DestinationStream,
} from "@chartheart/shared";
import {
  MacroRegimeService,
  MarketDataService,
  buildServer,
  createAiSdkModelFactory,
} from "@chartheart/server";
import { parseMacroConfig } from "../src/macro/config.js";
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
import { createMemoryQuantDailyBriefStore } from "./support/daily-brief-fixtures.js";
import { createMacroFixtureTransport } from "./support/macro-fixtures.js";
import { createMarketFixtureTransport } from "./support/market-data-fixtures.js";

const ADMIN_EMAIL = "operator-daily-brief@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const CLOUD_SECRET = "synthetic-daily-brief-cloud-key-9f4a";
const NOW = "2026-12-25T10:00:00.000Z";
const fixtureScript = fileURLToPath(
  new URL("../../../scripts/ai-fixture-server.mjs", import.meta.url),
);
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};

const children: ChildProcess[] = [];
const apps: FastifyInstance[] = [];

afterEach(async () => {
  while (apps.length > 0) {
    await apps.pop()?.close();
  }
  while (children.length > 0) {
    const child = children.pop();
    if (child !== undefined && child.exitCode === null) {
      const exited = new Promise<void>((resolveExit) => {
        child.once("exit", () => resolveExit());
      });
      child.kill("SIGTERM");
      await Promise.race([
        exited,
        new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 2_000)),
      ]);
      if (child.exitCode === null) {
        child.kill("SIGKILL");
      }
    }
  }
});

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || address === null) {
        server.close();
        reject(new Error("Could not allocate a fixture port"));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

async function startFixtureServer(): Promise<string> {
  const port = await findFreePort();
  const child = spawn(process.execPath, [fixtureScript], {
    env: { ...process.env, PORT: String(port), FIXTURE_CHUNK_DELAY_MS: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    let output = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`AI fixture did not start: ${output}${stderr}`));
    }, 5_000);
    child.stdout?.on("data", (chunk: Buffer | string) => {
      output += chunk.toString();
      if (output.includes("AI fixture server listening")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`AI fixture exited early: ${String(code)}: ${stderr}`));
    });
  });
  return `http://127.0.0.1:${String(port)}`;
}

async function setFixtureConfig(
  fixtureUrl: string,
  config: Record<string, unknown>,
): Promise<void> {
  const response = await fetch(`${fixtureUrl}/__fixture/config`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(config),
  });
  expect(response.status).toBe(200);
}

async function resetFixture(fixtureUrl: string): Promise<void> {
  const response = await fetch(`${fixtureUrl}/__fixture/reset`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  expect(response.status).toBe(200);
}

interface FixtureState {
  readonly requests: ReadonlyArray<{
    readonly method: string;
    readonly pathKind: string;
    readonly model: string | null;
    readonly scenario?: string;
    readonly secretEcho: boolean;
  }>;
}

async function getFixtureState(fixtureUrl: string): Promise<FixtureState> {
  const response = await fetch(`${fixtureUrl}/__fixture/state`);
  expect(response.status).toBe(200);
  return (await response.json()) as FixtureState;
}

interface Harness {
  readonly app: FastifyInstance;
  readonly fixtureUrl: string;
  readonly cookie: string;
  readonly csrf: string;
  readonly logs: string[];
  readonly auditStore: MemoryAuditStore;
  readonly briefStore: ReturnType<typeof createMemoryQuantDailyBriefStore>;
  mutationHeaders(extra?: Record<string, string>): Record<string, string>;
}

async function createHarness(): Promise<Harness> {
  const fixtureUrl = await startFixtureServer();
  const logs: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      logs.push(line);
    },
  };
  const logger = createLogger({ level: "info", destination });
  const auditStore = createMemoryAuditStore();
  const briefStore = createMemoryQuantDailyBriefStore();
  const vaultStore = createMemorySecretVaultStore();
  const keyringJson = createTestKeyringMaterial(1, [1]).json;
  const marketDataService = new MarketDataService({
    clock: () => new Date(NOW),
    logger,
    transport: createMarketFixtureTransport().transport,
    vaultStore,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: keyringReader(keyringJson),
  });
  const macroRegimeService = new MacroRegimeService({
    transport: createMacroFixtureTransport().transport,
    endpoints: parseMacroConfig({}).endpoints,
    clock: () => new Date(NOW),
    logger,
  });
  const app = buildServer({
    authStore: createMemoryAuthStore(),
    authConfig: testAuthConfig(),
    vaultStore,
    auditStore,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: (path: string) => {
      keyringReader(keyringJson)(path);
      return keyringJson;
    },
    quantDailyBriefStore: briefStore,
    quantModelFactory: createAiSdkModelFactory(),
    marketDataService,
    macroRegimeService,
    clock: () => new Date(NOW),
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
  const csrf = login.json<{ csrfToken: string }>().csrfToken;
  return {
    app,
    fixtureUrl,
    cookie,
    csrf,
    logs,
    auditStore,
    briefStore,
    mutationHeaders(extra = {}) {
      return {
        ...MUTATION_HEADERS,
        cookie,
        "x-csrf-token": csrf,
        ...extra,
      };
    },
  };
}

async function configureProvider(harness: Harness): Promise<void> {
  const save = await harness.app.inject({
    method: "PUT",
    url: "/api/settings/providers/openai_compatible/credentials",
    headers: harness.mutationHeaders(),
    payload: {
      credentials: { api_key: CLOUD_SECRET },
      config: { base_url: `${harness.fixtureUrl}/v1` },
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
  expect(test.json()).toMatchObject({ result: { outcome: "success" } });
}

async function putGenerate(
  harness: Harness,
  payload: Record<string, unknown>,
): Promise<ReturnType<FastifyInstance["inject"]>> {
  return harness.app.inject({
    method: "POST",
    url: DAILY_BRIEF_GENERATE_PATH,
    headers: harness.mutationHeaders(),
    payload,
  });
}

describe("AI Daily Brief HTTP, fixture model and persistence contract", () => {
  it("returns unavailable without a provider, requires auth/CSRF, and serves no-store responses", async () => {
    const harness = await createHarness();
    const unauth = await harness.app.inject({
      method: "GET",
      url: DAILY_BRIEF_PATH,
    });
    expect(unauth.statusCode).toBe(401);

    const get = await harness.app.inject({
      method: "GET",
      url: DAILY_BRIEF_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(get.statusCode).toBe(200);
    expect(get.headers["cache-control"]).toBe("no-store");
    const parsed = dailyBriefCurrentResponseSchema.parse(get.json());
    expect(parsed).toMatchObject({
      status: "unavailable",
      snapshot: null,
      brief: null,
    });
    expect(parsed.reason).toContain("Settings");
    expect(parsed.reason).toContain("AI provider");
    expect(harness.briefStore.saveCount()).toBe(0);

    const noCsrf = await harness.app.inject({
      method: "POST",
      url: DAILY_BRIEF_GENERATE_PATH,
      headers: {
        ...MUTATION_HEADERS,
        cookie: harness.cookie,
      },
      payload: { action: "generate" },
    });
    expect(noCsrf.statusCode).toBe(403);
    expect(noCsrf.json()).toMatchObject({
      error: { code: "invalid_csrf_token" },
    });

    const denied = await putGenerate(harness, { action: "generate" });
    expect(denied.statusCode).toBe(409);
    expect(denied.json()).toMatchObject({
      error: { code: "ai_provider_unavailable" },
    });
    expect(harness.briefStore.saveCount()).toBe(0);
    expect(
      harness.auditStore
        .snapshotEvents()
        .some((event) => event.action === "quant.daily_brief.unavailable"),
    ).toBe(true);

    const badBody = await putGenerate(harness, { action: "replace" });
    expect(badBody.statusCode).toBe(400);
  });

  it("generates a cited brief via fixture model, is idempotent, replaces deterministically and rejects fabricated output", async () => {
    const harness = await createHarness();
    await resetFixture(harness.fixtureUrl);
    await setFixtureConfig(harness.fixtureUrl, {
      chunkDelayMs: 0,
      chatMode: "ok",
      scenario: "daily_brief",
    });
    await configureProvider(harness);

    const empty = await harness.app.inject({
      method: "GET",
      url: DAILY_BRIEF_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(empty.statusCode).toBe(200);
    expect(dailyBriefCurrentResponseSchema.parse(empty.json())).toMatchObject({
      status: "empty",
      brief: null,
    });
    expect(harness.briefStore.saveCount()).toBe(0);
    const emptyModelCalls = (
      await getFixtureState(harness.fixtureUrl)
    ).requests.filter((entry) => entry.method === "POST").length;
    expect(emptyModelCalls).toBe(0);

    const generated = await putGenerate(harness, { action: "generate" });
    expect(generated.statusCode).toBe(200);
    expect(generated.headers["cache-control"]).toBe("no-store");
    const body = dailyBriefGenerateResponseSchema.parse(generated.json());
    expect(body.outcome).toBe("created");
    expect(body.brief.revision).toBe(1);
    expect(body.brief.snapshot.snapshotHash).toBe(body.snapshot.snapshotHash);
    expect(body.brief.citations.length).toBeGreaterThan(0);
    expect(body.brief.gaps.length).toBeGreaterThan(0);
    expect(body.brief.markdown).toContain("Gap");
    expect(body.brief.run.provider).toBe("openai_compatible");
    expect(body.brief.run.mode).toBe("auto");
    expect(body.brief.run.toolCalls.map((tool) => tool.toolName)).toEqual([
      "macro_regime",
      "market_snapshot",
    ]);
    const golden = JSON.parse(
      readFileSync(
        new URL("./fixtures/daily-brief-golden.json", import.meta.url),
        "utf8",
      ),
    ) as { readonly run: { readonly runId: string } };
    expect(body.brief.run.runId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect({
      ...body.brief,
      run: { ...body.brief.run, runId: golden.run.runId },
    }).toEqual(golden);
    expect(harness.briefStore.saveCount()).toBe(1);

    const fixtureState = await getFixtureState(harness.fixtureUrl);
    const modelPosts = fixtureState.requests.filter(
      (entry) =>
        entry.method === "POST" &&
        entry.pathKind === "cloud" &&
        entry.scenario === "daily_brief",
    );
    expect(modelPosts.length).toBeGreaterThan(0);
    expect(modelPosts.every((entry) => !entry.secretEcho)).toBe(true);

    const audits = harness.auditStore.snapshotEvents();
    const completed = audits.find(
      (event) => event.action === "quant.daily_brief.completed",
    );
    expect(completed).toMatchObject({
      action: "quant.daily_brief.completed",
      outcome: "created",
      provider: "openai_compatible",
      metadata: {
        runId: body.brief.run.runId,
        snapshotHash: body.snapshot.snapshotHash,
        revision: 1,
        model: body.brief.run.model,
        mode: "auto",
        status: "completed",
      },
    });
    const auditText = JSON.stringify(audits);
    expect(auditText).not.toContain(CLOUD_SECRET);
    expect(auditText).not.toContain(body.brief.title);
    expect(auditText).not.toContain("Macro-Regime-Score is");
    expect(harness.logs.join("\n")).not.toContain(CLOUD_SECRET);
    expect(harness.logs.join("\n")).not.toContain(body.brief.markdown);

    const reload = await harness.app.inject({
      method: "GET",
      url: DAILY_BRIEF_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(reload.statusCode).toBe(200);
    const persisted = dailyBriefCurrentResponseSchema.parse(reload.json());
    expect(persisted).toMatchObject({
      status: "ready",
      brief: {
        title: body.brief.title,
        revision: 1,
        run: { runId: body.brief.run.runId },
      },
    });
    const postsAfterReload = (
      await getFixtureState(harness.fixtureUrl)
    ).requests.filter(
      (entry) => entry.method === "POST" && entry.pathKind === "cloud",
    ).length;
    expect(postsAfterReload).toBe(modelPosts.length);

    const existing = await putGenerate(harness, { action: "generate" });
    expect(existing.statusCode).toBe(200);
    const existingBody = dailyBriefGenerateResponseSchema.parse(
      existing.json(),
    );
    expect(existingBody.outcome).toBe("existing");
    expect(existingBody.brief.run.runId).toBe(body.brief.run.runId);
    expect(harness.briefStore.saveCount()).toBe(1);

    const replaced = await putGenerate(harness, { action: "regenerate" });
    expect(replaced.statusCode).toBe(200);
    const replacedBody = dailyBriefGenerateResponseSchema.parse(
      replaced.json(),
    );
    expect(replacedBody.outcome).toBe("replaced");
    expect(replacedBody.brief.revision).toBe(2);
    expect(replacedBody.brief.createdAt).toBe(body.brief.createdAt);
    expect(replacedBody.brief.replacedAt).toBe(replacedBody.brief.updatedAt);
    expect(replacedBody.brief.run.runId).not.toBe(body.brief.run.runId);
    expect(harness.briefStore.snapshotRecords()).toHaveLength(1);
    expect(harness.briefStore.saveCount()).toBe(2);

    await setFixtureConfig(harness.fixtureUrl, {
      scenario: "daily_brief_invalid",
    });
    const rejected = await putGenerate(harness, { action: "regenerate" });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json()).toMatchObject({
      error: { code: "brief_output_rejected" },
    });
    expect(harness.briefStore.saveCount()).toBe(2);
    const afterRejected = await harness.app.inject({
      method: "GET",
      url: DAILY_BRIEF_PATH,
      headers: { cookie: harness.cookie },
    });
    const afterBody = dailyBriefCurrentResponseSchema.parse(
      afterRejected.json(),
    );
    expect(afterBody).toMatchObject({
      status: "ready",
      brief: { revision: 2, run: { runId: replacedBody.brief.run.runId } },
    });
    const auditTextAfter = JSON.stringify(
      harness.auditStore.snapshotEvents(),
    );
    expect(auditTextAfter).not.toContain("99999");
    expect(auditTextAfter).not.toContain("Invalid fixture brief");
    expect(
      harness.auditStore
        .snapshotEvents()
        .some(
          (event) =>
            event.action === "quant.daily_brief.failed" &&
            event.outcome === "failed",
        ),
    ).toBe(true);
  });
});
