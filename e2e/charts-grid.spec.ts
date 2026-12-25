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

function psql(query: string): string {
  return execFileSync(
    "docker",
    [
      "compose",
      "-f",
      "compose.yaml",
      "-p",
      composeProject,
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
    ],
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
  const response = await fetch(`${fixtureURL}/__fixture/reset`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200) {
    throw new Error(`fixture reset failed with HTTP ${String(response.status)}`);
  }
}

async function postFixture(
  path: string,
  body: Record<string, unknown> = {},
): Promise<void> {
  const response = await fetch(`${fixtureURL}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200) {
    throw new Error(
      `fixture control ${path} failed with HTTP ${String(response.status)}`,
    );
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
      throw new Error(`E2E login failed with HTTP ${String(response.status())}`);
    }
  }
  await expect(page).toHaveURL(/\/$/);
  await expect(marketHeading).toBeVisible();
}

async function waitForSingleChartReady(page: Page): Promise<void> {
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

async function waitForGridReady(page: Page): Promise<void> {
  await expect(page.getByTestId("chart-grid")).toBeVisible({ timeout: 30_000 });
  for (const cellId of ["cell-1", "cell-2", "cell-3", "cell-4"]) {
    const cell = page.getByTestId(`chart-${cellId}`);
    await expect(cell).toHaveAttribute("data-chart-state", "ready", {
      timeout: 30_000,
    });
    await expect(
      cell.locator('[data-testid^="vela-workspace"]'),
    ).toHaveAttribute("data-vela-state", "ready", { timeout: 30_000 });
    await expect(cell.getByTestId("chart-stream-status")).toHaveAttribute(
      "data-stream-state",
      "live",
      { timeout: 20_000 },
    );
  }
}

async function waitForCellReady(page: Page, cellId: string): Promise<void> {
  const cell = page.getByTestId(`chart-${cellId}`);
  await expect(cell).toHaveAttribute("data-chart-state", "ready", {
    timeout: 30_000,
  });
  await expect(
    cell.locator('[data-testid^="vela-workspace"]'),
  ).toHaveAttribute("data-vela-state", "ready", { timeout: 30_000 });
  await expect(cell.getByTestId("chart-stream-status")).toHaveAttribute(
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

interface WorkspaceApiResponse {
  readonly status: string;
  readonly state: null | {
    readonly layout: string;
    readonly activeCellId: string;
    readonly panel: string | null;
    readonly selection: {
      readonly symbol: string;
      readonly timeframe: string;
      readonly rangePreset: string;
    };
    readonly cells: readonly {
      readonly id: string;
      readonly selection: {
        readonly symbol: string;
        readonly timeframe: string;
        readonly rangePreset: string;
      };
      readonly indicators: readonly { readonly type: string }[];
    }[];
    readonly indicators: readonly { readonly type: string }[];
  };
}

interface SavedLayoutApiResponse {
  readonly schemaVersion: number;
  readonly layouts: readonly {
    readonly id: string;
    readonly name: string;
    readonly layout: string;
    readonly activeCellId: string;
    readonly cells: readonly {
      readonly id: string;
      readonly selection: {
        readonly symbol: string;
        readonly timeframe: string;
        readonly rangePreset: string;
      };
      readonly indicators: readonly { readonly type: string }[];
    }[];
  }[];
  readonly invalidCount: number;
}

async function workspaceFromApi(page: Page): Promise<WorkspaceApiResponse> {
  const response = await page.request.get(
    `${baseURL}/api/market/chart/workspace`,
  );
  expect(response.status()).toBe(200);
  return (await response.json()) as WorkspaceApiResponse;
}

async function savedLayoutsFromApi(
  page: Page,
): Promise<SavedLayoutApiResponse> {
  const response = await page.request.get(
    `${baseURL}/api/market/chart/layouts`,
  );
  expect(response.status()).toBe(200);
  return (await response.json()) as SavedLayoutApiResponse;
}

async function pollWorkspace(
  page: Page,
  predicate: (response: WorkspaceApiResponse) => boolean,
): Promise<void> {
  await expect
    .poll(async () => predicate(await workspaceFromApi(page)), {
      timeout: 15_000,
    })
    .toBe(true);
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

test("switches between single chart and 2x2 grid, keeps per-cell state, shares feed/stream, updates live and switches symbols from a grid cell", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const externalRequests: string[] = [];
  const documentRequests: string[] = [];
  const barsRequests: string[] = [];
  const streamRequests: string[] = [];
  const requestUrl = (url: string): URL | null => {
    try {
      return new URL(url);
    } catch {
      return null;
    }
  };
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    const url = requestUrl(request.url());
    if (url === null) {
      return;
    }
    if (url.pathname.startsWith("/api/market/chart/")) {
      if (url.pathname === "/api/market/chart/bars") {
        barsRequests.push(request.url());
      }
      if (url.pathname === "/api/market/chart/stream") {
        streamRequests.push(request.url());
      }
    }
    if (request.resourceType() === "document") {
      documentRequests.push(request.url());
    }
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname !== "127.0.0.1" &&
      url.hostname !== "localhost"
    ) {
      externalRequests.push(request.url());
    }
  });

  await loginThroughUi(page);
  await page.goto("/charts?symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForSingleChartReady(page);
  await page.evaluate(() => {
    (
      globalThis as unknown as { __chartheartGridMarker?: string }
    ).__chartheartGridMarker = "kept-without-reload";
  });
  documentRequests.length = 0;
  streamRequests.length = 0;

  const initialBtcRequests = barsRequests.filter((url) => {
    const parsed = url;
    return (
      parsed.includes("/bars?") &&
      parsed.includes("symbol=BTC-USD") &&
      parsed.includes("timeframe=1h") &&
      parsed.includes("range=1M")
    );
  }).length;
  expect(initialBtcRequests).toBeGreaterThanOrEqual(1);

  await page.getByTestId("chart-layout-grid").click();
  await expect(page).toHaveURL(/layout=grid/);
  await expect(page.getByTestId("chart-grid")).toBeVisible();
  await waitForGridReady(page);

  const expectedCells = [
    ["chart-cell-1", "BTC-USD", "1h", "1M"],
    ["chart-cell-2", "ETH-USD", "1h", "1M"],
    ["chart-cell-3", "SOL-USD", "1h", "1M"],
    ["chart-cell-4", "BTC-USD", "4h", "1M"],
  ] as const;
  for (const [testId, symbol, timeframe, range] of expectedCells) {
    const cell = page.getByTestId(testId);
    await expect(cell).toHaveAttribute("data-symbol", symbol);
    await expect(cell).toHaveAttribute("data-timeframe", timeframe);
    await expect(cell).toHaveAttribute("data-range", range);
    await expect(cell).toHaveAttribute("data-venue", "Coinbase");
    await expect(cell).toHaveAttribute("data-source", "coinbase");
    await expect(cell).toHaveAttribute("data-freshness", "live");
    await expect(cell).toHaveAttribute("data-delay-tier", "real-time");
    await expect(cell.getByTestId("chart-legend-symbol")).toHaveText(symbol);
    await expect(cell.getByTestId("chart-legend-venue")).toHaveText("Coinbase");
    await expect(cell.getByTestId("chart-legend-freshness")).toHaveText("Live");
    await expect(cell.getByTestId("chart-legend-delay")).toHaveText("Real-time");
  }
  await expect(page.getByTestId("chart-cell-1")).toHaveAttribute(
    "data-cell-active",
    "true",
  );

  // Shared feed: the initial BTC-USD 1h 1M history request is reused by both
  // the single chart and the grid; default grid cells add one request each.
  expect(
    barsRequests.filter(
      (url) =>
        url.includes("symbol=BTC-USD") &&
        url.includes("timeframe=1h") &&
        url.includes("range=1M"),
    ),
  ).toHaveLength(1);
  // Shared stream: four default cells open four unique live streams; BTC-USD
  // 1h is shared when another cell switches to the same series below.
  expect(streamRequests).toHaveLength(4);
  expect(
    streamRequests.filter(
      (url) =>
        url.includes("symbol=BTC-USD") && url.includes("timeframe=1h"),
    ),
  ).toHaveLength(1);

  // Independent per-cell timeframe/range/symbol changes.
  await page.getByTestId("chart-cell-2-timeframe-select").selectOption("4h");
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-timeframe",
    "4h",
  );
  await waitForCellReady(page, "cell-2");
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-symbol",
    "ETH-USD",
  );
  await expect(page.getByTestId("chart-cell-1")).toHaveAttribute(
    "data-timeframe",
    "1h",
  );

  await page.getByTestId("chart-cell-4-range-3M").click();
  await expect(page.getByTestId("chart-cell-4")).toHaveAttribute(
    "data-range",
    "3M",
  );
  await waitForCellReady(page, "cell-4");
  await expect(page.getByTestId("chart-cell-4")).toHaveAttribute(
    "data-timeframe",
    "4h",
  );
  await expect(page.getByTestId("chart-cell-1")).toHaveAttribute(
    "data-range",
    "1M",
  );

  const barsBeforeDuplicate = barsRequests.length;
  const streamsBeforeDuplicate = streamRequests.length;
  await page.getByTestId("chart-cell-3-symbol-search-input").fill("btc");
  const btcResult = page.locator(
    '[data-testid="chart-cell-3-symbol-result"][data-symbol="BTC-USD"]',
  );
  await expect(btcResult).toBeVisible({ timeout: 10_000 });
  await btcResult.click();
  await expect(page.getByTestId("chart-cell-3")).toHaveAttribute(
    "data-symbol",
    "BTC-USD",
  );
  await expect(page.getByTestId("chart-cell-3")).toHaveAttribute(
    "data-timeframe",
    "1h",
  );
  await expect(page.getByTestId("chart-cell-3")).toHaveAttribute(
    "data-range",
    "1M",
  );
  await waitForCellReady(page, "cell-3");
  expect(barsRequests.length).toBe(barsBeforeDuplicate);
  expect(streamRequests.length).toBe(streamsBeforeDuplicate);
  expect(
    barsRequests.filter(
      (url) =>
        url.includes("symbol=BTC-USD") &&
        url.includes("timeframe=1h") &&
        url.includes("range=1M"),
    ),
  ).toHaveLength(1);
  expect(
    streamRequests.filter(
      (url) =>
        url.includes("symbol=BTC-USD") && url.includes("timeframe=1h"),
    ),
  ).toHaveLength(1);
  await expect(page.getByTestId("chart-cell-3")).toHaveAttribute(
    "data-cell-active",
    "true",
  );
  await expect(page.getByTestId("chart-active-cell-label")).toContainText(
    "Cell 3 · BTC-USD",
  );

  // Per-cell indicators: the active cell owns its own indicator ledger.
  await page
    .getByTestId("chart-cell-2")
    .getByTestId("chart-legend-symbol")
    .click();
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-cell-active",
    "true",
  );
  await expect(page.getByTestId("chart-active-cell-label")).toContainText(
    "Cell 2 · ETH-USD",
  );
  await expect(page.getByTestId("chart-workspace-toolbar")).toBeVisible();
  await page.getByTestId("indicator-panel-toggle").click();
  await expect(page.getByTestId("chart-indicator-panel")).toBeVisible();
  await page.getByTestId("indicator-type-select").selectOption("rsi");
  await page.getByTestId("indicator-add").click();
  const rsiRow = page.getByTestId("indicator-row-rsi");
  await expect(rsiRow).toBeVisible();
  await expect(rsiRow).toHaveAttribute("data-present", "true");
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-workspace-indicator-count",
    "1",
  );
  for (const otherId of ["cell-1", "cell-3", "cell-4"]) {
    await expect(page.getByTestId(`chart-${otherId}`)).toHaveAttribute(
      "data-workspace-indicator-count",
      "0",
    );
  }
  await page.getByTestId("indicator-panel-toggle").click();
  await expect(page.getByTestId("chart-indicator-panel")).toHaveCount(0);

  // Live updates reach both cells sharing BTC-USD 1h and leave ETH untouched.
  await postFixture("/__fixture/chart/tick", {
    symbol: "BTC-USD",
    granularity: 3600,
    close: "97123.00",
  });
  for (const cellId of ["cell-1", "cell-3"]) {
    const cell = page.getByTestId(`chart-${cellId}`);
    await expect(cell.getByTestId("chart-legend-price")).toHaveAttribute(
      "data-price",
      "97123.00",
      { timeout: 15_000 },
    );
    await expect(cell.getByTestId("chart-legend-price")).toHaveText(
      "$97,123.00",
    );
    await expect(cell).toHaveAttribute("data-last-price", "97123.00");
    await expect(cell).toHaveAttribute("data-freshness", "live");
  }
  await expect(
    page.getByTestId("chart-cell-2").getByTestId("chart-legend-price"),
  ).toHaveAttribute("data-price", "3456.78");

  // Watchlist switching targets the active grid cell without a page reload.
  await page.getByTestId("panel-toggle-watchlist").click();
  const watchlistPanel = page.getByTestId("chart-watchlist-panel");
  await expect(watchlistPanel).toBeVisible();
  await expect(watchlistPanel).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("chart-watchlist-empty")).toBeVisible();
  await page
    .getByTestId("chart-watchlist-add-symbol")
    .selectOption("SOL-USD");
  await page.getByTestId("chart-watchlist-add-submit").click();
  await expect(
    page.getByTestId("chart-watchlist-item-SOL-USD"),
  ).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("chart-watchlist-select-SOL-USD").click();
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-symbol",
    "SOL-USD",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-timeframe",
    "4h",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-range",
    "1M",
  );
  await waitForCellReady(page, "cell-2");
  await expect(page).toHaveURL(
    /\/charts\?layout=grid&symbol=SOL-USD&timeframe=4h&range=1M$/,
  );
  await expect(page.getByTestId("chart-cell-1")).toHaveAttribute(
    "data-symbol",
    "BTC-USD",
  );
  await expect(page.getByTestId("chart-cell-3")).toHaveAttribute(
    "data-symbol",
    "BTC-USD",
  );
  await expect(page.getByTestId("chart-cell-4")).toHaveAttribute(
    "data-symbol",
    "BTC-USD",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-workspace-indicator-count",
    "1",
  );
  await expect(page.getByTestId("chart-watchlist-panel")).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 15_000 },
  );
  await expect(
    page.getByTestId("chart-watchlist-item-SOL-USD"),
  ).toHaveAttribute("data-selected", "true");

  // Attribution is present in multi-chart view (host footer and Vela mark).
  const attribution = page.getByTestId("chart-attribution");
  await expect(attribution).toBeVisible();
  await expect(attribution).toContainText("Multi-chart 2×2 grid");
  await expect(attribution).toContainText("shared validated market feed");
  await expect(page.getByTestId("vela-attribution-link")).toHaveText("Vela™");
  await expect(page.getByTestId("vela-attribution-link")).toHaveAttribute(
    "href",
    "https://velacharts.dev",
  );
  await expect(page.getByTestId("chart-notices-link")).toHaveAttribute(
    "href",
    "/third-party-notices.txt",
  );
  const velaAttribution = page.locator(".vela-attribution:visible").first();
  await expect(velaAttribution).toBeVisible();
  await expect(velaAttribution).toHaveAttribute("href", /velacharts\.dev/);
  await expect(page.getByTestId("chart-cell-1-attribution")).toContainText(
    "BTC-USD",
  );
  await expect(page.getByTestId("chart-cell-2-attribution")).toContainText(
    "SOL-USD",
  );
  await expect(page.getByTestId("chart-cell-4-attribution")).toContainText(
    "4h",
  );

  expect(
    await page.evaluate(
      () =>
        (
          globalThis as unknown as { __chartheartGridMarker?: string }
        ).__chartheartGridMarker,
    ),
  ).toBe("kept-without-reload");
  expect(documentRequests).toHaveLength(0);
  expect(externalRequests).toEqual([]);
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});

test("saves, loads, reloads and deletes named layouts and falls back safely for invalid saved layouts", async ({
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

  await loginThroughUi(page);
  await page.goto("/charts?layout=grid&symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForGridReady(page);

  // Configure a distinctive grid: ETH-USD 4h 3M with EMA only on cell 2.
  await page.getByTestId("chart-cell-2-timeframe-select").selectOption("4h");
  await page.getByTestId("chart-cell-2-range-3M").click();
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-symbol",
    "ETH-USD",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-timeframe",
    "4h",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-range",
    "3M",
  );
  await waitForCellReady(page, "cell-2");
  await page
    .getByTestId("chart-cell-2")
    .getByTestId("chart-legend-symbol")
    .click();
  await page.getByTestId("indicator-panel-toggle").click();
  await page.getByTestId("indicator-type-select").selectOption("ema");
  await page.getByTestId("indicator-add").click();
  await expect(page.getByTestId("indicator-row-ema")).toBeVisible();
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-workspace-indicator-count",
    "1",
  );
  await expect(page.getByTestId("workspace-save-status")).toHaveAttribute(
    "data-state",
    "saved",
    { timeout: 15_000 },
  );
  await pollWorkspace(
    page,
    (response) =>
      response.status === "ok" &&
      response.state?.layout === "grid" &&
      response.state.cells.find((cell) => cell.id === "cell-2")?.selection
        .symbol === "ETH-USD" &&
      response.state.cells.find((cell) => cell.id === "cell-2")?.selection
        .timeframe === "4h" &&
      response.state.cells.find((cell) => cell.id === "cell-2")?.indicators[0]
        ?.type === "ema",
  );

  await page.getByTestId("chart-saved-layout-name").fill("Majors 2x2");
  await page.getByTestId("chart-saved-layout-save").click();
  await expect(page.getByTestId("chart-saved-layout-notice")).toContainText(
    'Saved layout "Majors 2x2"',
    { timeout: 15_000 },
  );
  const savedList = await savedLayoutsFromApi(page);
  expect(savedList.invalidCount).toBe(0);
  expect(savedList.layouts).toHaveLength(1);
  const savedId = savedList.layouts[0]?.id ?? "";
  expect(savedId.length).toBeGreaterThan(0);
  expect(savedList.layouts[0]).toMatchObject({
    name: "Majors 2x2",
    layout: "grid",
    activeCellId: "cell-2",
  });
  expect(
    savedList.layouts[0]?.cells.find((cell) => cell.id === "cell-2"),
  ).toMatchObject({
    selection: {
      symbol: "ETH-USD",
      timeframe: "4h",
      rangePreset: "3M",
    },
    indicators: [{ type: "ema" }],
  });
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE action = 'chart.layout.saved' AND outcome = 'created' AND metadata->>'layoutId' = '${savedId}'`,
    ),
  ).toBe("1");

  await page.reload();
  await waitForGridReady(page);
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-symbol",
    "ETH-USD",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-timeframe",
    "4h",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-range",
    "3M",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-workspace-indicator-count",
    "1",
  );
  await expect(page.getByTestId("chart-cell-1")).toHaveAttribute(
    "data-symbol",
    "BTC-USD",
  );
  await expect(page.getByTestId("chart-cell-1")).toHaveAttribute(
    "data-timeframe",
    "1h",
  );
  await expect(page.getByTestId("chart-saved-layout-select")).toContainText(
    "Majors 2x2 (2×2)",
  );

  // Modify the current workspace, then load the saved layout back.
  await page.getByTestId("chart-layout-single").click();
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-chart-state",
    "ready",
    { timeout: 30_000 },
  );
  await page.getByTestId("chart-symbol-search-input").fill("link");
  const linkResult = page.locator(
    '[data-testid="chart-symbol-result"][data-symbol="LINK-USD"]',
  );
  await expect(linkResult).toBeVisible({ timeout: 10_000 });
  await linkResult.click();
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-symbol",
    "LINK-USD",
  );
  await waitForSingleChartReady(page);

  await page
    .getByTestId("chart-saved-layout-select")
    .selectOption(savedId);
  await page.getByTestId("chart-saved-layout-load").click();
  await expect(page.getByTestId("chart-saved-layout-notice")).toContainText(
    'Loaded layout "Majors 2x2"',
  );
  await waitForGridReady(page);
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-symbol",
    "ETH-USD",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-timeframe",
    "4h",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-range",
    "3M",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-workspace-indicator-count",
    "1",
  );
  await expect(page.getByTestId("chart-cell-1")).toHaveAttribute(
    "data-symbol",
    "BTC-USD",
  );
  await expect(page).toHaveURL(
    /\/charts\?layout=grid&symbol=ETH-USD&timeframe=4h&range=3M$/,
  );
  await pollWorkspace(
    page,
    (response) =>
      response.status === "ok" &&
      response.state?.layout === "grid" &&
      response.state.activeCellId === "cell-2" &&
      response.state.cells.find((cell) => cell.id === "cell-2")?.selection
        .symbol === "ETH-USD",
  );

  await page.reload();
  await waitForGridReady(page);
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-symbol",
    "ETH-USD",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-timeframe",
    "4h",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-range",
    "3M",
  );
  await expect(page.getByTestId("chart-cell-2")).toHaveAttribute(
    "data-workspace-indicator-count",
    "1",
  );
  await expect(page.getByTestId("chart-cell-4")).toHaveAttribute(
    "data-symbol",
    "BTC-USD",
  );

  // Delete the saved layout.
  await expect(page.getByTestId("chart-saved-layout-select")).toContainText(
    "Majors 2x2 (2×2)",
  );
  await page.getByTestId("chart-saved-layout-select").selectOption(savedId);
  await page.getByTestId("chart-saved-layout-delete").click();
  await expect(page.getByTestId("chart-saved-layout-notice")).toContainText(
    'Deleted saved layout "Majors 2x2"',
    { timeout: 15_000 },
  );
  expect(await savedLayoutsFromApi(page)).toMatchObject({
    layouts: [],
    invalidCount: 0,
  });
  expect(psql("SELECT count(*) FROM chart_layouts")).toBe("0");
  expect(
    psql(
      `SELECT count(*) FROM audit_events WHERE action = 'chart.layout.deleted' AND metadata->>'layoutId' = '${savedId}'`,
    ),
  ).toBe("1");

  // Corrupt saved layout rows are skipped with a visible warning and never
  // break the active workspace or overwrite the corrupt record.
  psql(
    `INSERT INTO chart_layouts
      (operator_email, layout_id, schema_version, state, created_at, updated_at, updated_by)
     VALUES
      ('${ADMIN_EMAIL}', 'corrupt-layout', 1, '{"schemaVersion":1,"layout":"grid","broken":true}'::jsonb, now(), now(), 'admin:${ADMIN_EMAIL}')`,
  );
  await page.reload();
  await waitForGridReady(page);
  const layoutNotice = page.getByTestId("chart-saved-layout-notice");
  await expect(layoutNotice).toBeVisible();
  await expect(layoutNotice).toContainText("failed validation");
  await expect(layoutNotice).toContainText("skipped");
  await expect(layoutNotice).toHaveAttribute("data-kind", "warning");
  const invalidList = await savedLayoutsFromApi(page);
  expect(invalidList.invalidCount).toBe(1);
  expect(invalidList.layouts).toEqual([]);
  await expect(page.getByTestId("chart-cell-1")).toHaveAttribute(
    "data-chart-state",
    "ready",
    { timeout: 30_000 },
  );
  await page.getByTestId("chart-saved-layout-name").fill("Safe grid");
  await page.getByTestId("chart-saved-layout-save").click();
  await expect(page.getByTestId("chart-saved-layout-notice")).toContainText(
    'Saved layout "Safe grid"',
    { timeout: 15_000 },
  );
  expect(
    psql(
      "SELECT count(*) FROM chart_layouts WHERE layout_id = 'corrupt-layout'",
    ),
  ).toBe("1");
  expect(
    (await savedLayoutsFromApi(page)).layouts.some(
      (layout) => layout.name === "Safe grid",
    ),
  ).toBe(true);
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});

