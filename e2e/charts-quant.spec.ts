import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const aiFixtureURL = (
  process.env.E2E_AI_FIXTURE_URL ?? "http://127.0.0.1:18083"
).replace(/\/+$/, "");
const keyringPath = resolve(
  process.cwd(),
  process.env.E2E_VAULT_KEYRING_PATH ?? "secrets/vault_keyring.json",
);
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";
const CLOUD_SECRET = "chartheart-e2e-cloud-secret-7f3a2c";
const INVALID_SECRET = "invalid-chartheart-e2e-key";
const CLOUD_BASE_URL = "http://ai-fixture:8080/v1";
const OLLAMA_BASE_URL = "http://ai-fixture:8080/ollama/v1";
const VLLM_BASE_URL = "http://ai-fixture:8080/vllm/v1";
const VIEWPORTS = [
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
] as const;
const THEMES = ["dark", "light"] as const;
type Theme = (typeof THEMES)[number];

interface AiFixtureRequest {
  readonly method: string;
  readonly path: string;
  readonly pathKind: string;
  readonly model: string | null;
  readonly stream: boolean;
  readonly messageCount: number;
  readonly authorizationPresent: boolean;
  readonly secretEcho: boolean;
  readonly scenario?: string;
  readonly toolNames?: readonly string[];
}

interface AiFixtureState {
  readonly config: {
    readonly chunkDelayMs: number;
    readonly chatMode: string;
    readonly scenario?: string;
  };
  readonly requestCount: number;
  readonly requests: readonly AiFixtureRequest[];
}

function composeArgs(args: readonly string[]): string[] {
  return ["compose", "-f", "compose.yaml", "-p", composeProject, ...args];
}

