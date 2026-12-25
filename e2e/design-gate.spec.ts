import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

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
const EXPECTED_BACKGROUND: Record<Theme, string> = {
  dark: "#131722",
  light: "#ffffff",
};

function normalizeColor(value: string): string {
  const color = value.trim().toLowerCase();
  const shortHex = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(color);
  if (shortHex !== null) {
    const [, r = "", g = "", b = ""] = shortHex;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  const longHex = /^#([0-9a-f]{6})$/.exec(color);
  if (longHex !== null) {
    return `#${longHex[1] ?? ""}`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*1(?:\.0+)?)?\s*\)$/.exec(
    color,
  );
  if (rgb !== null) {
    const [, r = "0", g = "0", b = "0"] = rgb;
    return `#${[r, g, b]
      .map((part) => Number(part).toString(16).padStart(2, "0"))
      .join("")}`;
  }
  return color;
}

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

async function setTheme(page: Page, theme: Theme): Promise<void> {
  const current = await page.evaluate(() => {
    const scope = globalThis as {
      document?: { documentElement: { dataset: { theme?: string } } };
    };
    return scope.document?.documentElement.dataset.theme ?? "";
  });
  if (current !== theme) {
    const label =
      current === "dark" ? "Switch to light theme" : "Switch to dark theme";
    await page.getByRole("button", { name: label, exact: true }).click();
  }
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  const expectedLabel =
    theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
  await expect(
    page.getByRole("button", { name: expectedLabel, exact: true }),
  ).toBeVisible();
  const colors = await page.evaluate(() => {
    const scope = globalThis as unknown as {
      document: { documentElement: unknown; body: unknown };
      getComputedStyle: (element: unknown) => {
        getPropertyValue: (name: string) => string;
        backgroundColor: string;
      };
    };
    const rootStyle = scope.getComputedStyle(scope.document.documentElement);
    const bodyStyle = scope.getComputedStyle(scope.document.body);
    return {
      backgroundToken: rootStyle.getPropertyValue("--bg").trim(),
      bodyBackgroundColor: bodyStyle.backgroundColor.trim(),
    };
  });
  expect(normalizeColor(colors.backgroundToken)).toBe(
    EXPECTED_BACKGROUND[theme],
  );
  expect(normalizeColor(colors.bodyBackgroundColor)).toBe(
    EXPECTED_BACKGROUND[theme],
  );
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const scope = globalThis as {
      innerWidth?: number;
      document?: {
        documentElement: { scrollWidth: number };
        body: { scrollWidth: number };
      };
    };
    return {
      viewportWidth: scope.innerWidth ?? 0,
      documentWidth: scope.document?.documentElement.scrollWidth ?? 0,
      bodyWidth: scope.document?.body.scrollWidth ?? 0,
    };
  });
  expect(metrics.documentWidth).toBeLessThanOrEqual(metrics.viewportWidth);
  expect(metrics.bodyWidth).toBeLessThanOrEqual(metrics.viewportWidth);
}

async function ensureLoginScreen(page: Page): Promise<void> {
  await page.goto("/");
  const setupHeading = page.getByRole("heading", {
    name: "Create the Admin account",
    exact: true,
  });
  const loginHeading = page.getByRole("heading", {
    name: "Sign in to Chartheart",
    exact: true,
  });
  await expect(setupHeading.or(loginHeading)).toBeVisible();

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
}

async function verifyLoginSurface(page: Page): Promise<void> {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expectNoHorizontalOverflow(page);
      await expect(
        page.getByRole("heading", { name: "Sign in to Chartheart", exact: true }),
      ).toBeVisible();
      const email = page.getByLabel("Email", { exact: true });
      const password = page.getByLabel("Password", { exact: true });
      const signIn = page.getByRole("button", { name: "Sign in", exact: true });
      await expect(email).toBeVisible();
      await expect(email).toBeEnabled();
      await expect(password).toBeVisible();
      await expect(password).toBeEnabled();
      await expect(signIn).toBeVisible();
      await expect(signIn).toBeEnabled();
      await expect(page.getByText("Chartheart", { exact: true }).first()).toBeVisible();
    }
  }
}

