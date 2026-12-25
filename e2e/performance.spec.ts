import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { expect, test, type Locator, type Page } from "@playwright/test";

const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";
const STARTPAGE_BUDGET_MS = Number(
  process.env.E2E_STARTPAGE_BUDGET_MS ?? "2500",
);
const CHART_BUDGET_MS = Number(process.env.E2E_CHART_BUDGET_MS ?? "3000");
const CHART_GRID_BUDGET_MS = Number(
  process.env.E2E_CHART_GRID_BUDGET_MS ?? "3000",
);
const CHART_FPS_BUDGET = Number(process.env.E2E_CHART_FPS_BUDGET ?? "55");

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

async function waitForCompleteMarketPulse(page: Page): Promise<void> {
  await expect(page.getByTestId("market-pulse-page")).toBeVisible();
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
  await expect(page.getByTestId("watchlist")).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 20_000 },
  );
  await expect(page.getByTestId("top-movers")).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 20_000 },
  );
  await expect(page.getByTestId("news-calendar")).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 20_000 },
  );
  await expect(page.getByTestId("regime-score")).toBeVisible();
  await expect(page.getByTestId("snapshot-tile-crypto_majors")).toBeVisible();
  await expect(page.getByTestId("news-item-0")).toBeVisible();
  await expect(page.getByTestId("release-item-bea_gdp")).toBeVisible();
}

async function waitForSingleChartInteractive(page: Page): Promise<void> {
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
  await expect(page.getByTestId("chart-legend")).toBeVisible();
}

async function waitForGridChartInteractive(page: Page): Promise<void> {
  await expect(page.getByTestId("chart-grid")).toBeVisible({ timeout: 30_000 });
  for (const cellId of ["cell-1", "cell-2", "cell-3", "cell-4"]) {
    const cell = page.getByTestId(`chart-${cellId}`);
    await expect(cell).toHaveAttribute("data-chart-state", "ready", {
      timeout: 30_000,
    });
    await expect(
      cell.locator('[data-testid^="vela-workspace"]'),
    ).toHaveAttribute("data-vela-state", "ready", { timeout: 30_000 });
  }
}

function annotateSample(
  testInfo: { annotations: Array<{ type: string; description?: string }> },
  type: string,
  description: string,
): void {
  testInfo.annotations.push({ type, description });
  process.stdout.write(`performance: ${description}\n`);
}

async function measurePanZoomFps(
  page: Page,
  canvasLocator: Locator,
): Promise<{ fps: number; frames: number; durationMs: number; p95FrameMs: number }> {
  await expect(canvasLocator).toBeVisible({ timeout: 20_000 });
  const box = await canvasLocator.boundingBox();
  // A 2x2 grid cell at a 720p viewport has roughly 100 px of plot height.
  if (box === null || box.width < 120 || box.height < 80) {
    throw new Error("Chart data canvas has no usable bounding box for FPS sampling");
  }
  await page.evaluate(() => {
    const scope = globalThis as unknown as {
      requestAnimationFrame: (callback: (time: number) => void) => number;
      __chartheartFpsSampler?: { frames: number[]; running: boolean };
    };
    scope.__chartheartFpsSampler = { frames: [], running: true };
    const tick = (time: number): void => {
      const sampler = scope.__chartheartFpsSampler;
      if (sampler === undefined || !sampler.running) {
        return;
      }
      sampler.frames.push(time);
      scope.requestAnimationFrame(tick);
    };
    scope.requestAnimationFrame(tick);
  });
  const centerX = box.x + box.width * 0.5;
  const centerY = box.y + box.height * 0.5;
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  for (let step = 1; step <= 24; step += 1) {
    await page.mouse.move(
      centerX + (step % 2 === 0 ? 1 : -1) * 4,
      centerY + Math.sin(step) * 6,
    );
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  for (let step = 0; step < 8; step += 1) {
    await page.mouse.wheel(step % 2 === 0 ? 120 : -120, 0);
    await page.waitForTimeout(24);
  }
  await page.waitForTimeout(200);
  const frames = await page.evaluate(() => {
    const scope = globalThis as unknown as {
      __chartheartFpsSampler?: { frames: number[]; running: boolean };
    };
    const sampler = scope.__chartheartFpsSampler;
    if (sampler === undefined) {
      return [];
    }
    sampler.running = false;
    return sampler.frames.slice();
  });
  if (frames.length < 12) {
    throw new Error(
      `rAF sampler collected too few frames (${String(frames.length)}) during pan/zoom`,
    );
  }
  const first = frames[0] ?? 0;
  const last = frames[frames.length - 1] ?? first;
  const durationMs = Math.max(1, last - first);
  const fps = ((frames.length - 1) * 1000) / durationMs;
  const intervals: number[] = [];
  for (let index = 1; index < frames.length; index += 1) {
    intervals.push((frames[index] ?? 0) - (frames[index - 1] ?? 0));
  }
  intervals.sort((left, right) => left - right);
  const p95Index = Math.min(
    intervals.length - 1,
    Math.floor(intervals.length * 0.95),
  );
  const p95FrameMs = intervals[p95Index] ?? 0;
  return { fps, frames: frames.length, durationMs, p95FrameMs };
}

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  psql("DELETE FROM login_throttles");
  psql("DELETE FROM chart_layouts");
  psql("DELETE FROM chart_workspaces");
});

