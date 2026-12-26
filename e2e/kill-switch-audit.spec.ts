import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const baseURL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");
const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const aiFixtureURL = (
  process.env.E2E_AI_FIXTURE_URL ?? "http://127.0.0.1:18083"
).replace(/\/+$/, "");
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";
const CLOUD_SECRET = "chartheart-e2e-cloud-secret-7f3a2c";
const AI_FIXTURE_BASE_URL = "http://ai-fixture:8080/v1";
const MUTATION_HEADERS = {
  origin: baseURL,
  "sec-fetch-site": "same-origin",
};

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

function cli(args: readonly string[]): string {
  return execFileSync(
    "docker",
    composeArgs([
      "exec",
      "-T",
      "app",
      "node",
      "packages/db/dist/cli.js",
      ...args,
    ]),
    { cwd: process.cwd(), encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  ).trim();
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

function resetControlState(): void {
  psql(
    "UPDATE kill_switch_state SET paused = false, updated_by = 'e2e-reset', updated_at = now() WHERE id = 1",
  );
  psql("DELETE FROM provider_controls");
}

function cleanupQuantState(): void {
  psql(
    "TRUNCATE quant_messages, quant_threads, quant_strategy_plans, quant_approvals, quant_backtests, quant_daily_briefs, vault_secrets, provider_configs CASCADE",
  );
  psql("DELETE FROM login_throttles");
  psql("DELETE FROM chart_layouts");
  psql("DELETE FROM chart_workspaces");
  psql("DELETE FROM jobs WHERE type = 'backtest_run'");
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

async function sessionCsrf(page: Page): Promise<string> {
  const response = await page.request.get(`${baseURL}/api/auth/session`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    readonly authenticated?: boolean;
    readonly csrfToken?: string;
  };
  expect(body.authenticated).toBe(true);
  expect(typeof body.csrfToken).toBe("string");
  return String(body.csrfToken);
}

async function configureAiProvider(page: Page): Promise<void> {
  const csrfToken = await sessionCsrf(page);
  const headers = {
    ...MUTATION_HEADERS,
    "x-csrf-token": csrfToken,
  };
  const save = await page.request.put(
    `${baseURL}/api/settings/providers/openai_compatible/credentials`,
    {
      headers: { ...headers, "content-type": "application/json" },
      data: {
        credentials: { api_key: CLOUD_SECRET },
        config: { base_url: AI_FIXTURE_BASE_URL },
      },
    },
  );
  expect(save.status()).toBe(200);
  const testConnection = await page.request.post(
    `${baseURL}/api/settings/providers/openai_compatible/test`,
    {
      headers: { ...headers, "content-type": "application/json" },
      data: {},
    },
  );
  expect(testConnection.status()).toBe(200);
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
  await expect(assistants.last()).toHaveAttribute(
    "data-message-status",
    expectedStatus,
    { timeout: 20_000 },
  );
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

async function expectMarketPulseDeterministicSections(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "Market Pulse", exact: true })).toBeVisible();
  await expect(page.getByTestId("regime-card")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("snapshot-tiles")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("market-pulse-card")).toBeVisible({ timeout: 20_000 });
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async () => {
  resetControlState();
  cleanupQuantState();
  await resetFixture();
});

test.afterAll(async () => {
  resetControlState();
  cleanupQuantState();
  await resetFixture();
});

test("unauthenticated access is blocked and the Admin Audit Log filters, exports and never leaks secrets", async ({
  page,
  browser,
}) => {
  const unauthContext = await browser.newContext({ baseURL });
  try {
    const unauthPage = await unauthContext.newPage();
    await unauthPage.goto("/audit");
    await expect(unauthPage).toHaveURL(/\/login$/);
    const statuses = await unauthPage.evaluate(async () => {
      const audit = await fetch("/api/audit/events");
      const control = await fetch("/api/control/state");
      const toggle = await fetch("/api/control/kill-switch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ paused: true }),
      });
      return { audit: audit.status, control: control.status, toggle: toggle.status };
    });
    expect(statuses.audit).toBe(401);
    expect(statuses.control).toBe(401);
    expect(statuses.toggle).toBe(401);
  } finally {
    await unauthContext.close();
  }

  await loginThroughUi(page);
  await page.getByRole("link", { name: "Audit", exact: true }).click();
  await expect(page).toHaveURL(/\/audit$/);
  await expect(page.getByRole("heading", { name: "Audit Log" })).toBeVisible();
  await expect(page.getByTestId("audit-table")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("audit-table")).toContainText("auth.login.succeeded");
  await expect(page.getByTestId("audit-table")).toContainText(`admin:${ADMIN_EMAIL}`);
  const pageText = await page.locator("body").innerText();
  expect(pageText).not.toContain(ADMIN_PASSWORD);
  const setupToken = process.env.E2E_SETUP_TOKEN ?? "";
  if (setupToken.length > 0) {
    expect(pageText).not.toContain(setupToken);
  }

  await page.getByLabel("Category").selectOption("auth");
  await page.getByLabel("Action").selectOption("auth.login.succeeded");
  await page.getByTestId("audit-apply-filters").click();
  await expect(page.getByTestId("audit-range")).toContainText("event");
  const rows = page.getByTestId("audit-row");
  await expect(rows.first()).toHaveAttribute("data-action", "auth.login.succeeded");

  const exportCheck = await page.evaluate(async () => {
    const response = await fetch("/api/audit/export?category=auth&action=auth.login.succeeded");
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      disposition: response.headers.get("content-disposition"),
      cacheControl: response.headers.get("cache-control"),
      text: await response.text(),
    };
  });
  expect(exportCheck.status).toBe(200);
  expect(exportCheck.contentType).toContain("application/json");
  expect(exportCheck.disposition).toMatch(/^attachment; filename="chartheart-audit-/);
  expect(exportCheck.cacheControl).toBe("no-store");
  const exported = JSON.parse(exportCheck.text) as {
    readonly schemaVersion: number;
    readonly count: number;
    readonly filters: Record<string, unknown>;
    readonly events: Array<{ readonly action: string; readonly outcome: string }>;
  };
  expect(exported.schemaVersion).toBe(1);
  expect(exported.count).toBeGreaterThanOrEqual(1);
  expect(exported.filters).toEqual({
    category: "auth",
    action: "auth.login.succeeded",
  });
  expect(
    exported.events.every((event) => event.action === "auth.login.succeeded"),
  ).toBe(true);
  expect(exportCheck.text).not.toContain(ADMIN_PASSWORD);
  if (setupToken.length > 0) {
    expect(exportCheck.text).not.toContain(setupToken);
  }
  expect(exportCheck.text).not.toContain(CLOUD_SECRET);

  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("audit-export").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^chartheart-audit-.*\.json$/);
  const downloadPath = await download.path();
  if (downloadPath !== null) {
    const downloaded = readFileSync(downloadPath, "utf8");
    expect(downloaded).toContain("auth.login.succeeded");
    expect(downloaded).not.toContain(ADMIN_PASSWORD);
  }
  await expect(page.getByRole("status")).toContainText("Exported");

  const mutationStatuses = await page.evaluate(async () => {
    const csrfResponse = await fetch("/api/auth/session");
    const session = (await csrfResponse.json()) as { csrfToken?: string };
    const statuses: number[] = [];
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await fetch("/api/audit/events", {
        method,
        headers: {
          "content-type": "application/json",
          "x-csrf-token": String(session.csrfToken ?? ""),
        },
        body: "{}",
      });
      statuses.push(response.status);
    }
    return statuses;
  });
  for (const status of mutationStatuses) {
    expect([404, 405]).toContain(status);
  }
  await expectNoHorizontalOverflow(page);

  // Audit page dark/light themes and responsive layouts at both desktop sizes.
  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    for (const theme of ["dark", "light"] as const) {
      const currentTheme = await page.evaluate(() => {
        const scope = globalThis as unknown as {
          document: { documentElement: { dataset: { theme?: string } } };
        };
        return scope.document?.documentElement.dataset.theme ?? "";
      });
      if (currentTheme !== theme) {
        const label =
          currentTheme === "dark"
            ? "Switch to light theme"
            : "Switch to dark theme";
        await page.getByRole("button", { name: label, exact: true }).click();
      }
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.getByTestId("audit-page")).toBeVisible();
      await expect(page.getByLabel("Category")).toBeVisible();
      await expect(page.getByLabel("Provider")).toBeVisible();
      await expect(page.getByTestId("audit-export")).toBeVisible();
      await expectNoHorizontalOverflow(page);
    }
  }
  await page.setViewportSize({ width: 1366, height: 768 });
});

