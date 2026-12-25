import { execFileSync } from "node:child_process";
import { expect, test, type Page, type Response } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const fixtureURL = (
  process.env.E2E_COINBASE_FIXTURE_URL ?? "http://127.0.0.1:18080"
).replace(/\/+$/, "");
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";

interface FixtureChartBar {
  readonly timestampMs: number;
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly volume: string;
}

interface FixtureChart {
  readonly symbol: string;
  readonly name?: string;
  readonly timeframe: string;
  readonly range?: string;
  readonly source: string;
  readonly sourceLabel: string;
  readonly venue: string;
  readonly delayTier: string;
  readonly precision?: number;
  readonly currency?: string;
  readonly bars: readonly FixtureChartBar[];
}

interface ApiChart extends FixtureChart {
  readonly status: "ready" | "empty";
  readonly name: string;
  readonly assetClass: string;
  readonly freshness: string;
  readonly precision: number;
  readonly currency: string;
  readonly tickSize: string;
  readonly aggregation: {
    readonly aggregated: boolean;
    readonly sourceTimeframe: string;
    readonly providerGranularitySeconds: number | null;
    readonly label: string;
  };
  readonly coverage: {
    readonly rangePreset: string | null;
    readonly requestedBars: number;
    readonly returnedBars: number;
    readonly truncated: boolean;
    readonly earliestTimestampMs: number | null;
    readonly latestTimestampMs: number | null;
  };
  readonly asOf: string | null;
  readonly fetchedAt: string | null;
  readonly staleAfterMs: number;
  readonly snapshotId: string | null;
  readonly snapshotHash: string | null;
  readonly error: unknown;
  readonly bars: readonly FixtureChartBar[];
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

function cleanupAlpacaState(): void {
  psql("DELETE FROM vault_secrets WHERE provider = 'alpaca'");
  psql("DELETE FROM provider_configs WHERE provider = 'alpaca'");
  psql("DELETE FROM chart_layouts");
  psql("DELETE FROM chart_workspaces");
  psql("DELETE FROM login_throttles");
}

function appLogs(): string {
  return execFileSync(
    "docker",
    composeArgs(["logs", "--no-color", "app"]),
    { cwd: process.cwd(), encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
}

function formatUtcTimestamp(timestampMs: number): string {
  return `${new Date(timestampMs)
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, "")} UTC`;
}

function formatFixtureUsd(value: string): string {
  const [integerPart = "0", fractionPart = ""] = value.split(".");
  const grouped = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${grouped}.${fractionPart.padEnd(2, "0")}`;
}

async function postFixture(
  path: string,
  body: Record<string, unknown> = {},
): Promise<unknown> {
  const response = await fetch(`${fixtureURL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  if (response.status !== 200) {
    throw new Error(
      `fixture control ${path} failed with HTTP ${String(response.status)}: ${text.slice(0, 200)}`,
    );
  }
  return text.length > 0 ? (JSON.parse(text) as unknown) : {};
}

async function resetFixture(): Promise<void> {
  await postFixture("/__fixture/reset");
}

async function fetchFixtureChart(
  symbol: string,
  timeframe: string,
  range: string,
): Promise<FixtureChart> {
  const params = new URLSearchParams({ symbol, timeframe, range });
  const response = await fetch(
    `${fixtureURL}/__fixture/chart?${params.toString()}`,
    { signal: AbortSignal.timeout(10_000) },
  );
  if (response.status !== 200) {
    throw new Error(
      `fixture chart ${symbol} ${timeframe} ${range} failed with HTTP ${String(response.status)}`,
    );
  }
  return (await response.json()) as FixtureChart;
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
      throw new Error(`E2E login failed with HTTP ${response.status()}`);
    }
  }
  await expect(page).toHaveURL(/\/$/);
  await expect(marketHeading).toBeVisible();
}

async function saveAlpacaCredentialsThroughUi(
  page: Page,
  key: string,
  secret: string,
): Promise<void> {
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(
    page.getByRole("heading", { name: "Provider settings", exact: true }),
  ).toBeVisible();
  const card = page.locator('[data-provider="alpaca"]');
  await expect(card).toBeVisible();
  await card
    .getByLabel("Alpaca API key ID", { exact: true })
    .fill(key);
  await card
    .getByLabel("Alpaca API secret", { exact: true })
    .fill(secret);
  const responsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/alpaca/credentials") &&
      response.request().method() === "PUT",
  );
  await card
    .getByRole("button", {
      name: /^(Save credentials|Replace credentials)$/,
    })
    .click();
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  const bodyText = await response.text();
  expect(bodyText).not.toContain(key);
  expect(bodyText).not.toContain(secret);
  await expect(card).toHaveAttribute("data-provider-state", "configured");
}

async function sessionCsrfToken(page: Page): Promise<string> {
  const response = await page.request.get(`${baseURL}/api/auth/session`);
  expect(response.status()).toBe(200);
  const body = (await response.json()) as { readonly csrfToken?: string };
  if (typeof body.csrfToken !== "string" || body.csrfToken.length === 0) {
    throw new Error("E2E session has no CSRF token");
  }
  return body.csrfToken;
}

async function saveAlpacaCredentialsThroughApi(
  page: Page,
  key: string,
  secret: string,
): Promise<void> {
  const csrf = await sessionCsrfToken(page);
  const response = await page.request.put(
    `${baseURL}/api/settings/providers/alpaca/credentials`,
    {
      headers: {
        origin: baseURL,
        "sec-fetch-site": "same-origin",
        "x-csrf-token": csrf,
      },
      data: { credentials: { api_key: key, api_secret: secret } },
    },
  );
  expect(response.status()).toBe(200);
  const text = await response.text();
  expect(text).not.toContain(key);
  expect(text).not.toContain(secret);
}

function barsResponsePromise(
  page: Page,
  symbol: string,
  timeframe: string,
  range: string,
): Promise<ApiChart> {
  return page
    .waitForResponse(
      (response) => {
        if (response.request().method() !== "GET") {
          return false;
        }
        try {
          const url = new URL(response.url());
          return (
            url.pathname === "/api/market/chart/bars" &&
            url.searchParams.get("symbol") === symbol &&
            url.searchParams.get("timeframe") === timeframe &&
            url.searchParams.get("range") === range
          );
        } catch {
          return false;
        }
      },
      { timeout: 30_000 },
    )
    .then(async (response) => {
      expect(response.status()).toBe(200);
      return (await response.json()) as ApiChart;
    });
}

async function waitForStreamLive(page: Page): Promise<void> {
  const workspace = page.getByTestId("chart-workspace");
  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-stream-state",
    "live",
    { timeout: 20_000 },
  );
  await expect(workspace).toHaveAttribute("data-stream-state", "live", {
    timeout: 20_000,
  });
  await expect
    .poll(async () => await workspace.getAttribute("data-stream-update-id"), {
      timeout: 20_000,
    })
    .toMatch(/^sha256:[0-9a-f]{64}$/);
}

