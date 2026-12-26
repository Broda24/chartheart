import { execFileSync, spawnSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const aiFixtureURL = (
  process.env.E2E_AI_FIXTURE_URL ?? "http://127.0.0.1:18083"
).replace(/\/+$/, "");
const coinbaseFixtureURL = (
  process.env.E2E_COINBASE_FIXTURE_URL ?? "http://127.0.0.1:18080"
).replace(/\/+$/, "");
const macroFixtureURL = (
  process.env.E2E_MACRO_FIXTURE_URL ?? "http://127.0.0.1:18081"
).replace(/\/+$/, "");
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";
const CLOUD_SECRET = "chartheart-e2e-daily-brief-secret-4d8b1e";
const CLOUD_BASE_URL = "http://ai-fixture:8080/v1";
const VIEWPORTS = [
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
] as const;
const THEMES = ["dark", "light"] as const;
type Theme = (typeof THEMES)[number];

interface ApiMacroInput {
  readonly id: string;
  readonly label: string;
  readonly rawValue: string | null;
  readonly status: "available" | "gap";
  readonly sourceId: string;
}

interface ApiMacroGap {
  readonly code: string;
  readonly sourceId: string | null;
  readonly message: string;
}

interface ApiMacroSnapshot {
  readonly status: string;
  readonly score: number | null;
  readonly label: string | null;
  readonly inputs: readonly ApiMacroInput[];
  readonly gaps: readonly ApiMacroGap[];
}

interface ApiSnapshotComponent {
  readonly symbol: string;
  readonly raw: string;
  readonly source: string;
}

interface ApiSnapshotTile {
  readonly id: string;
  readonly label: string;
  readonly state: "ready" | "gap";
  readonly gap: string | null;
  readonly components: readonly ApiSnapshotComponent[];
}

interface ApiMarketSnapshot {
  readonly tiles: readonly ApiSnapshotTile[];
}

interface ApiBriefCitation {
  readonly id: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
}

interface ApiBriefGap {
  readonly code: string;
  readonly sourceId: string | null;
  readonly message: string;
}

interface ApiBrief {
  readonly schemaVersion: number;
  readonly revision: number;
  readonly status: string;
  readonly title: string;
  readonly markdown: string;
  readonly citations: readonly ApiBriefCitation[];
  readonly gaps: readonly ApiBriefGap[];
  readonly snapshot: {
    readonly snapshotHash: string;
    readonly macroScore: number | null;
    readonly macroLabel: string | null;
  };
  readonly run: {
    readonly runId: string;
    readonly provider: string;
    readonly providerLabel: string;
    readonly model: string;
    readonly mode: string;
    readonly local: boolean;
    readonly toolCalls: readonly { readonly toolName: string }[];
  };
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly replacedAt: string | null;
}

interface ApiDailyBriefResponse {
  readonly schemaVersion: number;
  readonly status: "unavailable" | "empty" | "ready";
  readonly reason: string | null;
  readonly snapshot: {
    readonly snapshotHash: string;
    readonly macroScore: number | null;
    readonly macroLabel: string | null;
    readonly macroRuleSetVersion: string;
  } | null;
  readonly brief: ApiBrief | null;
  readonly outcome?: "created" | "replaced" | "existing";
}

interface AiFixtureState {
  readonly config: {
    readonly scenario?: string;
  };
  readonly requests: ReadonlyArray<{
    readonly method: string;
    readonly pathKind: string;
    readonly scenario?: string;
    readonly secretEcho: boolean;
  }>;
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
  baseUrl: string,
  path: string,
  body: Record<string, unknown> = {},
): Promise<void> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200) {
    throw new Error(
      `Fixture control ${path} failed with HTTP ${String(response.status)}`,
    );
  }
}

async function resetFixtures(): Promise<void> {
  await postFixture(aiFixtureURL, "/__fixture/reset");
  await postFixture(coinbaseFixtureURL, "/__fixture/reset");
  await postFixture(macroFixtureURL, "/__fixture/reset");
}

async function configureAiFixture(
  config: Record<string, unknown>,
): Promise<void> {
  await postFixture(aiFixtureURL, "/__fixture/config", config);
}