test("warm-cache Market Pulse startpage becomes interactive within 2.5 s", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await loginThroughUi(page);
  await waitForCompleteMarketPulse(page);

  // Warm the browser HTTP cache and JS module compilation before measuring.
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForCompleteMarketPulse(page);

  const samplesMs: number[] = [];
  for (let run = 0; run < 3; run += 1) {
    const startedAt = performance.now();
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForCompleteMarketPulse(page);
    samplesMs.push(performance.now() - startedAt);
  }
  const sorted = [...samplesMs].sort((left, right) => left - right);
  const medianMs = sorted[Math.floor(sorted.length / 2)] ?? Number.POSITIVE_INFINITY;
  const rendered = samplesMs.map((value) => `${value.toFixed(0)} ms`).join(", ");
  const description = `warm-cache Market Pulse interactive median ${medianMs.toFixed(0)} ms (samples: ${rendered}; budget ${STARTPAGE_BUDGET_MS} ms)`;
  test.info().annotations.push({
    type: "startpage-budget",
    description,
  });
  process.stdout.write(`performance: ${description}\n`);
  expect(Number.isFinite(STARTPAGE_BUDGET_MS) && STARTPAGE_BUDGET_MS > 0).toBe(true);
  expect(medianMs).toBeLessThanOrEqual(STARTPAGE_BUDGET_MS);
});

