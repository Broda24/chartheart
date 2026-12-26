import { execFileSync } from "node:child_process";
import { expect, test, type FrameLocator, type Page, type Request } from "@playwright/test";

const baseURL = (process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");
const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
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

async function waitForPreviewReady(frame: FrameLocator): Promise<void> {
  const diagnostics = frame.getByTestId("pinets-diagnostics");
  await expect(diagnostics).toHaveAttribute("data-state", "ready", {
    timeout: 60_000,
  });
  await expect(frame.getByTestId("pinets-indicator-state")).toHaveText("loaded");
  await expect(frame.getByTestId("pinets-strategy-state")).toHaveText("loaded");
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

interface ChartBarsResponse {
  readonly status: string;
  readonly symbol: string;
  readonly timeframe: string;
  readonly bars: readonly { readonly timestampMs: number; readonly close: string }[];
}

function isForbiddenPath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/settings") ||
    pathname.startsWith("/api/auth") ||
    pathname.startsWith("/api/audit") ||
    pathname.startsWith("/api/macro") ||
    pathname.startsWith("/api/news") ||
    pathname.startsWith("/api/market/watchlist") ||
    pathname.startsWith("/api/market/quote") ||
    pathname.startsWith("/api/market/stream")
  );
}

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  cleanupState();
});

test.afterAll(() => {
  cleanupState();
});

