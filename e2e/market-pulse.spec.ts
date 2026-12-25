import { spawnSync, execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const fixtureURL = (
  process.env.E2E_COINBASE_FIXTURE_URL ?? "http://127.0.0.1:18080"
).replace(/\/+$/, "");
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";

interface ApiSnapshot {
  readonly symbol: string;
  readonly status: string;
  readonly error: {
    readonly code: string;
    readonly reason: string;
    readonly message: string;
    readonly occurredAt: string;
    readonly retryable: boolean;
  } | null;
  readonly staleAfterMs: number;
  readonly pollIntervalMs: number;
  readonly serverTime: string;
  readonly quote: {
    readonly symbol: string;
    readonly base: string;
    readonly currency: string;
    readonly price: string;
    readonly precision: number;
    readonly source: string;
    readonly venue: string;
    readonly sourceLabel: string;
    readonly asOf: string;
    readonly fetchedAt: string;
    readonly timestampSource: string;
    readonly providerTimestamp: string | null;
    readonly delayTier: string;
    readonly freshness: string;
    readonly staleAfterMs: number;
    readonly ageMs: number;
    readonly sequence: number;
  } | null;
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

function containerLogs(): string {
  const result = spawnSync(
    "docker",
    composeArgs(["logs", "--no-color", "app", "worker"]),
    { cwd: process.cwd(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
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

function formatUtcTimestamp(iso: string): string {
  const date = new Date(iso);
  return `${date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "")} UTC`;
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

async function fetchApiSnapshot(page: Page): Promise<ApiSnapshot> {
  const response = await page.request.get(`${baseURL}/api/market/quote/BTC-USD`);
  expect(response.status()).toBe(200);
  return (await response.json()) as ApiSnapshot;
}

const card = (page: Page) => page.getByTestId("market-pulse-card");

async function waitForDomApiEquality(page: Page): Promise<ApiSnapshot> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const api = await fetchApiSnapshot(page);
    const [price, asOf, freshness, source, sequence] = await Promise.all([
      card(page).getAttribute("data-price"),
      card(page).getAttribute("data-as-of"),
      card(page).getAttribute("data-freshness"),
      card(page).getAttribute("data-source"),
      card(page).getAttribute("data-sequence"),
    ]);
    if (
      api.quote !== null &&
      price === api.quote.price &&
      asOf === api.quote.asOf &&
      freshness === api.quote.freshness &&
      source === api.quote.source &&
      sequence === String(api.quote.sequence)
    ) {
      return api;
    }
    await page.waitForTimeout(50);
  }
  throw new Error("DOM quote attributes did not match the validated API snapshot");
}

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

test("Market Pulse displays the validated Coinbase fixture, updates live without reload and handles stale/error recovery", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await setFixtureState({ mode: "valid", amount: "96123.45" });
  await loginThroughUi(page);

  const priceElement = page.getByTestId("market-pulse-price");
  await expect(card(page)).toHaveAttribute("data-status", "live", {
    timeout: 15_000,
  });
  await expect(card(page)).toHaveAttribute("data-price", "96123.45");
  await expect(card(page)).toHaveAttribute("data-freshness", "live");
  await expect(card(page)).toHaveAttribute("data-source", "coinbase");
  await expect(card(page)).toHaveAttribute("data-symbol", "BTC-USD");
  await expect(page.getByTestId("market-pulse-freshness")).toHaveText("Live");
  await expect(page.getByTestId("market-pulse-delay")).toHaveText("Real-time");
  await expect(priceElement).toHaveText("$96,123.45");
  await expect(page.getByTestId("market-pulse-source")).toHaveText("Coinbase");
  await expect(page.getByTestId("market-pulse-precision")).toHaveText(
    "2 decimals · USD",
  );
  await expect(page.getByTestId("market-pulse-timestamp-source")).toContainText(
    "Server fetch time",
  );

  const liveApi = await waitForDomApiEquality(page);
  expect(liveApi.status).toBe("live");
  expect(liveApi.quote).toMatchObject({
    symbol: "BTC-USD",
    base: "BTC",
    currency: "USD",
    price: "96123.45",
    precision: 2,
    source: "coinbase",
    venue: "Coinbase",
    sourceLabel: "Coinbase",
    timestampSource: "server_fetch",
    providerTimestamp: null,
    delayTier: "real-time",
    freshness: "live",
  });
  expect(liveApi.error).toBeNull();
  const liveTimestamp = await page.evaluate(() => {
    const root = globalThis as unknown as {
      document: {
        querySelector: (selector: string) => {
          getAttribute: (name: string) => string | null;
          textContent: string | null;
        } | null;
      };
    };
    const cardElement = root.document.querySelector(
      '[data-testid="market-pulse-card"]',
    );
    const asOfElement = root.document.querySelector(
      '[data-testid="market-pulse-as-of"]',
    );
    return {
      asOf: cardElement?.getAttribute("data-as-of") ?? "",
      text: asOfElement?.textContent?.trim() ?? "",
    };
  });
  expect(liveTimestamp.asOf).not.toBe("");
  expect(liveTimestamp.text).toBe(formatUtcTimestamp(liveTimestamp.asOf));

  await page.evaluate(() => {
    (globalThis as { __chartheartNoReload?: string }).__chartheartNoReload =
      "kept";
  });
  let navigations = 0;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) {
      navigations += 1;
    }
  });

  await setFixtureState({ mode: "valid", amount: "97555.25" });
  await expect(card(page)).toHaveAttribute("data-price", "97555.25", {
    timeout: 15_000,
  });
  await expect(priceElement).toHaveText("$97,555.25");
  await expect(card(page)).toHaveAttribute("data-status", "live");
  await expect(card(page)).toHaveAttribute("data-freshness", "live");
  const updatedApi = await waitForDomApiEquality(page);
  expect(updatedApi.status).toBe("live");
  expect(updatedApi.quote?.price).toBe("97555.25");
  expect(updatedApi.quote?.freshness).toBe("live");
  expect(navigations).toBe(0);
  expect(
    await page.evaluate(
      () =>
        (globalThis as { __chartheartNoReload?: string }).__chartheartNoReload,
    ),
  ).toBe("kept");

  await setFixtureState({ mode: "http_error", status: 503 });
  await expect(card(page)).toHaveAttribute("data-status", "stale", {
    timeout: 15_000,
  });
  await expect(card(page)).toHaveAttribute("data-freshness", "stale");
  await expect(page.getByTestId("market-pulse-freshness")).toHaveText("Stale");
  await expect(card(page)).toHaveAttribute("data-price", "97555.25");
  await expect(priceElement).toHaveText("$97,555.25");
  const staleError = page.getByTestId("market-pulse-error");
  await expect(staleError).toBeVisible();
  await expect(staleError).toHaveAttribute("role", "alert");
  await expect(staleError).toContainText("Coinbase returned HTTP 503");
  await expect(staleError).toContainText("not live");
  const staleApi = await fetchApiSnapshot(page);
  expect(staleApi.status).toBe("stale");
  expect(staleApi.quote?.freshness).toBe("stale");
  expect(staleApi.quote?.price).toBe("97555.25");
  expect(staleApi.error?.code).toBe("provider_http_error");
  expect(staleApi.error?.reason).toBe("http_status");
  await expect(card(page)).toHaveAttribute("data-error-code", "provider_http_error");
  await expect(card(page)).toHaveAttribute(
    "data-as-of",
    staleApi.quote?.asOf ?? "",
  );
  await expect(page.getByTestId("market-pulse-as-of")).toHaveText(
    formatUtcTimestamp(staleApi.quote?.asOf ?? ""),
  );
  expect(navigations).toBe(0);

  await setFixtureState({ mode: "invalid_symbol", amount: "1.23" });
  await expect(card(page)).toHaveAttribute("data-error-code", "invalid_payload", {
    timeout: 15_000,
  });
  await expect(card(page)).toHaveAttribute("data-error-reason", "symbol_mismatch");
  await expect(card(page)).toHaveAttribute("data-status", "stale");
  await expect(card(page)).toHaveAttribute("data-freshness", "stale");
  await expect(card(page)).toHaveAttribute("data-price", "97555.25");
  await expect(priceElement).toHaveText("$97,555.25");
  await expect(priceElement).not.toHaveText("$1.23");
  await expect(staleError).toContainText("different symbol");
  const invalidApi = await fetchApiSnapshot(page);
  expect(invalidApi.status).toBe("stale");
  expect(invalidApi.quote?.price).toBe("97555.25");
  expect(invalidApi.quote?.freshness).toBe("stale");
  expect(invalidApi.error?.code).toBe("invalid_payload");
  expect(invalidApi.error?.reason).toBe("symbol_mismatch");
  expect(await card(page).getAttribute("data-price")).not.toBe("1.23");
  expect(await page.getByTestId("market-pulse-card").innerText()).not.toContain("$1.23");

  await setFixtureState({ mode: "valid", amount: "98500.50" });
  await expect(card(page)).toHaveAttribute("data-status", "live", {
    timeout: 15_000,
  });
  await expect(card(page)).toHaveAttribute("data-price", "98500.50");
  await expect(card(page)).toHaveAttribute("data-freshness", "live");
  await expect(priceElement).toHaveText("$98,500.50");
  await expect(page.getByTestId("market-pulse-freshness")).toHaveText("Live");
  await expect(page.getByTestId("market-pulse-error")).toHaveCount(0);
  const recoveredApi = await waitForDomApiEquality(page);
  expect(recoveredApi.status).toBe("live");
  expect(recoveredApi.error).toBeNull();
  expect(recoveredApi.quote?.price).toBe("98500.50");
  expect(recoveredApi.quote?.freshness).toBe("live");
  expect(recoveredApi.quote?.sequence).toBeGreaterThan(
    liveApi.quote?.sequence ?? 0,
  );
  expect(navigations).toBe(0);
  expect(
    await page.evaluate(
      () =>
        (globalThis as { __chartheartNoReload?: string }).__chartheartNoReload,
    ),
  ).toBe("kept");

  const logs = containerLogs();
  for (const marker of ["operator@chartheart.test", "chartheart-e2e-admin-password"]) {
    expect(logs.includes(marker)).toBe(false);
  }
});

test("Market Pulse exposes accessible loading, empty and error states in the browser", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await loginThroughUi(page);

  const release: { resolve: (() => void) | null } = { resolve: null };
  let requestCount = 0;
  await page.route(/\/api\/market\/quote$/, async (route) => {
    requestCount += 1;
    if (requestCount === 1) {
      await new Promise<void>((resolve) => {
        release.resolve = resolve;
      });
      const now = new Date().toISOString();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          symbol: "BTC-USD",
          status: "empty",
          quote: null,
          error: null,
          staleAfterMs: 3000,
          pollIntervalMs: 400,
          serverTime: now,
        }),
      });
      return;
    }
    const now = new Date().toISOString();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        symbol: "BTC-USD",
        status: "error",
        quote: null,
        error: {
          code: "provider_http_error",
          reason: "http_status",
          message: "Coinbase returned HTTP 503 for the BTC-USD quote.",
          occurredAt: now,
          retryable: true,
        },
        staleAfterMs: 3000,
        pollIntervalMs: 400,
        serverTime: now,
      }),
    });
  });
  await page.routeWebSocket(/\/api\/market\/stream$/, () => {
    // Hold the socket open without connecting so REST state changes stay visible.
  });

  await page.goto("/");
  await expect.poll(() => release.resolve !== null).toBe(true);

  const loading = page.getByTestId("market-pulse-loading");
  await expect(loading).toBeVisible();
  await expect(loading).toHaveAttribute("role", "status");
  await expect(loading).toContainText("Loading Coinbase BTC-USD quote");

  release.resolve?.();
  const empty = page.getByTestId("market-pulse-empty");
  await expect(empty).toBeVisible();
  await expect(empty).toHaveAttribute("role", "status");
  await expect(empty).toContainText("No validated Coinbase quote yet");
  await expect(empty).toContainText("Coinbase public spot quote endpoint");
  await expect(page.getByTestId("market-pulse-price")).toHaveCount(0);

  await page.getByTestId("market-pulse-retry").click();
  const error = page.getByTestId("market-pulse-error");
  await expect(error).toBeVisible();
  await expect(error).toHaveAttribute("role", "alert");
  await expect(error).toContainText("Coinbase quote unavailable");
  await expect(error).toContainText("Coinbase returned HTTP 503");
  await expect(page.getByTestId("market-pulse-price")).toHaveCount(0);
});