async function expectChartLegendMatchesApi(
  page: Page,
  api: ApiChart,
): Promise<void> {
  const workspace = page.getByTestId("chart-workspace");
  const lastBar = api.bars[api.bars.length - 1];
  if (lastBar === undefined) {
    throw new Error("API chart response has no bars");
  }
  await expect(workspace).toHaveAttribute("data-chart-state", "ready", {
    timeout: 30_000,
  });
  await expect(workspace).toHaveAttribute("data-symbol", api.symbol);
  await expect(workspace).toHaveAttribute("data-timeframe", api.timeframe);
  await expect(workspace).toHaveAttribute(
    "data-range",
    api.coverage.rangePreset ?? "",
  );
  await expect(workspace).toHaveAttribute(
    "data-bar-count",
    String(api.bars.length),
  );
  await expect(workspace).toHaveAttribute("data-last-price", lastBar.close);
  await expect(workspace).toHaveAttribute(
    "data-last-timestamp",
    String(lastBar.timestampMs),
  );
  await expect(workspace).toHaveAttribute(
    "data-snapshot-id",
    api.snapshotId ?? "",
  );
  await expect(workspace).toHaveAttribute("data-venue", api.venue);
  await expect(workspace).toHaveAttribute("data-source", api.source);
  await expect(workspace).toHaveAttribute(
    "data-source-label",
    api.sourceLabel,
  );
  await expect(workspace).toHaveAttribute("data-delay-tier", api.delayTier);
  await expect(workspace).toHaveAttribute(
    "data-aggregated",
    String(api.aggregation.aggregated),
  );
  await expect(workspace).toHaveAttribute(
    "data-aggregation",
    api.aggregation.label,
  );
  await expect(workspace).toHaveAttribute(
    "data-source-timeframe",
    api.aggregation.sourceTimeframe,
  );
  await expect(workspace).toHaveAttribute(
    "data-requested-bars",
    String(api.coverage.requestedBars),
  );
  await expect(workspace).toHaveAttribute(
    "data-returned-bars",
    String(api.coverage.returnedBars),
  );
  await expect(workspace).toHaveAttribute(
    "data-truncated",
    String(api.coverage.truncated),
  );

  await expect(page.getByTestId("chart-legend-symbol")).toHaveText(api.symbol);
  await expect(page.getByTestId("chart-legend-name")).toHaveText(api.name);
  await expect(page.getByTestId("chart-legend-timeframe")).toHaveText(
    api.timeframe,
  );
  await expect(page.getByTestId("chart-legend-venue")).toHaveText(api.venue);
  await expect(page.getByTestId("chart-legend-source")).toHaveText(
    api.sourceLabel,
  );
  await expect(page.getByTestId("chart-legend-aggregation")).toHaveText(
    api.aggregation.label,
  );
  const rangeBadge = page.getByTestId("chart-legend-range");
  await expect(rangeBadge).toHaveAttribute(
    "data-range",
    api.coverage.rangePreset ?? "",
  );
  await expect(rangeBadge).toContainText(api.coverage.rangePreset ?? "");
  await expect(rangeBadge).toContainText(`${api.coverage.returnedBars} bars`);
  await expect(page.getByTestId("chart-legend-price")).toHaveAttribute(
    "data-price",
    lastBar.close,
  );
  await expect(page.getByTestId("chart-legend-price")).toHaveText(
    formatFixtureUsd(lastBar.close),
  );
  const lastBarElement = page.getByTestId("chart-legend-last-bar");
  await expect(lastBarElement).toHaveAttribute("data-open", lastBar.open);
  await expect(lastBarElement).toHaveAttribute("data-high", lastBar.high);
  await expect(lastBarElement).toHaveAttribute("data-low", lastBar.low);
  await expect(lastBarElement).toHaveAttribute("data-close", lastBar.close);
  await expect(lastBarElement).toHaveAttribute("data-volume", lastBar.volume);
  await expect(lastBarElement).toHaveAttribute(
    "data-timestamp",
    String(lastBar.timestampMs),
  );
  await expect(lastBarElement).toContainText(
    `C ${formatFixtureUsd(lastBar.close)}`,
  );
  await expect(page.getByTestId("chart-legend-bars")).toHaveText(
    `${String(api.bars.length)} bars`,
  );
  await expect(page.getByTestId("chart-legend-as-of")).toHaveText(
    formatUtcTimestamp(lastBar.timestampMs),
  );
  await expect(page.getByTestId("chart-legend-freshness")).toHaveAttribute(
    "data-freshness",
    api.freshness,
  );
  await expect(page.getByTestId("chart-legend-delay")).toHaveAttribute(
    "data-delay-tier",
    api.delayTier,
  );
  const dataAttribution = page.getByTestId("chart-data-attribution");
  await expect(dataAttribution).toContainText(`Data: ${api.sourceLabel}`);
  await expect(dataAttribution).toContainText(`${api.venue} venue`);
  await expect(dataAttribution).toContainText(api.symbol);
}