test("opt-in AGPL Pine preview loads a sample indicator, strategy markers and validated fixture bars; invalid scripts surface clean errors", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const requests: Array<{ path: string; resourceType: string }> = [];
  const forbiddenRequests: string[] = [];
  const externalRequests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await loginThroughUi(page);
  await page.goto("/charts?symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForChartReady(page);

  page.on("request", (request: Request) => {
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return;
    }
    requests.push({ path: url.pathname, resourceType: request.resourceType() });
    if (isForbiddenPath(url.pathname)) {
      forbiddenRequests.push(`${request.method()} ${url.pathname}`);
    }
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname !== "127.0.0.1" &&
      url.hostname !== "localhost"
    ) {
      externalRequests.push(request.url());
    }
  });

  const statusResponse = await page.request.get(
    `${baseURL}/api/market/chart/pinets/status`,
  );
  expect(statusResponse.status()).toBe(200);
  expect(statusResponse.headers()["cache-control"]).toContain("no-store");
  const status = (await statusResponse.json()) as Record<string, unknown>;
  expect(status).toMatchObject({
    status: "enabled",
    enabled: true,
    addon: "pinets",
    license: "AGPL-3.0-only",
    engine: "PineWorkerEngine",
    workerMode: "self-hosted",
    previewOnly: true,
    previewUrl: "/pinets-addon/index.html",
    workerUrl: "/pinets-addon/pine-worker.js",
    sourceUrl: "https://github.com/Broda24/chartheart/tree/v0.4.0/addons/pinets",
    version: "0.4.0",
  });

  const panel = page.getByTestId("chart-pine-addon-panel");
  await expect(panel).toHaveAttribute("data-state", "ready");
  await expect(panel).toHaveAttribute("data-enabled", "true");
  await expect(panel).toHaveAttribute("data-opt-in", "false");
  await expect(page.getByTestId("pinets-addon-label")).toContainText(
    "PineTS preview · AGPL-3.0-only · opt-in",
  );
  await expect(page.getByTestId("pinets-addon-optin")).not.toBeChecked();
  await expect(page.getByTestId("pinets-addon-iframe")).toHaveCount(0);
  await expect(page.getByTestId("pinets-addon-source-link")).toHaveAttribute(
    "href",
    /github\.com\/Broda24\/chartheart\/tree\/v0\.4\.0\/addons\/pinets/,
  );

  const previewResponse = await page.request.get(
    `${baseURL}/pinets-addon/index.html?symbol=BTC-USD&timeframe=1h&range=1M&theme=dark`,
  );
  expect(previewResponse.status()).toBe(200);
  expect(previewResponse.headers()["cache-control"]).toContain("no-store");
  expect(previewResponse.headers()["x-frame-options"]).toBe("SAMEORIGIN");
  const previewCsp = String(
    previewResponse.headers()["content-security-policy"] ?? "",
  );
  for (const directive of [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "connect-src 'self'",
    "worker-src 'self'",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ]) {
    expect(previewCsp).toContain(directive);
  }
  expect(previewCsp).not.toContain("unsafe-eval");
  const workerResponse = await page.request.get(
    `${baseURL}/pinets-addon/pine-worker.js`,
  );
  expect(workerResponse.status()).toBe(200);
  expect(workerResponse.headers()["content-type"]).toContain("javascript");
  const workerCsp = String(
    workerResponse.headers()["content-security-policy"] ?? "",
  );
  for (const directive of [
    "default-src 'none'",
    "script-src 'self' 'unsafe-eval'",
    "connect-src 'none'",
    "worker-src 'none'",
  ]) {
    expect(workerCsp).toContain(directive);
  }
  expect(await workerResponse.text()).toContain("postMessage");
  const noticeResponse = await page.request.get(`${baseURL}/pinets-addon/NOTICE`);
  expect(noticeResponse.status()).toBe(200);
  expect(await noticeResponse.text()).toContain("AGPL-3.0-only");

  const barsResponse = await page.request.get(
    `${baseURL}/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=1M`,
  );
  expect(barsResponse.status()).toBe(200);
  const barsPayload = (await barsResponse.json()) as ChartBarsResponse;
  expect(barsPayload.status).toBe("ready");
  expect(barsPayload.symbol).toBe("BTC-USD");
  expect(barsPayload.timeframe).toBe("1h");
  expect(barsPayload.bars.length).toBeGreaterThanOrEqual(300);
  const expectedBars = barsPayload.bars.length;
  const expectedLastClose = barsPayload.bars[barsPayload.bars.length - 1]?.close ?? "";
  expect(expectedLastClose.length).toBeGreaterThan(0);

  const requestsBeforeOptIn = requests.length;
  await page.getByTestId("pinets-addon-optin").check();
  await expect(panel).toHaveAttribute("data-opt-in", "true");
  const iframe = page.getByTestId("pinets-addon-iframe");
  await expect(iframe).toBeVisible();
  await expect(iframe).toHaveAttribute("title", /PineTS AGPL preview for BTC-USD 1h 1M/);
  await expect(iframe).toHaveAttribute("sandbox", /allow-scripts/);
  await expect(iframe).toHaveAttribute("sandbox", /allow-same-origin/);
  await expect(iframe).toHaveAttribute("data-worker-url", "/pinets-addon/pine-worker.js");
  await expect(iframe).toHaveAttribute(
    "src",
    /\/pinets-addon\/index\.html\?symbol=BTC-USD&timeframe=1h&range=1M&theme=dark/,
  );

  const frame = page.frameLocator('[data-testid="pinets-addon-iframe"]');
  await waitForPreviewReady(frame);
  const diagnostics = frame.getByTestId("pinets-diagnostics");
  await expect(diagnostics).toHaveAttribute("data-symbol", "BTC-USD");
  await expect(diagnostics).toHaveAttribute("data-timeframe", "1h");
  await expect(diagnostics).toHaveAttribute("data-range", "1M");
  await expect(diagnostics).toHaveAttribute("data-theme", "dark");
  await expect(diagnostics).toHaveAttribute("data-worker-mode", "self-hosted");
  await expect(diagnostics).toHaveAttribute(
    "data-worker-url",
    "/pinets-addon/pine-worker.js",
  );
  await expect(diagnostics).toHaveAttribute("data-engine", "pine-worker");
  await expect(diagnostics).toHaveAttribute("data-indicator-errors", "0");
  await expect(diagnostics).toHaveAttribute("data-bars", String(expectedBars));
  await expect(diagnostics).toHaveAttribute(
    "data-last-close",
    Number(expectedLastClose).toFixed(2),
  );
  await expect(frame.getByTestId("pinets-diag-worker")).toContainText(
    "self-hosted · /pinets-addon/pine-worker.js",
  );
  await expect(frame.getByTestId("pinets-sample-indicator")).toContainText(
    "Chartheart EMA 20",
  );
  await expect(frame.getByTestId("pinets-sample-strategy")).toContainText(
    "Chartheart EMA Cross",
  );
  await expect(frame.getByTestId("pinets-loaded-indicator")).toContainText(
    "Chartheart EMA 20 (indicator) — loaded",
  );
  await expect(frame.getByTestId("pinets-loaded-strategy")).toContainText(
    "Chartheart EMA Cross (strategy) — loaded",
  );
  await expect(frame.getByTestId("pinets-bars")).toContainText(
    String(expectedBars),
  );
  await expect(frame.getByTestId("pinets-last-close-value")).toHaveText(
    Number(expectedLastClose).toFixed(2),
  );
  const plotCount = Number(
    await diagnostics.getAttribute("data-indicator-plots"),
  );
  expect(plotCount).toBeGreaterThan(0);
  const tradeCount = Number(
    await diagnostics.getAttribute("data-strategy-trades"),
  );
  expect(tradeCount).toBeGreaterThan(0);
  const markerCount = Number(
    await diagnostics.getAttribute("data-strategy-markers"),
  );
  expect(markerCount).toBeGreaterThan(0);
  await expect(frame.getByTestId("pinets-trade-count")).toHaveText(
    String(tradeCount),
  );
  await expect(frame.getByTestId("pinets-trade-markers")).toContainText(
    `Strategy trade markers: ${String(tradeCount)}`,
  );
  const lastEma = Number(
    await diagnostics.getAttribute("data-indicator-last-ema"),
  );
  expect(Number.isFinite(lastEma)).toBe(true);
  expect(lastEma).toBeGreaterThan(0);

  const requestsAfterOptIn = requests.slice(requestsBeforeOptIn);
  expect(requestsAfterOptIn.length).toBeGreaterThan(0);
  expect(
    requestsAfterOptIn.some(
      (entry) =>
        entry.path === "/api/market/chart/bars" &&
        entry.resourceType === "fetch",
    ),
  ).toBe(true);
  expect(
    requestsAfterOptIn.some((entry) =>
      entry.path.startsWith("/pinets-addon/assets/"),
    ),
  ).toBe(true);
  for (const entry of requestsAfterOptIn) {
    expect(
      entry.path.startsWith("/pinets-addon/") ||
        entry.path.startsWith("/assets/") ||
        entry.path === "/api/market/chart/bars" ||
        entry.path === "/api/market/chart/stream" ||
        entry.path === "/api/market/chart/workspace" ||
        entry.path === "/api/market/chart/pinets/status",
      `unexpected app request after opt-in ${entry.path} (${entry.resourceType})`,
    ).toBe(true);
  }

  // Invalid custom Pine script fails cleanly with a visible alert, no stack
  // frames or paths, and leaves the preview usable for a valid script.
  const scriptInput = frame.getByTestId("pinets-script-input");
  await expect(
    frame.getByLabel("Pine script", { exact: true }),
  ).toBeVisible();
  await scriptInput.fill('//@version=6\nindicator("Broken Preview", overlay=true\nplot(close)');
  await frame.getByRole("button", { name: "Run Pine script" }).click();
  const scriptError = frame.getByTestId("pinets-script-error");
  await expect(scriptError).toBeVisible({ timeout: 30_000 });
  await expect(scriptError).toHaveAttribute("role", "alert");
  const errorText = (await scriptError.textContent()) ?? "";
  expect(errorText.trim().length).toBeGreaterThan(0);
  expect(errorText).not.toMatch(/\bat\s+\S+\.(?:[cm]?js|tsx?):\d+/);
  expect(errorText).not.toContain("/home/");
  expect(errorText).not.toContain("/app/");
  expect(errorText).not.toContain("node_modules");
  await expect(diagnostics).toHaveAttribute("data-script-state", "error");
  await expect(diagnostics).toHaveAttribute("data-state", "ready");
  await expect(frame.getByTestId("pinets-indicator-state")).toHaveText("loaded");
  await expect(frame.getByTestId("pinets-strategy-state")).toHaveText("loaded");

  await scriptInput.fill(
    '//@version=6\nindicator("Custom EMA 10", overlay=true)\nplot(ta.ema(close, 10), "EMA 10", color=color.green)',
  );
  await frame.getByRole("button", { name: "Run Pine script" }).click();
  const scriptStatus = frame.getByTestId("pinets-script-status");
  await expect(scriptStatus).toBeVisible({ timeout: 30_000 });
  await expect(scriptStatus).toContainText("Custom EMA 10");
  await expect(scriptError).toBeHidden();
  await expect(diagnostics).toHaveAttribute("data-script-state", "success");
  await expect(diagnostics).toHaveAttribute("data-state", "ready");
  await expect(frame.getByTestId("pinets-indicator-state")).toHaveText("loaded");
  await expect(frame.getByTestId("pinets-strategy-state")).toHaveText("loaded");
  await expect(frame.getByTestId("pinets-trade-count")).toHaveText(
    String(tradeCount),
  );

  // Close the opt-in preview cleanly; no iframe remains.
  await page.getByTestId("pinets-addon-close").click();
  await expect(page.getByTestId("pinets-addon-iframe")).toHaveCount(0);
  await expect(panel).toHaveAttribute("data-opt-in", "false");

  expect(forbiddenRequests).toEqual([]);
  expect(externalRequests).toEqual([]);
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});