test("multi-chart grid is accessible, responsive in both themes and makes no external or failed requests", async ({
  page,
}) => {
  test.setTimeout(240_000);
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
  await page.goto("/charts?layout=grid&symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForGridReady(page);

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expect(page.getByTestId("charts-page")).toHaveAttribute(
        "data-chart-theme",
        theme,
      );
      for (const cellId of ["cell-1", "cell-2", "cell-3", "cell-4"]) {
        const cell = page.getByTestId(`chart-${cellId}`);
        await expect(cell).toHaveAttribute("data-chart-theme", theme);
        await expect(cell).toBeVisible();
        const box = await cell.boundingBox();
        expect(box).not.toBeNull();
        expect(box?.width ?? 0).toBeGreaterThan(180);
        expect(box?.height ?? 0).toBeGreaterThan(140);
      }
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
      await expect(page.getByTestId("chart-attribution")).toBeVisible();
      await expect(page.locator(".vela-attribution:visible").first()).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expect(page.getByTestId("charts-layout-bar")).toBeVisible();
      await expect(page.getByTestId("chart-saved-layout-select")).toBeVisible();
      await expect(page.getByTestId("chart-cell-1")).toBeVisible();
      await expect(page.getByTestId("chart-cell-4")).toBeVisible();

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
          '[data-testid="charts-layout-bar"] button, [data-testid="charts-layout-bar"] input, [data-testid="charts-layout-bar"] select, [data-testid="chart-grid-toolbar-host"] button, [data-testid="chart-grid-toolbar-host"] input, [data-testid="chart-grid-toolbar-host"] select, [data-testid="chart-cell-1-controls"] button, [data-testid="chart-cell-1-controls"] input, [data-testid="chart-cell-1-controls"] select',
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

  // Keyboard layout switching and visible focus ring.
  await page.getByTestId("chart-layout-grid").focus();
  await page.keyboard.press("Shift+Tab");
  const focusedControl = await page.evaluate(() => {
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
      getAttribute?: (name: string) => string | null;
    } | null;
    const style = scope.getComputedStyle(element);
    return {
      testId: element?.getAttribute?.("data-testid") ?? "",
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineColor: style.outlineColor,
      boxShadow: style.boxShadow,
    };
  });
  expect(focusedControl.testId).toBe("chart-layout-single");
  expect(
    focusedControl.outlineStyle === "solid" ||
      (focusedControl.outlineStyle !== "none" &&
        Number.parseFloat(focusedControl.outlineWidth) >= 2) ||
      (focusedControl.boxShadow !== "none" &&
        focusedControl.boxShadow.trim().length > 0),
  ).toBe(true);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("chart-layout-single")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByTestId("chart-workspace")).toHaveAttribute(
    "data-chart-state",
    "ready",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("chart-grid")).toHaveCount(0);
  await page.getByTestId("chart-layout-grid").focus();
  await page.keyboard.press("Enter");
  await waitForGridReady(page);
  await expect(page.getByTestId("chart-layout-grid")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByTestId("chart-grid")).toBeVisible();
  await expect(page.getByTestId("chart-active-cell-label")).toBeVisible();

  expect(externalRequests).toEqual([]);
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});