async function fixtureState(): Promise<AiFixtureState> {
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

function cleanupDailyBriefState(): void {
  psql(
    "TRUNCATE quant_daily_briefs, quant_messages, quant_threads, vault_secrets, provider_configs CASCADE",
  );
  psql("DELETE FROM login_throttles");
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
  const marketHeading = page.getByRole("heading", {
    name: "Market Pulse",
    exact: true,
  });
  await expect(setupHeading.or(loginHeading).or(marketHeading)).toBeVisible();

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
  await expect(marketHeading).toBeVisible();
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

async function fetchJson<T>(
  page: Page,
  path: string,
): Promise<{ readonly status: number; readonly body: T }> {
  const response = await page.request.get(`${baseURL}${path}`);
  return {
    status: response.status(),
    body: (await response.json()) as T,
  };
}

async function waitForMarketPulseReady(page: Page): Promise<void> {
  await expect(page.getByTestId("market-pulse-card")).toHaveAttribute(
    "data-status",
    "live",
    { timeout: 20_000 },
  );
  await expect(page.getByTestId("regime-card")).toHaveAttribute(
    "data-status",
    "partial",
    { timeout: 20_000 },
  );
  await expect(page.getByTestId("snapshot-tiles")).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 20_000 },
  );
  await expect(page.getByTestId("news-calendar")).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 20_000 },
  );
}

async function configureOpenAiProvider(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(
    page.getByRole("heading", { name: "Provider settings", exact: true }),
  ).toBeVisible();
  const cloudCard = page.locator('[data-provider="openai_compatible"]');
  await cloudCard
    .getByLabel("OpenAI-compatible Base URL", { exact: true })
    .fill(CLOUD_BASE_URL);
  await cloudCard
    .getByLabel("OpenAI-compatible API key", { exact: true })
    .fill(CLOUD_SECRET);
  const savePromise = page.waitForResponse(
    (response) =>
      response
        .url()
        .endsWith("/api/settings/providers/openai_compatible/credentials") &&
      response.request().method() === "PUT",
  );
  await cloudCard
    .getByRole("button", { name: "Save credentials", exact: true })
    .click();
  expect((await savePromise).status()).toBe(200);
  const testPromise = page.waitForResponse(
    (response) =>
      response
        .url()
        .endsWith("/api/settings/providers/openai_compatible/test") &&
      response.request().method() === "POST",
  );
  await cloudCard
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  const testResponse = await testPromise;
  expect(testResponse.status()).toBe(200);
  expect(await testResponse.text()).toContain('"outcome":"success"');
  await expect(
    cloudCard.getByTestId("provider-openai_compatible-models"),
  ).toContainText("chartheart-cloud-model");
  await page.getByRole("link", { name: "Market Pulse", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await waitForMarketPulseReady(page);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  cleanupDailyBriefState();
  await resetFixtures();
});

test.beforeEach(async () => {
  cleanupDailyBriefState();
  await resetFixtures();
});

test.afterAll(async () => {
  cleanupDailyBriefState();
  await resetFixtures();
});

test("without an AI provider the Daily Brief shows an explicit unavailable state while Market Pulse stays complete", async ({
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
  await waitForMarketPulseReady(page);

  const brief = page.getByTestId("daily-brief");
  await expect(brief).toHaveAttribute("data-state", "unavailable", {
    timeout: 20_000,
  });
  const unavailable = page.getByTestId("daily-brief-unavailable");
  await expect(unavailable).toBeVisible();
  await expect(unavailable).toContainText("requires a configured AI provider");
  await expect(unavailable).toContainText("No AI provider is configured");
  await expect(unavailable).toContainText("Settings");
  await expect(unavailable).toContainText("Market Pulse");
  await expect(page.getByTestId("daily-brief-settings-link")).toHaveAttribute(
    "href",
    "/settings",
  );
  await expect(page.getByTestId("daily-brief-generate")).toHaveCount(0);
  await expect(page.getByTestId("daily-brief-regenerate")).toHaveCount(0);

  const api = await fetchJson<ApiDailyBriefResponse>(
    page,
    "/api/quant/daily-brief",
  );
  expect(api.status).toBe(200);
  expect(api.body).toMatchObject({
    status: "unavailable",
    snapshot: null,
    brief: null,
  });
  expect(api.body.reason).toContain("Settings");
  expect(psql("SELECT count(*) FROM quant_daily_briefs")).toBe("0");

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expectNoHorizontalOverflow(page);
      await expect(unavailable).toBeVisible();
      await expect(page.getByTestId("regime-card")).toBeVisible();
      await expect(page.getByTestId("snapshot-tiles")).toBeVisible();
    }
  }
  await setTheme(page, "dark");
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  for (const url of requests) {
    if (url.startsWith("http")) {
      expect(new URL(url).origin).toBe(new URL(baseURL).origin);
    }
  }
  expect((await page.content()).includes(CLOUD_SECRET)).toBe(false);
});

