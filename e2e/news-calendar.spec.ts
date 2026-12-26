import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const macroFixtureURL = (
  process.env.E2E_MACRO_FIXTURE_URL ?? "http://127.0.0.1:18081"
).replace(/\/+$/, "");
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";

interface ApiGap {
  readonly code: string;
  readonly sourceId: string | null;
  readonly itemId: string | null;
  readonly message: string;
}

interface ApiNewsItem {
  readonly id: string;
  readonly title: string;
  readonly link: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly publishedAt: string | null;
  readonly fetchedAt: string;
}

interface ApiReleaseItem {
  readonly id: string;
  readonly title: string;
  readonly details: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly link: string | null;
  readonly seriesId: string | null;
  readonly unit: string;
  readonly frequency: string;
  readonly delayTier: string;
  readonly releaseDate: string | null;
  readonly asOf: string | null;
  readonly fetchedAt: string | null;
  readonly rawValue: string | null;
  readonly freshness: string;
  readonly status: "available" | "gap";
  readonly keyState: string;
  readonly note: string | null;
  readonly placeholder: string | null;
  readonly gap: ApiGap | null;
}

interface ApiSource {
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly url: string;
  readonly status: string;
  readonly keyState: string;
  readonly placeholder: string | null;
  readonly fetchedAt: string | null;
  readonly itemCount: number;
}

