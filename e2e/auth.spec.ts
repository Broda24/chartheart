import { expect, test } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const setupToken = process.env.E2E_SETUP_TOKEN;
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";
const WRONG_PASSWORD = "wrong-e2e-password-25";
const SECOND_SETUP_PASSWORD = "another-valid-password-25";
const idleTimeoutSeconds = Number(process.env.E2E_SESSION_IDLE_TIMEOUT_SECONDS ?? "8");

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  if (setupToken === undefined || setupToken.length === 0) {
    throw new Error(
      "E2E_SETUP_TOKEN is required. Start the Compose stack with a synthetic CHARTHEART_SETUP_TOKEN and pass the same value to Playwright.",
    );
  }
});

test("first-run setup redirects protected routes, rejects bad tokens and closes permanently", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole("heading", { name: "Create the Admin account" })).toBeVisible();

  await page.goto("/charts?symbol=BTC-USD");
  await expect(page).toHaveURL(/\/setup$/);

  await page.getByLabel("Setup token").fill("wrong-e2e-setup-token-000000");
  await page.getByLabel("Admin email").fill(ADMIN_EMAIL);
  await page.getByLabel("Password", { exact: true }).fill("short");
  await page.getByRole("button", { name: "Create Admin" }).click();
  await expect(page.getByRole("alert")).toContainText("at least 12 characters");

  await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Create Admin" }).click();
  await expect(page.getByRole("alert")).toContainText("setup token is invalid");

  await page.getByLabel("Setup token").fill(setupToken ?? "");
  await page.getByRole("button", { name: "Create Admin" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in to Chartheart" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Admin account created");

  await page.goto("/setup");
  await expect(page).toHaveURL(/\/login$/);

  const closedStatus = await page.evaluate(
    async ({
      token,
      password,
    }: {
      token: string;
      password: string;
    }) => {
      const response = await fetch("/api/auth/setup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          setupToken: token,
          email: "second-operator@chartheart.test",
          password,
        }),
      });
      return response.status;
    },
    { token: setupToken ?? "", password: SECOND_SETUP_PASSWORD },
  );
  expect(closedStatus).toBe(409);

  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
});

test("login, protected route redirect, hardened cookie, logout and logout-all", async ({
  page,
  browser,
  context,
}) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in to Chartheart" })).toBeVisible();

  await page.getByLabel("Email").fill(ADMIN_EMAIL);
  await page.getByLabel("Password").fill(WRONG_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText("Invalid email or password");

  await page.getByLabel("Password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Chartheart workspace" })).toBeVisible();
  await expect(page.getByTitle("Signed-in Admin")).toHaveText(ADMIN_EMAIL);

  const cookies = await context.cookies();
  const sessionCookie = cookies.find((cookie) => cookie.name === "chartheart_session");
  expect(sessionCookie).toMatchObject({
    httpOnly: true,
    sameSite: "Lax",
    secure: false,
    path: "/",
  });
  expect(sessionCookie?.expires).toBeGreaterThan(Date.now() / 1_000);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Chartheart workspace" })).toBeVisible();

  await page.getByRole("button", { name: "Log out", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in to Chartheart" })).toBeVisible();
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  expect((await context.cookies()).find((cookie) => cookie.name === "chartheart_session")).toBeUndefined();

  await page.getByLabel("Email").fill(ADMIN_EMAIL);
  await page.getByLabel("Password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);

  const otherContext = await browser.newContext({ baseURL });
  try {
    const otherPage = await otherContext.newPage();
    await otherPage.goto("/");
    await expect(otherPage).toHaveURL(/\/login$/);
    await otherPage.getByLabel("Email").fill(ADMIN_EMAIL);
    await otherPage.getByLabel("Password").fill(ADMIN_PASSWORD);
    await otherPage.getByRole("button", { name: "Sign in" }).click();
    await expect(otherPage).toHaveURL(/\/$/);
    await expect(otherPage.getByRole("heading", { name: "Chartheart workspace" })).toBeVisible();

    await page.getByRole("button", { name: "Log out all sessions" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("status")).toContainText("All sessions have been logged out");

    await otherPage.goto("/");
    await expect(otherPage).toHaveURL(/\/login$/);
    await expect(otherPage.getByRole("heading", { name: "Sign in to Chartheart" })).toBeVisible();
  } finally {
    await otherContext.close();
  }
});

test("expired sessions are rejected by the API and redirect the SPA to login", async ({ page }) => {
  expect(idleTimeoutSeconds).toBeGreaterThan(0);
  await page.goto("/login");
  await page.getByLabel("Email").fill(ADMIN_EMAIL);
  await page.getByLabel("Password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "Chartheart workspace" })).toBeVisible();

  await page.waitForTimeout(idleTimeoutSeconds * 1_000 + 1_000);

  const apiStatus = await page.evaluate(async () => {
    const response = await fetch("/api/auth/me");
    return response.status;
  });
  expect(apiStatus).toBe(401);

  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in to Chartheart" })).toBeVisible();
});

test("failed logins are throttled with backoff", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(ADMIN_EMAIL);

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await page.getByLabel("Password").fill(`${WRONG_PASSWORD}-${attempt}`);
    const responsePromise = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/auth/login") &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Sign in" }).click();
    const response = await responsePromise;
    expect(response.status()).toBe(401);
    await expect(page.getByRole("alert")).toContainText("Invalid email or password");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled();
  }

  await page.getByLabel("Password").fill(ADMIN_PASSWORD);
  const throttledResponsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/auth/login") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Sign in" }).click();
  const throttledResponse = await throttledResponsePromise;
  expect(throttledResponse.status()).toBe(429);
  await expect(page.getByRole("alert")).toContainText("Too many failed login attempts");
  await expect(page).toHaveURL(/\/login$/);
});
