import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { expect, test, type Page } from "@playwright/test";

const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";
const STARTPAGE_BUDGET_MS = Number(
  process.env.E2E_STARTPAGE_BUDGET_MS ?? "2500",
);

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

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  psql("DELETE FROM login_throttles");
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