test("opt-in preview follows theme and viewports accessibly with no forbidden or external requests", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const forbiddenRequests: string[] = [];
  const externalRequests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(message.text());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await loginThroughUi(page);
  await page.goto("/charts?symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForChartReady(page);

  page.on("request", (request: Request) => {
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return;
    }
    if (isForbiddenPath(url.pathname)) {
      forbiddenRequests.push(`${request.method()} ${url.pathname}`);
    }
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      url.hostname !== "127.0.0.1" &&
      url.hostname !== "localhost"
    ) {
      externalRequests.push(request.url());
    }
  });

  const panel = page.getByTestId("chart-pine-addon-panel");
  await expect(panel).toHaveAttribute("data-enabled", "true");
  await expect(page.getByTestId("pinets-addon-optin")).not.toBeChecked();
  await expect(page.getByTestId("pinets-addon-iframe")).toHaveCount(0);

  // Opt in via keyboard to check focusable, labelled controls.
  await page.getByTestId("pinets-addon-optin").focus();
  await page.keyboard.press("Space");
  await expect(panel).toHaveAttribute("data-opt-in", "true");
  const iframe = page.getByTestId("pinets-addon-iframe");
  await expect(iframe).toBeVisible();
  const frame = page.frameLocator('[data-testid="pinets-addon-iframe"]');
  await waitForPreviewReady(frame);

  await expect(frame.getByTestId("pinets-agpl-badge")).toContainText(
    "AGPL-3.0-only add-on",
  );
  await expect(
    frame.getByLabel("Pine script", { exact: true }),
  ).toBeVisible();
  await expect(frame.getByRole("button", { name: "Run Pine script" })).toBeVisible();
  await expect(frame.getByTestId("pinets-source-link")).toHaveAttribute(
    "href",
    /github\.com\/Broda24\/chartheart/,
  );
  await expect(frame.getByTestId("pinets-license-label")).toContainText(
    "Optional AGPL-3.0-only add-on",
  );

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expect(page.getByTestId("charts-page")).toHaveAttribute(
        "data-chart-theme",
        theme,
      );
      await expect(panel).toBeVisible();
      await expect(page.getByTestId("pinets-addon-label")).toBeVisible();
      await expect(iframe).toBeVisible();
      await expect(panel).toHaveAttribute("data-opt-in", "true");
      await waitForPreviewReady(frame);
      const diagnostics = frame.getByTestId("pinets-diagnostics");
      await expect(diagnostics).toHaveAttribute("data-theme", theme);
      await expect(frame.locator("html")).toHaveAttribute("data-theme", theme);
      await expectNoHorizontalOverflow(page);

      const accessible = await page.evaluate(() => {
        const scope = globalThis as unknown as {
          document: {
            getElementById: (id: string) => {
              labels?: ArrayLike<{ textContent?: string | null }>;
              getAttribute?: (name: string) => string | null;
              textContent?: string | null;
            } | null;
            querySelector: (selector: string) => {
              getAttribute?: (name: string) => string | null;
              getBoundingClientRect?: () => { width: number; height: number };
            } | null;
          };
        };
        const checkbox = scope.document.getElementById("pinets-addon-optin");
        const labelText = Array.from(checkbox?.labels ?? [])
          .map((label) => label.textContent?.trim() ?? "")
          .join(" ")
          .trim();
        const iframeEl = scope.document.querySelector(
          '[data-testid="pinets-addon-iframe"]',
        );
        const box = iframeEl?.getBoundingClientRect?.();
        return {
          labelText,
          iframeTitle: iframeEl?.getAttribute?.("title")?.trim() ?? "",
          iframeSandbox: iframeEl?.getAttribute?.("sandbox") ?? "",
          iframeWidth: box?.width ?? 0,
          iframeHeight: box?.height ?? 0,
        };
      });
      expect(accessible.labelText).toContain("Load AGPL Pine preview (opt-in)");
      expect(accessible.iframeTitle).toContain("PineTS AGPL preview");
      expect(accessible.iframeSandbox).toContain("allow-scripts");
      expect(accessible.iframeWidth).toBeGreaterThan(300);
      expect(accessible.iframeHeight).toBeGreaterThan(400);
    }
  }

  expect(forbiddenRequests).toEqual([]);
  expect(externalRequests).toEqual([]);
  await expect.poll(() => consoleErrors.length).toBe(0);
  await expect.poll(() => pageErrors.length).toBe(0);
});