test("warm-cache Chart route becomes interactive within 3.0 s in single and 2x2 grid layouts", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await loginThroughUi(page);
  await page.goto("/charts?symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForSingleChartInteractive(page);
  // Warm the browser HTTP cache and JS module compilation before measuring.
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForSingleChartInteractive(page);

  const singleSamplesMs: number[] = [];
  for (let run = 0; run < 3; run += 1) {
    const startedAt = performance.now();
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForSingleChartInteractive(page);
    singleSamplesMs.push(performance.now() - startedAt);
  }
  const sortedSingle = [...singleSamplesMs].sort((left, right) => left - right);
  const singleMedianMs =
    sortedSingle[Math.floor(sortedSingle.length / 2)] ??
    Number.POSITIVE_INFINITY;
  const singleDescription = `warm-cache Chart single interactive median ${singleMedianMs.toFixed(0)} ms (samples: ${singleSamplesMs
    .map((value) => `${value.toFixed(0)} ms`)
    .join(", ")}; budget ${CHART_BUDGET_MS} ms)`;
  annotateSample(test.info(), "chart-budget", singleDescription);
  expect(Number.isFinite(CHART_BUDGET_MS) && CHART_BUDGET_MS > 0).toBe(true);
  expect(singleMedianMs).toBeLessThanOrEqual(CHART_BUDGET_MS);

  await page.goto("/charts?layout=grid&symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForGridChartInteractive(page);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForGridChartInteractive(page);

  const gridSamplesMs: number[] = [];
  for (let run = 0; run < 3; run += 1) {
    const startedAt = performance.now();
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForGridChartInteractive(page);
    gridSamplesMs.push(performance.now() - startedAt);
  }
  const sortedGrid = [...gridSamplesMs].sort((left, right) => left - right);
  const gridMedianMs =
    sortedGrid[Math.floor(sortedGrid.length / 2)] ??
    Number.POSITIVE_INFINITY;
  const gridDescription = `warm-cache Chart 2x2 grid interactive median ${gridMedianMs.toFixed(0)} ms (samples: ${gridSamplesMs
    .map((value) => `${value.toFixed(0)} ms`)
    .join(", ")}; budget ${CHART_GRID_BUDGET_MS} ms)`;
  annotateSample(test.info(), "chart-grid-budget", gridDescription);
  expect(Number.isFinite(CHART_GRID_BUDGET_MS) && CHART_GRID_BUDGET_MS > 0).toBe(
    true,
  );
  expect(gridMedianMs).toBeLessThanOrEqual(CHART_GRID_BUDGET_MS);
});

test("Chart pan and zoom maintain at least 55 fps in single and 2x2 grid layouts", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await loginThroughUi(page);
  await page.goto("/charts?symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForSingleChartInteractive(page);
  await expect(page.getByTestId("chart-stream-status")).toHaveAttribute(
    "data-stream-state",
    "live",
    { timeout: 20_000 },
  );
  const singleCanvas = page
    .locator(
      '[data-testid="vela-workspace"] canvas:not([style*="pointer-events"])',
    )
    .first();
  const singleResult = await measurePanZoomFps(page, singleCanvas);
  const singleDescription = `single-chart pan/zoom ${singleResult.fps.toFixed(1)} fps over ${String(singleResult.frames)} rAF frames / ${singleResult.durationMs.toFixed(0)} ms (p95 frame ${singleResult.p95FrameMs.toFixed(1)} ms; budget ${CHART_FPS_BUDGET} fps)`;
  annotateSample(test.info(), "chart-pan-zoom-fps", singleDescription);
  expect(Number.isFinite(CHART_FPS_BUDGET) && CHART_FPS_BUDGET > 0).toBe(true);
  expect(singleResult.fps).toBeGreaterThanOrEqual(CHART_FPS_BUDGET);

  await page.goto("/charts?layout=grid&symbol=BTC-USD&timeframe=1h&range=1M");
  await waitForGridChartInteractive(page);
  for (const cellId of ["cell-1", "cell-2", "cell-3", "cell-4"]) {
    await expect(
      page.getByTestId(`chart-${cellId}`).getByTestId("chart-stream-status"),
    ).toHaveAttribute("data-stream-state", "live", { timeout: 20_000 });
  }
  const gridCanvas = page
    .getByTestId("chart-cell-1")
    .locator('canvas:not([style*="pointer-events"])')
    .first();
  const gridResult = await measurePanZoomFps(page, gridCanvas);
  const gridDescription = `2x2 grid pan/zoom ${gridResult.fps.toFixed(1)} fps over ${String(gridResult.frames)} rAF frames / ${gridResult.durationMs.toFixed(0)} ms (p95 frame ${gridResult.p95FrameMs.toFixed(1)} ms; budget ${CHART_FPS_BUDGET} fps)`;
  annotateSample(test.info(), "chart-grid-pan-zoom-fps", gridDescription);
  expect(gridResult.fps).toBeGreaterThanOrEqual(CHART_FPS_BUDGET);
});
