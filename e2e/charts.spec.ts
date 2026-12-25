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
  readonly dataOrigin: string;
  readonly demoLabel: string | null;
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
  let response: Response;
  try {
    response = await fetch(`${fixtureURL}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw new Error(
      `fixture control ${path} failed: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const text = await response.text();
  if (response.status !== 200) {
    throw new Error(
      `fixture control ${path} failed with HTTP ${String(response.status)}: ${text.slice(0, 200)}`,
    );
  }
  return text.length > 0 ? (JSON.parse(text) as unknown) : {};
}

async function setFixtureState(state: Record<string, unknown>): Promise<void> {
  await postFixture("/__fixture/state", state);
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
  const response = await fetch(`${fixtureURL}/__fixture/chart?${params.toString()}`, {
    signal: AbortSignal.timeout(10_000),
  });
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

async function waitForChartReady(page: Page): Promise<void> {
  const workspace = page.getByTestId("chart-workspace");
  await expect(workspace).toHaveAttribute("data-chart-state", "ready", {
    timeout: 30_000,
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
    "data-provider-granularity-seconds",
    api.aggregation.providerGranularitySeconds === null
      ? ""
      : String(api.aggregation.providerGranularitySeconds),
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
  if (api.coverage.truncated) {
    await expect(rangeBadge).toContainText(
      `${api.coverage.returnedBars} of ${api.coverage.requestedBars} bars (bounded)`,
    );
  } else {
    await expect(rangeBadge).toContainText(`${api.coverage.returnedBars} bars`);
  }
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
  await expect(page.getByTestId("chart-legend-bars")).toHaveText(
    `${String(api.bars.length)} bars`,
  );
  await expect(page.getByTestId("chart-legend-as-of")).toHaveText(
    formatUtcTimestamp(lastBar.timestampMs),
  );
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
  aggregation: {
    aggregated: false,
    sourceTimeframe: "1h",
    providerGranularitySeconds: 3_600,
    label: "Coinbase 1h candles",
  },
  coverage: {
    rangePreset: "1M",
    requestedBars: 720,
    returnedBars: 0,
    truncated: false,
    earliestTimestampMs: null,
    latestTimestampMs: null,
  },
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
  psql("DELETE FROM chart_layouts");
  psql("DELETE FROM chart_workspaces");
});

test.afterAll(() => {
  psql("DELETE FROM login_throttles");
  psql("DELETE FROM chart_layouts");
  psql("DELETE FROM chart_workspaces");
});

test("Charts lazy-loads Vela, renders validated deep BTC-USD history (>300 bars), legend, attribution and dark/light tokens", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await setFixtureState({ marketMode: "valid" });
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const pageRequests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    pageRequests.push(request.url());
  });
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

  const chartResponsePromise = page.waitForResponse(
    (response) => {
      if (
        response.request().method() !== "GET" ||
        !response.url().includes("/api/market/chart/bars?")
      ) {
        return false;
      }
      const url = new URL(response.url());
      return (
        url.searchParams.get("symbol") === "BTC-USD" &&
        url.searchParams.get("timeframe") === "1h" &&
        url.searchParams.get("range") === "1M"
      );
    },
    { timeout: 30_000 },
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
  await waitForStreamLive(page);

  const lazyScripts = scriptRequests.filter(
    (url) => !initialScripts.includes(url),
  );
  expect(
    lazyScripts.some((url) => /ChartsWorkspace(?:-|\.)/.test(url)),
  ).toBe(true);

  const fixtureChart = await fetchFixtureChart("BTC-USD", "1h", "1M");
  const fixtureMarketResponse = await fetch(`${fixtureURL}/__fixture/market`, {
    signal: AbortSignal.timeout(10_000),
  });
  expect(fixtureMarketResponse.status).toBe(200);
  const fixtureMarket = (await fixtureMarketResponse.json()) as {
    crypto: Record<string, { price: string; dayHigh: string; dayLow: string }>;
  };
  const fixtureBtc = fixtureMarket.crypto["BTC-USD"];
  expect(fixtureBtc).toBeDefined();

  expect(apiChart).toMatchObject({
    status: "ready",
    symbol: "BTC-USD",
    name: "Bitcoin",
    timeframe: "1h",
    source: "coinbase",
    sourceLabel: "Coinbase",
    venue: "Coinbase",
    delayTier: "real-time",
    freshness: "live",
    precision: 2,
    currency: "USD",
    tickSize: "0.01",
    error: null,
    aggregation: {
      aggregated: false,
      sourceTimeframe: "1h",
      providerGranularitySeconds: 3_600,
      label: "Coinbase 1h candles",
    },
    coverage: {
      rangePreset: "1M",
      requestedBars: 720,
      returnedBars: 720,
      truncated: false,
    },
  });
  expect(apiChart.bars).toHaveLength(720);
  expect(apiChart.bars).toEqual(fixtureChart.bars);
  expectContiguousBars(apiChart.bars, 3_600_000);
  const lastBar = fixtureChart.bars.at(-1);
  expect(lastBar).toBeDefined();
  if (lastBar === undefined || fixtureBtc === undefined) {
    throw new Error("Fixture chart bars are missing");
  }
  expect(lastBar.close).toBe(fixtureBtc.price);
  expect(lastBar.high).toBe(fixtureBtc.dayHigh);
  expect(apiChart.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
  expect(apiChart.asOf).toBe(new Date(lastBar.timestampMs).toISOString());

  await expectChartLegendMatchesApi(page, apiChart);
  await expect(workspace).toHaveAttribute("data-freshness", "live");
  await expect(workspace).toHaveAttribute("data-delay-tier", "real-time");
  await expect(page.getByTestId("chart-legend-freshness")).toHaveText("Live");
  await expect(page.getByTestId("chart-legend-delay")).toHaveText("Real-time");
  await expect(page.getByTestId("chart-controls")).toBeVisible();
  await expect(page.getByTestId("chart-symbol-search-input")).toBeVisible();
  await expect(page.getByTestId("chart-timeframe-select")).toBeVisible();
  await expect(page.getByTestId("chart-range-1M")).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  const dataAttribution = page.getByTestId("chart-data-attribution");
  await expect(dataAttribution).toContainText("Data: Coinbase");
  await expect(dataAttribution).toContainText("Coinbase venue");
  await expect(dataAttribution).toContainText("BTC-USD");
  await expect(dataAttribution).toContainText("1h");
  await expect(dataAttribution).toContainText("Coinbase 1h candles");
  await expect(dataAttribution).toContainText("1M range");
  await expect(dataAttribution).toContainText("Live");

  // The 299-bar defect is gone: 3M 1h pagination returns validated deep history.
  const deepResponse = await page.evaluate(async (): Promise<{ status: number; body: unknown }> => {
    const response = await fetch(
      "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=3M",
    );
    const body: unknown = await response.json();
    return { status: response.status, body };
  });
  expect(deepResponse.status).toBe(200);
  const deepChart = deepResponse.body as ApiChart;
  expect(deepChart.bars).toHaveLength(2_160);
  expect(deepChart.coverage).toMatchObject({
    rangePreset: "3M",
    requestedBars: 2_160,
    returnedBars: 2_160,
    truncated: false,
  });
  expectContiguousBars(deepChart.bars, 3_600_000);
  expect(deepChart.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);

  const hostAttribution = page.getByTestId("vela-attribution-link");
  await expect(hostAttribution).toBeVisible();
  await expect(hostAttribution).toHaveText("Vela™");
  await expect(hostAttribution).toHaveAttribute("href", "https://velacharts.dev");
  const noticesLink = page.getByTestId("chart-notices-link");
  await expect(noticesLink).toBeVisible();
  await expect(noticesLink).toHaveAttribute("href", "/third-party-notices.txt");
  const noticesResponse = await fetch(
    `${baseURL}/third-party-notices.txt`,
    { signal: AbortSignal.timeout(10_000) },
  );
  expect(noticesResponse.status).toBe(200);
  const noticesText = await noticesResponse.text();
  expect(noticesText).toContain("Vela");
  expect(noticesText).toContain("LuxAlgo");
  expect(noticesText).toContain("ATTRIBUTION REQUIREMENT");
  const licenseResponse = await fetch(`${baseURL}/vela-LICENSE.txt`, {
    signal: AbortSignal.timeout(10_000),
  });
  expect(licenseResponse.status).toBe(200);
  expect(await licenseResponse.text()).toContain("Apache License");
  const noticeResponse = await fetch(`${baseURL}/vela-NOTICE.txt`, {
    signal: AbortSignal.timeout(10_000),
  });
  expect(noticeResponse.status).toBe(200);
  expect(await noticeResponse.text()).toContain("ATTRIBUTION REQUIREMENT");

  const velaAttribution = page.locator(".vela-attribution:visible").first();
  await expect(velaAttribution).toBeVisible();
  await expect(velaAttribution).toHaveAttribute("href", /velacharts\.dev/);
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
      await expect(page.getByTestId("chart-controls")).toBeVisible();
      await expect(page.locator(".vela-attribution:visible").first()).toBeVisible();
    }
  }

  // All provider data goes through the authenticated Chartheart bridge.
  expect(
    pageRequests.some((url) => /(?:^|\/\/)(?:api\.)?coinbase\.com\//i.test(url)),
  ).toBe(false);
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});

test("Charts updates the forming candle and appends new bars from the live stream without reloading", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const documentRequests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    if (request.resourceType() === "document") {
      documentRequests.push(request.url());
    }
  });

  await loginThroughUi(page);
  await page.evaluate(() => {
    (globalThis as unknown as { __chartheartLiveMarker?: string }).__chartheartLiveMarker =
      "kept-without-reload";
  });
  documentRequests.length = 0;

  const initialResponsePromise = barsResponsePromise(
    page,
    "BTC-USD",
    "1h",
    "1M",
  );
  await page.getByRole("link", { name: "Charts", exact: true }).click();
  const initialApi = await initialResponsePromise;
  const workspace = page.getByTestId("chart-workspace");
  await expectChartLegendMatchesApi(page, initialApi);
  await waitForStreamLive(page);

  const initialLastBar = initialApi.bars[initialApi.bars.length - 1];
  if (initialLastBar === undefined) {
    throw new Error("Initial API chart had no bars");
  }
  await expect(workspace).toHaveAttribute("data-bar-count", "720");
  await expect(page.getByTestId("chart-legend-price")).toHaveAttribute(
    "data-price",
    initialLastBar.close,
  );

  // Advance the forming candle: DOM legend and chart state update live.
  await postFixture("/__fixture/chart/tick", {
    symbol: "BTC-USD",
    granularity: 3600,
    close: "97000.00",
  });
  await expect(page.getByTestId("chart-legend-price")).toHaveAttribute(
    "data-price",
    "97000.00",
    { timeout: 15_000 },
  );
  await expect(page.getByTestId("chart-legend-price")).toHaveText("$97,000.00");
  await expect(workspace).toHaveAttribute("data-last-price", "97000.00");
  await expect(workspace).toHaveAttribute("data-bar-count", "720");
  await expect(workspace).toHaveAttribute("data-freshness", "live");
  await expect(page.getByTestId("chart-legend-last-bar")).toHaveAttribute(
    "data-close",
    "97000.00",
  );
  await expect(page.getByTestId("chart-legend-bars")).toHaveText("720 bars");
  const tickedFixture = await fetchFixtureChart("BTC-USD", "1h", "1M");
  const tickedLastBar = tickedFixture.bars.at(-1);
  if (tickedLastBar === undefined) {
    throw new Error("Ticked fixture chart had no bars");
  }
  await expect(page.getByTestId("chart-legend-last-bar")).toHaveAttribute(
    "data-open",
    tickedLastBar.open,
  );
  await expect(page.getByTestId("chart-legend-last-bar")).toHaveAttribute(
    "data-high",
    tickedLastBar.high,
  );
  await expect(page.getByTestId("chart-legend-last-bar")).toHaveAttribute(
    "data-low",
    tickedLastBar.low,
  );
  await expect(page.getByTestId("chart-legend-as-of")).toHaveText(
    formatUtcTimestamp(tickedLastBar.timestampMs),
  );
  expect(
    await page.evaluate(
      () =>
        (globalThis as unknown as { __chartheartLiveMarker?: string })
          .__chartheartLiveMarker,
    ),
  ).toBe("kept-without-reload");
  expect(documentRequests).toHaveLength(0);

  // Append a new bar: bar count increases and legend follows the new bar.
  await postFixture("/__fixture/chart/append", {
    symbol: "BTC-USD",
    granularity: 3600,
  });
  await expect(workspace).toHaveAttribute("data-bar-count", "721", {
    timeout: 15_000,
  });
  await expect(page.getByTestId("chart-legend-bars")).toHaveText("721 bars");
  const appendedFixture = await fetchFixtureChart("BTC-USD", "1h", "1M");
  const appendedLastBar = appendedFixture.bars.at(-1);
  if (appendedLastBar === undefined) {
    throw new Error("Appended fixture chart had no bars");
  }
  expect(appendedLastBar.timestampMs).toBe(tickedLastBar.timestampMs + 3_600_000);
  await expect(workspace).toHaveAttribute(
    "data-last-timestamp",
    String(appendedLastBar.timestampMs),
  );
  await expect(workspace).toHaveAttribute("data-last-price", appendedLastBar.close);
  await expect(page.getByTestId("chart-legend-price")).toHaveAttribute(
    "data-price",
    appendedLastBar.close,
  );
  await expect(page.getByTestId("chart-legend-price")).toHaveText(
    formatFixtureUsd(appendedLastBar.close),
  );
  await expect(page.getByTestId("chart-legend-last-bar")).toHaveAttribute(
    "data-open",
    appendedLastBar.open,
  );
  await expect(page.getByTestId("chart-legend-as-of")).toHaveText(
    formatUtcTimestamp(appendedLastBar.timestampMs),
  );
  await expect(workspace).toHaveAttribute("data-freshness", "live");
  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-stream-state",
    "live",
  );
  expect(
    await page.evaluate(
      () =>
        (globalThis as unknown as { __chartheartLiveMarker?: string })
          .__chartheartLiveMarker,
    ),
  ).toBe("kept-without-reload");
  expect(documentRequests).toHaveLength(0);
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});

