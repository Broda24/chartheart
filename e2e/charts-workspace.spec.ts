import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const fixtureURL = (
  process.env.E2E_COINBASE_FIXTURE_URL ?? "http://127.0.0.1:18080"
).replace(/\/+$/, "");
const macroFixtureURL = (
  process.env.E2E_MACRO_FIXTURE_URL ?? "http://127.0.0.1:18081"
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
  readonly range: string;
  readonly bars: readonly FixtureChartBar[];
}

interface ApiWorkspaceResponse {
  readonly schemaVersion: number;
  readonly status: string;
  readonly state: null | {
    readonly panel: string | null;
    readonly selection: {
      readonly symbol: string;
      readonly timeframe: string;
      readonly rangePreset: string;
    };
    readonly indicators: readonly {
      readonly id: string;
      readonly type: string;
      readonly inputs: Readonly<Record<string, string | number | boolean>>;
      readonly hidden: boolean;
    }[];
    readonly drawingsBySymbol: Readonly<
      Record<
        string,
        {
          readonly drawings: readonly {
            readonly id: string;
            readonly type: string;
            readonly locked: boolean;
            readonly visible: boolean;
            readonly style: {
              readonly lineColor: string;
              readonly lineWidth: number;
            };
          }[];
        }
      >
    >;
  };
}

interface ApiNewsCalendar {
  readonly news: readonly {
    readonly id: string;
    readonly title: string;
    readonly link: string;
  }[];
  readonly releases: readonly {
    readonly id: string;
    readonly status: string;
    readonly rawValue: string | null;
    readonly placeholder: string | null;
  }[];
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

function cleanupState(): void {
  psql("DELETE FROM chart_layouts");
  psql("DELETE FROM chart_workspaces");
  psql("DELETE FROM watchlist_symbols");
  psql("DELETE FROM login_throttles");
}

async function resetFixtures(): Promise<void> {
  for (const endpoint of [
    `${fixtureURL}/__fixture/reset`,
    `${macroFixtureURL}/__fixture/reset`,
  ]) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 200) {
      throw new Error(`fixture reset ${endpoint} failed with HTTP ${response.status}`);
    }
  }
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
    throw new Error(`fixture chart failed with HTTP ${response.status}`);
  }
  return (await response.json()) as FixtureChart;
}

function smaLast(values: readonly number[], length: number): number {
  const slice = values.slice(values.length - length);
  return slice.reduce((total, value) => total + value, 0) / length;
}

function recursiveSmooth(
  values: readonly number[],
  length: number,
  alpha: number,
): number[] {
  const out = new Array<number>(values.length).fill(Number.NaN);
  let run = 0;
  let previous = Number.NaN;
  for (let index = 0; index < values.length; index += 1) {
    const current = values[index];
    if (current === undefined || !Number.isFinite(current)) {
      run = 0;
      previous = Number.NaN;
      continue;
    }
    run += 1;
    if (Number.isFinite(previous)) {
      previous = alpha * current + (1 - alpha) * previous;
      out[index] = previous;
    } else if (run >= length) {
      let sum = 0;
      for (let cursor = index - length + 1; cursor <= index; cursor += 1) {
        sum += values[cursor] ?? 0;
      }
      previous = sum / length;
      out[index] = previous;
    }
  }
  return out;
}

function rsiLast(closes: readonly number[], length: number): number {
  const changes = closes.map((value, index) =>
    index === 0 ? Number.NaN : value - (closes[index - 1] ?? 0),
  );
  const gains = changes.map((change) =>
    Number.isFinite(change) ? Math.max(change, 0) : Number.NaN,
  );
  const losses = changes.map((change) =>
    Number.isFinite(change) ? Math.max(-change, 0) : Number.NaN,
  );
  const averageGain = recursiveSmooth(gains, length, 1 / length);
  const averageLoss = recursiveSmooth(losses, length, 1 / length);
  const index = closes.length - 1;
  const gain = averageGain[index] ?? Number.NaN;
  const loss = averageLoss[index] ?? Number.NaN;
  if (!Number.isFinite(gain) || !Number.isFinite(loss)) {
    return Number.NaN;
  }
  return loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
}