test("global Kill Switch toggles from UI and CLI, persists across reload, blocks new Quant/backtests and keeps charts/Market Pulse working", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  await configureFixture({
    chunkDelayMs: 0,
    chatMode: "ok",
    scenario: "strategy-draft",
  });
  await loginThroughUi(page);
  await configureAiProvider(page);
  await openChartsAndQuant(page);
  await startFreshQuantThread(page);
  await sendPromptAndWait(
    page,
    "Draft an EMA 9/21 cross strategy for BTC-USD 1h and request approval.",
    1,
    "complete",
  );
  const assistant = page.getByTestId("quant-assistant-message").last();
  const planCard = assistant.getByTestId("quant-strategy-plan-card");
  await expect(planCard).toBeVisible({ timeout: 20_000 });
  const approvalId = await planCard.getAttribute("data-approval-id");
  expect(approvalId).toMatch(/^[0-9a-f-]{36}$/i);

  // Enable through the topbar control.
  await page.getByTestId("kill-switch-toggle").click();
  await expect(page.getByTestId("kill-switch-banner")).toBeVisible();
  await expect(page.getByTestId("kill-switch-status")).toHaveText("AI paused");
  expect(psql("SELECT paused FROM kill_switch_state WHERE id = 1")).toBe("t");

  // Reload persistence.
  await page.reload();
  await expect(page.getByTestId("kill-switch-banner")).toBeVisible();
  await expect(page.getByTestId("kill-switch-toggle")).toContainText("Resume AI");
  await waitForChartReady(page);
  await page.getByTestId("quant-panel-toggle").click();
  await expect(page.getByTestId("quant-kill-switch-notice")).toBeVisible({ timeout: 20_000 });

  // Backtest approval is blocked while paused and no job/backtest row is created.
  await expect(planCard).toBeVisible({ timeout: 20_000 });
  await planCard.getByTestId("quant-strategy-approve").click();
  await expect(planCard.getByTestId("quant-strategy-action-error")).toContainText(
    "Kill Switch",
    { timeout: 20_000 },
  );
  expect(
    psql(`SELECT count(*) FROM quant_backtests WHERE approval_id = '${approvalId}'`),
  ).toBe("0");
  expect(
    psql(
      `SELECT count(*) FROM jobs WHERE type = 'backtest_run' AND payload->>'approvalId' = '${approvalId}'`,
    ),
  ).toBe("0");
  await expect(planCard).toHaveAttribute("data-approval-status", "pending");

  // New Quant chat runs are blocked with an explicit error and no model call.
  const blockedChat = await page.evaluate(async () => {
    const session = (await (await fetch("/api/auth/session")).json()) as {
      csrfToken?: string;
    };
    const messageId = crypto.randomUUID();
    const response = await fetch("/api/quant/chat", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-csrf-token": String(session.csrfToken ?? ""),
      },
      body: JSON.stringify({
        message: {
          id: messageId,
          role: "user",
          parts: [{ type: "text", text: "Blocked while paused" }],
        },
        selection: { mode: "auto" },
      }),
    });
    return { status: response.status, body: await response.json() };
  });
  expect(blockedChat.status).toBe(423);
  expect(blockedChat.body).toMatchObject({
    error: { code: "kill_switch_active" },
  });

  // Charts and Market Pulse deterministic sections keep working while paused.
  await waitForChartReady(page);
  await expect(page.getByTestId("kill-switch-banner")).toBeVisible();
  await page.getByRole("link", { name: "Market Pulse", exact: true }).click();
  await expect(page.getByTestId("market-pulse-page")).toBeVisible();
  await expect(page.getByTestId("kill-switch-banner")).toBeVisible();
  await expectMarketPulseDeterministicSections(page);
  await expect(page.getByTestId("daily-brief-kill-switch")).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByTestId("daily-brief-generate")).toHaveCount(0);

  // CLI disable re-enables AI and clears the paused banner.
  expect(cli(["kill-switch", "disable"])).toContain('"paused":false');
  expect(psql("SELECT paused FROM kill_switch_state WHERE id = 1")).toBe("f");
  expect(
    psql(
      "SELECT count(*) FROM audit_events WHERE action = 'kill_switch.disabled' AND actor = 'cli' AND outcome = 'disabled'",
    ),
  ).not.toBe("0");
  await page.reload();
  await expect(page.getByTestId("kill-switch-banner")).toHaveCount(0);
  await expect(page.getByTestId("kill-switch-status")).toHaveText("AI active");

  // CLI enable pauses again and the UI reflects it after reload.
  expect(cli(["kill-switch", "enable"])).toContain('"paused":true');
  expect(psql("SELECT paused FROM kill_switch_state WHERE id = 1")).toBe("t");
  await page.reload();
  await expect(page.getByTestId("kill-switch-banner")).toBeVisible();
  expect(
    psql(
      "SELECT count(*) FROM audit_events WHERE action = 'kill_switch.enabled' AND actor = 'cli' AND outcome = 'enabled'",
    ),
  ).not.toBe("0");
  expect(cli(["kill-switch", "status"])).toContain('"paused":true');
  expect(cli(["kill-switch", "disable"])).toContain('"paused":false');
  await page.reload();
  await expect(page.getByTestId("kill-switch-banner")).toHaveCount(0);

  // Audit page shows Kill Switch transitions from both UI and CLI visitors.
  await page.getByRole("link", { name: "Audit", exact: true }).click();
  await page.getByLabel("Category").selectOption("kill_switch");
  await page.getByTestId("audit-apply-filters").click();
  const auditTable = page.getByTestId("audit-table");
  await expect(auditTable).toContainText("kill_switch.enabled");
  await expect(auditTable).toContainText("kill_switch.disabled");
  await expect(auditTable).toContainText("cli");
  await expect(auditTable).toContainText("admin:");
  const auditText = await auditTable.innerText();
  expect(auditText).not.toContain(CLOUD_SECRET);
  expect(auditText).not.toContain(ADMIN_PASSWORD);
  expect(
    consoleErrors.filter(
      (entry) => !/status of (409|423)\b/.test(entry),
    ),
  ).toEqual([]);
  const logs = containerLogs();
  expect(logs).not.toContain(CLOUD_SECRET);
  expect(logs).not.toContain(ADMIN_PASSWORD);
});