test("Charts searches Coinbase products and switches symbols, timeframes and ranges without reloading", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const documentRequests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    if (request.resourceType() === "document") {
      documentRequests.push(request.url());
    }
  });

  await loginThroughUi(page);
  await page.evaluate(() => {
    (globalThis as unknown as { __chartheartSwitchMarker?: string }).__chartheartSwitchMarker =
      "kept-without-reload";
  });
  documentRequests.length = 0;

  const initialResponsePromise = barsResponsePromise(
    page,
    "BTC-USD",
    "1h",
    "1M",
  );
  await page.getByRole("link", { name: "Charts", exact: true }).click();
  await initialResponsePromise;
  const workspace = page.getByTestId("chart-workspace");
  await waitForChartReady(page);
  await waitForStreamLive(page);

  const searchInput = page.getByTestId("chart-symbol-search-input");
  await expect(page.getByLabel("Search markets and symbols", { exact: true })).toBeVisible();
  await searchInput.fill("ltc");
  await expect(
    page.locator('[data-testid="chart-symbol-result"][data-symbol="LTC-USD"]'),
  ).toBeVisible({ timeout: 10_000 });

  // Extra Coinbase product search case (case-insensitive) without reload.
  await searchInput.fill("link");
  const linkResult = page.locator(
    '[data-testid="chart-symbol-result"][data-symbol="LINK-USD"]',
  );
  await expect(linkResult).toBeVisible({ timeout: 10_000 });
  const linkPromise = barsResponsePromise(page, "LINK-USD", "1h", "1M");
  await linkResult.click();
  const linkApi = await linkPromise;
  expect(linkApi).toMatchObject({
    symbol: "LINK-USD",
    name: "Chainlink",
    timeframe: "1h",
    precision: 2,
    currency: "USD",
    aggregation: { aggregated: false, label: "Coinbase 1h candles" },
    coverage: {
      rangePreset: "1M",
      requestedBars: 720,
      returnedBars: 720,
      truncated: false,
    },
  });
  await expectChartLegendMatchesApi(page, linkApi);
  await expect(page).toHaveURL(
    /\/charts\?symbol=LINK-USD&timeframe=1h&range=1M$/,
  );
  const linkFixture = await fetchFixtureChart("LINK-USD", "1h", "1M");
  expect(linkApi.bars).toEqual(linkFixture.bars);
  expectContiguousBars(linkApi.bars, 3_600_000);
  await expect(workspace).toHaveAttribute("data-freshness", "live");
  await waitForStreamLive(page);
  expect(documentRequests).toHaveLength(0);

  // Switch to aggregated 4h timeframe.
  const fourHourPromise = barsResponsePromise(page, "LINK-USD", "4h", "1M");
  await page.getByTestId("chart-timeframe-select").selectOption("4h");
  const fourHourApi = await fourHourPromise;
  expect(fourHourApi).toMatchObject({
    symbol: "LINK-USD",
    timeframe: "4h",
    aggregation: {
      aggregated: true,
      sourceTimeframe: "1h",
      providerGranularitySeconds: 3_600,
      label: "Aggregated from Coinbase 1h candles",
    },
    coverage: {
      rangePreset: "1M",
      requestedBars: 180,
      returnedBars: 180,
      truncated: false,
    },
  });
  expect(fourHourApi.bars).toHaveLength(180);
  expectContiguousBars(fourHourApi.bars, 4 * 3_600_000);
  await expectChartLegendMatchesApi(page, fourHourApi);
  await expect(page).toHaveURL(
    /\/charts\?symbol=LINK-USD&timeframe=4h&range=1M$/,
  );
  await waitForStreamLive(page);

  // Switch to the 3M range preset on the aggregated timeframe.
  const threeMonthFourHourPromise = barsResponsePromise(
    page,
    "LINK-USD",
    "4h",
    "3M",
  );
  await page.getByTestId("chart-range-3M").click();
  const threeMonthFourHourApi = await threeMonthFourHourPromise;
  expect(threeMonthFourHourApi.coverage).toMatchObject({
    rangePreset: "3M",
    requestedBars: 540,
    returnedBars: 540,
    truncated: false,
  });
  expect(threeMonthFourHourApi.bars).toHaveLength(540);
  expectContiguousBars(threeMonthFourHourApi.bars, 4 * 3_600_000);
  await expectChartLegendMatchesApi(page, threeMonthFourHourApi);
  await expect(page).toHaveURL(
    /\/charts\?symbol=LINK-USD&timeframe=4h&range=3M$/,
  );
  await expect(page.getByTestId("chart-range-3M")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await waitForStreamLive(page);

  // Switch back to deep 1h 3M: >300 bars, direct provider granularity.
  const deepHourPromise = barsResponsePromise(page, "LINK-USD", "1h", "3M");
  await page.getByTestId("chart-timeframe-select").selectOption("1h");
  const deepHourApi = await deepHourPromise;
  expect(deepHourApi.bars).toHaveLength(2_160);
  expect(deepHourApi.aggregation).toMatchObject({
    aggregated: false,
    sourceTimeframe: "1h",
    providerGranularitySeconds: 3_600,
    label: "Coinbase 1h candles",
  });
  expect(deepHourApi.coverage).toMatchObject({
    rangePreset: "3M",
    requestedBars: 2_160,
    returnedBars: 2_160,
    truncated: false,
  });
  expectContiguousBars(deepHourApi.bars, 3_600_000);
  await expectChartLegendMatchesApi(page, deepHourApi);
  await expect(page).toHaveURL(
    /\/charts\?symbol=LINK-USD&timeframe=1h&range=3M$/,
  );
  await waitForStreamLive(page);

  // Provider-supported 6h granularity is labelled as direct Coinbase data.
  const sixHourPromise = barsResponsePromise(page, "LINK-USD", "6h", "3M");
  await page.getByTestId("chart-timeframe-select").selectOption("6h");
  const sixHourApi = await sixHourPromise;
  expect(sixHourApi.bars).toHaveLength(360);
  expect(sixHourApi.aggregation).toMatchObject({
    aggregated: false,
    sourceTimeframe: "6h",
    providerGranularitySeconds: 21_600,
    label: "Coinbase 6h candles",
  });
  await expectChartLegendMatchesApi(page, sixHourApi);
  await expect(page).toHaveURL(
    /\/charts\?symbol=LINK-USD&timeframe=6h&range=3M$/,
  );
  await waitForStreamLive(page);

  // Switch symbol again via search, preserving timeframe and range.
  await searchInput.fill("eth");
  const ethResult = page.locator(
    '[data-testid="chart-symbol-result"][data-symbol="ETH-USD"]',
  );
  await expect(ethResult).toBeVisible({ timeout: 10_000 });
  const ethPromise = barsResponsePromise(page, "ETH-USD", "6h", "3M");
  await ethResult.click();
  const ethApi = await ethPromise;
  expect(ethApi).toMatchObject({
    symbol: "ETH-USD",
    name: "Ethereum",
    timeframe: "6h",
    precision: 2,
    currency: "USD",
    aggregation: {
      aggregated: false,
      sourceTimeframe: "6h",
      providerGranularitySeconds: 21_600,
      label: "Coinbase 6h candles",
    },
    coverage: {
      rangePreset: "3M",
      requestedBars: 360,
      returnedBars: 360,
      truncated: false,
    },
  });
  await expectChartLegendMatchesApi(page, ethApi);
  await expect(page.getByTestId("chart-legend-price")).toHaveAttribute(
    "data-price",
    "3456.78",
  );
  await expect(page).toHaveURL(
    /\/charts\?symbol=ETH-USD&timeframe=6h&range=3M$/,
  );
  await waitForStreamLive(page);

  expect(
    await page.evaluate(
      () =>
        (globalThis as unknown as { __chartheartSwitchMarker?: string })
          .__chartheartSwitchMarker,
    ),
  ).toBe("kept-without-reload");
  expect(documentRequests).toHaveLength(0);
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});

