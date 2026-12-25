import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const fixtureURL = (
  process.env.E2E_COINBASE_FIXTURE_URL ?? "http://127.0.0.1:18080"
).replace(/\/+$/, "");
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";
const VIEWPORTS = [
  { width: 1366, height: 768 },
  { width: 1920, height: 1080 },
] as const;
const THEMES = ["dark", "light"] as const;
type Theme = (typeof THEMES)[number];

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
  readonly timeframe: string;
  readonly source: string;
  readonly sourceLabel: string;
  readonly venue: string;
  readonly delayTier: string;
  readonly bars: readonly FixtureChartBar[];
}

interface ApiChart extends FixtureChart {
  readonly status: "ready" | "empty";
  readonly name: string;
  readonly freshness: string;
  readonly precision: number;
  readonly currency: string;
  readonly asOf: string | null;
  readonly fetchedAt: string | null;
  readonly snapshotId: string | null;
  readonly error: unknown;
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

async function setFixtureState(state: Record<string, unknown>): Promise<void> {
  const response = await fetch(`${fixtureURL}/__fixture/state`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(state),
  });
  if (response.status !== 200) {
    throw new Error(`fixture state update failed with HTTP ${response.status}`);
  }
}

async function resetFixture(): Promise<void> {
  const response = await fetch(`${fixtureURL}/__fixture/reset`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (response.status !== 200) {
    throw new Error(`fixture reset failed with HTTP ${response.status}`);
  }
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

async function setTheme(page: Page, theme: Theme): Promise<void> {
  const current = await page.evaluate(() => {
    const scope = globalThis as unknown as {
      document: { documentElement: { dataset: { theme?: string } } };
    };
    return scope.document.documentElement.dataset.theme ?? "";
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
      innerWidth: number;
      document: {
        documentElement: { scrollWidth: number };
        body: { scrollWidth: number };
      };
    };
    return {
      viewportWidth: scope.innerWidth,
      documentWidth: scope.document.documentElement.scrollWidth,
      bodyWidth: scope.document.body.scrollWidth,
    };
  });
  expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.viewportWidth);
  expect(metrics.bodyWidth).toBeLessThanOrEqual(metrics.viewportWidth);
}

async function velaRootBackground(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const scope = globalThis as unknown as {
      document: { querySelector: (selector: string) => unknown };
      getComputedStyle: (element: unknown) => { backgroundColor: string };
    };
    const root = scope.document.querySelector(".vela-workspace");
    if (root === null) {
      return null;
    }
    return scope.getComputedStyle(root).backgroundColor;
  });
}

const emptyChartResponse = {
  status: "empty",
  generatedAt: new Date().toISOString(),
  symbol: "BTC-USD",
  name: "Bitcoin",
  assetClass: "crypto",
  precision: 2,
  currency: "USD",
  tickSize: "0.01",
  timeframe: "1h",
  source: "coinbase",
  sourceLabel: "Coinbase",
  venue: "Coinbase",
  delayTier: "real-time",
  freshness: "missing",
  asOf: null,
  fetchedAt: null,
  staleAfterMs: 3_630_000,
  snapshotId: null,
  snapshotHash: null,
  dataOrigin: "provider",
  demoLabel: null,
  bars: [],
  error: null,
};

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await resetFixture();
});

test.beforeEach(async () => {
  await resetFixture();
  psql("DELETE FROM login_throttles");
});

test.afterAll(() => {
  psql("DELETE FROM login_throttles");
});

