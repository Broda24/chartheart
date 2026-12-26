import { execFileSync, spawnSync } from "node:child_process";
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
const VIEWPORTS = [
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
] as const;
const THEMES = ["dark", "light"] as const;
type Theme = (typeof THEMES)[number];

interface ApprovalView {
  readonly approval: {
    readonly id: string;
    readonly planId: string;
    readonly runId: string;
    readonly toolCallId: string;
    readonly planHash: string;
    readonly argsHash: string;
    readonly status: string;
    readonly failureCode?: string | null;
    readonly backtestId: string | null;
  };
  readonly backtest: {
    readonly id: string;
    readonly status: string;
    readonly result: {
      readonly metrics: { readonly netProfit: string; readonly finalEquity: string };
      readonly data: { readonly snapshotHash: string; readonly barCount: number };
      readonly trades: readonly unknown[];
    } | null;
  } | null;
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
    composeArgs(["--profile", "pinets", "logs", "--no-color", "app", "worker", "pinets-worker"]),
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

function cleanupQuantState(): void {
  psql(
    "TRUNCATE quant_messages, quant_threads, vault_secrets, provider_configs CASCADE",
  );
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
    origin: baseURL,
    "sec-fetch-site": "same-origin",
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
  await expect(panel).toHaveAttribute("data-model", "chartheart-cloud-model");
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

async function fetchApproval(page: Page, approvalId: string): Promise<ApprovalView> {
  const response = await page.request.get(
    `${baseURL}/api/quant/approvals/${approvalId}`,
  );
  expect(response.status()).toBe(200);
  return (await response.json()) as ApprovalView;
}

async function postDecision(
  page: Page,
  approvalId: string,
  decision: "approve" | "deny",
  csrfToken: string,
  proof: {
    readonly planHash: string;
    readonly argsHash: string;
    readonly runId: string;
    readonly toolCallId: string;
  },
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  const response = await page.request.post(
    `${baseURL}/api/quant/approvals/${approvalId}/${decision}`,
    {
      headers: {
        origin: baseURL,
        "sec-fetch-site": "same-origin",
        "x-csrf-token": csrfToken,
        "content-type": "application/json",
      },
      data: proof,
    },
  );
  return {
    status: response.status(),
    body: (await response.json()) as Record<string, unknown>,
  };
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async () => {
  cleanupQuantState();
  await resetFixture();
});

test.afterAll(() => {
  cleanupQuantState();
});

test("strategy draft -> approval gate -> isolated sandbox backtest -> authoritative chat result and chart trade markers with reload persistence", async ({
  page,
}) => {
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
  await expect(assistant).toContainText("Fixture strategy draft ready for Admin approval");
  const draftReceipt = assistant.locator(
    '[data-testid="quant-tool-receipt"][data-tool-name="pine_draft"]',
  );
  await expect(draftReceipt).toHaveAttribute("data-tool-class", "approval");
  await expect(draftReceipt).toHaveAttribute("data-tool-status", "success");
  await expect(draftReceipt.getByTestId("quant-tool-receipt-error")).toHaveCount(0);
  await expect(
    draftReceipt.getByTestId("quant-tool-receipt-args"),
  ).not.toContainText("strategy.entry");
  const planCard = assistant.getByTestId("quant-strategy-plan-card");
  await expect(planCard).toBeVisible();
  await expect(planCard).toHaveAttribute("data-approval-status", "pending");
  await expect(planCard.getByTestId("quant-strategy-code")).toContainText(
    'strategy("Chartheart EMA Cross"',
  );
  await expect(planCard.getByTestId("quant-strategy-code")).toContainText(
    "strategy.close",
  );
  await expect(planCard.getByTestId("quant-strategy-parameters")).toContainText(
    "fast",
  );
  await expect(planCard.getByTestId("quant-strategy-parameters")).toContainText(
    "21",
  );
  await expect(planCard.getByTestId("quant-strategy-countdown")).toBeVisible();
  await expect(planCard.getByTestId("quant-strategy-approve")).toBeVisible();
  await expect(planCard.getByTestId("quant-strategy-deny")).toBeVisible();
  const approvalId = await planCard.getAttribute("data-approval-id");
  expect(approvalId).toMatch(/^[0-9a-f-]{36}$/i);
  const planHash = await planCard.getAttribute("data-plan-hash");
  expect(planHash).toMatch(/^[0-9a-f]{64}$/);
  await expect(assistant.getByTestId("quant-backtest-card")).toHaveCount(0);
  await expect(page.getByTestId("chart-server-backtest-markers")).toHaveCount(0);

  const approvalBefore = await fetchApproval(page, approvalId!);
  expect(approvalBefore.approval.status).toBe("pending");
  expect(approvalBefore.backtest).toBeNull();
  expect(
    psql(
      `SELECT count(*) FROM quant_backtests WHERE approval_id = '${approvalId}'`,
    ),
  ).toBe("0");
  expect(
    psql(
      `SELECT count(*) FROM jobs WHERE type = 'backtest_run' AND payload->>'approvalId' = '${approvalId}'`,
    ),
  ).toBe("0");
  const requestedAudit = psql(
    `SELECT count(*) FROM audit_events WHERE action = 'quant.approval.requested' AND metadata->>'approvalId' = '${approvalId}' AND metadata->>'planHash' = '${planHash}'`,
  );
  expect(requestedAudit).toBe("1");
  expect(
    psql(
      "SELECT coalesce(bool_or(document::text LIKE '%data-quant-strategy-plan%' AND document::text LIKE '%Chartheart EMA Cross%'), false) FROM quant_messages",
    ),
  ).toBe("t");
  expect(
    psql(
      `SELECT coalesce(bool_or(metadata::text LIKE '%strategy.entry%' OR metadata::text LIKE '%${CLOUD_SECRET}%'), false) FROM audit_events WHERE metadata->>'approvalId' = '${approvalId}' OR metadata->>'runId' = '${approvalBefore.approval.runId}'`,
    ),
  ).toBe("f");

  const csrfToken = await sessionCsrf(page);
  const proof = {
    planHash: approvalBefore.approval.planHash,
    argsHash: approvalBefore.approval.argsHash,
    runId: approvalBefore.approval.runId,
    toolCallId: approvalBefore.approval.toolCallId,
  };
  const mismatched = await postDecision(
    page,
    approvalId!,
    "approve",
    csrfToken,
    { ...proof, planHash: "0".repeat(64) },
  );
  expect(mismatched.status).toBe(403);
  expect(mismatched.body.error).toMatchObject({
    code: "approval_binding_mismatch",
  });
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE action = 'quant.approval.rejected' AND metadata->>'approvalId' = '${approvalId}' AND metadata->>'failureCode' = 'plan_hash_mismatch'`,
    ),
  ).toBe("1");
  expect(
    psql(
      `SELECT count(*) FROM jobs WHERE type = 'backtest_run' AND payload->>'approvalId' = '${approvalId}'`,
    ),
  ).toBe("0");

  await planCard.getByTestId("quant-strategy-approve").click();
  await expect(planCard.getByTestId("quant-strategy-action-error")).toHaveCount(0);
  await expect(planCard).toHaveAttribute(
    "data-approval-status",
    /approved|consumed/,
    { timeout: 20_000 },
  );
  const backtestCard = assistant.getByTestId("quant-backtest-card");
  await expect(backtestCard).toBeVisible({ timeout: 20_000 });
  await expect(backtestCard).toHaveAttribute(
    "data-backtest-status",
    "succeeded",
    { timeout: 60_000 },
  );
  const backtestId = await backtestCard.getAttribute("data-backtest-id");
  expect(backtestId).toMatch(/^[0-9a-f-]{36}$/i);
  const approvalAfter = await fetchApproval(page, approvalId!);
  expect(approvalAfter.approval.status).toBe("consumed");
  expect(approvalAfter.approval.backtestId).toBe(backtestId);
  expect(approvalAfter.backtest?.status).toBe("succeeded");
  const dbBacktestRaw = psql(
    `SELECT result::text FROM quant_backtests WHERE id = '${backtestId}'`,
  );
  const dbBacktest = JSON.parse(dbBacktestRaw) as {
    readonly metrics: {
      readonly netProfit: string;
      readonly finalEquity: string;
      readonly maxDrawdown: { readonly amount: string; readonly percent: number };
      readonly winRate: number | null;
      readonly profitFactor: number | null;
      readonly sharpe: number | null;
      readonly sortino: number | null;
      readonly cagrPercent: number | null;
      readonly winningTrades: number;
      readonly losingTrades: number;
    };
    readonly trades: readonly { readonly id: string; readonly entryPrice: string; readonly exitPrice: string; readonly pnl: string; readonly side: string }[];
    readonly equityCurve: readonly unknown[];
    readonly data: { readonly snapshotHash: string; readonly barCount: number };
    readonly engine: { readonly name: string; readonly version: string; readonly runtime: string };
    readonly warnings: readonly string[];
  };
  expect(dbBacktest.engine).toMatchObject({
    name: "pinets",
    version: "0.13.2",
    runtime: "pinets-broker-emulator",
  });
  expect(dbBacktest.trades.length).toBeGreaterThan(0);
  const storedBacktest = psql(
    `SELECT status || '|' || coalesce(error_code, '') || '|' || request_hash FROM quant_backtests WHERE id = '${backtestId}'`,
  ).split("|");
  expect(storedBacktest[0]).toBe("succeeded");
  expect(storedBacktest[1]).toBe("");
  expect(storedBacktest[2]).toMatch(/^[0-9a-f]{64}$/);
  expect(
    psql(
      `SELECT status || '|' || attempts || '|' || max_attempts FROM jobs WHERE id = '${backtestId}' AND type = 'backtest_run'`,
    ),
  ).toBe("succeeded|1|1");
  const auditActions = psql(
    `SELECT string_agg(DISTINCT action, ',' ORDER BY action) FROM audit_events WHERE metadata->>'backtestId' = '${backtestId}' OR metadata->>'approvalId' = '${approvalId}'`,
  );
  for (const action of [
    "quant.approval.requested",
    "quant.approval.rejected",
    "quant.approval.approved",
    "quant.backtest.queued",
    "quant.backtest.started",
    "quant.backtest.completed",
  ]) {
    expect(auditActions).toContain(action);
  }
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE action = 'quant.backtest.completed' AND metadata->>'backtestId' = '${backtestId}' AND metadata->>'snapshotHash' = '${dbBacktest.data.snapshotHash}' AND metadata->>'engineVersion' = '0.13.2'`,
    ),
  ).toBe("1");

  await expect(backtestCard.getByTestId("quant-backtest-authoritative-note")).toContainText(
    "Authoritative server backtest",
  );
  await expect(backtestCard.getByTestId("quant-backtest-authoritative-note")).toContainText(
    "preview-only",
  );
  await expect(backtestCard.getByTestId("quant-backtest-engine")).toHaveAttribute(
    "data-engine-version",
    "0.13.2",
  );
  await expect(backtestCard.getByTestId("quant-backtest-engine")).toHaveAttribute(
    "data-engine-runtime",
    "pinets-broker-emulator",
  );
  await expect(backtestCard.getByTestId("quant-metric-net-profit")).toHaveAttribute(
    "data-value",
    dbBacktest.metrics.netProfit,
  );
  await expect(backtestCard.getByTestId("quant-metric-final-equity")).toHaveAttribute(
    "data-value",
    dbBacktest.metrics.finalEquity,
  );
  await expect(backtestCard.getByTestId("quant-metric-max-drawdown")).toHaveAttribute(
    "data-amount",
    dbBacktest.metrics.maxDrawdown.amount,
  );
  await expect(backtestCard.getByTestId("quant-metric-sharpe")).toBeVisible();
  await expect(backtestCard.getByTestId("quant-metric-sortino")).toBeVisible();
  await expect(backtestCard.getByTestId("quant-metric-cagr")).toBeVisible();
  await expect(backtestCard.getByTestId("quant-backtest-equity")).toHaveAttribute(
    "data-point-count",
    String(dbBacktest.data.barCount),
  );
  await expect(backtestCard.getByTestId("quant-backtest-snapshot")).toHaveAttribute(
    "data-snapshot-hash",
    dbBacktest.data.snapshotHash,
  );
  await expect(backtestCard.getByTestId("quant-backtest-trade-row")).toHaveCount(
    Math.min(dbBacktest.trades.length, 50),
  );
  await expect(backtestCard.getByTestId("quant-backtest-disclaimer")).toContainText(
    "not investment advice",
  );
  expect(dbBacktest.metrics.winRate).not.toBeNull();
  if (dbBacktest.metrics.losingTrades > 0) {
    expect(dbBacktest.metrics.profitFactor).not.toBeNull();
  } else {
    expect(dbBacktest.metrics.profitFactor).toBeNull();
  }
  expect(dbBacktest.metrics.sharpe).not.toBeNull();
  expect(dbBacktest.metrics.sortino).not.toBeNull();
  expect(dbBacktest.metrics.cagrPercent).not.toBeNull();
  expect(Array.isArray(dbBacktest.warnings)).toBe(true);

  const markerBar = page.getByTestId("chart-server-backtest-markers");
  await expect(markerBar).toBeVisible({ timeout: 20_000 });
  await expect(markerBar.getByTestId("chart-backtest-authoritative-badge")).toContainText(
    "authoritative",
  );
  await expect(markerBar.getByTestId("chart-backtest-not-preview")).toContainText(
    "not Pine preview",
  );
  const markerCount = Number(await markerBar.getAttribute("data-marker-count"));
  expect(markerCount).toBeGreaterThanOrEqual(2);
  const expectedMarkerTrades = Math.min(dbBacktest.trades.length, 120);
  await expect(markerBar.getByTestId("chart-backtest-trade")).toHaveCount(
    expectedMarkerTrades,
  );
  await expect(markerBar.getByTestId("chart-backtest-trade").first()).toHaveAttribute(
    "data-entry-price",
    dbBacktest.trades[0]!.entryPrice,
  );
  await expect(markerBar.getByTestId("chart-backtest-trade").first()).toHaveAttribute(
    "data-trade-side",
    dbBacktest.trades[0]!.side,
  );
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-server-backtest-marker-count",
    String(markerCount),
  );
  const drawingCount = Number(
    await page.getByTestId("vela-workspace").getAttribute("data-drawing-count"),
  );
  expect(drawingCount).toBeGreaterThanOrEqual(markerCount);
  // The opt-in AGPL browser preview stays labelled preview-only and is not
  // auto-loaded or mixed with server backtest markers.
  await expect(page.getByTestId("pinets-addon-label")).toContainText(
    "PineTS preview",
  );
  await expect(page.getByTestId("pinets-addon-iframe")).toHaveCount(0);

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expectNoHorizontalOverflow(page);
      await expect(planCard).toBeVisible();
      await expect(backtestCard).toBeVisible();
      await expect(markerBar).toBeVisible();
    }
  }

  await page.reload();
  await waitForChartReady(page);
  await page.getByTestId("quant-panel-toggle").click();
  await expect(page.getByTestId("quant-panel")).toHaveAttribute(
    "data-state",
    "thread",
  );
  const reloadedAssistant = page.getByTestId("quant-assistant-message").last();
  await expect(reloadedAssistant).toHaveAttribute("data-message-status", "complete");
  const reloadedPlan = reloadedAssistant.getByTestId("quant-strategy-plan-card");
  await expect(reloadedPlan).toHaveAttribute("data-approval-status", "consumed");
  await expect(reloadedPlan.getByTestId("quant-strategy-code")).toContainText(
    'strategy("Chartheart EMA Cross"',
  );
  const reloadedBacktest = reloadedAssistant.getByTestId("quant-backtest-card");
  await expect(reloadedBacktest).toHaveAttribute("data-backtest-status", "succeeded");
  await expect(reloadedBacktest.getByTestId("quant-metric-net-profit")).toHaveAttribute(
    "data-value",
    dbBacktest.metrics.netProfit,
  );
  await expect(page.getByTestId("chart-server-backtest-markers")).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-server-backtest-marker-count",
    String(markerCount),
  );

  await page.goto("/charts?symbol=BTC-USD&timeframe=4h&range=1M");
  await waitForChartReady(page);
  await expect(page.getByTestId("chart-server-backtest-markers")).toHaveCount(0);
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-server-backtest-marker-count",
    "0",
  );
  await page.getByTestId("quant-panel-toggle").click();
  await expect(
    page
      .getByTestId("quant-assistant-message")
      .last()
      .getByTestId("quant-backtest-card"),
  ).toHaveAttribute("data-backtest-status", "succeeded");

  expect((await page.content()).includes(CLOUD_SECRET)).toBe(false);
  const logs = containerLogs();
  expect(logs).not.toContain(CLOUD_SECRET);
  expect(logs).not.toContain("strategy.entry");
  expect(
    psql(
      `SELECT coalesce(bool_or(metadata::text LIKE '%${CLOUD_SECRET}%' OR metadata::text LIKE '%strategy.entry%'), false) FROM audit_events WHERE metadata->>'approvalId' = '${approvalId}' OR metadata->>'backtestId' = '${backtestId}'`,
    ),
  ).toBe("f");
  for (const url of requests) {
    if (url.startsWith("http")) {
      expect(new URL(url).origin).toBe(new URL(baseURL).origin);
    }
  }
  expect(requests.some((url) => url.includes("ai-fixture"))).toBe(false);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("denied, expired and failed approvals never execute and surface clear audited errors", async ({
  page,
}) => {
  test.setTimeout(240_000);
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
    scenario: "strategy-draft",
  });
  await loginThroughUi(page);
  await configureAiProvider(page);
  await openChartsAndQuant(page);

  // 1. Explicit deny: no job, no backtest, no chart markers, reuse rejected.
  await startFreshQuantThread(page);
  await sendPromptAndWait(page, "Draft the strategy and wait for approval.", 1, "complete");
  let assistant = page.getByTestId("quant-assistant-message").last();
  let planCard = assistant.getByTestId("quant-strategy-plan-card");
  await expect(planCard).toBeVisible();
  const deniedApprovalId = await planCard.getAttribute("data-approval-id");
  await planCard.getByTestId("quant-strategy-deny").click();
  await expect(planCard).toHaveAttribute("data-approval-status", "denied", {
    timeout: 20_000,
  });
  await expect(planCard.getByTestId("quant-strategy-denied")).toContainText(
    "No backtest was queued",
  );
  await expect(planCard.getByTestId("quant-strategy-approve")).toHaveCount(0);
  await expect(planCard.getByTestId("quant-strategy-deny")).toHaveCount(0);
  await expect(assistant.getByTestId("quant-backtest-card")).toHaveCount(0);
  await expect(page.getByTestId("chart-server-backtest-markers")).toHaveCount(0);
  const deniedView = await fetchApproval(page, deniedApprovalId!);
  expect(deniedView.approval.status).toBe("denied");
  expect(deniedView.backtest).toBeNull();
  expect(
    psql(
      `SELECT count(*) FROM jobs WHERE type = 'backtest_run' AND payload->>'approvalId' = '${deniedApprovalId}'`,
    ),
  ).toBe("0");
  expect(
    psql(
      `SELECT count(*) FROM quant_backtests WHERE approval_id = '${deniedApprovalId}'`,
    ),
  ).toBe("0");
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE action = 'quant.approval.denied' AND metadata->>'approvalId' = '${deniedApprovalId}'`,
    ),
  ).toBe("1");
  const csrfToken = await sessionCsrf(page);
  const deniedProof = {
    planHash: deniedView.approval.planHash,
    argsHash: deniedView.approval.argsHash,
    runId: deniedView.approval.runId,
    toolCallId: deniedView.approval.toolCallId,
  };
  const replay = await postDecision(
    page,
    deniedApprovalId!,
    "approve",
    csrfToken,
    deniedProof,
  );
  expect(replay.status).toBe(409);
  expect(replay.body.error).toMatchObject({ code: "approval_denied" });

  // 2. Expired approval: approve button fails with a clear expired error,
  // approval becomes expired, no job runs, decision/expiry are audited.
  await startFreshQuantThread(page);
  await sendPromptAndWait(page, "Draft the strategy for expiry coverage.", 1, "complete");
  assistant = page.getByTestId("quant-assistant-message").last();
  planCard = assistant.getByTestId("quant-strategy-plan-card");
  await expect(planCard).toBeVisible();
  const expiredApprovalId = await planCard.getAttribute("data-approval-id");
  psql(
    `UPDATE quant_approvals SET created_at = now() - interval '20 minutes', updated_at = now() - interval '20 minutes', expires_at = now() - interval '10 minutes' WHERE id = '${expiredApprovalId}'`,
  );
  await planCard.getByTestId("quant-strategy-approve").click();
  await expect(planCard.getByTestId("quant-strategy-action-error")).toContainText(
    "expired",
    { timeout: 20_000 },
  );
  await expect(planCard).toHaveAttribute("data-approval-status", "expired", {
    timeout: 20_000,
  });
  await expect(planCard.getByTestId("quant-strategy-expired")).toBeVisible();
  await expect(planCard.getByTestId("quant-strategy-approve")).toHaveCount(0);
  await expect(assistant.getByTestId("quant-backtest-card")).toHaveCount(0);
  expect(
    psql(
      `SELECT count(*) FROM jobs WHERE type = 'backtest_run' AND payload->>'approvalId' = '${expiredApprovalId}'`,
    ),
  ).toBe("0");
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE action = 'quant.approval.expired' AND metadata->>'approvalId' = '${expiredApprovalId}'`,
    ),
  ).toBe("1");
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE action = 'quant.approval.rejected' AND metadata->>'approvalId' = '${expiredApprovalId}' AND metadata->>'failureCode' = 'approval_expired'`,
    ),
  ).toBe("1");

  // 3. Approved script fails inside the isolated sandbox: failed state,
  // clear chat error, failed approval, no chart markers, audited.
  await configureFixture({
    chunkDelayMs: 0,
    chatMode: "ok",
    scenario: "strategy-draft-invalid",
  });
  await startFreshQuantThread(page);
  await sendPromptAndWait(
    page,
    "Draft the invalid fixture strategy for failure coverage.",
    1,
    "complete",
  );
  assistant = page.getByTestId("quant-assistant-message").last();
  planCard = assistant.getByTestId("quant-strategy-plan-card");
  await expect(planCard).toBeVisible();
  const failedApprovalId = await planCard.getAttribute("data-approval-id");
  await planCard.getByTestId("quant-strategy-approve").click();
  const failedCard = assistant.getByTestId("quant-backtest-card");
  await expect(failedCard).toHaveAttribute("data-backtest-status", "failed", {
    timeout: 60_000,
  });
  await expect(failedCard.getByTestId("quant-backtest-error")).toContainText(
    "script_error",
  );
  await expect(failedCard.getByTestId("quant-backtest-error")).toContainText(
    "Pine strategy failed",
  );
  await expect(page.getByTestId("chart-server-backtest-markers")).toHaveCount(0);
  const failedView = await fetchApproval(page, failedApprovalId!);
  expect(failedView.approval.status).toBe("failed");
  expect(failedView.approval.failureCode).toBe("script_error");
  expect(failedView.backtest?.status).toBe("failed");
  const failedBacktestId = failedView.backtest?.id ?? "";
  expect(
    psql(
      `SELECT status || '|' || error_code FROM quant_backtests WHERE id = '${failedBacktestId}'`,
    ),
  ).toBe("failed|script_error");
  const failedAudit = psql(
    `SELECT count(*) FROM audit_events WHERE action = 'quant.backtest.failed' AND metadata->>'backtestId' = '${failedBacktestId}' AND metadata->>'failureCode' = 'script_error'`,
  );
  expect(failedAudit).toBe("1");
  expect(
    psql(
      `SELECT count(*) FROM jobs WHERE id = '${failedBacktestId}' AND status = 'failed' AND attempts = 1 AND max_attempts = 1`,
    ),
  ).toBe("1");

  expect((await page.content()).includes(CLOUD_SECRET)).toBe(false);
  const logs = containerLogs();
  expect(logs).not.toContain(CLOUD_SECRET);
  // The browser logs the expected 410 response when approving an expired
  // request; the UI renders the structured expired error without crashing.
  const unexpectedConsoleErrors = consoleErrors.filter(
    (line) =>
      !/Failed to load resource: the server responded with a status of 410 \(Gone\)/.test(
        line,
      ),
  );
  expect(consoleErrors.length).toBeGreaterThanOrEqual(1);
  expect(unexpectedConsoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