test("Charts labels provider errors as stale, keeps validated bars and recovers live", async ({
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

  await loginThroughUi(page);
  const initialResponsePromise = barsResponsePromise(
    page,
    "BTC-USD",
    "1h",
    "1M",
  );
  await page.getByRole("link", { name: "Charts", exact: true }).click();
  const initialApi = await initialResponsePromise;
  const workspace = page.getByTestId("chart-workspace");
  await expectChartLegendMatchesApi(page, initialApi);
  await waitForStreamLive(page);

  await setFixtureState({ marketMode: "error" });
  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-stream-state",
    "stale",
    { timeout: 15_000 },
  );
  await expect(workspace).toHaveAttribute("data-stream-state", "stale");
  await expect(workspace).toHaveAttribute("data-freshness", "stale");
  await expect(page.getByTestId("chart-legend-freshness")).toHaveAttribute(
    "data-freshness",
    "stale",
  );
  await expect(page.getByTestId("chart-legend-freshness")).toHaveText("Stale");
  const staleNote = page.getByTestId("chart-stale-note");
  await expect(staleNote).toBeVisible();
  await expect(staleNote).toContainText("not live");
  const lastBar = initialApi.bars[initialApi.bars.length - 1];
  if (lastBar === undefined) {
    throw new Error("Initial API chart had no bars");
  }
  await expect(page.getByTestId("chart-legend-price")).toHaveAttribute(
    "data-price",
    lastBar.close,
  );
  await expect(workspace).toHaveAttribute("data-bar-count", "720");
  await expect(workspace).toHaveAttribute("data-snapshot-id", initialApi.snapshotId ?? "");

  const backfillPromise = barsResponsePromise(page, "BTC-USD", "1h", "1M");
  await setFixtureState({ marketMode: "valid" });
  await backfillPromise;
  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-stream-state",
    "live",
    { timeout: 20_000 },
  );
  await expect(workspace).toHaveAttribute("data-freshness", "live", {
    timeout: 20_000,
  });
  await expect(page.getByTestId("chart-legend-freshness")).toHaveAttribute(
    "data-freshness",
    "live",
  );
  await expect(page.getByTestId("chart-legend-freshness")).toHaveText("Live");
  await expect(page.getByTestId("chart-stale-note")).toHaveCount(0);
  await expect(page.getByTestId("chart-legend-price")).toHaveAttribute(
    "data-price",
    lastBar.close,
  );
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});