test("Charts lazy-loads Vela, renders validated BTC-USD fixture candles, legend, attribution and dark/light host tokens", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await setFixtureState({ marketMode: "valid" });
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const scriptRequests: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "script") {
      scriptRequests.push(request.url());
    }
  });

  await loginThroughUi(page);
  await expect(page.getByTestId("market-pulse-page")).toBeVisible();
  const initialScripts = [...scriptRequests];
  expect(
    initialScripts.some((url) => /ChartsWorkspace(?:-|\.)/.test(url)),
  ).toBe(false);
  expect(scriptRequests.some((url) => /ChartsWorkspace(?:-|\.)/.test(url))).toBe(
    false,
  );

  const chartResponsePromise = page.waitForResponse(
    (response) =>
      response.url().includes("/api/market/chart/bars") &&
      response.request().method() === "GET",
  );
  await page.getByRole("link", { name: "Charts", exact: true }).click();
  await expect(page).toHaveURL(/\/charts$/);
  const chartResponse = await chartResponsePromise;
  expect(chartResponse.status()).toBe(200);
  const apiChart = (await chartResponse.json()) as ApiChart;

  const workspace = page.getByTestId("chart-workspace");
  await expect(workspace).toHaveAttribute("data-chart-state", "ready", {
    timeout: 30_000,
  });
  await expect(workspace).toHaveAttribute("data-vela-state", "ready", {
    timeout: 30_000,
  });

  const lazyScripts = scriptRequests.filter(
    (url) => !initialScripts.includes(url),
  );
  expect(
    lazyScripts.some((url) => /ChartsWorkspace(?:-|\.)/.test(url)),
  ).toBe(true);

  const fixtureChartResponse = await page.request.get(
    `${fixtureURL}/__fixture/chart?symbol=BTC-USD&timeframe=1h`,
  );
  expect(fixtureChartResponse.status()).toBe(200);
  const fixtureChart = (await fixtureChartResponse.json()) as FixtureChart;
  const fixtureMarketResponse = await page.request.get(
    `${fixtureURL}/__fixture/market`,
  );
  expect(fixtureMarketResponse.status()).toBe(200);
  const fixtureMarket = (await fixtureMarketResponse.json()) as {
    crypto: Record<string, { price: string; dayHigh: string; dayLow: string }>;
  };
  const fixtureBtc = fixtureMarket.crypto["BTC-USD"];
  expect(fixtureBtc).toBeDefined();

  expect(apiChart).toMatchObject({
    status: "ready",
    symbol: "BTC-USD",
    timeframe: "1h",
    source: "coinbase",
    sourceLabel: "Coinbase",
    venue: "Coinbase",
    delayTier: "real-time",
    freshness: "live",
    precision: 2,
    currency: "USD",
    error: null,
  });
  expect(apiChart.bars).toHaveLength(25);
  expect(apiChart.bars).toEqual(fixtureChart.bars);
  const lastBar = fixtureChart.bars.at(-1);
  expect(lastBar).toBeDefined();
  if (lastBar === undefined || fixtureBtc === undefined) {
    throw new Error("Fixture chart bars are missing");
  }
  expect(lastBar.close).toBe(fixtureBtc.price);
  expect(lastBar.high).toBe(fixtureBtc.dayHigh);
  expect(apiChart.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(apiChart.asOf).toBe(new Date(lastBar.timestampMs).toISOString());

  await expect(workspace).toHaveAttribute("data-symbol", "BTC-USD");
  await expect(workspace).toHaveAttribute("data-timeframe", "1h");
  await expect(workspace).toHaveAttribute("data-venue", "Coinbase");
  await expect(workspace).toHaveAttribute("data-source", "coinbase");
  await expect(workspace).toHaveAttribute("data-freshness", "live");
  await expect(workspace).toHaveAttribute("data-delay-tier", "real-time");
  await expect(workspace).toHaveAttribute(
    "data-bar-count",
    String(fixtureChart.bars.length),
  );
  await expect(workspace).toHaveAttribute("data-last-price", lastBar.close);
  await expect(workspace).toHaveAttribute(
    "data-last-timestamp",
    String(lastBar.timestampMs),
  );
  await expect(workspace).toHaveAttribute(
    "data-snapshot-id",
    apiChart.snapshotId ?? "",
  );

  await expect(page.getByTestId("chart-legend-symbol")).toHaveText("BTC-USD");
  await expect(page.getByTestId("chart-legend-timeframe")).toHaveText("1h");
  await expect(page.getByTestId("chart-legend-venue")).toHaveText("Coinbase");
  await expect(page.getByTestId("chart-legend-source")).toHaveText("Coinbase");
  await expect(page.getByTestId("chart-legend-freshness")).toHaveText("Live");
  await expect(page.getByTestId("chart-legend-delay")).toHaveText("Real-time");
  await expect(page.getByTestId("chart-legend-price")).toHaveText(
    formatFixtureUsd(lastBar.close),
  );
  await expect(page.getByTestId("chart-legend-price")).toHaveAttribute(
    "data-price",
    lastBar.close,
  );
  await expect(page.getByTestId("chart-legend-bars")).toHaveText(
    `${String(fixtureChart.bars.length)} bars`,
  );
  const lastBarElement = page.getByTestId("chart-legend-last-bar");
  await expect(lastBarElement).toHaveAttribute("data-open", lastBar.open);
  await expect(lastBarElement).toHaveAttribute("data-high", lastBar.high);
  await expect(lastBarElement).toHaveAttribute("data-low", lastBar.low);
  await expect(lastBarElement).toHaveAttribute("data-close", lastBar.close);
  await expect(lastBarElement).toHaveAttribute(
    "data-timestamp",
    String(lastBar.timestampMs),
  );
  await expect(lastBarElement).toContainText(
    `O ${formatFixtureUsd(lastBar.open)}`,
  );
  await expect(lastBarElement).toContainText(
    `H ${formatFixtureUsd(lastBar.high)}`,
  );
  await expect(lastBarElement).toContainText(
    `L ${formatFixtureUsd(lastBar.low)}`,
  );
  await expect(lastBarElement).toContainText(
    `C ${formatFixtureUsd(lastBar.close)}`,
  );
  await expect(page.getByTestId("chart-legend-as-of")).toHaveText(
    formatUtcTimestamp(lastBar.timestampMs),
  );

  const dataAttribution = page.getByTestId("chart-data-attribution");
  await expect(dataAttribution).toContainText("Data: Coinbase");
  await expect(dataAttribution).toContainText("Coinbase venue");
  await expect(dataAttribution).toContainText("BTC-USD");
  await expect(dataAttribution).toContainText("1h");
  await expect(dataAttribution).toContainText("Live");

  const hostAttribution = page.getByTestId("vela-attribution-link");
  await expect(hostAttribution).toBeVisible();
  await expect(hostAttribution).toHaveText("Vela™");
  await expect(hostAttribution).toHaveAttribute("href", "https://velacharts.dev");
  const noticesLink = page.getByTestId("chart-notices-link");
  await expect(noticesLink).toBeVisible();
  await expect(noticesLink).toHaveAttribute("href", "/third-party-notices.txt");
  const noticesResponse = await page.request.get(
    `${baseURL}/third-party-notices.txt`,
  );
  expect(noticesResponse.status()).toBe(200);
  const noticesText = await noticesResponse.text();
  expect(noticesText).toContain("Vela");
  expect(noticesText).toContain("LuxAlgo");
  expect(noticesText).toContain("ATTRIBUTION REQUIREMENT");
  const licenseResponse = await page.request.get(
    `${baseURL}/vela-LICENSE.txt`,
  );
  expect(licenseResponse.status()).toBe(200);
  expect(await licenseResponse.text()).toContain("Apache License");
  const noticeResponse = await page.request.get(`${baseURL}/vela-NOTICE.txt`);
  expect(noticeResponse.status()).toBe(200);
  expect(await noticeResponse.text()).toContain("ATTRIBUTION REQUIREMENT");

  const velaAttribution = page.locator(".vela-attribution:visible").first();
  await expect(velaAttribution).toBeVisible();
  await expect(velaAttribution).toHaveAttribute(
    "href",
    /velacharts\.dev/,
  );
  await expect(
    page.getByTestId("vela-workspace").locator("canvas").first(),
  ).toBeVisible();

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expect(page.getByTestId("charts-page")).toHaveAttribute(
        "data-chart-theme",
        theme,
      );
      await expect(workspace).toHaveAttribute("data-chart-theme", theme);
      const expectedBackground =
        theme === "dark" ? "rgb(19, 23, 34)" : "rgb(255, 255, 255)";
      await expect.poll(() => velaRootBackground(page)).toBe(expectedBackground);
      await expectNoHorizontalOverflow(page);
      await expect(workspace).toBeVisible();
      await expect(page.getByTestId("chart-legend")).toBeVisible();
      await expect(page.locator(".vela-attribution:visible").first()).toBeVisible();
    }
  }

  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});