test("configured stub model generates, cites, persists, safely renders and replaces the brief for the current snapshot", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const requests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      // The intentional rejected-output check below returns HTTP 422. Chromium
      // may log that expected fetch failure as a resource console message.
      if (
        message
          .text()
          .includes(
            "Failed to load resource: the server responded with a status of 422",
          )
      ) {
        return;
      }
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    requests.push(request.url());
  });

  await configureAiFixture({
    scenario: "daily_brief",
    chunkDelayMs: 500,
    chatMode: "ok",
  });
  await loginThroughUi(page);
  await waitForMarketPulseReady(page);
  await expect(page.getByTestId("daily-brief")).toHaveAttribute(
    "data-state",
    "unavailable",
    { timeout: 20_000 },
  );

  await configureOpenAiProvider(page);
  const briefCard = page.getByTestId("daily-brief");
  await expect(briefCard).toHaveAttribute("data-state", "empty", {
    timeout: 20_000,
  });
  const emptyApi = await fetchJson<ApiDailyBriefResponse>(
    page,
    "/api/quant/daily-brief",
  );
  expect(emptyApi.status).toBe(200);
  expect(emptyApi.body.status).toBe("empty");
  expect(emptyApi.body.snapshot).not.toBeNull();
  const currentSnapshotHash = emptyApi.body.snapshot?.snapshotHash ?? "";
  expect(currentSnapshotHash).toMatch(/^[0-9a-f]{64}$/);

  const macroResponse = await fetchJson<ApiMacroSnapshot>(
    page,
    "/api/macro/regime",
  );
  expect(macroResponse.status).toBe(200);
  const marketResponse = await fetchJson<ApiMarketSnapshot>(
    page,
    "/api/market/snapshot",
  );
  expect(marketResponse.status).toBe(200);
  expect(macroResponse.body.score).toBe(60);
  expect(macroResponse.body.label).toBe("Risk-on");
  await expect(page.getByTestId("regime-score")).toHaveAttribute(
    "data-score",
    "60",
  );
  await expect(page.getByTestId("daily-brief-snapshot")).toContainText(
    "60 / 100 Risk-on",
  );

  const cloudPostsBefore = (await fixtureState()).requests.filter(
    (entry) => entry.method === "POST" && entry.pathKind === "cloud",
  ).length;

  await page.getByTestId("daily-brief-generate").click();
  await expect(page.getByTestId("daily-brief-generating")).toBeVisible();
  await expect(briefCard).toHaveAttribute("data-state", "ready", {
    timeout: 30_000,
  });
  await expect(briefCard).toHaveAttribute("data-last-outcome", "created");
  await expect(page.getByTestId("daily-brief-generating")).toHaveCount(0);

  const createdApi = await fetchJson<ApiDailyBriefResponse>(
    page,
    "/api/quant/daily-brief",
  );
  expect(createdApi.status).toBe(200);
  expect(createdApi.body.status).toBe("ready");
  const createdBrief = createdApi.body.brief;
  if (createdBrief === null) {
    throw new Error("Expected a persisted ready brief");
  }
  expect(createdBrief.revision).toBe(1);
  expect(createdBrief.replacedAt).toBeNull();
  expect(createdBrief.snapshot.snapshotHash).toBe(currentSnapshotHash);
  expect(createdBrief.snapshot.macroScore).toBe(macroResponse.body.score);
  expect(createdBrief.snapshot.macroLabel).toBe(macroResponse.body.label);
  expect(createdBrief.run).toMatchObject({
    provider: "openai_compatible",
    providerLabel: "OpenAI-compatible",
    model: "chartheart-cloud-model",
    mode: "auto",
    local: false,
  });
  expect(createdBrief.run.toolCalls.map((tool) => tool.toolName)).toEqual([
    "macro_regime",
    "market_snapshot",
  ]);
  expect(createdBrief.citations.length).toBeGreaterThan(0);
  expect(createdBrief.gaps.length).toBeGreaterThan(0);
  expect(
    createdBrief.gaps.some(
      (gap) => gap.sourceId === "us_equity_market_data",
    ),
  ).toBe(true);
  expect(createdBrief.markdown).not.toMatch(/<script|javascript:|data:/i);
  expect(createdBrief.markdown).not.toMatch(/99999|forecast/i);

  const markdown = page.getByTestId("daily-brief-markdown");
  await expect(page.getByTestId("daily-brief-headline")).toHaveText(
    createdBrief.title,
  );
  await expect(markdown.locator("h2").first()).toBeVisible();
  await expect(markdown.locator("table").first()).toBeVisible();
  await expect(markdown.locator("ul").first()).toBeVisible();
  await expect(markdown).toContainText("60 (Risk-on)");
  for (const input of macroResponse.body.inputs) {
    await expect(markdown).toContainText(input.label);
    if (input.status === "available" && input.rawValue !== null) {
      await expect(markdown).toContainText(input.rawValue);
    }
  }
  for (const tile of marketResponse.body.tiles) {
    await expect(markdown).toContainText(tile.label);
    if (tile.state === "ready") {
      const primary = tile.components[0];
      if (primary !== undefined) {
        await expect(markdown).toContainText(primary.raw);
      }
    }
  }
  for (const citation of createdBrief.citations) {
    const row = page.getByTestId(`daily-brief-citation-${citation.id}`);
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-source-id", citation.sourceId);
    await expect(row).toContainText(citation.sourceLabel);
  }
  const gapRows = page.getByTestId("daily-brief-gap");
  await expect(gapRows).toHaveCount(createdBrief.gaps.length);
  for (const [index, gap] of createdBrief.gaps.entries()) {
    await expect(gapRows.nth(index)).toHaveAttribute("data-gap-code", gap.code);
    await expect(gapRows.nth(index)).toContainText(gap.message);
  }
  await expect(markdown.locator("script")).toHaveCount(0);
  await expect(page.getByTestId("daily-brief-meta")).toHaveAttribute(
    "data-run-id",
    createdBrief.run.runId,
  );
  await expect(page.getByTestId("daily-brief-meta")).toHaveAttribute(
    "data-revision",
    "1",
  );
  expect(await page.locator("#daily-brief-citation-C1").count()).toBe(
    createdBrief.citations.some((citation) => citation.id === "C1") ? 1 : 0,
  );

  expect(psql("SELECT count(*) FROM quant_daily_briefs")).toBe("1");
  expect(
    psql(
      "SELECT count(*) FROM quant_daily_briefs WHERE revision = 1 AND provider = 'openai_compatible' AND model = 'chartheart-cloud-model' AND status = 'ready'",
    ),
  ).toBe("1");
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE action = 'quant.daily_brief.completed' AND outcome = 'created' AND metadata->>'runId' = '${createdBrief.run.runId}' AND metadata->>'snapshotHash' = '${currentSnapshotHash}' AND metadata->>'revision' = '1' AND metadata->>'model' = 'chartheart-cloud-model' AND metadata->>'mode' = 'auto'`,
    ),
  ).toBe("1");
  expect(
    psql(
      `SELECT coalesce(bool_or(metadata::text LIKE '%${CLOUD_SECRET}%' OR metadata::text LIKE '%${createdBrief.title}%' OR metadata::text LIKE '%Macro-Regime-Score is%'), false) FROM audit_events`,
    ),
  ).toBe("f");
  expect(
    psql(
      `SELECT coalesce(bool_or(document::text LIKE '%${CLOUD_SECRET}%'), false) FROM quant_messages`,
    ),
  ).toBe("f");
  expect((await page.content()).includes(CLOUD_SECRET)).toBe(false);

  const fixtureRequestsAfterCreate = await fixtureState();
  expect(
    fixtureRequestsAfterCreate.requests.filter(
      (entry) => entry.method === "POST" && entry.pathKind === "cloud",
    ).length,
  ).toBe(cloudPostsBefore + 1);
  expect(
    fixtureRequestsAfterCreate.requests.every(
      (entry) => entry.secretEcho === false,
    ),
  ).toBe(true);

  await page.reload();
  await waitForMarketPulseReady(page);
  await expect(page.getByTestId("daily-brief")).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 20_000 },
  );
  await expect(page.getByTestId("daily-brief-headline")).toHaveText(
    createdBrief.title,
  );
  await expect(page.getByTestId("daily-brief-meta")).toHaveAttribute(
    "data-run-id",
    createdBrief.run.runId,
  );
  await expect(page.getByTestId("daily-brief-markdown")).toContainText(
    "60 (Risk-on)",
  );
  expect(
    (await fixtureState()).requests.filter(
      (entry) => entry.method === "POST" && entry.pathKind === "cloud",
    ).length,
  ).toBe(cloudPostsBefore + 1);

  await configureAiFixture({
    scenario: "daily_brief",
    chunkDelayMs: 300,
    chatMode: "ok",
  });
  await page.getByTestId("daily-brief-regenerate").click();
  await expect(page.getByTestId("daily-brief-generating")).toBeVisible();
  await expect(briefCard).toHaveAttribute("data-last-outcome", "replaced", {
    timeout: 30_000,
  });
  const replacedApi = await fetchJson<ApiDailyBriefResponse>(
    page,
    "/api/quant/daily-brief",
  );
  const replacedBrief = replacedApi.body.brief;
  if (replacedBrief === null) {
    throw new Error("Expected a replaced brief");
  }
  expect(replacedBrief.revision).toBe(2);
  expect(replacedBrief.createdAt).toBe(createdBrief.createdAt);
  expect(replacedBrief.replacedAt).not.toBeNull();
  expect(replacedBrief.run.runId).not.toBe(createdBrief.run.runId);
  expect(replacedBrief.snapshot.snapshotHash).toBe(currentSnapshotHash);
  await expect(page.getByTestId("daily-brief-meta")).toHaveAttribute(
    "data-run-id",
    replacedBrief.run.runId,
  );
  await expect(page.getByTestId("daily-brief-meta")).toHaveAttribute(
    "data-revision",
    "2",
  );
  expect(psql("SELECT count(*) FROM quant_daily_briefs")).toBe("1");
  expect(
    psql("SELECT revision FROM quant_daily_briefs WHERE snapshot_hash = '" + currentSnapshotHash + "'"),
  ).toBe("2");
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE action = 'quant.daily_brief.completed' AND outcome = 'replaced' AND metadata->>'runId' = '${replacedBrief.run.runId}' AND metadata->>'revision' = '2'`,
    ),
  ).toBe("1");

  await configureAiFixture({
    scenario: "daily_brief_invalid",
    chunkDelayMs: 0,
    chatMode: "ok",
  });
  const failedBefore = Number(
    psql(
      "SELECT count(*) FROM audit_events WHERE action = 'quant.daily_brief.failed' AND metadata->>'failureCode' = 'validation_rejected'",
    ),
  );
  await page.getByTestId("daily-brief-regenerate").click();
  const actionError = page.getByTestId("daily-brief-action-error");
  await expect(actionError).toBeVisible({ timeout: 30_000 });
  await expect(actionError).toContainText("rejected");
  await expect(actionError).toContainText("not saved or replaced");
  await expect(briefCard).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("daily-brief-meta")).toHaveAttribute(
    "data-run-id",
    replacedBrief.run.runId,
  );
  await expect(page.getByTestId("daily-brief-meta")).toHaveAttribute(
    "data-revision",
    "2",
  );
  await expect(page.getByTestId("daily-brief-markdown")).not.toContainText(
    "99999",
  );
  expect(psql("SELECT count(*) FROM quant_daily_briefs")).toBe("1");
  expect(
    psql("SELECT revision FROM quant_daily_briefs WHERE snapshot_hash = '" + currentSnapshotHash + "'"),
  ).toBe("2");
  expect(
    Number(
      psql(
        "SELECT count(*) FROM audit_events WHERE action = 'quant.daily_brief.failed' AND outcome = 'failed' AND metadata->>'failureCode' = 'validation_rejected'",
      ),
    ),
  ).toBe(failedBefore + 1);
  expect(
    psql(
      "SELECT coalesce(bool_or(metadata::text LIKE '%99999%' OR metadata::text LIKE '%Invalid fixture brief%'), false) FROM audit_events",
    ),
  ).toBe("f");

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expectNoHorizontalOverflow(page);
      await expect(page.getByTestId("daily-brief")).toBeVisible();
      await expect(page.getByTestId("daily-brief-markdown")).toBeVisible();
      await expect(page.getByTestId("daily-brief-citations")).toBeVisible();
      await expect(page.getByTestId("daily-brief-gaps")).toBeVisible();
      await expect(page.getByTestId("daily-brief-headline")).toBeVisible();
    }
  }
  await setTheme(page, "dark");
  expect((await page.content()).includes(CLOUD_SECRET)).toBe(false);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  for (const url of requests) {
    if (url.startsWith("http")) {
      expect(new URL(url).origin).toBe(new URL(baseURL).origin);
    }
  }
  expect(requests.some((url) => url.includes("ai-fixture"))).toBe(false);
  const logs = containerLogs();
  expect(logs.includes(CLOUD_SECRET)).toBe(false);
  expect(logs.includes("Invalid fixture brief")).toBe(false);
  expect(logs.includes("99999 will rise")).toBe(false);
});