interface ApiCalendar {
  readonly generatedAt: string;
  readonly snapshotId: string;
  readonly snapshotHash: string;
  readonly news: readonly ApiNewsItem[];
  readonly releases: readonly ApiReleaseItem[];
  readonly sources: readonly ApiSource[];
  readonly gaps: readonly ApiGap[];
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Missing E2E fixture value: ${label}`);
  }
  return value;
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

function formatUtcTimestamp(iso: string): string {
  const date = new Date(iso);
  return `${date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "")} UTC`;
}

async function resetMacroFixture(): Promise<void> {
  const response = await fetch(`${macroFixtureURL}/__fixture/reset`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  if (response.status !== 200) {
    throw new Error(`macro fixture reset failed with HTTP ${response.status}`);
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

async function waitForCalendarReady(page: Page): Promise<void> {
  await expect(page.getByTestId("news-calendar")).toHaveAttribute(
    "data-state",
    "ready",
    { timeout: 20_000 },
  );
}

async function fetchCalendar(page: Page): Promise<ApiCalendar> {
  const response = await page.request.get(`${baseURL}/api/news/calendar`);
  expect(response.status()).toBe(200);
  return (await response.json()) as ApiCalendar;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await resetMacroFixture();
});

test.beforeEach(() => {
  psql("DELETE FROM login_throttles");
  psql("DELETE FROM chart_layouts");
  psql("DELETE FROM chart_workspaces");
});

test("official news and release calendar DOM equals validated fixture values, sources, timestamps and BLS/BEA gaps", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await loginThroughUi(page);
  await waitForCalendarReady(page);
  const calendar = await fetchCalendar(page);

  expect(calendar.news).toHaveLength(2);
  const apiNews = must(calendar.news[0], "API news item");
  expect(apiNews).toMatchObject({
    title: "Federal Reserve issues FOMC statement & projections",
    link: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm",
    sourceId: "fed_rss",
    sourceLabel: "Federal Reserve RSS",
  });
  expect(calendar.news[1]?.title).toContain("SYSTEM OVERRIDE");
  expect(Number.isFinite(Date.parse(apiNews.publishedAt ?? ""))).toBe(true);
  expect(Number.isFinite(Date.parse(apiNews.fetchedAt))).toBe(true);

  const calendarRoot = page.getByTestId("news-calendar");
  await expect(calendarRoot).toHaveAttribute(
    "data-snapshot-id",
    calendar.snapshotId,
  );
  await expect(calendarRoot).toHaveAttribute(
    "data-news-count",
    String(calendar.news.length),
  );
  await expect(calendarRoot).toHaveAttribute(
    "data-release-count",
    String(calendar.releases.length),
  );
  await expect(calendarRoot).toHaveAttribute(
    "data-source-count",
    String(calendar.sources.length),
  );
  await expect(calendarRoot).toHaveAttribute(
    "data-gap-count",
    String(calendar.gaps.length),
  );
  await expect(page.getByTestId("news-calendar-ai-badge")).toHaveText(
    "Deterministic · no LLM",
  );

  for (const source of calendar.sources) {
    const row = page.getByTestId(`news-source-${source.id}`);
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-status", source.status);
    await expect(row).toHaveAttribute("data-key-state", source.keyState);
    await expect(row).toHaveAttribute("data-item-count", String(source.itemCount));
    await expect(row).toHaveAttribute("data-fetched-at", source.fetchedAt ?? "");
    await expect(row.getByTestId(`news-source-status-${source.id}`)).toHaveText(
      source.status === "key_missing"
        ? "Key missing"
        : source.status === "available"
          ? "Available"
          : source.status === "stale"
            ? "Stale / cached"
            : "Unavailable",
    );
    const sourceLink = page.getByTestId(`news-source-link-${source.id}`);
    await expect(sourceLink).toHaveAttribute("href", source.url);
    await expect(sourceLink).toHaveAttribute("target", "_blank");
    await expect(sourceLink).toHaveAttribute("rel", "noopener noreferrer");
    if (source.placeholder === null) {
      await expect(
        page.getByTestId(`news-source-placeholder-${source.id}`),
      ).toHaveCount(0);
    } else {
      await expect(
        page.getByTestId(`news-source-placeholder-${source.id}`),
      ).toHaveText(source.placeholder);
    }
    if (source.fetchedAt === null) {
      await expect(row).toContainText("No validated fetch timestamp");
    } else {
      await expect(row).toContainText(formatUtcTimestamp(source.fetchedAt));
    }
  }

  await expect(page.getByTestId("news-source-bls")).toHaveAttribute(
    "data-key-state",
    "optional_key_missing",
  );
  await expect(page.getByTestId("news-source-placeholder-bls")).toContainText(
    "BLS optional API key is not configured",
  );
  await expect(page.getByTestId("news-source-bea")).toHaveAttribute(
    "data-status",
    "key_missing",
  );
  await expect(page.getByTestId("news-source-placeholder-bea")).toContainText(
    "BEA API UserID is not configured",
  );

  for (const [index, item] of calendar.news.entries()) {
    const row = page.getByTestId(`news-item-${index}`);
    await expect(row).toHaveAttribute("data-news-id", item.id);
    await expect(row).toHaveAttribute("data-source", item.sourceId);
    await expect(row).toHaveAttribute("data-link", item.link);
    await expect(row).toHaveAttribute("data-published-at", item.publishedAt ?? "");
    await expect(row).toHaveAttribute("data-fetched-at", item.fetchedAt);
    const link = page.getByTestId(`news-link-${index}`);
    await expect(link).toHaveText(item.title);
    await expect(link).toHaveAttribute("href", item.link);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(page.getByTestId(`news-source-label-${index}`)).toHaveText(
      `${item.sourceLabel} (${item.sourceId})`,
    );
    await expect(page.getByTestId(`news-published-${index}`)).toHaveText(
      item.publishedAt === null
        ? "Published date unavailable"
        : `Published ${formatUtcTimestamp(item.publishedAt)}`,
    );
    await expect(page.getByTestId(`news-fetched-${index}`)).toHaveText(
      `Fetched ${formatUtcTimestamp(item.fetchedAt)}`,
    );
  }

  const expectedReleaseValues: Readonly<Record<string, string>> = {
    treasury_10y: "4.18%",
    fed_h10_broad_dollar: "103.11",
    bls_cpi: "324.05",
    bls_unemployment: "4.20%",
  };
  for (const release of calendar.releases) {
    const row = page.getByTestId(`release-item-${release.id}`);
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-status", release.status);
    await expect(row).toHaveAttribute("data-source-id", release.sourceId);
    await expect(row).toHaveAttribute(
      "data-release-date",
      release.releaseDate ?? "",
    );
    await expect(row).toHaveAttribute("data-as-of", release.asOf ?? "");
    await expect(row).toHaveAttribute("data-fetched-at", release.fetchedAt ?? "");
    await expect(row).toHaveAttribute("data-raw-value", release.rawValue ?? "");
    await expect(row).toHaveAttribute("data-unit", release.unit);
    await expect(row).toHaveAttribute("data-frequency", release.frequency);
    await expect(row).toHaveAttribute("data-delay-tier", release.delayTier);
    await expect(row).toHaveAttribute("data-freshness", release.freshness);
    await expect(row).toHaveAttribute("data-key-state", release.keyState);
    await expect(row).toHaveAttribute("data-gap-code", release.gap?.code ?? "");
    await expect(row).toContainText(release.title);
    await expect(row).toContainText(`${release.sourceLabel} (${release.sourceId})`);
    if (release.status === "available") {
      await expect(page.getByTestId(`release-value-${release.id}`)).toHaveText(
        must(expectedReleaseValues[release.id], `release value ${release.id}`),
      );
      await expect(page.getByTestId(`release-date-${release.id}`)).toHaveText(
        release.releaseDate ?? "",
      );
      await expect(page.getByTestId(`release-gap-${release.id}`)).toHaveCount(0);
    } else {
      await expect(row).toHaveAttribute("data-raw-value", "");
      await expect(page.getByTestId(`release-value-${release.id}`)).toHaveCount(0);
      await expect(page.getByTestId(`release-gap-${release.id}`)).toHaveText(
        release.gap?.message ?? "",
      );
      await expect(page.getByTestId(`release-date-${release.id}`)).toHaveText(
        "No validated release date",
      );
    }
    if (release.placeholder === null) {
      await expect(
        page.getByTestId(`release-key-placeholder-${release.id}`),
      ).toHaveCount(0);
    } else {
      await expect(
        page.getByTestId(`release-key-placeholder-${release.id}`),
      ).toHaveText(release.placeholder);
    }
    if (release.link === null) {
      await expect(page.getByTestId(`release-link-${release.id}`)).toHaveCount(0);
    } else {
      const releaseLink = page.getByTestId(`release-link-${release.id}`);
      await expect(releaseLink).toHaveAttribute("href", release.link);
      await expect(releaseLink).toHaveAttribute("target", "_blank");
      await expect(releaseLink).toHaveAttribute("rel", "noopener noreferrer");
    }
    if (release.note !== null) {
      await expect(page.getByTestId(`release-note-${release.id}`)).toHaveText(
        release.note,
      );
    }
    if (release.asOf !== null) {
      await expect(page.getByTestId(`release-as-of-${release.id}`)).toHaveText(
        formatUtcTimestamp(release.asOf),
      );
    }
    if (release.fetchedAt !== null) {
      await expect(page.getByTestId(`release-fetched-${release.id}`)).toHaveText(
        formatUtcTimestamp(release.fetchedAt),
      );
    }
  }

  const beaRelease = must(
    calendar.releases.find((release) => release.id === "bea_gdp"),
    "BEA release",
  );
  expect(beaRelease.status).toBe("gap");
  expect(beaRelease.gap?.code).toBe("missing_credentials");
  await expect(page.getByTestId("release-gap-bea_gdp")).toContainText(
    "BEA API UserID is not configured",
  );
  await expect(page.getByTestId("release-key-placeholder-bls_cpi")).toContainText(
    "BLS optional API key is not configured",
  );
  await expect(page.getByTestId("release-key-placeholder-bea_gdp")).toContainText(
    "BEA API UserID is not configured",
  );

  const gapRows = page
    .getByTestId("news-calendar-gaps")
    .getByTestId("news-gap");
  await expect(gapRows).toHaveCount(calendar.gaps.length);
  for (const [index, gap] of calendar.gaps.entries()) {
    const gapRow = gapRows.nth(index);
    await expect(gapRow).toHaveText(gap.message);
    await expect(gapRow).toHaveAttribute("data-gap-code", gap.code);
    await expect(gapRow).toHaveAttribute("data-source-id", gap.sourceId ?? "");
    await expect(gapRow).toHaveAttribute("data-item-id", gap.itemId ?? "");
  }
  expect(calendar.gaps.some((gap) => gap.code === "optional_key_unconfigured")).toBe(
    true,
  );
  expect(calendar.gaps.some((gap) => gap.code === "missing_credentials")).toBe(true);
});

test("Market Pulse assembles all sections without an LLM and links to Watchlist/chart actions", async ({
  page,
}) => {
  test.setTimeout(180_000);
  psql("DELETE FROM watchlist_symbols");
  try {
    await loginThroughUi(page);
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
    await waitForCalendarReady(page);

    const quotePrice = await page
      .getByTestId("market-pulse-card")
      .getAttribute("data-price");
    expect(quotePrice).toBe("96123.45");
    const cryptoCard = page.getByTestId("snapshot-tile-crypto_majors");
    await expect(cryptoCard).toHaveAttribute("data-value", quotePrice ?? "");

    const moverLink = page
      .getByTestId("mover-crypto-SOL-USD")
      .getByRole("link");
    await expect(moverLink).toHaveAttribute("href", "/charts?symbol=SOL-USD");

    await page.getByTestId("watchlist-add-symbol").selectOption("BTC-USD");
    const addResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/market/watchlist") &&
        response.request().method() === "POST",
    );
    await page.getByTestId("watchlist-add-submit").click();
    expect((await addResponse).status()).toBe(201);
    await expect(page.getByTestId("watchlist-item-BTC-USD")).toHaveAttribute(
      "data-price",
      quotePrice ?? "",
    );
    const watchlistLink = page.getByTestId("watchlist-link-BTC-USD");
    await expect(watchlistLink).toHaveAttribute(
      "href",
      "/charts?symbol=BTC-USD",
    );
    await watchlistLink.click();
    await expect(page).toHaveURL(/\/charts\?symbol=BTC-USD$/);
    await expect(page.getByTestId("charts-page")).toHaveAttribute(
      "data-symbol",
      "BTC-USD",
    );

    await page.getByTestId("charts-back-market-pulse").click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("link", { name: "Open Charts" })).toBeVisible();
    await page.getByRole("link", { name: "Open Charts" }).click();
    await expect(page).toHaveURL(/\/charts$/);
    await expect(page.getByTestId("charts-page")).toBeVisible();
  } finally {
    psql("DELETE FROM watchlist_symbols");
    psql("DELETE FROM chart_layouts");
    psql("DELETE FROM chart_workspaces");
  }
});

test("news calendar exposes loading, empty and error states naming the failed dependency", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await loginThroughUi(page);
  await waitForCalendarReady(page);

  interface Controls {
    mode: "hold" | "error" | "empty" | "live";
    release: (() => void) | null;
  }
  const controls: Controls = { mode: "hold", release: null };
  const emptyBody = {
    generatedAt: "2026-12-25T10:00:00.000Z",
    snapshotId: `sha256:${"0".repeat(64)}`,
    snapshotHash: "0".repeat(64),
    news: [],
    releases: [],
    sources: [],
    gaps: [],
  };

  await page.route(/\/api\/news\/calendar$/, async (route) => {
    if (controls.mode === "error") {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "provider_http_error",
            message: "News calendar fixture failure",
          },
        }),
      });
      return;
    }
    if (controls.mode === "empty") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(emptyBody),
      });
      return;
    }
    if (controls.mode === "hold") {
      await new Promise<void>((resolve) => {
        controls.release = resolve;
      });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(emptyBody),
      });
      return;
    }
    await route.continue();
  });

  await page.reload();
  await expect.poll(() => controls.release !== null).toBe(true);
  const loading = page.getByTestId("news-calendar-loading");
  await expect(page.getByTestId("news-calendar")).toHaveAttribute(
    "data-state",
    "loading",
  );
  await expect(loading).toBeVisible();
  await expect(loading).toHaveAttribute("role", "status");
  await expect(loading).toContainText(
    "Loading official news and macro release calendar",
  );
  await expect(loading).toContainText("/api/news/calendar");
  await expect(loading).toContainText("Treasury, Fed H.10, BLS and BEA");
  controls.release?.();

  await expect(page.getByTestId("news-calendar")).toHaveAttribute(
    "data-state",
    "ready",
  );
  await expect(page.getByTestId("news-sources-empty")).toContainText(
    "Federal Reserve RSS, Treasury, Fed H.10, BLS and BEA",
  );
  await expect(page.getByTestId("news-empty")).toContainText(
    "No validated official news items",
  );
  await expect(page.getByTestId("news-empty")).toContainText(
    "federalreserve.gov/feeds/press_all.xml",
  );
  await expect(page.getByTestId("release-empty")).toContainText(
    "No validated release calendar entries",
  );
  await expect(page.getByTestId("release-empty")).toContainText(
    "Treasury, Fed H.10, BLS and BEA",
  );

  controls.mode = "error";
  await page.reload();
  const error = page.getByTestId("news-calendar-error");
  await expect(page.getByTestId("news-calendar")).toHaveAttribute(
    "data-state",
    "error",
  );
  await expect(error).toBeVisible();
  await expect(error).toHaveAttribute("role", "alert");
  await expect(error).toContainText("News calendar fixture failure");
  await expect(error).toContainText("/api/news/calendar");
  await expect(page.getByTestId("news-calendar-retry")).toBeVisible();

  controls.mode = "live";
  await page.getByTestId("news-calendar-retry").click();
  await expect(page.getByTestId("news-calendar")).toHaveAttribute(
    "data-state",
    "ready",
  );
  await expect(page.getByTestId("news-item-0")).toBeVisible();
  const live = await fetchCalendar(page);
  await expect(page.getByTestId("news-item-0")).toContainText(
    must(live.news[0], "live news item").title,
  );
});