test("Charts shows loading, provider error, empty and unsupported-symbol states while keeping the workspace layout", async ({
  page,
}) => {
  test.setTimeout(180_000);
  type RouteMode = "hold" | "pass" | "error" | "empty";
  const controls: {
    mode: RouteMode;
    release: (() => void) | null;
  } = { mode: "pass", release: null };
  await page.route(/\/api\/market\/chart\/bars(?:\?.*)?$/, async (route) => {
    if (controls.mode === "hold") {
      await new Promise<void>((resolve) => {
        controls.release = resolve;
      });
      await route.continue();
      return;
    }
    if (controls.mode === "error") {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "provider_http_error",
            reason: "http_status",
            message: "Coinbase returned HTTP 503 for the BTC-USD candles.",
            occurredAt: new Date().toISOString(),
            retryable: true,
          },
        }),
      });
      return;
    }
    if (controls.mode === "empty") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(emptyChartResponse),
      });
      return;
    }
    await route.continue();
  });

  await loginThroughUi(page);
  controls.mode = "hold";
  await page.getByRole("link", { name: "Charts", exact: true }).click();
  await expect(page).toHaveURL(/\/charts$/);
  await expect.poll(() => controls.release !== null).toBe(true);

  const loading = page.getByTestId("chart-workspace-loading");
  await expect(loading).toBeVisible();
  await expect(loading).toHaveAttribute("role", "status");
  await expect(loading).toContainText("Loading Vela chart workspace");
  await expect(loading).toContainText("BTC-USD");
  await expect(loading).toContainText("Coinbase market data bridge");
  await expect(
    page.getByRole("heading", { name: "Charts", exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("charts-page")).toBeVisible();

  controls.mode = "pass";
  controls.release?.();
  controls.release = null;
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-chart-state",
    "ready",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-vela-state",
    "ready",
    { timeout: 30_000 },
  );

  controls.mode = "error";
  await page.reload();
  const errorPanel = page.getByTestId("chart-workspace-error");
  await expect(errorPanel).toBeVisible();
  await expect(errorPanel).toHaveAttribute("role", "alert");
  await expect(errorPanel).toContainText("Coinbase returned HTTP 503");
  await expect(errorPanel).toContainText(
    "Missing dependency: Coinbase provider via the Chartheart market data bridge",
  );
  await expect(page.getByTestId("chart-retry")).toBeVisible();
  await expect(page.getByTestId("charts-page")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Charts", exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("charts-back-market-pulse")).toBeVisible();

  controls.mode = "pass";
  await page.getByTestId("chart-retry").click();
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-chart-state",
    "ready",
    { timeout: 30_000 },
  );

  controls.mode = "empty";
  await page.reload();
  const emptyPanel = page.getByTestId("chart-workspace-empty");
  await expect(emptyPanel).toBeVisible();
  await expect(emptyPanel).toHaveAttribute("role", "status");
  await expect(emptyPanel).toContainText(
    "No validated Coinbase bars for BTC-USD",
  );
  await expect(emptyPanel).toContainText(
    "Coinbase market data provider (empty bar series)",
  );
  await expect(page.getByTestId("charts-page")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Charts", exact: true }),
  ).toBeVisible();

  controls.mode = "pass";
  await page.goto("/charts?symbol=DOGE-USD");
  const unsupported = page.getByTestId("chart-workspace-empty");
  await expect(unsupported).toBeVisible();
  await expect(unsupported).toContainText(
    "DOGE-USD is not in the supported Coinbase chart catalog",
  );
  await expect(unsupported).toContainText("Coinbase chart catalog");
  await expect(page.getByTestId("charts-page")).toHaveAttribute(
    "data-symbol",
    "DOGE-USD",
  );

  await page.getByTestId("charts-back-market-pulse").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("market-pulse-page")).toBeVisible();
});