test("Charts stream disconnect shows reconnecting/stale state and reconnect backfills missed updates", async ({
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

  await loginThroughUi(page);
  const initialResponsePromise = barsResponsePromise(
    page,
    "BTC-USD",
    "1h",
    "1M",
  );
  const streamPattern = /\/api\/market\/chart\/stream(?:\?.*)?$/;
  let blockStream = true;
  let blockedStreamRequests = 0;
  await page.route(streamPattern, async (route) => {
    if (blockStream) {
      blockedStreamRequests += 1;
      await route.abort("failed");
      return;
    }
    await route.continue();
  });
  await page.getByRole("link", { name: "Charts", exact: true }).click();
  const initialApi = await initialResponsePromise;
  const workspace = page.getByTestId("chart-workspace");
  await expectChartLegendMatchesApi(page, initialApi);

  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-stream-state",
    "reconnecting",
    { timeout: 20_000 },
  );
  await expect(workspace).toHaveAttribute("data-freshness", "stale");
  await expect(page.getByTestId("chart-stale-note")).toBeVisible();
  await expect.poll(() => blockedStreamRequests).toBeGreaterThan(0);
  const lastBar = initialApi.bars[initialApi.bars.length - 1];
  if (lastBar === undefined) {
    throw new Error("Initial API chart had no bars");
  }
  await expect(page.getByTestId("chart-legend-price")).toHaveAttribute(
    "data-price",
    lastBar.close,
  );

  // Missed update while disconnected.
  await postFixture("/__fixture/chart/tick", {
    symbol: "BTC-USD",
    granularity: 3600,
    close: "97200.00",
  });

  blockStream = false;
  const backfillPromise = barsResponsePromise(page, "BTC-USD", "1h", "1M");
  await page.unroute(streamPattern);
  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-stream-state",
    "live",
    { timeout: 25_000 },
  );
  const backfill = await backfillPromise;
  expect(backfill.bars.at(-1)?.close).toBe("97200.00");
  await expect(page.getByTestId("chart-legend-price")).toHaveAttribute(
    "data-price",
    "97200.00",
    { timeout: 15_000 },
  );
  await expect(page.getByTestId("chart-legend-price")).toHaveText("$97,200.00");
  await expect(workspace).toHaveAttribute("data-freshness", "live", {
    timeout: 20_000,
  });
  await expect(page.getByTestId("chart-stale-note")).toHaveCount(0);
  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-error",
    "",
  );
  const unexpectedConsoleErrors = consoleErrors.filter(
    (line) =>
      !line.includes("net::ERR_FAILED") &&
      !line.includes("ERR_FAILED") &&
      !line.includes("Failed to load resource"),
  );
  expect(unexpectedConsoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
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
  await expect(page.getByTestId("chart-controls")).toBeVisible();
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
  await expect(page.getByTestId("chart-controls")).toBeVisible();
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
  await expect(page.getByTestId("chart-controls")).toBeVisible();
  await expect(page.getByTestId("charts-page")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Charts", exact: true }),
  ).toBeVisible();

  controls.mode = "pass";
  await page.goto("/charts?symbol=SPY");
  const equity = page.getByTestId("chart-workspace-error");
  await expect(equity).toBeVisible({ timeout: 20_000 });
  await expect(equity).toContainText(
    "Alpaca API key ID and API secret are not configured",
  );
  await expect(equity).toContainText("Alpaca BYOK credentials in Settings");
  await expect(page.getByTestId("chart-settings-link")).toBeVisible();
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-chart-state",
    "error",
  );
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-settings-gap",
    "true",
  );
  await expect(page.getByTestId("chart-legend")).toHaveCount(0);
  await expect(page.getByTestId("charts-page")).toHaveAttribute(
    "data-symbol",
    "SPY",
  );

  await page.goto("/charts?symbol=NOPE");
  const invalid = page.getByTestId("chart-workspace-empty");
  await expect(invalid).toBeVisible();
  await expect(invalid).toContainText(
    "NOPE is not in the supported market catalog",
  );
  await expect(invalid).toContainText("Chartheart market symbol catalog");

  await page.goto("/charts?symbol=DOGE-USD");
  const unsupportedProduct = page.getByTestId("chart-workspace-error");
  await expect(unsupportedProduct).toBeVisible({ timeout: 20_000 });
  await expect(unsupportedProduct).toContainText(
    "Coinbase product DOGE-USD is not available for USD spot charting",
  );
  await expect(unsupportedProduct).toContainText("Coinbase product catalog");
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-chart-state",
    "error",
  );
  await expect(page.getByTestId("chart-workspace")).not.toHaveAttribute(
    "data-chart-state",
    "ready",
  );
  await expect(page.getByTestId("chart-legend")).toHaveCount(0);
  await expect(page.getByTestId("chart-controls")).toBeVisible();
  await expect(page.getByTestId("charts-page")).toHaveAttribute(
    "data-symbol",
    "DOGE-USD",
  );

  await page.getByTestId("charts-back-market-pulse").click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("market-pulse-page")).toBeVisible();
});