async function verifyMarketPulseSurface(page: Page): Promise<void> {
  await expect(
    page.getByRole("heading", { name: "Market Pulse", exact: true }),
  ).toBeVisible();
  const card = page.getByTestId("market-pulse-card");
  await expect(card).toHaveAttribute("data-status", "live", { timeout: 15_000 });
  await expect(page.getByTestId("regime-card")).toHaveAttribute(
    "data-status",
    "partial",
    { timeout: 15_000 },
  );
  await expect(page.getByTestId("snapshot-tiles")).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 15_000 },
  );
  await expect(page.getByTestId("watchlist")).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 15_000 },
  );
  await expect(page.getByTestId("top-movers")).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 15_000 },
  );

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expectNoHorizontalOverflow(page);
      await expect(card).toBeVisible();
      await expect(page.getByTestId("regime-card")).toBeVisible();
      await expect(page.getByTestId("regime-score")).toBeVisible();
      await expect(page.getByTestId("market-pulse-price")).toBeVisible();
      await expect(page.getByTestId("market-pulse-source-detail")).toBeVisible();
      await expect(page.getByTestId("market-pulse-as-of")).toBeVisible();
      await expect(page.getByTestId("market-pulse-retry")).toBeVisible();
      await expect(page.getByTestId("snapshot-tile-crypto_majors")).toBeVisible();
      await expect(page.getByTestId("snapshot-tile-us_10y")).toBeVisible();
      await expect(page.getByTestId("watchlist")).toBeVisible();
      await expect(page.getByTestId("top-movers")).toBeVisible();
      await expect(page.getByRole("link", { name: "Market Pulse", exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Log out", exact: true })).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Log out all sessions", exact: true }),
      ).toBeVisible();
    }
  }
}

async function verifySettingsSurface(page: Page): Promise<void> {
  await expect(
    page.getByRole("heading", { name: "Provider settings", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "Secret Vault ready" }),
  ).toBeVisible();

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expectNoHorizontalOverflow(page);
      await expect(
        page.getByRole("heading", { name: "Provider settings", exact: true }),
      ).toBeVisible();
      await expect(page.locator('[data-provider="coinbase"]')).toBeVisible();
      await expect(page.locator('[data-provider="alpaca"]')).toBeVisible();
      await expect(page.locator('[data-provider="treasury"]')).toBeVisible();
      await expect(page.locator('[data-provider="bls"]')).toBeVisible();
      await expect(page.locator('[data-provider="deribit"]')).toBeVisible();
      await expect(
        page.locator('[data-provider="openai_compatible"]'),
      ).toBeVisible();
      await expect(
        page.getByLabel("Alpaca API key ID", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByLabel("Alpaca API secret", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByLabel("BLS API key (optional)", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByLabel("OpenAI-compatible Base URL", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByLabel("OpenAI-compatible API key", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Save credentials", exact: true }).first(),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Log out", exact: true }),
      ).toBeVisible();
    }
  }
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await resetFixture();
});

test.beforeEach(() => {
  psql("DELETE FROM login_throttles");
});

test("login, Settings and Market Pulse fit 1366x768 and 1920x1080 in dark and light themes", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1366, height: 768 });
  await ensureLoginScreen(page);
  await verifyLoginSurface(page);

  await page.getByLabel("Email", { exact: true }).fill(ADMIN_EMAIL);
  await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
  const loginResponsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/auth/login") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const loginResponse = await loginResponsePromise;
  expect(loginResponse.status()).toBe(200);
  await expect(page).toHaveURL(/\/$/);
  await verifyMarketPulseSurface(page);

  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await verifySettingsSurface(page);
});