function parseDisplayedNumber(raw: string): number {
  const normalized = raw.replaceAll(",", "").replace(/[^0-9.+-]/g, "");
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Cannot parse displayed number from "${raw}"`);
  }
  return parsed;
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

async function workspaceStateFromApi(page: Page): Promise<ApiWorkspaceResponse> {
  const response = await page.request.get(
    `${baseURL}/api/market/chart/workspace`,
  );
  expect(response.status()).toBe(200);
  return (await response.json()) as ApiWorkspaceResponse;
}

async function pollWorkspaceState(
  page: Page,
  predicate: (state: ApiWorkspaceResponse) => boolean,
): Promise<void> {
  await expect
    .poll(async () => predicate(await workspaceStateFromApi(page)), {
      timeout: 15_000,
    })
    .toBe(true);
}

async function dataCanvasBox(
  page: Page,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const canvas = page
    .locator('[data-testid="vela-workspace"] canvas:not([style*="pointer-events"])')
    .first();
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  if (box === null || box.width < 120 || box.height < 120) {
    throw new Error("Chart data canvas has no usable bounding box");
  }
  return box;
}

async function clickPlot(page: Page, fx: number, fy: number): Promise<void> {
  const box = await dataCanvasBox(page);
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
}

async function expectIndicatorValueNear(
  page: Page,
  groupSlug: string,
  expected: number,
  tolerance: number,
): Promise<void> {
  const row = page
    .locator(`[data-testid^="data-window-row-${groupSlug}-"]`)
    .first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(
      async () => {
        const raw = await row.getAttribute("data-value");
        if (raw === null) {
          return Number.POSITIVE_INFINITY;
        }
        return Math.abs(parseDisplayedNumber(raw) - expected);
      },
      { timeout: 15_000 },
    )
    .toBeLessThanOrEqual(tolerance);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await resetFixtures();
  cleanupState();
});

test.beforeEach(async () => {
  await resetFixtures();
  cleanupState();
});

test.afterAll(() => {
  cleanupState();
});

test("Indicators add, validate fixture values and panes, configure, hide and remove", async ({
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
  await page.goto("/charts?symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForChartReady(page);

  const fixture = await fetchFixtureChart("BTC-USD", "1h", "1M");
  const closes = fixture.bars.map((bar) => Number(bar.close));
  const expectedSma20 = smaLast(closes, 20);
  const expectedSma10 = smaLast(closes, 10);
  const expectedRsi14 = rsiLast(closes, 14);
  expect(Number.isFinite(expectedSma20)).toBe(true);
  expect(Number.isFinite(expectedSma10)).toBe(true);
  expect(Number.isFinite(expectedRsi14)).toBe(true);

  await page.getByTestId("panel-toggle-data").click();
  await expect(page.getByTestId("chart-data-window")).toBeVisible();
  await expect(page.getByTestId("data-window-no-indicators")).toBeVisible();

  await page.getByTestId("indicator-panel-toggle").click();
  await expect(page.getByTestId("chart-indicator-panel")).toBeVisible();
  await page.getByTestId("indicator-type-select").selectOption("sma");
  await page.getByTestId("indicator-add").click();

  const smaRow = page.getByTestId("indicator-row-sma");
  await expect(smaRow).toBeVisible();
  await expect(smaRow).toHaveAttribute("data-present", "true");
  await expect(smaRow).toHaveAttribute("data-pane-kind", "price");
  await expect(smaRow).toHaveAttribute("data-series-count", /^[1-9]\d*$/);
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-workspace-indicator-count",
    "1",
  );
  await expectIndicatorValueNear(
    page,
    "simple-moving-average",
    expectedSma20,
    0.1,
  );

  await page.getByTestId("indicator-input-sma-length").fill("10");
  await expect(
    page.getByTestId("indicator-row-sma"),
  ).toHaveAttribute("data-inputs", /"length":10/);
  await expectIndicatorValueNear(
    page,
    "simple-moving-average",
    expectedSma10,
    0.1,
  );
  await pollWorkspaceState(
    page,
    (state) =>
      state.status === "ok" &&
      state.state?.indicators.find((indicator) => indicator.type === "sma")
        ?.inputs.length === 10,
  );

  const paneCountBeforeRsi = Number(
    await page.getByTestId("vela-workspace").getAttribute("data-pane-count"),
  );
  await page.getByTestId("indicator-type-select").selectOption("rsi");
  await page.getByTestId("indicator-add").click();
  const rsiRow = page.getByTestId("indicator-row-rsi");
  await expect(rsiRow).toBeVisible();
  await expect(rsiRow).toHaveAttribute("data-pane-kind", "study");
  await expect(rsiRow).toHaveAttribute("data-series-count", /^[1-9]\d*$/);
  await expect
    .poll(async () =>
      Number(
        await page.getByTestId("vela-workspace").getAttribute("data-pane-count"),
      ),
    )
    .toBeGreaterThan(paneCountBeforeRsi);
  await expectIndicatorValueNear(
    page,
    "relative-strength-index",
    expectedRsi14,
    0.1,
  );

  await page.getByTestId("indicator-toggle-sma").click();
  await expect(smaRow).toHaveAttribute("data-hidden", "true");
  await expect(
    page.locator('[data-testid^="data-window-row-simple-moving-average-"]'),
  ).toHaveCount(0);
  await page.getByTestId("indicator-toggle-sma").click();
  await expect(smaRow).toHaveAttribute("data-hidden", "false");
  await expectIndicatorValueNear(
    page,
    "simple-moving-average",
    expectedSma10,
    0.1,
  );

  await page.getByTestId("indicator-remove-rsi").click();
  await expect(page.getByTestId("indicator-row-rsi")).toHaveCount(0);
  await expect(
    page.locator('[data-testid^="data-window-row-relative-strength-index-"]'),
  ).toHaveCount(0);
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-workspace-indicator-count",
    "1",
  );
  await expect(page.getByTestId("workspace-save-status")).toHaveAttribute(
    "data-state",
    "saved",
  );
  await pollWorkspaceState(
    page,
    (state) =>
      state.status === "ok" &&
      state.state?.indicators.length === 1 &&
      state.state.indicators[0]?.type === "sma",
  );
  await expect(page.getByTestId("workspace-persistence-notice")).toHaveCount(0);
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});

test("Drawing tools create, select, edit, undo/redo, hide, lock, delete and clear through the object tree", async ({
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
  await page.goto("/charts?symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForChartReady(page);

  await page.getByTestId("panel-toggle-objects").click();
  await expect(page.getByTestId("chart-object-tree")).toBeVisible();
  await expect(page.getByTestId("object-tree-empty")).toBeVisible();

  await page.getByTestId("tool-hline").click();
  await expect(page.getByTestId("tool-hline")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-tool",
    "hline",
  );
  await clickPlot(page, 0.5, 0.42);
  const hlineRow = page.locator(
    '[data-testid^="object-row-"][data-drawing-type="hline"]',
  );
  await expect(hlineRow).toHaveCount(1);

  await page.getByTestId("tool-box").click();
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-tool",
    "box",
  );
  await clickPlot(page, 0.28, 0.34);
  await clickPlot(page, 0.48, 0.56);
  const boxRow = page.locator(
    '[data-testid^="object-row-"][data-drawing-type="box"]',
  );
  await expect(boxRow).toHaveCount(1);

  await page.getByTestId("tool-fibretracement").click();
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-tool",
    "fibretracement",
  );
  await clickPlot(page, 0.32, 0.25);
  await clickPlot(page, 0.55, 0.7);
  const fibRow = page.locator(
    '[data-testid^="object-row-"][data-drawing-type="fibretracement"]',
  );
  await expect(fibRow).toHaveCount(1);

  await page.getByTestId("tool-text").click();
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-tool",
    "text",
  );
  await clickPlot(page, 0.45, 0.3);
  const inlineEditor = page.locator(
    '[data-testid="vela-workspace"] textarea',
  );
  await expect(inlineEditor).toBeVisible({ timeout: 10_000 });
  await inlineEditor.fill("Breakout");
  await inlineEditor.press("Control+Enter");
  const textRow = page.locator(
    '[data-testid^="object-row-"][data-drawing-type="text"]',
  );
  await expect(textRow).toHaveCount(1);
  await expect(textRow).toHaveAttribute("data-text", "Breakout");
  await page.getByTestId("tool-pointer").click();
  await clickPlot(page, 0.72, 0.8);

  await page.getByTestId("tool-measure").click();
  await expect(page.getByTestId("tool-measure")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-mode",
    "measure",
  );
  await page.getByTestId("tool-pointer").click();
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-mode",
    "",
  );
  await expect(page.getByTestId("tool-pointer")).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  await page.getByTestId("tool-trendline").click();
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-tool",
    "trendline",
  );
  await clickPlot(page, 0.3, 0.6);
  await clickPlot(page, 0.62, 0.38);
  const trendRow = page.locator(
    '[data-testid^="object-row-"][data-drawing-type="trendline"]',
  );
  await expect(trendRow).toHaveCount(1);
  const trendId = await trendRow.getAttribute("data-drawing-id");
  const boxId = await boxRow.getAttribute("data-drawing-id");
  if (trendId === null || boxId === null) {
    throw new Error("Object tree rows lack drawing ids");
  }
  await expect(page.getByTestId("object-tree-count")).toHaveText("5 objects");

  await page.getByTestId(`object-select-${trendId}`).click();
  await expect(page.getByTestId(`object-row-${trendId}`)).toHaveAttribute(
    "data-selected",
    "true",
  );
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-selected-count",
    "1",
  );

  await page.getByTestId(`object-edit-${trendId}`).click();
  await expect(page.getByTestId("drawing-editor")).toBeVisible();
  await page.getByTestId("drawing-edit-color").fill("#ff3b30");
  await page.getByTestId("drawing-edit-width").fill("4");
  await expect(page.getByTestId(`object-row-${trendId}`)).toHaveAttribute(
    "data-line-color",
    "#ff3b30",
  );
  await expect(page.getByTestId(`object-row-${trendId}`)).toHaveAttribute(
    "data-line-width",
    "4",
  );

  await page.getByTestId("drawing-undo").click();
  await expect(page.getByTestId(`object-row-${trendId}`)).toHaveAttribute(
    "data-line-width",
    "2",
  );
  await expect(page.getByTestId(`object-row-${trendId}`)).toHaveAttribute(
    "data-line-color",
    "#ff3b30",
  );
  await page.getByTestId("drawing-redo").click();
  await expect(page.getByTestId(`object-row-${trendId}`)).toHaveAttribute(
    "data-line-width",
    "4",
  );

  await page.getByTestId(`object-visibility-${trendId}`).click();
  await expect(page.getByTestId(`object-row-${trendId}`)).toHaveAttribute(
    "data-visible",
    "false",
  );
  await expect(page.getByTestId(`object-visibility-${trendId}`)).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await page.getByTestId(`object-lock-${trendId}`).click();
  await expect(page.getByTestId(`object-row-${trendId}`)).toHaveAttribute(
    "data-locked",
    "true",
  );

  await page.getByTestId(`object-delete-${boxId}`).click();
  await expect(page.getByTestId(`object-row-${boxId}`)).toHaveCount(0);
  await expect(page.getByTestId("object-tree-count")).toHaveText("4 objects");

  await page.getByTestId("object-clear").click();
  await expect(page.getByTestId("object-tree-empty")).toBeVisible();
  await expect(page.getByTestId("object-tree-count")).toHaveText("0 objects");
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-drawing-count",
    "0",
  );
  await pollWorkspaceState(
    page,
    (state) =>
      state.status === "ok" &&
      (state.state?.drawingsBySymbol["BTC-USD"]?.drawings.length ?? 0) === 0,
  );
  await expect(page.getByTestId("workspace-save-status")).toHaveAttribute(
    "data-state",
    "saved",
  );
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});

test("Watchlist, Data Window and News panels work around the chart and persisted layout/drawings/indicators restore on reload", async ({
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
  await page.goto("/charts?symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForChartReady(page);
  await page.evaluate(() => {
    (globalThis as unknown as { __chartheartPanelMarker?: string })
      .__chartheartPanelMarker = "kept-without-reload";
  });
  documentRequests.length = 0;

  await page.getByTestId("panel-toggle-watchlist").click();
  const watchlistPanel = page.getByTestId("chart-watchlist-panel");
  await expect(watchlistPanel).toBeVisible();
  await expect(watchlistPanel).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("chart-watchlist-empty")).toBeVisible();
  await page
    .getByTestId("chart-watchlist-add-symbol")
    .selectOption("ETH-USD");
  await page.getByTestId("chart-watchlist-add-submit").click();
  await expect(
    page.getByTestId("chart-watchlist-item-ETH-USD"),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByTestId("chart-watchlist-price-ETH-USD"),
  ).toContainText("$3,456.78");

  await page.getByTestId("chart-watchlist-select-ETH-USD").click();
  await expect(page).toHaveURL(/\/charts\?symbol=ETH-USD&timeframe=1h&range=1M$/);
  await waitForChartReady(page);
  const ethFixture = await fetchFixtureChart("ETH-USD", "1h", "1M");
  const ethLastBar = ethFixture.bars.at(-1);
  if (ethLastBar === undefined) {
    throw new Error("ETH-USD fixture has no bars");
  }
  const ethCloses = ethFixture.bars.map((bar) => Number(bar.close));
  const expectedEthSma10 = smaLast(ethCloses, 10);
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-symbol",
    "ETH-USD",
  );
  await expect(page.getByTestId("chart-legend-symbol")).toHaveText("ETH-USD");
  expect(
    await page.evaluate(
      () =>
        (globalThis as unknown as { __chartheartPanelMarker?: string })
          .__chartheartPanelMarker,
    ),
  ).toBe("kept-without-reload");
  expect(documentRequests).toHaveLength(0);
  await expect(page.getByTestId("chart-watchlist-panel")).toHaveAttribute(
    "data-state",
    "ready",
  );
  await expect(
    page.getByTestId("chart-watchlist-item-ETH-USD"),
  ).toHaveAttribute("data-selected", "true");

  await page.getByTestId("panel-toggle-data").click();
  await expect(page.getByTestId("chart-data-window")).toBeVisible();
  await expect(page.getByTestId("data-window-bar")).toHaveAttribute(
    "data-open",
    ethLastBar.open,
  );
  await expect(page.getByTestId("data-window-bar")).toHaveAttribute(
    "data-high",
    ethLastBar.high,
  );
  await expect(page.getByTestId("data-window-bar")).toHaveAttribute(
    "data-low",
    ethLastBar.low,
  );
  await expect(page.getByTestId("data-window-bar")).toHaveAttribute(
    "data-close",
    ethLastBar.close,
  );
  await expect(page.getByTestId("data-window-bar")).toHaveAttribute(
    "data-volume",
    ethLastBar.volume,
  );
  await expect(page.getByTestId("data-window-bar")).toHaveAttribute(
    "data-timestamp",
    String(ethLastBar.timestampMs),
  );
  await expect(page.getByTestId("data-window-source")).toContainText("Coinbase");
  await expect(page.getByTestId("data-window-precision")).toContainText(
    "2 decimals",
  );
  await expect(page.getByTestId("data-window-freshness")).toHaveAttribute(
    "data-freshness",
    "live",
  );
  const dataBox = await dataCanvasBox(page);
  await page.mouse.move(
    dataBox.x + dataBox.width * 0.5,
    dataBox.y + dataBox.height * 0.5,
  );
  await expect
    .poll(async () =>
      page.getByTestId("data-window-bar").getAttribute("data-bar-mode"),
    )
    .toBe("selected");
  const selectedTimestamp = Number(
    await page.getByTestId("data-window-bar").getAttribute("data-timestamp"),
  );
  const selectedFixtureBar = ethFixture.bars.find(
    (bar) => bar.timestampMs === selectedTimestamp,
  );
  if (selectedFixtureBar === undefined) {
    throw new Error(
      `Data Window selected bar ${String(selectedTimestamp)} is not in the fixture`,
    );
  }
  await expect(page.getByTestId("data-window-bar")).toHaveAttribute(
    "data-open",
    selectedFixtureBar.open,
  );
  await expect(page.getByTestId("data-window-bar")).toHaveAttribute(
    "data-close",
    selectedFixtureBar.close,
  );
  await page.mouse.move(8, 8);

  await page.getByTestId("panel-toggle-news").click();
  const newsPanel = page.getByTestId("chart-news-panel");
  await expect(newsPanel).toBeVisible();
  await expect(newsPanel).toHaveAttribute("data-state", "ready", {
    timeout: 15_000,
  });
  const calendarResponse = await page.request.get(
    `${baseURL}/api/news/calendar`,
  );
  expect(calendarResponse.status()).toBe(200);
  const calendar = (await calendarResponse.json()) as ApiNewsCalendar;
  const firstNews = calendar.news[0];
  if (firstNews === undefined) {
    throw new Error("Macro fixture returned no official news item");
  }
  await expect(page.getByTestId("chart-news-item-0")).toHaveAttribute(
    "data-news-id",
    firstNews.id,
  );
  await expect(page.getByTestId("chart-news-link-0")).toHaveText(
    firstNews.title,
  );
  await expect(page.getByTestId("chart-news-link-0")).toHaveAttribute(
    "href",
    firstNews.link,
  );
  await expect(page.getByTestId("chart-news-link-0")).toHaveAttribute(
    "rel",
    "noopener noreferrer",
  );
  const treasuryRelease = calendar.releases.find(
    (release) => release.id === "treasury_10y",
  );
  if (treasuryRelease === undefined) {
    throw new Error("Macro fixture returned no Treasury 10Y release");
  }
  await expect(page.getByTestId("chart-release-treasury_10y")).toHaveAttribute(
    "data-raw-value",
    treasuryRelease.rawValue ?? "",
  );
  await expect(page.getByTestId("chart-release-value-treasury_10y")).toContainText(
    "4.18",
  );
  await expect(page.getByTestId("chart-release-bea_gdp")).toHaveAttribute(
    "data-status",
    "gap",
  );
  await expect(page.getByTestId("chart-release-gap-bea_gdp")).toContainText(
    "BEA API UserID is not configured",
  );
  await expect(page.getByTestId("chart-news-gaps")).toBeVisible();

  // Persist a drawing, lock and indicator config, then reload.
  await page.getByTestId("panel-toggle-objects").click();
  await page.getByTestId("tool-hline").click();
  await clickPlot(page, 0.48, 0.44);
  const hlineRow = page.locator(
    '[data-testid^="object-row-"][data-drawing-type="hline"]',
  );
  await expect(hlineRow).toHaveCount(1);
  const hlineId = await hlineRow.getAttribute("data-drawing-id");
  if (hlineId === null) {
    throw new Error("Persisted hline row lacks an id");
  }
  await page.getByTestId(`object-edit-${hlineId}`).click();
  await page.getByTestId("drawing-edit-color").fill("#00ff88");
  await page.getByTestId("drawing-edit-done").click();
  await page.getByTestId(`object-lock-${hlineId}`).click();
  await expect(page.getByTestId(`object-row-${hlineId}`)).toHaveAttribute(
    "data-locked",
    "true",
  );

  await page.getByTestId("panel-toggle-data").click();
  await page.getByTestId("indicator-panel-toggle").click();
  await page.getByTestId("indicator-type-select").selectOption("sma");
  await page.getByTestId("indicator-add").click();
  await expect(page.getByTestId("indicator-row-sma")).toBeVisible();
  await page.getByTestId("indicator-input-sma-length").fill("10");
  await expectIndicatorValueNear(
    page,
    "simple-moving-average",
    expectedEthSma10,
    0.1,
  );
  await expect(page.getByTestId("workspace-save-status")).toHaveAttribute(
    "data-state",
    "saved",
  );
  await pollWorkspaceState(
    page,
    (state) =>
      state.status === "ok" &&
      state.state?.panel === "data" &&
      state.state.selection.symbol === "ETH-USD" &&
      state.state.indicators.find((indicator) => indicator.type === "sma")
        ?.inputs.length === 10 &&
      state.state.drawingsBySymbol["ETH-USD"]?.drawings.some(
        (drawing) =>
          drawing.id === hlineId &&
          drawing.locked &&
          drawing.style.lineColor === "#00ff88",
      ) === true,
  );

  await page.reload();
  await waitForChartReady(page);
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-symbol",
    "ETH-USD",
  );
  await expect(page.getByTestId("chart-data-window")).toBeVisible();
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-workspace-panel",
    "data",
  );
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-workspace-indicator-count",
    "1",
  );
  await expectIndicatorValueNear(
    page,
    "simple-moving-average",
    expectedEthSma10,
    0.1,
  );
  await page.getByTestId("panel-toggle-objects").click();
  const restoredRow = page.getByTestId(`object-row-${hlineId}`);
  await expect(restoredRow).toBeVisible();
  await expect(restoredRow).toHaveAttribute("data-locked", "true");
  await expect(restoredRow).toHaveAttribute("data-line-color", "#00ff88");
  await page.getByTestId("indicator-panel-toggle").click();
  await expect(page.getByTestId("indicator-row-sma")).toBeVisible();
  await expect(page.getByTestId("indicator-input-sma-length")).toHaveValue(
    "10",
  );
  await expect(page.getByTestId("workspace-persistence-notice")).toHaveCount(0);
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});

test("Corrupted saved state falls back safely; workspace is accessible, keyboard-focusable and responsive in both themes", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const externalRequests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    if (/^https?:\/\//.test(request.url())) {
      try {
        const host = new URL(request.url()).hostname;
        if (host !== "127.0.0.1" && host !== "localhost") {
          externalRequests.push(request.url());
        }
      } catch {
        // Ignore unparseable request URLs.
      }
    }
  });

  await loginThroughUi(page);
  psql(
    `INSERT INTO chart_workspaces (operator_email, schema_version, state, updated_at, updated_by)
     VALUES ('${ADMIN_EMAIL}', 9, '{"broken":true}'::jsonb, now(), 'admin:${ADMIN_EMAIL}')
     ON CONFLICT (operator_email) DO UPDATE SET
       schema_version = EXCLUDED.schema_version,
       state = EXCLUDED.state,
       updated_at = now()`,
  );
  await page.goto("/charts?symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForChartReady(page);
  const notice = page.getByTestId("workspace-persistence-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("unsupported schema version 9");
  await expect(notice).toContainText("Safe defaults were loaded");
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-workspace-indicator-count",
    "0",
  );
  await expect(page.getByTestId("chart-legend-symbol")).toHaveText("BTC-USD");

  psql(
    `UPDATE chart_workspaces
     SET schema_version = 1,
         state = '{"schemaVersion":1,"layout":"single"}'::jsonb
     WHERE operator_email = '${ADMIN_EMAIL}'`,
  );
  await page.reload();
  await waitForChartReady(page);
  await expect(page.getByTestId("workspace-persistence-notice")).toContainText(
    "failed schema validation",
  );
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-workspace-indicator-count",
    "0",
  );

  // Start from a clean empty workspace for accessibility/theme checks.
  psql("DELETE FROM chart_layouts");
  psql("DELETE FROM chart_workspaces");
  await page.goto("/charts?symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForChartReady(page);

  await page.getByTestId("indicator-panel-toggle").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("chart-indicator-panel")).toBeVisible();
  await expect(page.getByTestId("indicator-panel-toggle")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("chart-indicator-panel")).toHaveCount(0);
  await expect(page.getByTestId("indicator-panel-toggle")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await page.getByTestId("tool-hline").focus();
  await page.keyboard.press("Space");
  await expect(page.getByTestId("tool-hline")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByTestId("vela-workspace")).toHaveAttribute(
    "data-tool",
    "hline",
  );
  await page.getByTestId("tool-pointer").click();

  await page.getByTestId("panel-toggle-data").click();
  await expect(page.getByTestId("chart-data-window")).toBeVisible();

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expect(page.getByTestId("charts-page")).toHaveAttribute(
        "data-chart-theme",
        theme,
      );
      await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
        "data-chart-theme",
        theme,
      );
      await expect
        .poll(async () => {
          const current = await page.evaluate(() => {
            const scope = globalThis as unknown as {
              document: { querySelector: (selector: string) => unknown };
              getComputedStyle: (element: unknown) => {
                backgroundColor: string;
              };
            };
            const root = scope.document.querySelector(".vela-workspace");
            return root === null
              ? null
              : scope.getComputedStyle(root).backgroundColor;
          });
          return current;
        })
        .toBe(theme === "dark" ? "rgb(19, 23, 34)" : "rgb(255, 255, 255)");
      await expect(page.getByTestId("chart-workspace-toolbar")).toBeVisible();
      await expect(page.getByTestId("chart-data-window")).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expect(page.getByTestId("chart-controls")).toBeVisible();

      const unnamedControls = await page.evaluate(() => {
        const scope = globalThis as unknown as {
          document: {
            querySelectorAll: (selector: string) => Iterable<{
              tagName?: string;
              id?: string;
              textContent?: string | null;
              getAttribute?: (name: string) => string | null;
              getClientRects?: () => { length: number }[];
            }>;
            getElementById: (id: string) => { textContent?: string | null } | null;
            querySelector: (selector: string) => { textContent?: string | null } | null;
          };
        };
        const missing: string[] = [];
        const elements = scope.document.querySelectorAll(
          '[data-testid="chart-workspace-toolbar"] button, [data-testid="chart-workspace-toolbar"] input, [data-testid="chart-workspace-toolbar"] select, [data-testid="chart-side-panel"] button, [data-testid="chart-side-panel"] input, [data-testid="chart-side-panel"] select',
        );
        for (const element of elements) {
          if (
            element.getClientRects === undefined ||
            element.getClientRects().length === 0
          ) {
            continue;
          }
          const ariaLabel = element.getAttribute?.("aria-label")?.trim() ?? "";
          const labelledBy =
            element.getAttribute?.("aria-labelledby")?.trim() ?? "";
          const title = element.getAttribute?.("title")?.trim() ?? "";
          const text = element.textContent?.trim() ?? "";
          let labelledByText = "";
          if (labelledBy.length > 0) {
            labelledByText = labelledBy
              .split(/\s+/)
              .map(
                (id) =>
                  scope.document.getElementById(id)?.textContent?.trim() ?? "",
              )
              .join(" ")
              .trim();
          }
          let labelText = "";
          if (element.id !== undefined && element.id.length > 0) {
            const label = scope.document.querySelector(
              `label[for="${element.id}"]`,
            );
            labelText = label?.textContent?.trim() ?? "";
          }
          if (
            ariaLabel.length === 0 &&
            labelledByText.length === 0 &&
            title.length === 0 &&
            text.length === 0 &&
            labelText.length === 0
          ) {
            missing.push(element.tagName ?? "unknown");
          }
        }
        return missing;
      });
      expect(unnamedControls).toEqual([]);
    }
  }

  // Keyboard Tab traversal reaches chart host controls with a visible focus ring.
  await page.keyboard.press("Tab");
  let reachedHostControl = false;
  for (let step = 0; step < 80; step += 1) {
    const focused = await page.evaluate(() => {
      const scope = globalThis as unknown as {
        document: { activeElement: unknown };
        getComputedStyle: (element: unknown) => {
          outlineStyle: string;
          outlineWidth: string;
          outlineColor: string;
          boxShadow: string;
        };
      };
      const element = scope.document.activeElement as {
        tagName?: string;
        closest?: (selector: string) => unknown;
        getAttribute?: (name: string) => string | null;
      } | null;
      if (element === null || element === undefined) {
        return null;
      }
      const style = scope.getComputedStyle(element);
      return {
        tagName: element.tagName ?? "UNKNOWN",
        inHost: Boolean(
          element.closest?.(
            '[data-testid="chart-workspace-toolbar"], [data-testid="chart-side-panel"], [data-testid="chart-indicator-panel"]',
          ),
        ),
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        outlineColor: style.outlineColor,
        boxShadow: style.boxShadow,
      };
    });
    if (focused === null) {
      break;
    }
    if (focused.inHost) {
      reachedHostControl = true;
      const hasOutline =
        focused.outlineStyle !== "none" &&
        Number.parseFloat(focused.outlineWidth) >= 2 &&
        focused.outlineColor !== "rgba(0, 0, 0, 0)";
      const hasShadow =
        focused.boxShadow !== "none" && focused.boxShadow.trim().length > 0;
      expect(
        hasOutline || hasShadow,
        `Focus ring missing on ${focused.tagName}`,
      ).toBe(true);
    }
    await page.keyboard.press("Tab");
  }
  expect(reachedHostControl).toBe(true);

  expect(externalRequests).toEqual([]);
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});

test("Browser history restores chart selection and layout from the URL", async ({
  page,
}) => {
  await loginThroughUi(page);
  await page.goto("/charts?symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForChartReady(page);
  const workspace = page.getByTestId("chart-workspace");
  await expect(workspace).toHaveAttribute("data-symbol", "BTC-USD");
  await expect(workspace).toHaveAttribute("data-timeframe", "1h");

  await page.getByTestId("chart-timeframe-select").selectOption("4h");
  await expect(page).toHaveURL(/timeframe=4h/);
  await expect(workspace).toHaveAttribute("data-timeframe", "4h");

  await page.getByTestId("chart-timeframe-select").selectOption("1d");
  await expect(page).toHaveURL(/timeframe=1d/);
  await expect(workspace).toHaveAttribute("data-timeframe", "1d");

  await page.goBack();
  await expect(page).toHaveURL(/timeframe=4h/);
  await expect(workspace).toHaveAttribute("data-timeframe", "4h");
  await expect(page.getByTestId("chart-timeframe-select")).toHaveValue("4h");

  await page.goBack();
  await expect(page).toHaveURL(/timeframe=1h/);
  await expect(workspace).toHaveAttribute("data-timeframe", "1h");
  await expect(page.getByTestId("chart-timeframe-select")).toHaveValue("1h");

  await page.goForward();
  await expect(page).toHaveURL(/timeframe=4h/);
  await expect(workspace).toHaveAttribute("data-timeframe", "4h");

  await page.getByTestId("chart-layout-grid").click();
  await expect(page).toHaveURL(/layout=grid/);
  await expect(page.getByTestId("chart-grid")).toBeVisible();
  await page.goBack();
  await expect(page).not.toHaveURL(/layout=grid/);
  await expect(page.getByTestId("chart-grid")).toHaveCount(0);
  await expect(workspace).toHaveAttribute("data-timeframe", "4h");
});