test("per-provider disable blocks AI and data provider calls, retains encrypted credentials and restores after re-enable", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await loginThroughUi(page);
  await configureAiProvider(page);

  // Disable the AI provider through Settings while credentials stay stored.
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Provider settings" })).toBeVisible();
  const aiCard = page.locator('[data-provider="openai_compatible"]');
  await expect(aiCard).toBeVisible();
  await expect(aiCard).toContainText("API key");
  await aiCard.getByTestId("provider-openai_compatible-toggle-disabled").click();
  await expect(aiCard).toHaveAttribute("data-provider-disabled", "true");
  await expect(aiCard.getByTestId("provider-openai_compatible-disabled-badge")).toBeVisible();
  await expect(aiCard).toContainText("Stored credentials");
  await expect(aiCard).toContainText("API key");
  await expect(aiCard).toContainText("key version");
  await expect(aiCard.getByTestId("provider-openai_compatible-toggle-disabled")).toHaveText(
    "Enable provider",
  );
  const aiCardText = await aiCard.innerText();
  expect(aiCardText).not.toContain(CLOUD_SECRET);
  expect(
    psql(
      "SELECT count(*) FROM vault_secrets WHERE provider = 'openai_compatible' AND secret_type = 'api_key'",
    ),
  ).toBe("1");

  // Explicit AI selection is blocked with provider_disabled and no network call.
  const blockedSelection = await page.evaluate(async () => {
    const session = (await (await fetch("/api/auth/session")).json()) as {
      csrfToken?: string;
    };
    const response = await fetch("/api/quant/chat", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-csrf-token": String(session.csrfToken ?? ""),
      },
      body: JSON.stringify({
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [{ type: "text", text: "Disabled provider" }],
        },
        selection: {
          mode: "explicit",
          provider: "openai_compatible",
          model: "chartheart-cloud-model",
        },
      }),
    });
    return { status: response.status, body: await response.json() };
  });
  expect(blockedSelection.status).toBe(409);
  expect(blockedSelection.body).toMatchObject({
    error: { code: "provider_disabled" },
  });

  // Disabling an AI provider leaves deterministic Market Pulse and Charts usable.
  await page.getByRole("link", { name: "Market Pulse", exact: true }).click();
  await expectMarketPulseDeterministicSections(page);
  await page.getByRole("link", { name: "Charts", exact: true }).click();
  await waitForChartReady(page);

  // Reload persistence of the disabled state.
  await page.reload();
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-chart-state",
    "ready",
    { timeout: 30_000 },
  );
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.locator('[data-provider="openai_compatible"]')).toHaveAttribute(
    "data-provider-disabled",
    "true",
  );

  // Re-enable and verify the retained credential still passes the connection test.
  const aiCardAfterReload = page.locator('[data-provider="openai_compatible"]');
  await aiCardAfterReload.getByTestId("provider-openai_compatible-toggle-disabled").click();
  await expect(aiCardAfterReload).toHaveAttribute("data-provider-disabled", "false");
  const testResponsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/openai_compatible/test") &&
      response.request().method() === "POST",
  );
  await aiCardAfterReload.getByRole("button", { name: "Test connection", exact: true }).click();
  const testResponse = await testResponsePromise;
  expect(testResponse.status()).toBe(200);
  await expect(
    page.getByText("OpenAI-compatible connection test succeeded.", {
      exact: true,
    }),
  ).toBeVisible();

  // Data provider disable: Coinbase calls stop and Market Pulse shows an explicit gap.
  const coinbaseCard = page.locator('[data-provider="coinbase"]');
  await expect(coinbaseCard).toBeVisible();
  await coinbaseCard.getByTestId("provider-coinbase-toggle-disabled").click();
  await expect(coinbaseCard).toHaveAttribute("data-provider-disabled", "true");
  await page.getByRole("link", { name: "Market Pulse", exact: true }).click();
  await expect(page.getByTestId("market-pulse-error")).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByTestId("market-pulse-error")).toContainText("disabled");
  await expect(page.getByTestId("market-pulse-card")).toHaveAttribute(
    "data-error-code",
    "provider_disabled",
    { timeout: 20_000 },
  );
  await expect(page.getByTestId("regime-card")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("snapshot-tiles")).toBeVisible({ timeout: 20_000 });

  // Re-enable Coinbase and confirm the deterministic quote feed recovers.
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  const coinbaseCardAgain = page.locator('[data-provider="coinbase"]');
  await coinbaseCardAgain.getByTestId("provider-coinbase-toggle-disabled").click();
  await expect(coinbaseCardAgain).toHaveAttribute("data-provider-disabled", "false");
  await page.getByRole("link", { name: "Market Pulse", exact: true }).click();
  await expect(page.getByTestId("market-pulse-card")).toHaveAttribute(
    "data-status",
    "live",
    { timeout: 20_000 },
  );
  await expect(page.getByTestId("market-pulse-error")).toHaveCount(0);

  // Provider transitions are audited without secrets.
  await page.getByRole("link", { name: "Audit", exact: true }).click();
  await page.getByLabel("Category").selectOption("provider");
  await page.getByTestId("audit-apply-filters").click();
  const auditTable = page.getByTestId("audit-table");
  await expect(auditTable).toContainText("provider.disabled");
  await expect(auditTable).toContainText("provider.enabled");
  const auditText = await auditTable.innerText();
  expect(auditText).not.toContain(CLOUD_SECRET);
  expect(auditText).not.toContain("synthetic");
});