function expectContiguousBars(
  bars: readonly FixtureChartBar[],
  stepMs: number,
): void {
  expect(bars.length).toBeGreaterThan(0);
  for (let index = 1; index < bars.length; index += 1) {
    const previous = bars[index - 1];
    const current = bars[index];
    if (previous === undefined || current === undefined) {
      throw new Error("Missing bar while checking contiguity");
    }
    expect(current.timestampMs - previous.timestampMs).toBe(stepMs);
  }
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await resetFixture();
});

test.beforeEach(async () => {
  await resetFixture();
  cleanupAlpacaState();
});

test.afterAll(() => {
  cleanupAlpacaState();
});

test("missing/invalid Alpaca keys show Settings gaps; valid key renders AAPL/SPY history with fixture values and search switches markets in place", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const documentRequests: string[] = [];
  const requestUrls: string[] = [];
  const nonSettingsRequestBodies: string[] = [];
  const capturedResponses: Array<{ readonly url: string; readonly text: string }> = [];
  const responseReads: Array<Promise<void>> = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    requestUrls.push(request.url());
    if (!request.url().includes("/api/settings/providers/")) {
      const body = request.postData();
      if (body !== null) {
        nonSettingsRequestBodies.push(body);
      }
    }
    if (request.resourceType() === "document") {
      documentRequests.push(request.url());
    }
  });
  page.on("response", (response: Response) => {
    const url = response.url();
    if (
      url.startsWith(`${baseURL}/api/`) &&
      !url.includes("/api/settings/providers/") &&
      !url.includes("/api/market/chart/stream")
    ) {
      responseReads.push(
        response
          .text()
          .then((text) => {
            capturedResponses.push({ url, text });
          })
          .catch(() => undefined),
      );
    }
  });

  const invalidKey = `invalid-alpaca-e2e-key-${Date.now()}`;
  const invalidSecret = `invalid-alpaca-e2e-secret-${Date.now()}`;
  const validKey = `synthetic-alpaca-e2e-key-${Date.now()}`;
  const validSecret = `synthetic-alpaca-e2e-secret-${Date.now()}`;

  await loginThroughUi(page);

  // Missing key: explicit Settings gap, never fake bars.
  await page.goto("/charts?symbol=AAPL&timeframe=1h&range=1M");
  const missingPanel = page.getByTestId("chart-workspace-error");
  await expect(missingPanel).toBeVisible({ timeout: 20_000 });
  await expect(missingPanel).toContainText(
    "Alpaca API key ID and API secret are not configured",
  );
  await expect(missingPanel).toContainText("Alpaca BYOK credentials in Settings");
  await expect(page.getByTestId("chart-settings-link")).toBeVisible();
  await expect(page.getByTestId("chart-settings-link")).toHaveAttribute(
    "href",
    "/settings",
  );
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-settings-gap",
    "true",
  );
  await expect(page.getByTestId("chart-legend")).toHaveCount(0);

  // Search lists US equities with metadata and provider gap before a key exists.
  const searchInput = page.getByTestId("chart-symbol-search-input");
  await searchInput.fill("aapl");
  const aaplOption = page.locator(
    '[data-testid="chart-symbol-result"][data-symbol="AAPL"]',
  );
  await expect(aaplOption).toBeVisible({ timeout: 10_000 });
  await expect(aaplOption).toHaveAttribute("data-venue", "Alpaca");
  await expect(aaplOption).toHaveAttribute("data-asset-class", "us_equity");
  await expect(aaplOption).toHaveAttribute("data-source", "alpaca");
  await expect(page.getByTestId("chart-symbol-search-gap")).toContainText(
    "Alpaca unavailable",
  );
  await expect(page.getByTestId("chart-symbol-search-gap")).toContainText(
    "Alpaca API key ID and API secret are not configured",
  );

  // Invalid key stored in Settings: explicit invalid-credential gap and Settings link.
  await saveAlpacaCredentialsThroughUi(page, invalidKey, invalidSecret);
  await page.getByRole("link", { name: "Charts", exact: true }).click();
  await expect(page).toHaveURL(/\/charts$/);
  await page.goto("/charts?symbol=AAPL&timeframe=1h&range=1M");
  const invalidPanel = page.getByTestId("chart-workspace-error");
  await expect(invalidPanel).toBeVisible({ timeout: 20_000 });
  await expect(invalidPanel).toContainText(
    "Alpaca rejected the configured credentials",
  );
  await expect(invalidPanel).toContainText("Alpaca BYOK credentials in Settings");
  await expect(page.getByTestId("chart-settings-link")).toBeVisible();
  await expect(page.getByTestId("chart-legend")).toHaveCount(0);

  // Replace with a valid fixture key through the Settings UI.
  await saveAlpacaCredentialsThroughUi(page, validKey, validSecret);
  await page.getByRole("link", { name: "Charts", exact: true }).click();
  const workspace = page.getByTestId("chart-workspace");
  await expect(workspace).toHaveAttribute("data-chart-state", "ready", {
    timeout: 30_000,
  });
  await waitForStreamLive(page);
  await page.evaluate(() => {
    (globalThis as unknown as { __chartheartAlpacaMarker?: string })
      .__chartheartAlpacaMarker = "kept-without-reload";
  });
  documentRequests.length = 0;

  // Switch from Coinbase BTC-USD to Alpaca AAPL in place via symbol search.
  const aaplPromise = barsResponsePromise(page, "AAPL", "1h", "1M");
  await searchInput.fill("aapl");
  await expect(aaplOption).toBeVisible({ timeout: 10_000 });
  await expect(aaplOption).toHaveAttribute("data-venue", "Alpaca");
  await aaplOption.click();
  const aaplApi = await aaplPromise;
  expect(aaplApi).toMatchObject({
    status: "ready",
    symbol: "AAPL",
    name: "Apple",
    assetClass: "us_equity",
    timeframe: "1h",
    precision: 2,
    currency: "USD",
    tickSize: "0.01",
    source: "alpaca",
    sourceLabel: "Alpaca IEX",
    venue: "Alpaca",
    delayTier: "real-time",
    freshness: "live",
    error: null,
    aggregation: {
      aggregated: false,
      sourceTimeframe: "1h",
      providerGranularitySeconds: 3_600,
      label: "Alpaca IEX 1h bars",
    },
    coverage: {
      rangePreset: "1M",
      requestedBars: 720,
      returnedBars: 720,
      truncated: false,
    },
  });
  expect(aaplApi.bars).toHaveLength(720);
  const aaplFixture = await fetchFixtureChart("AAPL", "1h", "1M");
  expect(aaplApi.bars).toEqual(aaplFixture.bars);
  expectContiguousBars(aaplApi.bars, 3_600_000);
  expect(aaplApi.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
  await expectChartLegendMatchesApi(page, aaplApi);
  await expect(page.getByTestId("chart-legend-venue")).toHaveText("Alpaca");
  await expect(page.getByTestId("chart-legend-source")).toHaveText(
    "Alpaca IEX",
  );
  await expect(page.getByTestId("chart-legend-price")).toHaveText("$228.60");
  await expect(page.getByTestId("chart-legend-delay")).toHaveText("Real-time");
  await expect(page).toHaveURL(
    /\/charts\?symbol=AAPL&timeframe=1h&range=1M$/,
  );
  await waitForStreamLive(page);
  await expect(page.getByTestId("chart-timeframe-select")).toHaveAttribute(
    "data-provider",
    "alpaca",
  );
  await expect(
    page.locator('#chart-timeframe-select option[value="4h"]'),
  ).toBeDisabled();
  await expect(
    page.locator('#chart-timeframe-select option[value="1d"]'),
  ).toBeEnabled();

  // Search migrated symbol search returns Alpaca metadata and both providers.
  const searchApi = await page.request.get(
    `${baseURL}/api/market/chart/symbols?query=spy&limit=5`,
  );
  expect(searchApi.status()).toBe(200);
  interface SearchResponse {
    readonly source: string;
    readonly venue: string;
    readonly providers: ReadonlyArray<{
      readonly id: string;
      readonly state: string;
    }>;
    readonly symbols: ReadonlyArray<Record<string, unknown>>;
  }
  const searchBody = (await searchApi.json()) as SearchResponse;
  expect(searchBody).toMatchObject({
    source: "alpaca",
    venue: "Alpaca",
    providers: [
      { id: "coinbase", state: "ready" },
      { id: "alpaca", state: "ready" },
    ],
  });
  expect(searchBody.symbols[0]).toMatchObject({
    symbol: "SPY",
    assetClass: "us_etf",
    source: "alpaca",
    precision: 2,
    tickSize: "0.01",
    supportedTimeframes: ["5m", "15m", "1h", "1d"],
  });

  // Switch to SPY, verify 1h history and daily 3M history.
  const spyPromise = barsResponsePromise(page, "SPY", "1h", "1M");
  await searchInput.fill("spy");
  const spyOption = page.locator(
    '[data-testid="chart-symbol-result"][data-symbol="SPY"]',
  );
  await expect(spyOption).toBeVisible({ timeout: 10_000 });
  await expect(spyOption).toHaveAttribute("data-asset-class", "us_etf");
  await spyOption.click();
  const spyApi = await spyPromise;
  expect(spyApi).toMatchObject({
    symbol: "SPY",
    name: "SPDR S&P 500 ETF Trust",
    assetClass: "us_etf",
    source: "alpaca",
    venue: "Alpaca",
    sourceLabel: "Alpaca IEX",
    delayTier: "real-time",
  });
  expect(spyApi.bars).toEqual(
    (await fetchFixtureChart("SPY", "1h", "1M")).bars,
  );
  await expectChartLegendMatchesApi(page, spyApi);
  await waitForStreamLive(page);

  const dailyOneMonthPromise = barsResponsePromise(page, "SPY", "1d", "1M");
  await page.getByTestId("chart-timeframe-select").selectOption("1d");
  const dailyOneMonth = await dailyOneMonthPromise;
  expect(dailyOneMonth).toMatchObject({
    symbol: "SPY",
    timeframe: "1d",
    source: "alpaca",
    aggregation: {
      aggregated: false,
      sourceTimeframe: "1d",
      providerGranularitySeconds: 86_400,
      label: "Alpaca IEX 1d bars",
    },
    coverage: { rangePreset: "1M", requestedBars: 30, returnedBars: 30 },
  });
  expect(dailyOneMonth.bars).toEqual(
    (await fetchFixtureChart("SPY", "1d", "1M")).bars,
  );
  expectContiguousBars(dailyOneMonth.bars, 86_400_000);
  await expectChartLegendMatchesApi(page, dailyOneMonth);

  const dailyThreeMonthPromise = barsResponsePromise(page, "SPY", "1d", "3M");
  await page.getByTestId("chart-range-3M").click();
  const dailyThreeMonth = await dailyThreeMonthPromise;
  expect(dailyThreeMonth).toMatchObject({
    symbol: "SPY",
    timeframe: "1d",
    source: "alpaca",
    coverage: { rangePreset: "3M", requestedBars: 90, returnedBars: 90 },
  });
  expect(dailyThreeMonth.bars).toEqual(
    (await fetchFixtureChart("SPY", "1d", "3M")).bars,
  );
  expect(dailyThreeMonth.bars.at(-1)?.close).toBe("594.50");
  await expectChartLegendMatchesApi(page, dailyThreeMonth);
  await expect(page).toHaveURL(
    /\/charts\?symbol=SPY&timeframe=1d&range=3M$/,
  );
  await waitForStreamLive(page);

  // Switch back to Coinbase BTC-USD in place.
  const btcPromise = barsResponsePromise(page, "BTC-USD", "1d", "3M");
  await searchInput.fill("btc");
  const btcOption = page.locator(
    '[data-testid="chart-symbol-result"][data-symbol="BTC-USD"]',
  );
  await expect(btcOption).toBeVisible({ timeout: 10_000 });
  await expect(btcOption).toHaveAttribute("data-venue", "Coinbase");
  await btcOption.click();
  const btcApi = await btcPromise;
  expect(btcApi).toMatchObject({
    symbol: "BTC-USD",
    source: "coinbase",
    venue: "Coinbase",
    sourceLabel: "Coinbase",
  });
  await expectChartLegendMatchesApi(page, btcApi);
  await waitForStreamLive(page);

  expect(
    await page.evaluate(
      () =>
        (globalThis as unknown as { __chartheartAlpacaMarker?: string })
          .__chartheartAlpacaMarker,
    ),
  ).toBe("kept-without-reload");
  expect(documentRequests).toHaveLength(0);

  await Promise.all(responseReads);
  const protectedSecrets = [invalidKey, invalidSecret, validKey, validSecret];
  const dom = await page.content();
  const logs = appLogs();
  for (const secret of protectedSecrets) {
    expect(dom).not.toContain(secret);
    expect(logs).not.toContain(secret);
    expect(requestUrls.some((url) => url.includes(secret))).toBe(false);
    expect(
      nonSettingsRequestBodies.some((body) => body.includes(secret)),
    ).toBe(false);
    for (const response of capturedResponses) {
      expect(response.text, `response ${response.url}`).not.toContain(secret);
    }
  }
  expect(requestUrls.some((url) => /coinbase\.com|alpaca\.markets/i.test(url))).toBe(
    false,
  );
  const unexpectedConsoleErrors = consoleErrors.filter(
    (line) =>
      !/Failed to load resource: the server responded with a status of (409|502|503)/.test(
        line,
      ),
  );
  expect(unexpectedConsoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("AAPL live stream updates without reload; rate limits, stale/reconnect and unsupported states are explicit", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const documentRequests: string[] = [];
  const requestUrls: string[] = [];
  const nonSettingsRequestBodies: string[] = [];
  const capturedResponses: Array<{ readonly url: string; readonly text: string }> = [];
  const responseReads: Array<Promise<void>> = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    requestUrls.push(request.url());
    if (!request.url().includes("/api/settings/providers/")) {
      const body = request.postData();
      if (body !== null) {
        nonSettingsRequestBodies.push(body);
      }
    }
    if (request.resourceType() === "document") {
      documentRequests.push(request.url());
    }
  });
  page.on("response", (response: Response) => {
    const url = response.url();
    if (
      url.startsWith(`${baseURL}/api/`) &&
      !url.includes("/api/settings/providers/") &&
      !url.includes("/api/market/chart/stream")
    ) {
      responseReads.push(
        response
          .text()
          .then((text) => {
            capturedResponses.push({ url, text });
          })
          .catch(() => undefined),
      );
    }
  });

  const key = `synthetic-alpaca-live-key-${Date.now()}`;
  const secret = `synthetic-alpaca-live-secret-${Date.now()}`;
  await loginThroughUi(page);
  await saveAlpacaCredentialsThroughApi(page, key, secret);

  const initialPromise = barsResponsePromise(page, "AAPL", "1h", "1M");
  await page.goto("/charts?symbol=AAPL&timeframe=1h&range=1M");
  const initialApi = await initialPromise;
  const workspace = page.getByTestId("chart-workspace");
  await expectChartLegendMatchesApi(page, initialApi);
  await waitForStreamLive(page);
  await page.evaluate(() => {
    (globalThis as unknown as { __chartheartLiveMarker?: string })
      .__chartheartLiveMarker = "kept-without-reload";
  });
  documentRequests.length = 0;

  const initialLast = initialApi.bars.at(-1);
  if (initialLast === undefined) {
    throw new Error("Initial Alpaca chart had no bars");
  }
  await expect(workspace).toHaveAttribute("data-bar-count", "720");
  await expect(page.getByTestId("chart-legend-price")).toHaveAttribute(
    "data-price",
    initialLast.close,
  );

  // Tick the forming Alpaca candle: DOM updates without reload.
  await postFixture("/__fixture/chart/tick", {
    symbol: "AAPL",
    granularity: 3600,
    close: "231.45",
  });
  await expect(page.getByTestId("chart-legend-price")).toHaveAttribute(
    "data-price",
    "231.45",
    { timeout: 15_000 },
  );
  await expect(page.getByTestId("chart-legend-price")).toHaveText("$231.45");
  await expect(workspace).toHaveAttribute("data-last-price", "231.45");
  await expect(workspace).toHaveAttribute("data-bar-count", "720");
  await expect(workspace).toHaveAttribute("data-freshness", "live");
  await expect(page.getByTestId("chart-legend-last-bar")).toHaveAttribute(
    "data-close",
    "231.45",
  );

  // Append a new Alpaca bar: bar count increases and legend follows.
  await postFixture("/__fixture/chart/append", {
    symbol: "AAPL",
    granularity: 3600,
  });
  await expect(workspace).toHaveAttribute("data-bar-count", "721", {
    timeout: 15_000,
  });
  await expect(page.getByTestId("chart-legend-bars")).toHaveText("721 bars");
  const appendedFixture = await fetchFixtureChart("AAPL", "1h", "1M");
  const appendedLast = appendedFixture.bars.at(-1);
  if (appendedLast === undefined) {
    throw new Error("Appended fixture chart had no bars");
  }
  expect(appendedLast.timestampMs).toBe(initialLast.timestampMs + 3_600_000);
  await expect(workspace).toHaveAttribute(
    "data-last-timestamp",
    String(appendedLast.timestampMs),
  );
  await expect(workspace).toHaveAttribute("data-last-price", appendedLast.close);
  await expect(page.getByTestId("chart-legend-price")).toHaveText(
    formatFixtureUsd(appendedLast.close),
  );
  await expect(page.getByTestId("chart-legend-as-of")).toHaveText(
    formatUtcTimestamp(appendedLast.timestampMs),
  );
  expect(
    await page.evaluate(
      () =>
        (globalThis as unknown as { __chartheartLiveMarker?: string })
          .__chartheartLiveMarker,
    ),
  ).toBe("kept-without-reload");
  expect(documentRequests).toHaveLength(0);

  // Rate limit: cached bars stay labelled stale, direct API returns 429 with Retry-After.
  await postFixture("/__fixture/state", { alpacaMode: "rate_limited" });
  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-stream-state",
    "stale",
    { timeout: 15_000 },
  );
  await expect(workspace).toHaveAttribute("data-freshness", "stale");
  await expect(page.getByTestId("chart-legend-freshness")).toHaveText("Stale");
  const staleNote = page.getByTestId("chart-stale-note");
  await expect(staleNote).toBeVisible();
  await expect(staleNote).toContainText("not live");
  await expect(staleNote).toContainText("rate-limited");
  await expect(workspace).toHaveAttribute("data-bar-count", "721");
  await expect(workspace).toHaveAttribute("data-last-price", appendedLast.close);

  const limitedResponse = await page.request.get(
    `${baseURL}/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1W`,
  );
  expect(limitedResponse.status()).toBe(429);
  expect(limitedResponse.headers()["retry-after"]).toBe("5");
  expect(await limitedResponse.json()).toMatchObject({
    error: {
      code: "rate_limited",
      reason: "rate_limited",
      retryable: true,
      retryAfterSeconds: 5,
    },
  });

  await postFixture("/__fixture/state", { alpacaMode: "valid" });
  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-stream-state",
    "live",
    { timeout: 20_000 },
  );
  await expect(workspace).toHaveAttribute("data-freshness", "live", {
    timeout: 20_000,
  });
  await expect(page.getByTestId("chart-stale-note")).toHaveCount(0);

  // Malformed payload rejection: stale UI, safe 502, marker never rendered.
  await postFixture("/__fixture/state", { alpacaMode: "malformed" });
  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-stream-state",
    "stale",
    { timeout: 15_000 },
  );
  await expect(page.getByTestId("chart-stale-note")).toContainText(
    "malformed",
  );
  const malformedResponse = await page.request.get(
    `${baseURL}/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1D`,
  );
  expect(malformedResponse.status()).toBe(502);
  const malformedText = await malformedResponse.text();
  expect(malformedText).toContain('"invalid_payload"');
  expect(malformedText).not.toContain("fixture-alpaca-payload-marker");
  expect(await page.content()).not.toContain("fixture-alpaca-payload-marker");

  // Unauthorized provider response: explicit invalid_credentials error.
  await postFixture("/__fixture/state", { alpacaMode: "unauthorized" });
  const unauthorizedResponse = await page.request.get(
    `${baseURL}/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1D`,
  );
  expect(unauthorizedResponse.status()).toBe(502);
  expect(await unauthorizedResponse.json()).toMatchObject({
    error: {
      code: "invalid_credentials",
      reason: "unauthorized",
      retryable: false,
    },
  });
  await postFixture("/__fixture/state", { alpacaMode: "valid" });
  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-stream-state",
    "live",
    { timeout: 20_000 },
  );

  // Unsupported timeframe: explicit error state, disabled option and safe API 400.
  await page.goto("/charts?symbol=AAPL&timeframe=4h&range=1M");
  const unsupportedPanel = page.getByTestId("chart-workspace-error");
  await expect(unsupportedPanel).toBeVisible({ timeout: 20_000 });
  await expect(unsupportedPanel).toContainText(
    "Alpaca US equity and ETF charts support 5m, 15m, 1h, 1d timeframes; 4h is not available for AAPL.",
  );
  await expect(unsupportedPanel).toContainText(
    "Alpaca US equities/ETFs timeframe support (5m, 15m, 1h, 1d)",
  );
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-chart-state",
    "error",
  );
  await expect(page.getByTestId("chart-legend")).toHaveCount(0);
  await expect(
    page.locator('#chart-timeframe-select option[value="4h"]'),
  ).toBeDisabled();
  const unsupportedApi = await page.request.get(
    `${baseURL}/api/market/chart/bars?symbol=AAPL&timeframe=4h&range=1M`,
  );
  expect(unsupportedApi.status()).toBe(400);
  expect(await unsupportedApi.json()).toMatchObject({
    error: { code: "unsupported_timeframe", reason: "unsupported_timeframe" },
  });

  await Promise.all(responseReads);
  const dom = await page.content();
  const logs = appLogs();
  for (const protectedValue of [key, secret]) {
    expect(dom).not.toContain(protectedValue);
    expect(logs).not.toContain(protectedValue);
    expect(requestUrls.some((url) => url.includes(protectedValue))).toBe(false);
    expect(
      nonSettingsRequestBodies.some((body) => body.includes(protectedValue)),
    ).toBe(false);
    for (const response of capturedResponses) {
      expect(response.text, `response ${response.url}`).not.toContain(
        protectedValue,
      );
    }
  }
  const unexpectedConsoleErrors = consoleErrors.filter(
    (line) =>
      !/Failed to load resource: the server responded with a status of (400|409|429|502|503)/.test(
        line,
      ),
  );
  expect(unexpectedConsoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