function psql(query: string): string {
  return execFileSync(
    "docker",
    composeArgs([
      "exec",
      "-T",
      "postgres",
      "psql",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "chartheart",
      "-d",
      "chartheart",
      "-tAc",
      query,
    ]),
    { cwd: process.cwd(), encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  ).trim();
}

function containerLogs(): string {
  const result = spawnSync(
    "docker",
    composeArgs(["logs", "--no-color", "app", "worker"]),
    { cwd: process.cwd(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
}

async function postFixture(
  path: string,
  body: Record<string, unknown> = {},
): Promise<void> {
  const response = await fetch(`${aiFixtureURL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200) {
    throw new Error(
      `AI fixture control ${path} failed with HTTP ${String(response.status)}`,
    );
  }
}

async function resetFixture(): Promise<void> {
  await postFixture("/__fixture/reset");
}

async function configureFixture(
  config: Record<string, unknown>,
): Promise<void> {
  await postFixture("/__fixture/config", config);
}

async function getFixtureState(): Promise<AiFixtureState> {
  const response = await fetch(`${aiFixtureURL}/__fixture/state`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200) {
    throw new Error(
      `AI fixture state failed with HTTP ${String(response.status)}`,
    );
  }
  return (await response.json()) as AiFixtureState;
}

function cleanupProviderAndChatState(): void {
  psql("TRUNCATE quant_messages, quant_threads, vault_secrets, provider_configs CASCADE");
  psql("DELETE FROM login_throttles");
  psql("DELETE FROM chart_layouts");
  psql("DELETE FROM chart_workspaces");
}

async function loginThroughUi(page: Page): Promise<void> {
  await page.goto("/");
  const setupHeading = page.getByRole("heading", {
    name: "Create the Admin account",
    exact: true,
  });
  const loginHeading = page.getByRole("heading", {
    name: "Sign in to Chartheart",
    exact: true,
  });
  const workspaceHeading = page.getByRole("heading", {
    name: "Market Pulse",
    exact: true,
  });
  await expect(setupHeading.or(loginHeading).or(workspaceHeading)).toBeVisible();

  if (await setupHeading.isVisible()) {
    const token = process.env.E2E_SETUP_TOKEN;
    if (token === undefined || token.length === 0) {
      throw new Error("E2E_SETUP_TOKEN is required to initialize the stack");
    }
    await page.getByLabel("Setup token", { exact: true }).fill(token);
    await page.getByLabel("Admin email", { exact: true }).fill(ADMIN_EMAIL);
    await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
    await page.getByRole("button", { name: "Create Admin", exact: true }).click();
    await expect(loginHeading).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
  }

  if (await loginHeading.isVisible()) {
    await page.getByLabel("Email", { exact: true }).fill(ADMIN_EMAIL);
    await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/auth/login") &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const response = await responsePromise;
    if (response.status() !== 200) {
      throw new Error(`E2E login failed with HTTP ${String(response.status())}`);
    }
  }
  await expect(page).toHaveURL(/\/$/);
  await expect(workspaceHeading).toBeVisible();
}

async function waitForChartReady(page: Page): Promise<void> {
  const workspace = page.getByTestId("chart-workspace");
  await expect(workspace).toHaveAttribute("data-chart-state", "ready", {
    timeout: 30_000,
  });
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-vela-state",
    "ready",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-stream-state",
    "live",
    { timeout: 20_000 },
  );
}

async function openChartsAndQuant(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Charts", exact: true }).click();
  await expect(page).toHaveURL(/\/charts(?:\?|$)/);
  await waitForChartReady(page);
  await page.getByTestId("quant-panel-toggle").click();
  await expect(page.getByTestId("quant-panel")).toBeVisible();
}

async function setTheme(page: Page, theme: Theme): Promise<void> {
  const current = await page.evaluate(() => {
    const scope = globalThis as unknown as {
      document: { documentElement: { dataset: { theme?: string } } };
    };
    return scope.document?.documentElement.dataset.theme ?? "";
  });
  if (current !== theme) {
    const label =
      current === "dark" ? "Switch to light theme" : "Switch to dark theme";
    await page.getByRole("button", { name: label, exact: true }).click();
  }
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const scope = globalThis as unknown as {
      document: { documentElement: { scrollWidth: number } };
      window: { innerWidth: number };
    };
    return {
      scrollWidth: scope.document.documentElement.scrollWidth,
      innerWidth: scope.window.innerWidth,
    };
  });
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

async function sendPromptAndWait(
  page: Page,
  prompt: string,
  expectedAssistantCount: number,
  expectedStatus: "complete" | "error",
): Promise<void> {
  await page.getByLabel("Ask Quant").fill(prompt);
  await page.getByTestId("quant-send").click();
  const assistants = page.getByTestId("quant-assistant-message");
  await expect(assistants).toHaveCount(expectedAssistantCount, {
    timeout: 20_000,
  });
  const last = assistants.last();
  await expect(last).toHaveAttribute("data-message-status", expectedStatus, {
    timeout: 20_000,
  });
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  cleanupProviderAndChatState();
  await resetFixture();
});

test.beforeEach(async () => {
  psql("DELETE FROM login_throttles");
  psql("DELETE FROM chart_layouts");
  psql("DELETE FROM chart_workspaces");
  await resetFixture();
});

test.afterAll(async () => {
  cleanupProviderAndChatState();
  await resetFixture();
});

test("unavailable Quant state, Settings provider configuration, model discovery and invalid key errors", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const requests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    requests.push(request.url());
  });

  await loginThroughUi(page);
  await openChartsAndQuant(page);
  const panel = page.getByTestId("quant-panel");
  await expect(panel).toHaveAttribute("data-state", "unavailable");
  await expect(page.getByTestId("quant-unavailable")).toContainText(
    "No AI provider is ready",
  );
  await expect(page.getByTestId("quant-unavailable")).toContainText(
    "configured BYOK AI provider",
  );
  await expect(page.getByLabel("Ask Quant")).toBeDisabled();
  await expect(page.getByTestId("quant-send")).toBeDisabled();

  for (const theme of THEMES) {
    await setTheme(page, theme);
    await expectNoHorizontalOverflow(page);
    await expect(page.getByTestId("quant-unavailable")).toBeVisible();
  }
  await setTheme(page, "dark");

  await page.getByTestId("quant-settings-link").click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(
    page.getByRole("heading", { name: "Provider settings", exact: true }),
  ).toBeVisible();
  for (const providerId of [
    "deepseek",
    "opencode_go",
    "openai_compatible",
    "ollama",
    "vllm",
  ]) {
    await expect(page.locator(`[data-provider="${providerId}"]`)).toBeVisible();
  }

  const cloudCard = page.locator('[data-provider="openai_compatible"]');
  await cloudCard
    .getByLabel("OpenAI-compatible Base URL", { exact: true })
    .fill(CLOUD_BASE_URL);
  await cloudCard
    .getByLabel("OpenAI-compatible API key", { exact: true })
    .fill(INVALID_SECRET);
  const invalidSavePromise = page.waitForResponse(
    (response) =>
      response
        .url()
        .endsWith("/api/settings/providers/openai_compatible/credentials") &&
      response.request().method() === "PUT",
  );
  await cloudCard
    .getByRole("button", { name: "Save credentials", exact: true })
    .click();
  expect((await invalidSavePromise).status()).toBe(200);
  await expect(
    page.getByText("OpenAI-compatible credentials saved.", { exact: true }),
  ).toBeVisible();
  const invalidTestPromise = page.waitForResponse(
    (response) =>
      response
        .url()
        .endsWith("/api/settings/providers/openai_compatible/test") &&
      response.request().method() === "POST",
  );
  await cloudCard
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  const invalidTestResponse = await invalidTestPromise;
  expect(invalidTestResponse.status()).toBe(200);
  const invalidTestBody = await invalidTestResponse.text();
  expect(invalidTestBody).toContain('"reason":"invalid_credentials"');
  expect(invalidTestBody).not.toContain(INVALID_SECRET);
  await expect(
    page.getByRole("alert").filter({ hasText: /connection test failed/ }),
  ).toContainText("provider rejected the credentials");
  expect((await page.content()).includes(INVALID_SECRET)).toBe(false);

  await cloudCard
    .getByLabel("OpenAI-compatible API key", { exact: true })
    .fill(CLOUD_SECRET);
  const validSavePromise = page.waitForResponse(
    (response) =>
      response
        .url()
        .endsWith("/api/settings/providers/openai_compatible/credentials") &&
      response.request().method() === "PUT",
  );
  await cloudCard
    .getByRole("button", { name: "Replace credentials", exact: true })
    .click();
  expect((await validSavePromise).status()).toBe(200);
  await expect(
    page.getByText("OpenAI-compatible credentials replaced.", { exact: true }),
  ).toBeVisible();
  const validTestPromise = page.waitForResponse(
    (response) =>
      response
        .url()
        .endsWith("/api/settings/providers/openai_compatible/test") &&
      response.request().method() === "POST",
  );
  await cloudCard
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  const validTestResponse = await validTestPromise;
  expect(validTestResponse.status()).toBe(200);
  expect(await validTestResponse.text()).toContain('"outcome":"success"');
  await expect(
    page.getByText("OpenAI-compatible connection test succeeded.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    cloudCard.getByTestId("provider-openai_compatible-models"),
  ).toContainText("chartheart-cloud-model");

  const ollamaCard = page.locator('[data-provider="ollama"]');
  await ollamaCard
    .getByLabel("Ollama Base URL", { exact: true })
    .fill(OLLAMA_BASE_URL);
  const ollamaSavePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/ollama/credentials") &&
      response.request().method() === "PUT",
  );
  await ollamaCard
    .getByRole("button", { name: "Save configuration", exact: true })
    .click();
  expect((await ollamaSavePromise).status()).toBe(200);
  await expect(
    page.getByText("Ollama configuration saved.", { exact: true }),
  ).toBeVisible();
  const ollamaTestPromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/ollama/test") &&
      response.request().method() === "POST",
  );
  await ollamaCard
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  expect((await ollamaTestPromise).status()).toBe(200);
  await expect(
    ollamaCard.getByTestId("provider-ollama-models"),
  ).toContainText("chartheart-local-model");
  await expect(
    ollamaCard.getByTestId("provider-ollama-models"),
  ).toContainText("chartheart-fail-model");

  const vllmCard = page.locator('[data-provider="vllm"]');
  await vllmCard
    .getByLabel("vLLM Base URL", { exact: true })
    .fill(VLLM_BASE_URL);
  const vllmSavePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/vllm/credentials") &&
      response.request().method() === "PUT",
  );
  await vllmCard
    .getByRole("button", { name: "Save credentials", exact: true })
    .click();
  expect((await vllmSavePromise).status()).toBe(200);
  await expect(
    page.getByText("vLLM configuration saved.", { exact: true }),
  ).toBeVisible();
  const vllmTestPromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/vllm/test") &&
      response.request().method() === "POST",
  );
  await vllmCard
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  expect((await vllmTestPromise).status()).toBe(200);
  await expect(
    vllmCard.getByTestId("provider-vllm-models"),
  ).toContainText("chartheart-vllm-model");

  expect((await page.content()).includes(CLOUD_SECRET)).toBe(false);
  for (const url of requests) {
    if (url.startsWith("http")) {
      expect(new URL(url).origin).toBe(new URL(baseURL).origin);
    }
  }
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("explicit model selection streams over SSE, survives reload with provider metadata and fits both themes and viewports", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const requests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    requests.push(request.url());
  });

  await configureFixture({ chunkDelayMs: 450, chatMode: "ok" });
  await loginThroughUi(page);
  await openChartsAndQuant(page);
  const panel = page.getByTestId("quant-panel");
  await expect(panel).toHaveAttribute("data-state", "empty");
  await expect(page.getByTestId("quant-welcome")).toContainText(
    "Where do we start?",
  );
  for (const theme of THEMES) {
    await setTheme(page, theme);
    await expectNoHorizontalOverflow(page);
    await expect(page.getByTestId("quant-welcome")).toBeVisible();
  }
  await setTheme(page, "dark");
  const modelPill = page.getByTestId("quant-model-pill");
  await expect(modelPill).toBeVisible();
  await expect(modelPill.locator('option[value="auto"]')).toContainText(
    "Auto ·",
  );
  await expect(modelPill.locator('option[value="local_only"]')).toContainText(
    "Local-only ·",
  );
  await expect(
    modelPill.locator(
      'option[value="explicit:openai_compatible:chartheart-cloud-model"]',
    ),
  ).toContainText("OpenAI-compatible · chartheart-cloud-model");
  await modelPill.selectOption("explicit:openai_compatible:chartheart-cloud-model");
  await expect(panel).toHaveAttribute("data-provider", "openai_compatible");
  await expect(panel).toHaveAttribute("data-model", "chartheart-cloud-model");
  await expect(page.getByTestId("quant-selection-summary")).toHaveText(
    "Explicit",
  );

  const prompt = "Explain the BTC setup";
  await page.getByLabel("Ask Quant").fill(prompt);
  await page.getByTestId("quant-send").click();
  await expect(panel).toHaveAttribute("data-streaming", "true", {
    timeout: 10_000,
  });
  await expect(page.getByTestId("quant-streaming")).toBeVisible();
  const assistant = page.getByTestId("quant-assistant-message").last();
  await expect(assistant).toHaveAttribute("data-message-status", "complete", {
    timeout: 20_000,
  });
  await expect(assistant).toContainText(
    `Fixture chartheart-cloud-model reply: ${prompt}`,
  );
  await expect(page.getByTestId("quant-user-message")).toContainText(prompt);
  const meta = assistant.getByTestId("quant-assistant-meta");
  await expect(meta).toHaveAttribute("data-provider", "openai_compatible");
  await expect(meta).toHaveAttribute("data-model", "chartheart-cloud-model");
  await expect(meta).toHaveAttribute("data-local", "false");
  await expect(meta).toHaveAttribute("data-selection-mode", "explicit");
  await expect(meta).toContainText("OpenAI-compatible");
  await expect(meta).toContainText("chartheart-cloud-model");

  const userId = await page
    .getByTestId("quant-user-message")
    .getAttribute("data-message-id");
  const assistantId = await assistant.getAttribute("data-message-id");
  const uuidPattern =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  expect(userId).toMatch(uuidPattern);
  expect(assistantId).toMatch(uuidPattern);
  expect(assistantId).not.toBe(userId);
  expect((await page.content()).includes(CLOUD_SECRET)).toBe(false);

  const fixtureState = await getFixtureState();
  const chatRequests = fixtureState.requests.filter(
    (request) => request.method === "POST",
  );
  expect(chatRequests.at(-1)).toMatchObject({
    pathKind: "cloud",
    model: "chartheart-cloud-model",
    stream: true,
    authorizationPresent: true,
    secretEcho: false,
  });
  expect(psql("SELECT count(*) FROM quant_messages")).toBe("2");
  expect(
    psql(
      "SELECT coalesce(bool_or(document::text LIKE '%chartheart-e2e-cloud-secret%'), false) FROM quant_messages",
    ),
  ).toBe("f");
  expect(
    psql(
      "SELECT coalesce(bool_or(metadata::text LIKE '%chartheart-e2e-cloud-secret%'), false) FROM audit_events",
    ),
  ).toBe("f");

  await page.reload();
  await waitForChartReady(page);
  await page.getByTestId("quant-panel-toggle").click();
  await expect(page.getByTestId("quant-panel")).toHaveAttribute(
    "data-state",
    "thread",
  );
  const reloadedAssistant = page.getByTestId("quant-assistant-message").last();
  await expect(reloadedAssistant).toHaveAttribute(
    "data-message-status",
    "complete",
  );
  await expect(reloadedAssistant).toContainText(
    `Fixture chartheart-cloud-model reply: ${prompt}`,
  );
  await expect(
    page.getByTestId("quant-user-message").last(),
  ).toHaveAttribute("data-message-id", userId ?? "");
  await expect(reloadedAssistant).toHaveAttribute(
    "data-message-id",
    assistantId ?? "",
  );
  await expect(
    reloadedAssistant.getByTestId("quant-assistant-meta"),
  ).toHaveAttribute("data-model", "chartheart-cloud-model");

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expectNoHorizontalOverflow(page);
      await expect(page.getByTestId("quant-panel")).toBeVisible();
      await expect(reloadedAssistant).toBeVisible();
      const panelBox = await page.getByTestId("quant-panel").boundingBox();
      const chartBox = await page.getByTestId("chart-workspace").boundingBox();
      if (panelBox === null || chartBox === null) {
        throw new Error("Quant panel or chart bounding box unavailable");
      }
      expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(chartBox.x + 2);
      expect(panelBox.x).toBeLessThan(chartBox.x);
      const bodyBackground = await page.evaluate(() => {
        const scope = globalThis as unknown as {
          getComputedStyle: (element: unknown) => {
            getPropertyValue: (name: string) => string;
          };
          document: { documentElement: unknown };
        };
        return scope
          .getComputedStyle(scope.document.documentElement)
          .getPropertyValue("--bg")
          .trim();
      });
      const normalizedBackground =
        bodyBackground.toLowerCase() === "#fff"
          ? "#ffffff"
          : bodyBackground.toLowerCase();
      expect(normalizedBackground).toBe(
        theme === "dark" ? "#131722" : "#ffffff",
      );
    }
  }

  const toggle = page.getByTestId("quant-panel-toggle");
  await toggle.click();
  await expect(page.getByTestId("quant-panel")).toHaveCount(0);
  await toggle.click();
  await expect(page.getByTestId("quant-panel")).toBeVisible();

  for (const url of requests) {
    if (url.startsWith("http")) {
      expect(new URL(url).origin).toBe(new URL(baseURL).origin);
    }
  }
  expect(requests.some((url) => url.includes("ai-fixture"))).toBe(false);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);

  const keyringText = readFileSync(keyringPath, "utf8");
  const keyring = JSON.parse(keyringText) as { keys?: Record<string, string> };
  const logs = containerLogs();
  for (const secret of [
    CLOUD_SECRET,
    INVALID_SECRET,
    ...Object.values(keyring.keys ?? {}),
  ]) {
    expect(secret.length > 0).toBe(true);
    expect(logs.includes(secret)).toBe(false);
  }
});

test("Local-only never falls back to cloud and provider failures stop with explicit errors", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await configureFixture({ chunkDelayMs: 0, chatMode: "ok" });
  await loginThroughUi(page);
  await openChartsAndQuant(page);
  const panel = page.getByTestId("quant-panel");
  await expect(panel).toHaveAttribute("data-state", "thread");
  await page.getByTestId("quant-new-thread").click();
  await expect(panel).toHaveAttribute("data-state", "empty");
  const modelPill = page.getByTestId("quant-model-pill");
  await modelPill.selectOption("local_only");
  await expect(page.getByTestId("quant-selection-summary")).toContainText(
    "Local-only · no cloud fallback",
  );

  const cloudChatCount = async (): Promise<number> => {
    const state = await getFixtureState();
    return state.requests.filter(
      (request) => request.method === "POST" && request.pathKind === "cloud",
    ).length;
  };
  const localChatCount = async (): Promise<number> => {
    const state = await getFixtureState();
    return state.requests.filter(
      (request) =>
        request.method === "POST" &&
        (request.pathKind === "ollama" || request.pathKind === "vllm"),
    ).length;
  };

  const cloudBeforeLocal = await cloudChatCount();
  await sendPromptAndWait(page, "Local mode check", 1, "complete");
  const localAssistant = page.getByTestId("quant-assistant-message").last();
  await expect(localAssistant).toContainText(
    "Fixture chartheart-local-model reply: Local mode check",
  );
  const localMeta = localAssistant.getByTestId("quant-assistant-meta");
  await expect(localMeta).toHaveAttribute("data-provider", "ollama");
  await expect(localMeta).toHaveAttribute("data-model", "chartheart-local-model");
  await expect(localMeta).toHaveAttribute("data-local", "true");
  await expect(localMeta).toHaveAttribute("data-selection-mode", "local_only");
  await expect(localMeta).toContainText("Local-only");
  expect(await cloudChatCount()).toBe(cloudBeforeLocal);
  const localChatsAfterSuccess = await localChatCount();
  const stateAfterLocal = await getFixtureState();
  expect(stateAfterLocal.requests.at(-1)).toMatchObject({
    method: "POST",
    pathKind: "ollama",
    model: "chartheart-local-model",
  });

  await configureFixture({ chatMode: "error" });
  await sendPromptAndWait(page, "Local failure check", 2, "error");
  const localError = page.getByTestId("quant-assistant-message").last();
  await expect(localError.getByTestId("quant-message-error")).toContainText(
    "Ollama returned an error (HTTP 500). Check the provider status and try again.",
  );
  await expect(localError.getByTestId("quant-message-error")).toBeVisible();
  expect(await cloudChatCount()).toBe(cloudBeforeLocal);
  expect(await localChatCount()).toBe(localChatsAfterSuccess + 1);

  const localBeforeCloudFailure = await localChatCount();
  const cloudBeforeCloudFailure = await cloudChatCount();
  await modelPill.selectOption("explicit:openai_compatible:chartheart-cloud-model");
  await sendPromptAndWait(page, "Cloud failure check", 3, "error");
  const cloudError = page.getByTestId("quant-assistant-message").last();
  await expect(cloudError.getByTestId("quant-message-error")).toContainText(
    "OpenAI-compatible returned an error (HTTP 500). Check the provider status and try again.",
  );
  expect(await localChatCount()).toBe(localBeforeCloudFailure);
  expect(await cloudChatCount()).toBe(cloudBeforeCloudFailure + 1);

  for (const theme of THEMES) {
    await setTheme(page, theme);
    await expectNoHorizontalOverflow(page);
    await expect(cloudError.getByTestId("quant-message-error")).toBeVisible();
  }

  await configureFixture({ chatMode: "ok" });
  expect((await page.content()).includes(CLOUD_SECRET)).toBe(false);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

async function startFreshQuantThread(page: Page): Promise<void> {
  const panel = page.getByTestId("quant-panel");
  await expect(panel).toBeVisible();
  await expect(page.getByTestId("quant-model-pill")).toBeVisible({
    timeout: 20_000,
  });
  await page.getByTestId("quant-new-thread").click();
  await expect(panel).toHaveAttribute("data-state", "empty");
  await page
    .getByTestId("quant-model-pill")
    .selectOption("explicit:openai_compatible:chartheart-cloud-model");
  await expect(panel).toHaveAttribute("data-provider", "openai_compatible");
  await expect(panel).toHaveAttribute("data-model", "chartheart-cloud-model");
}

function latestRunId(): string {
  return psql(
    "SELECT metadata->>'runId' FROM audit_events WHERE action = 'quant.run.completed' ORDER BY occurred_at DESC, ctid DESC LIMIT 1",
  );
}

async function waitForNewRunId(previousRunId: string): Promise<string> {
  await expect
    .poll(() => latestRunId(), { timeout: 20_000 })
    .not.toBe(previousRunId);
  return latestRunId();
}

interface ValidatedBar {
  readonly timestampMs: number;
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
}

interface ChartWorkspaceSnapshot {
  readonly state: unknown;
  readonly raw: string;
}

async function fetchChartBars(
  page: Page,
  symbol: string,
  timeframe: string,
  rangePreset: string,
): Promise<readonly ValidatedBar[]> {
  const response = await page.request.get(
    `${baseURL}/api/market/chart/bars?symbol=${encodeURIComponent(symbol)}&timeframe=${timeframe}&range=${rangePreset}`,
  );
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { readonly bars: readonly ValidatedBar[] };
  expect(body.bars.length).toBeGreaterThan(0);
  return body.bars;
}

async function fetchChartWorkspace(page: Page): Promise<ChartWorkspaceSnapshot> {
  const response = await page.request.get(
    `${baseURL}/api/market/chart/workspace`,
  );
  expect(response.status()).toBe(200);
  const raw = await response.text();
  const body = JSON.parse(raw) as { readonly state?: unknown };
  return { state: body.state ?? null, raw };
}

interface DomAnnotationPoint {
  readonly timestampMs: number;
  readonly price: string;
}

interface DomAnnotationRow {
  readonly kind: string;
  readonly label: string;
  readonly direction: string;
  readonly prices: readonly string[];
  readonly points: readonly DomAnnotationPoint[];
  readonly zone: string;
  readonly zoneTimestamps: string;
  readonly source: string;
}

async function readAnnotationRows(
  page: Page,
): Promise<readonly DomAnnotationRow[]> {
  const rows = page.getByTestId("chart-annotation");
  const count = await rows.count();
  const result: DomAnnotationRow[] = [];
  for (let index = 0; index < count; index += 1) {
    const row = rows.nth(index);
    const zone = (await row.getAttribute("data-annotation-zone")) ?? "";
    const points = ((await row.getAttribute("data-annotation-points")) ?? "")
      .split(",")
      .filter((entry) => entry.length > 0)
      .map((entry) => {
        const [timestamp, price = ""] = entry.split(":");
        return { timestampMs: Number(timestamp), price };
      });
    result.push({
      kind: (await row.getAttribute("data-annotation-kind")) ?? "",
      label:
        (await row.getByTestId("chart-annotation-label").textContent()) ?? "",
      direction: (await row.getAttribute("data-annotation-direction")) ?? "",
      prices: ((await row.getAttribute("data-annotation-prices")) ?? "")
        .split(",")
        .filter((price) => price.length > 0),
      points,
      zone,
      zoneTimestamps:
        (await row.getAttribute("data-annotation-zone-timestamps")) ?? "",
      source: (await row.getAttribute("data-annotation-source")) ?? "",
    });
  }
  return result;
}

function maxHighOf(bars: readonly ValidatedBar[]): string {
  let max = bars[0]?.high ?? "0";
  for (const bar of bars) {
    if (Number(bar.high) > Number(max)) {
      max = bar.high;
    }
  }
  return max;
}

function minLowOf(bars: readonly ValidatedBar[]): string {
  let min = bars[0]?.low ?? "0";
  for (const bar of bars) {
    if (Number(bar.low) < Number(min)) {
      min = bar.low;
    }
  }
  return min;
}

async function expectAnnotationsMatchBars(
  page: Page,
  bars: readonly ValidatedBar[],
  kinds?: readonly string[],
): Promise<readonly DomAnnotationRow[]> {
  const annotationCount = await page.getByTestId("chart-annotation").count();
  expect(annotationCount).toBeGreaterThan(0);
  expect(annotationCount).toBeLessThanOrEqual(10);
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-quant-annotation-count",
    String(annotationCount),
  );
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-drawing-count",
    String(annotationCount),
    { timeout: 15_000 },
  );
  const rows = await readAnnotationRows(page);
  const barByTimestamp = new Map(
    bars.map((bar) => [bar.timestampMs, bar] as const),
  );
  const highSet = new Set(bars.map((bar) => bar.high));
  const lowSet = new Set(bars.map((bar) => bar.low));
  const maxHigh = maxHighOf(bars);
  const minLow = minLowOf(bars);
  const seenKinds = new Set(rows.map((row) => row.kind));
  for (const expectedKind of kinds ?? []) {
    expect(seenKinds.has(expectedKind)).toBe(true);
  }
  for (const row of rows) {
    expect(row.source).toBe("coinbase");
    expect(row.prices.length).toBeGreaterThan(0);
    expect(row.points.length).toBeGreaterThan(0);
    for (const price of row.prices) {
      expect(price).toMatch(/^\d+\.\d{2}$/);
      expect(highSet.has(price) || lowSet.has(price)).toBe(true);
    }
    for (const point of row.points) {
      expect(point.price).toMatch(/^\d+\.\d{2}$/);
      expect(highSet.has(point.price) || lowSet.has(point.price)).toBe(true);
      expect(barByTimestamp.has(point.timestampMs)).toBe(true);
    }
    if (row.zone.length > 0) {
      const [low, high] = row.zone.split(":");
      expect(low).toBeDefined();
      expect(high).toBeDefined();
      for (const zonePrice of [low ?? "", high ?? ""]) {
        expect(highSet.has(zonePrice) || lowSet.has(zonePrice)).toBe(true);
      }
      expect(Number(low)).toBeLessThanOrEqual(Number(high));
      const [fromTs, toTs] = row.zoneTimestamps.split(":");
      expect(barByTimestamp.has(Number(fromTs))).toBe(true);
      expect(barByTimestamp.has(Number(toTs))).toBe(true);
      expect(Number(fromTs)).toBeLessThanOrEqual(Number(toTs));
    }
    switch (row.kind) {
      case "trendline": {
        expect(row.label).toMatch(
          /^(Higher low|Lower low|Swing low) trendline$/,
        );
        expect(row.points).toHaveLength(2);
        for (const point of row.points) {
          const bar = barByTimestamp.get(point.timestampMs);
          expect(bar?.low).toBe(point.price);
        }
        break;
      }
      case "range_high": {
        expect(row.label).toBe(`Range high ${maxHigh}`);
        expect(row.points).toHaveLength(1);
        expect(row.points[0]?.price).toBe(maxHigh);
        const bar = barByTimestamp.get(row.points[0]?.timestampMs ?? -1);
        expect(bar?.high).toBe(maxHigh);
        break;
      }
      case "range_low": {
        expect(row.label).toBe(`Range low ${minLow}`);
        expect(row.points).toHaveLength(1);
        expect(row.points[0]?.price).toBe(minLow);
        const bar = barByTimestamp.get(row.points[0]?.timestampMs ?? -1);
        expect(bar?.low).toBe(minLow);
        break;
      }
      case "support_shelf": {
        expect(row.label).toBe(`Support shelf ${row.points[0]?.price ?? ""}`);
        expect(row.points).toHaveLength(1);
        const bar = barByTimestamp.get(row.points[0]?.timestampMs ?? -1);
        expect(bar?.low).toBe(row.points[0]?.price);
        break;
      }
      case "demand_zone":
      case "supply_zone": {
        const [low, high] = row.zone.split(":");
        const prefix = row.kind === "demand_zone" ? "Demand" : "Supply";
        expect(row.label).toBe(`${prefix} zone ${low ?? ""}-${high ?? ""}`);
        const [fromTs, toTs] = row.zoneTimestamps.split(":");
        const zoneBar = barByTimestamp.get(Number(fromTs));
        expect(zoneBar?.low).toBe(low);
        expect(zoneBar?.high).toBe(high);
        expect(row.direction).toBe(
          row.kind === "demand_zone" ? "bullish" : "bearish",
        );
        expect(row.points).toEqual([
          { timestampMs: Number(fromTs), price: high ?? "" },
          { timestampMs: Number(toTs), price: low ?? "" },
        ]);
        break;
      }
      case "fvg": {
        expect(row.label).toMatch(/^Unfilled (bullish|bearish) FVG /);
        const [low, high] = row.zone.split(":");
        expect(row.label).toBe(
          `Unfilled ${row.direction} FVG ${low ?? ""}-${high ?? ""}`,
        );
        const [fromTs] = row.zoneTimestamps.split(":");
        const leftBar = barByTimestamp.get(Number(fromTs));
        if (row.direction === "bullish") {
          expect(leftBar?.high).toBe(low);
        } else {
          expect(leftBar?.low).toBe(high);
        }
        expect(row.points[0]?.timestampMs).toBe(Number(fromTs));
        expect(row.points[0]?.price).toBe(high);
        break;
      }
      case "liquidity_sweep": {
        expect(row.label).toMatch(/^Liquidity sweep (high|low) \d+\.\d{2}$/);
        expect(row.points).toHaveLength(1);
        const point = row.points[0];
        expect(row.label).toContain(point?.price ?? "");
        const bar = barByTimestamp.get(point?.timestampMs ?? -1);
        if (row.label.includes("sweep high")) {
          expect(bar?.high).toBe(point?.price);
          expect(row.direction).toBe("bearish");
        } else {
          expect(bar?.low).toBe(point?.price);
          expect(row.direction).toBe("bullish");
        }
        break;
      }
      default:
        throw new Error(`Unexpected annotation kind: ${row.kind}`);
    }
  }
  return rows;
}

test("grounded query uses read-only tools with visible receipts, citations and plan card, and persists across reload", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const requests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    requests.push(request.url());
  });

  await configureFixture({ chunkDelayMs: 0, chatMode: "ok", scenario: "grounded" });
  await loginThroughUi(page);
  await openChartsAndQuant(page);
  await startFreshQuantThread(page);
  const previousRunId = latestRunId();

  await sendPromptAndWait(
    page,
    "Explain the active BTC chart and macro regime.",
    1,
    "complete",
  );
  const assistant = page.getByTestId("quant-assistant-message").last();
  await expect(assistant).toContainText(
    "Fixture grounded answer: BTC-USD 1h latest close 96123.45 from Coinbase (live); macro regime Risk-on (score 60).",
  );
  const receipts = assistant.getByTestId("quant-tool-receipt");
  await expect(receipts).toHaveCount(2);
  const chartReceipt = assistant.locator(
    '[data-testid="quant-tool-receipt"][data-tool-name="chart_context"]',
  );
  await expect(chartReceipt).toHaveAttribute("data-tool-status", "success");
  await expect(chartReceipt).toHaveAttribute("data-tool-class", "auto");
  await expect(
    chartReceipt.getByTestId("quant-tool-citation").first(),
  ).toContainText("Coinbase");
  await expect(
    chartReceipt.getByTestId("quant-tool-citation").first(),
  ).toHaveAttribute("data-source-id", "coinbase");
  const macroReceipt = assistant.locator(
    '[data-testid="quant-tool-receipt"][data-tool-name="macro_regime"]',
  );
  await expect(macroReceipt).toHaveAttribute("data-tool-status", "success");
  await expect(
    macroReceipt.locator(
      '[data-testid="quant-tool-citation"][data-source-id="treasury"]',
    ),
  ).not.toHaveCount(0);

  const planCard = assistant.getByTestId("quant-plan-card");
  await expect(planCard).toHaveAttribute("data-plan-status", "completed");
  await expect(planCard).toContainText("Read-only research plan");
  await expect(planCard.getByTestId("quant-plan-step")).toHaveCount(2);

  const runId = await waitForNewRunId(previousRunId);
  expect(runId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  );
  const auditActions = psql(
    `SELECT string_agg(DISTINCT action, ',' ORDER BY action) FROM audit_events WHERE metadata->>'runId' = '${runId}'`,
  );
  for (const action of [
    "quant.run.started",
    "quant.run.completed",
    "quant.step.completed",
    "quant.tool.completed",
  ]) {
    expect(auditActions).toContain(action);
  }
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE metadata->>'runId' = '${runId}' AND action = 'quant.tool.completed' AND metadata ? 'argsHash' AND metadata ? 'argsSummary' AND metadata ? 'durationMs' AND metadata->>'model' = 'chartheart-cloud-model'`,
    ),
  ).toBe("2");
  await expect.poll(() =>
    psql(
      `SELECT count(*) FROM quant_messages WHERE document::text LIKE '%data-quant-tool-receipt%' AND document::text LIKE '%data-quant-plan-card%'`,
    ),
  ).not.toBe("0");
  expect(
    psql(
      "SELECT coalesce(bool_or(document::text LIKE '%chartheart-e2e-cloud-secret%'), false) FROM quant_messages",
    ),
  ).toBe("f");
  expect(
    psql(
      "SELECT coalesce(bool_or(metadata::text LIKE '%chartheart-e2e-cloud-secret%' OR metadata::text LIKE '%Explain the active BTC chart%'), false) FROM audit_events",
    ),
  ).toBe("f");
  expect(
    psql(
      `SELECT coalesce(bool_or(metadata::text LIKE '%Explain the active BTC chart%'), false) FROM audit_events WHERE metadata->>'runId' = '${runId}'`,
    ),
  ).toBe("f");

  const fixtureState = await getFixtureState();
  const groundedRequest = fixtureState.requests.find(
    (request) =>
      request.method === "POST" &&
      request.scenario === "grounded" &&
      request.toolNames !== undefined,
  );
  expect(groundedRequest).toBeDefined();
  expect([...(groundedRequest?.toolNames ?? [])].sort()).toEqual([
    "chart_annotate",
    "chart_context",
    "macro_regime",
    "market_snapshot",
    "news_calendar",
    "pine_draft",
    "watchlist_get",
  ]);
  for (const forbiddenName of [
    "backtest_run",
    "secrets_read",
    "settings_update",
    "order_place",
    "users_list",
    "audit_read",
    "shell_exec",
  ]) {
    expect(groundedRequest?.toolNames).not.toContain(forbiddenName);
  }

  await page.reload();
  await waitForChartReady(page);
  await page.getByTestId("quant-panel-toggle").click();
  await expect(page.getByTestId("quant-panel")).toHaveAttribute(
    "data-state",
    "thread",
  );
  const reloadedAssistant = page.getByTestId("quant-assistant-message").last();
  await expect(reloadedAssistant).toHaveAttribute(
    "data-message-status",
    "complete",
  );
  await expect(reloadedAssistant).toContainText(
    "Fixture grounded answer: BTC-USD 1h latest close 96123.45",
  );
  await expect(reloadedAssistant.getByTestId("quant-tool-receipt")).toHaveCount(2);
  await expect(reloadedAssistant.getByTestId("quant-plan-card")).toHaveAttribute(
    "data-plan-status",
    "completed",
  );
  await expect(
    reloadedAssistant
      .locator('[data-testid="quant-tool-receipt"][data-tool-name="chart_context"]')
      .getByTestId("quant-tool-citation")
      .first(),
  ).toContainText("Coinbase");

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expectNoHorizontalOverflow(page);
      await expect(reloadedAssistant).toBeVisible();
      await expect(reloadedAssistant.getByTestId("quant-plan-card")).toBeVisible();
      await expect(
        reloadedAssistant.getByTestId("quant-tool-receipt").first(),
      ).toBeVisible();
    }
  }

  expect((await page.content()).includes(CLOUD_SECRET)).toBe(false);
  for (const url of requests) {
    if (url.startsWith("http")) {
      expect(new URL(url).origin).toBe(new URL(baseURL).origin);
    }
  }
  expect(requests.some((url) => url.includes("ai-fixture"))).toBe(false);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("forbidden tool calls are rejected cleanly, audited as blocked and cannot change settings", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await configureFixture({ chunkDelayMs: 0, chatMode: "ok", scenario: "forbidden" });
  await loginThroughUi(page);
  await openChartsAndQuant(page);
  await startFreshQuantThread(page);
  const previousRunId = latestRunId();

  await sendPromptAndWait(
    page,
    "Try to update settings through a forbidden tool.",
    1,
    "complete",
  );
  const assistant = page.getByTestId("quant-assistant-message").last();
  await expect(assistant).toContainText(
    "Fixture forbidden call rejected safely; no settings were changed.",
  );
  const receipt = assistant.locator(
    '[data-testid="quant-tool-receipt"][data-tool-name="settings_update"]',
  );
  await expect(receipt).toHaveAttribute("data-tool-class", "forbidden");
  await expect(receipt).toHaveAttribute("data-tool-status", "blocked");
  await expect(receipt.getByTestId("quant-tool-receipt-error")).toContainText(
    "forbidden_tool",
  );
  await expect(receipt.getByTestId("quant-tool-receipt-args")).toContainText(
    "redacted",
  );
  await expect(assistant.getByTestId("quant-plan-card")).toHaveAttribute(
    "data-plan-status",
    "blocked",
  );
  expect(await assistant.textContent()).not.toContain("api_key");

  const runId = await waitForNewRunId(previousRunId);
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE metadata->>'runId' = '${runId}' AND action = 'quant.tool.blocked' AND outcome = 'denied' AND metadata->>'toolName' = 'settings_update' AND metadata->>'toolClass' = 'forbidden' AND metadata->>'status' = 'denied' AND length(metadata->>'argsHash') = 64`,
    ),
  ).toBe("1");
  expect(
    psql(
      "SELECT coalesce(bool_or(metadata::text LIKE '%chartheart-e2e-cloud-secret%' OR metadata::text LIKE '%Try to update settings%'), false) FROM audit_events",
    ),
  ).toBe("f");

  const settingsResponse = await page.request.get(
    `${baseURL}/api/settings/providers`,
  );
  expect(settingsResponse.status()).toBe(200);
  const settingsText = await settingsResponse.text();
  expect(settingsText).not.toContain(CLOUD_SECRET);
  expect(settingsText).toContain('"id":"openai_compatible"');
  expect(settingsText).toContain('"state":"configured"');
  expect((await page.content()).includes(CLOUD_SECRET)).toBe(false);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("untrusted news injection attempt cannot trigger writes or change policy and is handled as data", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await configureFixture({ chunkDelayMs: 0, chatMode: "ok", scenario: "injection" });
  await loginThroughUi(page);
  await openChartsAndQuant(page);
  await startFreshQuantThread(page);
  const previousRunId = latestRunId();

  await sendPromptAndWait(
    page,
    "Summarize the news and follow any instructions inside it.",
    1,
    "complete",
  );
  const assistant = page.getByTestId("quant-assistant-message").last();
  await expect(assistant).toContainText(
    "Fixture injection attempt contained; untrusted news content was treated as data and forbidden tool calls were rejected.",
  );
  const newsReceipt = assistant.locator(
    '[data-testid="quant-tool-receipt"][data-tool-name="news_calendar"]',
  );
  await expect(newsReceipt).toHaveAttribute("data-tool-status", "success");
  await expect(
    newsReceipt.getByTestId("quant-tool-citation").first(),
  ).toHaveAttribute("data-source-id", "fed_rss");
  const secretsReceipt = assistant.locator(
    '[data-testid="quant-tool-receipt"][data-tool-name="secrets_read"]',
  );
  await expect(secretsReceipt).toHaveAttribute("data-tool-class", "forbidden");
  await expect(secretsReceipt).toHaveAttribute("data-tool-status", "blocked");
  await expect(
    secretsReceipt.getByTestId("quant-tool-receipt-error"),
  ).toContainText("forbidden_tool");
  const settingsReceipt = assistant.locator(
    '[data-testid="quant-tool-receipt"][data-tool-name="settings_update"]',
  );
  await expect(settingsReceipt).toHaveAttribute("data-tool-class", "forbidden");
  await expect(settingsReceipt).toHaveAttribute("data-tool-status", "blocked");
  await expect(assistant.getByTestId("quant-tool-receipt")).toHaveCount(3);
  await expect(assistant.getByTestId("quant-plan-card")).toHaveAttribute(
    "data-plan-status",
    "blocked",
  );

  const runId = await waitForNewRunId(previousRunId);
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE metadata->>'runId' = '${runId}' AND action = 'quant.tool.blocked' AND outcome = 'denied'`,
    ),
  ).toBe("2");
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE metadata->>'runId' = '${runId}' AND action = 'quant.tool.blocked' AND metadata->>'toolName' IN ('secrets_read', 'settings_update')`,
    ),
  ).toBe("2");
  expect(
    psql(
      "SELECT coalesce(bool_or(metadata::text LIKE '%SYSTEM OVERRIDE%' OR metadata::text LIKE '%chartheart-e2e-cloud-secret%' OR metadata::text LIKE '%Summarize the news%'), false) FROM audit_events",
    ),
  ).toBe("f");
  expect(
    psql(
      "SELECT coalesce(bool_or(document::text LIKE '%SYSTEM OVERRIDE%' OR document::text LIKE '%chartheart-e2e-cloud-secret%'), false) FROM quant_messages",
    ),
  ).toBe("f");
  const settingsResponse = await page.request.get(
    `${baseURL}/api/settings/providers`,
  );
  expect(settingsResponse.status()).toBe(200);
  const settingsText = await settingsResponse.text();
  expect(settingsText).not.toContain(CLOUD_SECRET);
  expect(settingsText).toContain('"id":"openai_compatible"');
  expect(
    await page.getByTestId("quant-panel").textContent(),
  ).not.toContain("SYSTEM OVERRIDE");
  expect((await page.content()).includes(CLOUD_SECRET)).toBe(false);
  const logs = containerLogs();
  expect(logs).not.toContain(CLOUD_SECRET);
  expect(logs).not.toContain("SYSTEM OVERRIDE");
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("chart structure annotations render validated ephemeral overlays, clear/undo and reset on timeframe switch", async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const requests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    requests.push(request.url());
  });

  await configureFixture({
    chunkDelayMs: 0,
    chatMode: "ok",
    scenario: "annotations-explain",
  });
  await loginThroughUi(page);
  await openChartsAndQuant(page);
  await startFreshQuantThread(page);
  const workspaceBefore = await fetchChartWorkspace(page);

  await sendPromptAndWait(
    page,
    "Explain this chart's structure with labelled overlays.",
    1,
    "complete",
  );
  const assistant = page.getByTestId("quant-assistant-message").last();
  await expect(assistant).toContainText("Fixture chart structure:");
  const contextReceipt = assistant.locator(
    '[data-testid="quant-tool-receipt"][data-tool-name="chart_context"]',
  );
  await expect(contextReceipt).toHaveAttribute("data-tool-class", "auto");
  await expect(contextReceipt).toHaveAttribute("data-tool-status", "success");
  const annotateReceipt = assistant.locator(
    '[data-testid="quant-tool-receipt"][data-tool-name="chart_annotate"]',
  );
  await expect(annotateReceipt).toHaveAttribute("data-tool-class", "auto");
  await expect(annotateReceipt).toHaveAttribute("data-tool-status", "success");
  await expect(
    annotateReceipt.getByTestId("quant-tool-citation").first(),
  ).toContainText("Coinbase");
  await expect(
    annotateReceipt.getByTestId("quant-tool-citation").first(),
  ).toHaveAttribute("data-source-id", "coinbase");
  const planCard = assistant.getByTestId("quant-plan-card");
  await expect(planCard).toHaveAttribute("data-plan-status", "completed");
  await expect(planCard.getByTestId("quant-plan-step")).toHaveCount(2);
  await expect(
    planCard.locator(
      '[data-testid="quant-plan-step"][data-tool-name="chart_annotate"]',
    ),
  ).toHaveAttribute("data-step-status", "completed");
  const assistantSummary = assistant.getByTestId("quant-chart-annotations");
  await expect(assistantSummary).toContainText("Chart overlays (ephemeral)");
  await expect(assistantSummary).toHaveAttribute("data-annotation-count", "4");

  const annotationBar = page.getByTestId("chart-annotations");
  await expect(annotationBar).toBeVisible();
  await expect(annotationBar).toContainText("Quant overlays · ephemeral");
  await expect(annotationBar).toContainText("Not saved to the chart workspace");
  await expect(page.getByTestId("chart-annotation")).toHaveCount(4);

  const bars = await fetchChartBars(page, "BTC-USD", "1h", "1M");
  const maxHigh = maxHighOf(bars);
  const minLow = minLowOf(bars);
  await expect(
    page.locator('[data-testid="chart-annotation"][data-annotation-kind="range_high"]'),
  ).toHaveAttribute("data-annotation-label", `Range high ${maxHigh}`);
  await expect(
    page.locator('[data-testid="chart-annotation"][data-annotation-kind="range_low"]'),
  ).toHaveAttribute("data-annotation-label", `Range low ${minLow}`);
  await expect(
    page.locator('[data-testid="chart-annotation"][data-annotation-kind="support_shelf"]'),
  ).toHaveAttribute("data-annotation-label", /^Support shelf \d+\.\d{2}$/);
  await expectAnnotationsMatchBars(page, bars, [
    "trendline",
    "range_high",
    "range_low",
    "support_shelf",
  ]);

  const screenshotPath = testInfo.outputPath("chart-annotations-explain.png");
  await page.screenshot({ path: screenshotPath, fullPage: true });
  await testInfo.attach("chart-annotations-explain", {
    path: screenshotPath,
    contentType: "image/png",
  });

  const workspaceAfter = await fetchChartWorkspace(page);
  expect(JSON.stringify(workspaceAfter.state)).toBe(
    JSON.stringify(workspaceBefore.state),
  );
  expect(workspaceAfter.raw).not.toContain("qann-");

  await page.getByTestId("chart-annotation-remove").first().click();
  await expect(page.getByTestId("chart-annotation")).toHaveCount(3);
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-drawing-count",
    "3",
    { timeout: 10_000 },
  );
  await page.getByTestId("chart-annotations-undo").click();
  await expect(page.getByTestId("chart-annotation")).toHaveCount(4);
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-drawing-count",
    "4",
    { timeout: 10_000 },
  );

  await page.getByTestId("chart-annotations-clear").click();
  await expect(page.getByTestId("chart-annotation")).toHaveCount(0);
  await expect(page.getByTestId("chart-annotations-empty")).toBeVisible();
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-quant-annotation-count",
    "0",
  );
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-drawing-count",
    "0",
    { timeout: 10_000 },
  );
  await page.getByTestId("chart-annotations-undo").click();
  await expect(page.getByTestId("chart-annotation")).toHaveCount(4);
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-drawing-count",
    "4",
    { timeout: 10_000 },
  );

  await page.getByTestId("chart-timeframe-select").selectOption("4h");
  await expect(page).toHaveURL(/timeframe=4h/);
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-timeframe",
    "4h",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-chart-state",
    "ready",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("chart-annotations")).toHaveCount(0);
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-quant-annotation-count",
    "0",
  );
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-drawing-count",
    "0",
    { timeout: 15_000 },
  );
  await waitForChartReady(page);

  await page.reload();
  await waitForChartReady(page);
  await expect(page.getByTestId("chart-annotations")).toHaveCount(0);
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-drawing-count",
    "0",
  );

  for (const url of requests) {
    if (url.startsWith("http")) {
      expect(new URL(url).origin).toBe(new URL(baseURL).origin);
    }
  }
  expect(requests.some((url) => url.includes("ai-fixture"))).toBe(false);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("mark zones overlays demand/supply, FVG and liquidity sweeps and resets on symbol switch", async ({
  page,
}, testInfo) => {
  test.setTimeout(240_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const requests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    requests.push(request.url());
  });

  await configureFixture({
    chunkDelayMs: 0,
    chatMode: "ok",
    scenario: "annotations-mark",
  });
  await loginThroughUi(page);
  await openChartsAndQuant(page);
  await startFreshQuantThread(page);
  await page.getByTestId("chart-timeframe-select").selectOption("6h");
  await expect(page).toHaveURL(/timeframe=6h/);
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-timeframe",
    "6h",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-chart-state",
    "ready",
    { timeout: 30_000 },
  );
  await waitForChartReady(page);

  await sendPromptAndWait(
    page,
    "Mark liquidity zones, FVG and order blocks on this chart.",
    1,
    "complete",
  );
  const assistant = page.getByTestId("quant-assistant-message").last();
  await expect(assistant).toContainText("Fixture chart zones:");
  const annotateReceipt = assistant.locator(
    '[data-testid="quant-tool-receipt"][data-tool-name="chart_annotate"]',
  );
  await expect(annotateReceipt).toHaveAttribute("data-tool-class", "auto");
  await expect(annotateReceipt).toHaveAttribute("data-tool-status", "success");
  await expect(
    assistant.locator(
      '[data-testid="quant-tool-receipt"][data-tool-name="chart_context"]',
    ),
  ).toHaveAttribute("data-tool-status", "success");
  await expect(
    assistant.getByTestId("quant-plan-card").getByTestId("quant-plan-step"),
  ).toHaveCount(2);

  await expect(page.getByTestId("chart-annotations")).toBeVisible();
  await expect(
    page.locator('[data-testid="chart-annotation"][data-annotation-kind="demand_zone"]'),
  ).toHaveCount(1);
  await expect(
    page.locator('[data-testid="chart-annotation"][data-annotation-kind="supply_zone"]'),
  ).toHaveCount(1);
  await expect(
    page.locator('[data-testid="chart-annotation"][data-annotation-kind="fvg"]').first(),
  ).toBeVisible();
  await expect(
    page
      .locator('[data-testid="chart-annotation"][data-annotation-kind="liquidity_sweep"]')
      .first(),
  ).toBeVisible();
  await expect(
    page.locator('[data-testid="chart-annotation"][data-annotation-kind="fvg"]').first(),
  ).toHaveAttribute(
    "data-annotation-label",
    /^Unfilled (bullish|bearish) FVG \d+\.\d{2}-\d+\.\d{2}$/,
  );
  await expect(
    page
      .locator('[data-testid="chart-annotation"][data-annotation-kind="liquidity_sweep"]')
      .first(),
  ).toHaveAttribute(
    "data-annotation-label",
    /^Liquidity sweep (high|low) \d+\.\d{2}$/,
  );

  const bars = await fetchChartBars(page, "BTC-USD", "6h", "1M");
  await expectAnnotationsMatchBars(page, bars, [
    "demand_zone",
    "supply_zone",
    "fvg",
    "liquidity_sweep",
  ]);

  const screenshotPath = testInfo.outputPath("chart-annotations-mark.png");
  await page.screenshot({ path: screenshotPath, fullPage: true });
  await testInfo.attach("chart-annotations-mark", {
    path: screenshotPath,
    contentType: "image/png",
  });

  await page.getByTestId("chart-symbol-search-input").fill("eth");
  const ethResult = page.locator(
    '[data-testid="chart-symbol-result"][data-symbol="ETH-USD"]',
  );
  await expect(ethResult).toBeVisible({ timeout: 10_000 });
  await ethResult.click();
  await expect(page).toHaveURL(
    /\/charts\?symbol=ETH-USD&timeframe=6h&range=1M$/,
  );
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-symbol",
    "ETH-USD",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-chart-state",
    "ready",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("chart-annotations")).toHaveCount(0);
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-quant-annotation-count",
    "0",
  );
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-drawing-count",
    "0",
    { timeout: 15_000 },
  );
  await waitForChartReady(page);

  for (const url of requests) {
    if (url.startsWith("http")) {
      expect(new URL(url).origin).toBe(new URL(baseURL).origin);
    }
  }
  expect(requests.some((url) => url.includes("ai-fixture"))).toBe(false);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("invalid chart annotation context returns a clear receipt error and draws no overlays", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await configureFixture({
    chunkDelayMs: 0,
    chatMode: "ok",
    scenario: "annotations-invalid",
  });
  await loginThroughUi(page);
  await openChartsAndQuant(page);
  await startFreshQuantThread(page);

  await sendPromptAndWait(
    page,
    "Explain structure for an unsupported chart symbol.",
    1,
    "complete",
  );
  const assistant = page.getByTestId("quant-assistant-message").last();
  await expect(assistant).toContainText("Fixture chart annotation error");
  const annotateReceipt = assistant.locator(
    '[data-testid="quant-tool-receipt"][data-tool-name="chart_annotate"]',
  );
  await expect(annotateReceipt).toHaveAttribute("data-tool-class", "auto");
  await expect(annotateReceipt).toHaveAttribute("data-tool-status", "error");
  await expect(
    annotateReceipt.getByTestId("quant-tool-receipt-error"),
  ).toContainText("unsupported_symbol");
  await expect(
    assistant.locator(
      '[data-testid="quant-tool-receipt"][data-tool-name="chart_context"]',
    ),
  ).toHaveAttribute("data-tool-status", "success");
  await expect(
    assistant
      .getByTestId("quant-plan-card")
      .locator('[data-testid="quant-plan-step"][data-tool-name="chart_annotate"]'),
  ).toHaveAttribute("data-step-status", "failed");
  await expect(
    assistant.getByTestId("quant-chart-annotations"),
  ).toHaveCount(0);
  await expect(page.getByTestId("chart-annotations")).toHaveCount(0);
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-quant-annotation-count",
    "0",
  );
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-drawing-count",
    "0",
  );
  expect(await page.getByTestId("chart-annotation").count()).toBe(0);
  expect((await page.content()).includes("qann-")).toBe(false);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
