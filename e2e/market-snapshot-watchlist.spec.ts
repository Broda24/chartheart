import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const fixtureURL = (
  process.env.E2E_COINBASE_FIXTURE_URL ?? "http://127.0.0.1:18080"
).replace(/\/+$/, "");
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";

interface FixtureInstrument {
  readonly symbol: string;
  readonly name: string;
  readonly precision: number;
  readonly source: string;
  readonly sourceLabel: string;
  readonly delayTier: string;
  readonly price: string;
  readonly changeAbsolute: string;
  readonly changePercent: string;
  readonly dayLow: string;
  readonly dayHigh: string;
}

interface FixtureSummary {
  readonly crypto: Readonly<Record<string, FixtureInstrument>>;
  readonly cryptoMovers: readonly FixtureInstrument[];
  readonly alpaca: Readonly<Record<string, FixtureInstrument>>;
  readonly indexProxies: readonly FixtureInstrument[];
  readonly usMovers: readonly FixtureInstrument[];
  readonly us10y: {
    readonly raw: string;
    readonly precision: number;
    readonly unit: string;
    readonly source: string;
    readonly sourceLabel: string;
    readonly delayTier: string;
  };
  readonly dxy: {
    readonly raw: string;
    readonly precision: number;
    readonly unit: string;
    readonly source: string;
    readonly sourceLabel: string;
    readonly delayTier: string;
  };
  readonly realizedVolatility: {
    readonly raw: string;
    readonly precision: number;
    readonly unit: string;
    readonly source: string;
    readonly sourceLabel: string;
    readonly delayTier: string;
  };
  readonly breadth: {
    readonly raw: string;
    readonly precision: number;
    readonly unit: string;
    readonly source: string;
    readonly sourceLabel: string;
    readonly delayTier: string;
    readonly covered: number;
    readonly universe: number;
    readonly advancers: number;
    readonly decliners: number;
  };
  readonly sparse: {
    readonly alpaca: Readonly<Record<string, FixtureInstrument>>;
    readonly usMovers: readonly FixtureInstrument[];
    readonly breadth: {
      readonly raw: string;
      readonly covered: number;
      readonly universe: number;
    };
  };
}

interface ApiSurfaceError {
  readonly code: string;
  readonly reason: string;
  readonly message: string;
  readonly occurredAt: string;
  readonly retryable: boolean;
}

interface ApiComponent {
  readonly symbol: string;
  readonly raw: string;
  readonly precision: number;
  readonly unit: string;
  readonly changeAbsolute: string | null;
  readonly changePercent: string | null;
  readonly source: string;
  readonly sourceLabel: string;
  readonly delayTier: string;
  readonly freshness: string;
  readonly asOf: string;
  readonly snapshotId: string;
}

interface ApiTile {
  readonly id: string;
  readonly label: string;
  readonly state: "ready" | "gap";
  readonly gap: string | null;
  readonly components: readonly ApiComponent[];
  readonly detail: string | null;
  readonly source: string | null;
  readonly sourceLabel: string | null;
  readonly delayTier: string | null;
  readonly freshness: string;
  readonly asOf: string | null;
  readonly error: ApiSurfaceError | null;
}

interface ApiSnapshot {
  readonly generatedAt: string;
  readonly tiles: readonly ApiTile[];
}

interface ApiWatchlistItem {
  readonly symbol: string;
  readonly status: "ready" | "gap";
  readonly gap: string | null;
  readonly precision: number;
  readonly price: string | null;
  readonly changeAbsolute: string | null;
  readonly changePercent: string | null;
  readonly dayRangeLow: string | null;
  readonly dayRangeHigh: string | null;
  readonly dayRangePositionPercent: string | null;
  readonly sparkline: readonly { readonly timestamp: string; readonly close: string }[];
  readonly source: string | null;
  readonly sourceLabel: string | null;
  readonly delayTier: string | null;
  readonly freshness: string;
  readonly asOf: string | null;
  readonly error: ApiSurfaceError | null;
  readonly snapshotId: string | null;
}

interface ApiWatchlist {
  readonly generatedAt: string;
  readonly items: readonly ApiWatchlistItem[];
  readonly availableSymbols: readonly {
    readonly symbol: string;
    readonly name: string;
  }[];
}

interface ApiMoverItem {
  readonly symbol: string;
  readonly name: string;
  readonly precision: number;
  readonly price: string;
  readonly changeAbsolute: string;
  readonly changePercent: string;
  readonly source: string;
  readonly sourceLabel: string;
  readonly delayTier: string;
  readonly freshness: string;
  readonly asOf: string;
  readonly snapshotId: string;
}

interface ApiMoverGroup {
  readonly id: "crypto" | "us_large_caps";
  readonly label: string;
  readonly state: "ready" | "gap";
  readonly gap: string | null;
  readonly items: readonly ApiMoverItem[];
  readonly covered: number;
  readonly universe: number;
  readonly missingSymbols: readonly string[];
  readonly detail: string | null;
  readonly source: string | null;
  readonly sourceLabel: string | null;
  readonly delayTier: string | null;
  readonly freshness: string;
  readonly error: ApiSurfaceError | null;
}

interface ApiMovers {
  readonly generatedAt: string;
  readonly crypto: ApiMoverGroup;
  readonly usLargeCaps: ApiMoverGroup;
}

function must<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`Missing E2E fixture value: ${label}`);
  }
  return value;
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

function cleanupMarketState(): void {
  psql("DELETE FROM watchlist_symbols");
  psql("DELETE FROM chart_layouts");
  psql("DELETE FROM chart_workspaces");
  psql("DELETE FROM vault_secrets WHERE provider = 'alpaca'");
  psql("DELETE FROM provider_configs WHERE provider = 'alpaca'");
  psql("DELETE FROM login_throttles");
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

async function fetchFixtureSummary(): Promise<FixtureSummary> {
  const response = await fetch(`${fixtureURL}/__fixture/market`);
  if (response.status !== 200) {
    throw new Error(`fixture summary failed with HTTP ${response.status}`);
  }
  return (await response.json()) as FixtureSummary;
}

async function apiGet<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(`${baseURL}${path}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as T;
}

async function sessionCsrfToken(page: Page): Promise<string> {
  const session = await apiGet<{ readonly csrfToken?: string }>(
    page,
    "/api/auth/session",
  );
  return must(session.csrfToken, "session csrf token");
}

async function saveAlpacaCredentials(page: Page): Promise<void> {
  const csrf = await sessionCsrfToken(page);
  const key = `synthetic-e2e-alpaca-key-${Date.now()}`;
  const secret = `synthetic-e2e-alpaca-secret-${Date.now()}`;
  const response = await page.request.put(
    `${baseURL}/api/settings/providers/alpaca/credentials`,
    {
      headers: {
        origin: baseURL,
        "sec-fetch-site": "same-origin",
        "x-csrf-token": csrf,
      },
      data: { credentials: { api_key: key, api_secret: secret } },
    },
  );
  expect(response.status()).toBe(200);
  const text = await response.text();
  expect(text).not.toContain(key);
  expect(text).not.toContain(secret);
  const body = JSON.parse(text) as {
    readonly result?: { readonly outcome?: string };
    readonly provider?: { readonly state?: string };
  };
  expect(body.result?.outcome).toBe("created");
  expect(body.provider?.state).toBe("configured");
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

async function waitForSectionsReady(page: Page): Promise<void> {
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
}

function tileById(snapshot: ApiSnapshot, id: string): ApiTile {
  return must(
    snapshot.tiles.find((tile) => tile.id === id),
    `snapshot tile ${id}`,
  );
}

function compareInstrumentToFixture(
  fixture: FixtureInstrument,
  actual: {
    readonly price?: string;
    readonly raw?: string;
    readonly changeAbsolute: string | null;
    readonly changePercent: string | null;
    readonly precision: number;
    readonly source: string;
    readonly sourceLabel: string;
    readonly delayTier: string;
  },
): void {
  expect(actual.price ?? actual.raw).toBe(fixture.price);
  expect(actual.changeAbsolute).toBe(fixture.changeAbsolute);
  expect(actual.changePercent).toBe(fixture.changePercent);
  expect(actual.precision).toBe(fixture.precision);
  expect(actual.source).toBe(fixture.source);
  expect(actual.sourceLabel).toBe(fixture.sourceLabel);
  expect(actual.delayTier).toBe(fixture.delayTier);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await resetFixture();
});

test.beforeEach(async () => {
  await resetFixture();
  cleanupMarketState();
});

test.afterAll(() => {
  cleanupMarketState();
});

test("Market snapshot tiles, Watchlist and Top Movers match validated fixtures and route symbols to charts", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await loginThroughUi(page);
  await waitForSectionsReady(page);
  const fixture = await fetchFixtureSummary();

  const snapshot = await apiGet<ApiSnapshot>(page, "/api/market/snapshot");
  const cryptoFixture = must(fixture.crypto["BTC-USD"], "crypto BTC fixture");
  const xrpFixture = must(fixture.crypto["XRP-USD"], "crypto XRP fixture");
  const cryptoApi = tileById(snapshot, "crypto_majors");
  expect(cryptoApi.state).toBe("ready");
  expect(cryptoApi.source).toBe("coinbase");
  expect(cryptoApi.components).toHaveLength(4);
  const btcApi = must(
    cryptoApi.components.find((component) => component.symbol === "BTC-USD"),
    "BTC component",
  );
  compareInstrumentToFixture(cryptoFixture, btcApi);
  expect(btcApi.freshness).toBe("live");
  const xrpApi = must(
    cryptoApi.components.find((component) => component.symbol === "XRP-USD"),
    "XRP component",
  );
  compareInstrumentToFixture(xrpFixture, xrpApi);
  expect(xrpApi.precision).toBe(4);

  const us10yApi = tileById(snapshot, "us_10y");
  expect(us10yApi).toMatchObject({
    state: "ready",
    source: fixture.us10y.source,
    delayTier: fixture.us10y.delayTier,
    freshness: "delayed",
  });
  const us10yComponent = must(us10yApi.components[0], "US10Y component");
  expect(us10yComponent.raw).toBe(fixture.us10y.raw);
  expect(us10yComponent.precision).toBe(fixture.us10y.precision);
  expect(us10yComponent.unit).toBe("percent");

  const dxyApi = tileById(snapshot, "dxy_proxy");
  expect(dxyApi).toMatchObject({
    state: "ready",
    source: fixture.dxy.source,
    delayTier: fixture.dxy.delayTier,
    freshness: "delayed",
  });
  const dxyComponent = must(dxyApi.components[0], "DXY component");
  expect(dxyComponent.raw).toBe(fixture.dxy.raw);
  expect(dxyComponent.precision).toBe(fixture.dxy.precision);
  expect(dxyComponent.unit).toBe("index");

  for (const id of ["us_indices", "realized_volatility", "breadth"] as const) {
    const tile = tileById(snapshot, id);
    expect(tile.state).toBe("gap");
    expect(tile.components).toEqual([]);
    expect(tile.source).toBeNull();
    expect(tile.freshness).toBe("missing");
    expect(tile.gap).toContain("Alpaca API key ID and API secret are not configured");
  }

  const usIndicesGap = page.getByTestId("snapshot-tile-us_indices");
  await expect(usIndicesGap).toHaveAttribute("data-tile-state", "gap");
  await expect(usIndicesGap).toHaveAttribute("data-value", "");
  await expect(page.getByTestId("snapshot-gap-us_indices")).toContainText(
    "Alpaca API key ID and API secret are not configured",
  );
  await expect(page.getByTestId("snapshot-value-us_indices")).toHaveCount(0);

  const cryptoCard = page.getByTestId("snapshot-tile-crypto_majors");
  await expect(cryptoCard).toHaveAttribute("data-value", cryptoFixture.price);
  await expect(cryptoCard).toHaveAttribute("data-precision", "2");
  await expect(cryptoCard).toHaveAttribute("data-source", "coinbase");
  await expect(cryptoCard).toHaveAttribute("data-delay-tier", "real-time");
  await expect(cryptoCard).toHaveAttribute("data-freshness", "live");
  await expect(cryptoCard).toHaveAttribute("data-as-of", btcApi.asOf);
  await expect(page.getByTestId("snapshot-value-crypto_majors")).toHaveText(
    "$96,123.45",
  );
  await expect(page.getByTestId("snapshot-change-crypto_majors")).toHaveText(
    "+1.18%",
  );
  await expect(page.getByTestId("snapshot-source-crypto_majors")).toHaveText(
    "Coinbase (coinbase)",
  );
  await expect(
    page.getByTestId("snapshot-component-crypto_majors-XRP-USD"),
  ).toHaveAttribute("data-value", xrpFixture.price);
  await expect(
    page.getByTestId("snapshot-component-crypto_majors-XRP-USD"),
  ).toHaveAttribute("data-precision", "4");
  await expect(
    page.getByTestId("snapshot-component-value-crypto_majors-XRP-USD"),
  ).toHaveText("$2.3456");
  await expect(
    page.getByTestId("snapshot-component-change-crypto_majors-XRP-USD"),
  ).toHaveText("-2.27%");

  await expect(page.getByTestId("snapshot-tile-us_10y")).toHaveAttribute(
    "data-value",
    fixture.us10y.raw,
  );
  await expect(page.getByTestId("snapshot-tile-us_10y")).toHaveAttribute(
    "data-unit",
    "percent",
  );
  await expect(page.getByTestId("snapshot-tile-us_10y")).toHaveAttribute(
    "data-delay-tier",
    "eod",
  );
  await expect(page.getByTestId("snapshot-tile-us_10y")).toHaveAttribute(
    "data-freshness",
    "delayed",
  );
  await expect(page.getByTestId("snapshot-value-us_10y")).toHaveText("4.15%");
  await expect(page.getByTestId("snapshot-source-us_10y")).toContainText(
    "US Treasury (treasury)",
  );
  await expect(page.getByTestId("snapshot-tile-delay-us_10y")).toHaveText(
    "End of day",
  );
  await expect(page.getByTestId("snapshot-tile-freshness-us_10y")).toHaveText(
    "Delayed",
  );

  await expect(page.getByTestId("snapshot-tile-dxy_proxy")).toHaveAttribute(
    "data-value",
    fixture.dxy.raw,
  );
  await expect(page.getByTestId("snapshot-value-dxy_proxy")).toHaveText(
    "121.35",
  );
  await expect(page.getByTestId("snapshot-source-dxy_proxy")).toContainText(
    "Federal Reserve H.10 (fed_h10)",
  );
  await expect(page.getByTestId("snapshot-tile-dxy_proxy")).toHaveAttribute(
    "data-freshness",
    "delayed",
  );

  const movers = await apiGet<ApiMovers>(page, "/api/market/movers");
  expect(movers.crypto.state).toBe("ready");
  expect(movers.usLargeCaps.state).toBe("gap");
  expect(movers.usLargeCaps.items).toEqual([]);
  expect(movers.usLargeCaps.gap).toContain(
    "Alpaca API key ID and API secret are not configured",
  );
  expect(movers.crypto.items.map((item) => item.symbol)).toEqual(
    fixture.cryptoMovers.map((item) => item.symbol),
  );
  for (const [index, mover] of movers.crypto.items.entries()) {
    const expected = must(fixture.cryptoMovers[index], `crypto mover ${index}`);
    compareInstrumentToFixture(expected, mover);
    expect(mover.source).toBe("coinbase");
  }
  const solFixture = must(fixture.crypto["SOL-USD"], "SOL fixture");
  const solRow = page.getByTestId("mover-crypto-SOL-USD");
  await expect(solRow).toHaveAttribute("data-price", solFixture.price);
  await expect(solRow).toHaveAttribute(
    "data-change-percent",
    solFixture.changePercent,
  );
  await expect(solRow).toHaveAttribute("data-source", "coinbase");
  await expect(page.getByTestId("mover-price-crypto-SOL-USD")).toHaveText(
    "$174.50",
  );
  await expect(page.getByTestId("mover-change-crypto-SOL-USD")).toHaveText(
    "-3.06%",
  );
  await expect(page.getByTestId("mover-source-crypto-SOL-USD")).toHaveText(
    "Coinbase (coinbase)",
  );
  await expect(
    page.locator('li[data-testid^="mover-crypto-"]'),
  ).toHaveCount(3);
  await expect(page.getByTestId("movers-gap-us_large_caps")).toContainText(
    "Alpaca API key ID and API secret are not configured",
  );
  await expect(
    page.locator('li[data-testid^="mover-us_large_caps-"]'),
  ).toHaveCount(0);

  await expect(page.getByTestId("watchlist-empty")).toBeVisible();
  const initialWatchlist = await apiGet<ApiWatchlist>(
    page,
    "/api/market/watchlist",
  );
  expect(initialWatchlist.items).toEqual([]);
  const baselineWatchlistAdded = Number(
    psql("SELECT count(*) FROM audit_events WHERE action = 'watchlist.symbol.added'"),
  );
  const baselineWatchlistRemoved = Number(
    psql("SELECT count(*) FROM audit_events WHERE action = 'watchlist.symbol.removed'"),
  );

  await page.getByTestId("watchlist-add-symbol").selectOption("BTC-USD");
  const addBtcResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/market/watchlist") &&
      response.request().method() === "POST",
  );
  await page.getByTestId("watchlist-add-submit").click();
  expect((await addBtcResponse).status()).toBe(201);
  await expect(page.getByTestId("watchlist-item-BTC-USD")).toBeVisible();
  await expect(page.getByTestId("watchlist-item-BTC-USD")).toHaveAttribute(
    "data-price",
    cryptoFixture.price,
  );
  await expect(page.getByTestId("watchlist-item-BTC-USD")).toHaveAttribute(
    "data-change-percent",
    cryptoFixture.changePercent,
  );
  await expect(page.getByTestId("watchlist-item-BTC-USD")).toHaveAttribute(
    "data-change-absolute",
    cryptoFixture.changeAbsolute,
  );
  await expect(page.getByTestId("watchlist-item-BTC-USD")).toHaveAttribute(
    "data-range-low",
    cryptoFixture.dayLow,
  );
  await expect(page.getByTestId("watchlist-item-BTC-USD")).toHaveAttribute(
    "data-range-high",
    cryptoFixture.dayHigh,
  );
  await expect(page.getByTestId("watchlist-item-BTC-USD")).toHaveAttribute(
    "data-source",
    "coinbase",
  );
  await expect(page.getByTestId("watchlist-item-BTC-USD")).toHaveAttribute(
    "data-precision",
    "2",
  );
  await expect(page.getByTestId("watchlist-item-BTC-USD")).toHaveAttribute(
    "data-freshness",
    "live",
  );
  await expect(page.getByTestId("watchlist-price-BTC-USD")).toHaveText(
    "$96,123.45",
  );
  await expect(
    page.getByTestId("watchlist-change-percent-BTC-USD"),
  ).toHaveText("+1.18%");
  await expect(
    page.getByTestId("watchlist-change-absolute-BTC-USD"),
  ).toHaveText("$1,123.45");
  await expect(page.getByTestId("watchlist-range-BTC-USD")).toContainText(
    "$94,500.00",
  );
  await expect(page.getByTestId("watchlist-range-BTC-USD")).toContainText(
    "$96,500.00",
  );
  await expect(
    page.getByTestId("watchlist-range-position-BTC-USD"),
  ).toContainText("81.2% of range");
  await expect(page.getByTestId("watchlist-source-BTC-USD")).toHaveText(
    "Coinbase (coinbase)",
  );
  await expect(page.getByTestId("watchlist-delay-BTC-USD")).toHaveText(
    "Real-time",
  );
  await expect(page.getByTestId("watchlist-precision-BTC-USD")).toHaveText(
    "2 decimals · USD",
  );
  await expect(page.getByTestId("watchlist-sparkline-BTC-USD")).toHaveAttribute(
    "data-point-count",
    "25",
  );
  const btcSparklinePoints = await page
    .getByTestId("watchlist-sparkline-line-BTC-USD")
    .getAttribute("points");
  expect(btcSparklinePoints?.trim().split(/\s+/)).toHaveLength(25);

  await page.getByTestId("watchlist-add-symbol").selectOption("XRP-USD");
  const addXrpResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/market/watchlist") &&
      response.request().method() === "POST",
  );
  await page.getByTestId("watchlist-add-submit").click();
  expect((await addXrpResponse).status()).toBe(201);
  await expect(page.getByTestId("watchlist-item-XRP-USD")).toBeVisible();
  await expect(page.getByTestId("watchlist-item-XRP-USD")).toHaveAttribute(
    "data-precision",
    "4",
  );
  await expect(page.getByTestId("watchlist-item-XRP-USD")).toHaveAttribute(
    "data-price",
    xrpFixture.price,
  );
  await expect(page.getByTestId("watchlist-price-XRP-USD")).toHaveText(
    "$2.3456",
  );
  await expect(
    page.getByTestId("watchlist-change-percent-XRP-USD"),
  ).toHaveText("-2.27%");
  await expect(page.getByTestId("watchlist-range-XRP-USD")).toContainText(
    "$2.3000",
  );
  await expect(page.getByTestId("watchlist-range-XRP-USD")).toContainText(
    "$2.4200",
  );
  await expect(page.getByTestId("watchlist-precision-XRP-USD")).toHaveText(
    "4 decimals · USD",
  );
  const listedWatchlist = await apiGet<ApiWatchlist>(
    page,
    "/api/market/watchlist",
  );
  expect(listedWatchlist.items.map((item) => item.symbol)).toEqual([
    "BTC-USD",
    "XRP-USD",
  ]);
  const listedXrp = must(
    listedWatchlist.items.find((item) => item.symbol === "XRP-USD"),
    "XRP watchlist API item",
  );
  expect(listedXrp).toMatchObject({
    status: "ready",
    price: xrpFixture.price,
    changeAbsolute: xrpFixture.changeAbsolute,
    changePercent: xrpFixture.changePercent,
    dayRangeLow: xrpFixture.dayLow,
    dayRangeHigh: xrpFixture.dayHigh,
    precision: 4,
    source: "coinbase",
    freshness: "live",
  });
  expect(listedXrp.sparkline).toHaveLength(25);
  expect(
    psql(
      "SELECT string_agg(symbol, ',' ORDER BY added_at, symbol) FROM watchlist_symbols",
    ),
  ).toBe("BTC-USD,XRP-USD");

  await page.reload();
  await waitForSectionsReady(page);
  await expect(page.getByTestId("watchlist-item-BTC-USD")).toBeVisible();
  await expect(page.getByTestId("watchlist-item-XRP-USD")).toBeVisible();

  const removeXrpResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/market/watchlist/XRP-USD") &&
      response.request().method() === "DELETE",
  );
  await page.getByTestId("watchlist-remove-XRP-USD").click();
  expect((await removeXrpResponse).status()).toBe(200);
  await expect(page.getByTestId("watchlist-item-XRP-USD")).toHaveCount(0);
  await expect(page.getByTestId("watchlist-item-BTC-USD")).toBeVisible();
  expect(
    psql("SELECT string_agg(symbol, ',' ORDER BY symbol) FROM watchlist_symbols"),
  ).toBe("BTC-USD");
  expect(
    Number(
      psql("SELECT count(*) FROM audit_events WHERE action = 'watchlist.symbol.added'"),
    ),
  ).toBe(baselineWatchlistAdded + 2);
  expect(
    Number(
      psql("SELECT count(*) FROM audit_events WHERE action = 'watchlist.symbol.removed'"),
    ),
  ).toBe(baselineWatchlistRemoved + 1);

  await page.getByTestId("watchlist-link-BTC-USD").click();
  await expect(page).toHaveURL(/\/charts\?symbol=BTC-USD$/);
  await expect(page.getByTestId("charts-page")).toHaveAttribute(
    "data-symbol",
    "BTC-USD",
  );
  const chartWorkspace = page.getByTestId("chart-workspace");
  await expect(chartWorkspace).toHaveAttribute("data-chart-state", "ready", {
    timeout: 30_000,
  });
  await expect(chartWorkspace).toHaveAttribute("data-symbol", "BTC-USD");
  await expect(chartWorkspace).toHaveAttribute("data-venue", "Coinbase");
  await expect(chartWorkspace).toHaveAttribute("data-timeframe", "1h");
  await expect(page.getByTestId("chart-legend-symbol")).toHaveText("BTC-USD");
  await page.getByTestId("charts-back-market-pulse").click();
  await expect(page).toHaveURL(/\/$/);
  await waitForSectionsReady(page);
});

test("Alpaca credentials unlock validated US tiles, movers and watchlist equities, sparse coverage and stale labelling", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await loginThroughUi(page);
  await waitForSectionsReady(page);
  const fixture = await fetchFixtureSummary();
  await saveAlpacaCredentials(page);
  await page.reload();
  await waitForSectionsReady(page);

  await expect(page.getByTestId("snapshot-tile-us_indices")).toHaveAttribute(
    "data-tile-state",
    "ready",
    { timeout: 20_000 },
  );
  const snapshot = await apiGet<ApiSnapshot>(page, "/api/market/snapshot");
  const indices = tileById(snapshot, "us_indices");
  expect(indices.state).toBe("ready");
  expect(indices.source).toBe("alpaca");
  expect(indices.components.map((component) => component.symbol)).toEqual([
    "SPY",
    "QQQ",
    "DIA",
  ]);
  for (const [index, component] of indices.components.entries()) {
    const expected = must(
      fixture.indexProxies[index],
      `index proxy ${String(index)}`,
    );
    compareInstrumentToFixture(expected, component);
    expect(component.freshness).toBe("live");
  }
  const spyFixture = must(fixture.alpaca.SPY, "SPY fixture");
  await expect(page.getByTestId("snapshot-tile-us_indices")).toHaveAttribute(
    "data-value",
    spyFixture.price,
  );
  await expect(page.getByTestId("snapshot-tile-us_indices")).toHaveAttribute(
    "data-source",
    "alpaca",
  );
  await expect(page.getByTestId("snapshot-tile-us_indices")).toHaveAttribute(
    "data-freshness",
    "live",
  );
  await expect(page.getByTestId("snapshot-value-us_indices")).toHaveText(
    "$594.50",
  );
  await expect(page.getByTestId("snapshot-change-us_indices")).toHaveText(
    "+0.76%",
  );
  await expect(
    page.getByTestId("snapshot-component-value-us_indices-QQQ"),
  ).toHaveText("$512.25");
  await expect(
    page.getByTestId("snapshot-component-change-us_indices-DIA"),
  ).toHaveText("-0.44%");
  await expect(page.getByTestId("snapshot-source-us_indices")).toHaveText(
    "Alpaca (alpaca)",
  );

  const volatility = tileById(snapshot, "realized_volatility");
  expect(volatility.state).toBe("ready");
  const volComponent = must(volatility.components[0], "volatility component");
  expect(volComponent.raw).toBe(fixture.realizedVolatility.raw);
  expect(volComponent.precision).toBe(2);
  expect(volComponent.unit).toBe("percent");
  expect(volComponent.source).toBe("alpaca");
  expect(volComponent.delayTier).toBe("eod");
  expect(volComponent.freshness).toBe("delayed");
  await expect(page.getByTestId("snapshot-tile-realized_volatility")).toHaveAttribute(
    "data-value",
    fixture.realizedVolatility.raw,
  );
  await expect(page.getByTestId("snapshot-value-realized_volatility")).toHaveText(
    `${fixture.realizedVolatility.raw}%`,
  );
  await expect(
    page.getByTestId("snapshot-tile-freshness-realized_volatility"),
  ).toHaveText("Delayed");

  const breadth = tileById(snapshot, "breadth");
  const breadthComponent = must(breadth.components[0], "breadth component");
  expect(breadth.state).toBe("ready");
  expect(breadthComponent.raw).toBe(fixture.breadth.raw);
  expect(breadthComponent.unit).toBe("percent");
  expect(breadthComponent.source).toBe("alpaca");
  expect(breadthComponent.freshness).toBe("live");
  expect(breadth.detail).toContain("11 advancing / 9 declining");
  await expect(page.getByTestId("snapshot-tile-breadth")).toHaveAttribute(
    "data-value",
    fixture.breadth.raw,
  );
  await expect(page.getByTestId("snapshot-value-breadth")).toHaveText("55.00%");
  await expect(page.getByTestId("snapshot-source-breadth")).toHaveText(
    "Alpaca (alpaca)",
  );

  const movers = await apiGet<ApiMovers>(page, "/api/market/movers");
  expect(movers.usLargeCaps.state).toBe("ready");
  expect(movers.usLargeCaps.items.map((item) => item.symbol)).toEqual(
    fixture.usMovers.map((item) => item.symbol),
  );
  expect(movers.usLargeCaps.covered).toBe(20);
  expect(movers.usLargeCaps.universe).toBe(20);
  for (const [index, item] of movers.usLargeCaps.items.entries()) {
    const expected = must(fixture.usMovers[index], `US mover ${String(index)}`);
    compareInstrumentToFixture(expected, item);
    expect(item.source).toBe("alpaca");
  }
  const nvdaRow = page.getByTestId("mover-us_large_caps-NVDA");
  await expect(nvdaRow).toHaveAttribute("data-price", "145.50");
  await expect(nvdaRow).toHaveAttribute("data-change-percent", "3.93");
  await expect(nvdaRow).toHaveAttribute("data-source", "alpaca");
  await expect(
    page.getByTestId("mover-price-us_large_caps-NVDA"),
  ).toHaveText("$145.50");
  await expect(
    page.getByTestId("mover-change-us_large_caps-NVDA"),
  ).toHaveText("+3.93%");
  await expect(
    page.locator('li[data-testid^="mover-us_large_caps-"]'),
  ).toHaveCount(3);

  await page.getByTestId("watchlist-add-symbol").selectOption("AAPL");
  const addAaplResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/market/watchlist") &&
      response.request().method() === "POST",
  );
  await page.getByTestId("watchlist-add-submit").click();
  expect((await addAaplResponse).status()).toBe(201);
  await expect(page.getByTestId("watchlist-item-AAPL")).toBeVisible();
  const aaplFixture = must(fixture.alpaca.AAPL, "AAPL fixture");
  await expect(page.getByTestId("watchlist-item-AAPL")).toHaveAttribute(
    "data-price",
    aaplFixture.price,
  );
  await expect(page.getByTestId("watchlist-item-AAPL")).toHaveAttribute(
    "data-change-percent",
    aaplFixture.changePercent,
  );
  await expect(page.getByTestId("watchlist-item-AAPL")).toHaveAttribute(
    "data-source",
    "alpaca",
  );
  await expect(page.getByTestId("watchlist-item-AAPL")).toHaveAttribute(
    "data-freshness",
    "live",
  );
  await expect(page.getByTestId("watchlist-price-AAPL")).toHaveText("$228.60");
  await expect(
    page.getByTestId("watchlist-change-percent-AAPL"),
  ).toHaveText("+1.60%");
  await expect(page.getByTestId("watchlist-range-AAPL")).toContainText(
    "$223.50",
  );
  await expect(page.getByTestId("watchlist-range-AAPL")).toContainText(
    "$229.10",
  );
  await expect(page.getByTestId("watchlist-source-AAPL")).toHaveText(
    "Alpaca (alpaca)",
  );
  await expect(page.getByTestId("watchlist-sparkline-AAPL")).toHaveAttribute(
    "data-point-count",
    "25",
  );

  await setFixtureState({ marketMode: "sparse" });
  await page.reload();
  await waitForSectionsReady(page);
  const sparseSnapshot = await apiGet<ApiSnapshot>(page, "/api/market/snapshot");
  const sparseIndices = tileById(sparseSnapshot, "us_indices");
  expect(sparseIndices.state).toBe("gap");
  expect(sparseIndices.components).toEqual([]);
  const sparseBreadth = tileById(sparseSnapshot, "breadth");
  const sparseBreadthComponent = must(
    sparseBreadth.components[0],
    "sparse breadth component",
  );
  expect(sparseBreadthComponent.raw).toBe(fixture.sparse.breadth.raw);
  await expect(page.getByTestId("snapshot-tile-us_indices")).toHaveAttribute(
    "data-tile-state",
    "gap",
  );
  await expect(page.getByTestId("snapshot-gap-us_indices")).toContainText(
    "Alpaca returned no validated US index proxy snapshots",
  );
  await expect(page.getByTestId("snapshot-value-breadth")).toHaveText("50.00%");
  const sparseMovers = await apiGet<ApiMovers>(page, "/api/market/movers");
  expect(sparseMovers.usLargeCaps.state).toBe("ready");
  expect(sparseMovers.usLargeCaps.covered).toBe(2);
  expect(sparseMovers.usLargeCaps.universe).toBe(20);
  expect(sparseMovers.usLargeCaps.items.map((item) => item.symbol)).toEqual(
    fixture.sparse.usMovers.map((item) => item.symbol),
  );
  await expect(
    page.locator('li[data-testid^="mover-us_large_caps-"]'),
  ).toHaveCount(2);
  await expect(page.getByTestId("movers-detail-us_large_caps")).toContainText(
    "Partial coverage: 2 of 20 US large caps validated",
  );
  await expect(page.getByTestId("movers-group-us_large_caps")).toHaveAttribute(
    "data-covered",
    "2",
  );
  await expect(page.getByTestId("movers-group-us_large_caps")).toHaveAttribute(
    "data-universe",
    "20",
  );

  await setFixtureState({ marketMode: "valid" });
  await page.reload();
  await waitForSectionsReady(page);
  await expect(
    page.getByTestId("snapshot-component-us_indices-SPY"),
  ).toHaveAttribute("data-value", "594.50", { timeout: 20_000 });
  await expect(page.getByTestId("snapshot-tile-us_indices")).toHaveAttribute(
    "data-tile-state",
    "ready",
  );

  await setFixtureState({ marketMode: "error" });
  await page.reload();
  await waitForSectionsReady(page);
  for (const id of [
    "us_indices",
    "crypto_majors",
    "us_10y",
    "dxy_proxy",
    "realized_volatility",
    "breadth",
  ] as const) {
    await expect(page.getByTestId(`snapshot-tile-${id}`)).toHaveAttribute(
      "data-freshness",
      "stale",
      { timeout: 20_000 },
    );
    await expect(
      page.getByTestId(`snapshot-error-note-${id}`),
    ).toContainText("Not live");
  }
  await expect(page.getByTestId("snapshot-tile-crypto_majors")).toHaveAttribute(
    "data-value",
    "96123.45",
  );
  await expect(page.getByTestId("snapshot-value-crypto_majors")).toHaveText(
    "$96,123.45",
  );
  await expect(page.getByTestId("snapshot-tile-us_indices")).toHaveAttribute(
    "data-value",
    "594.50",
  );
  await expect(page.getByTestId("snapshot-value-us_10y")).toHaveText("4.15%");
  await expect(page.getByTestId("snapshot-tile-freshness-us_10y")).toHaveText(
    "Stale",
  );
  await expect(page.getByTestId("snapshot-tile-us_indices")).toHaveAttribute(
    "data-freshness",
    "stale",
  );
  await expect(page.getByTestId("snapshot-tile-freshness-us_indices")).toHaveText(
    "Stale",
  );
  await expect(page.getByTestId("movers-group-crypto")).toHaveAttribute(
    "data-freshness",
    "stale",
  );
  await expect(page.getByTestId("mover-crypto-SOL-USD")).toHaveAttribute(
    "data-freshness",
    "stale",
  );
  await expect(page.getByTestId("movers-error-note-crypto")).toContainText(
    "Not live",
  );
  await expect(page.getByTestId("movers-group-us_large_caps")).toHaveAttribute(
    "data-freshness",
    "stale",
  );
  await expect(page.getByTestId("mover-us_large_caps-NVDA")).toHaveAttribute(
    "data-freshness",
    "stale",
  );
  await expect(page.getByTestId("movers-error-note-us_large_caps")).toContainText(
    "Not live",
  );
  await expect(page.getByTestId("watchlist-item-AAPL")).toHaveAttribute(
    "data-freshness",
    "stale",
  );
  await expect(page.getByTestId("watchlist-item-AAPL")).toHaveAttribute(
    "data-price",
    "228.60",
  );
  await expect(page.getByTestId("watchlist-error-AAPL")).toContainText(
    "Not live",
  );
});

test("Market snapshot, watchlist and Top Movers show accessible loading, empty and error states", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await resetFixture();
  await loginThroughUi(page);
  await waitForSectionsReady(page);

  interface Controls {
    releaseSnapshot: (() => void) | null;
    releaseWatchlist: (() => void) | null;
    releaseMovers: (() => void) | null;
    snapshotMode: "empty" | "error" | "hold";
    watchlistMode: "empty" | "error" | "hold";
    moversMode: "gap" | "error" | "hold";
  }
  const controls: Controls = {
    releaseSnapshot: null,
    releaseWatchlist: null,
    releaseMovers: null,
    snapshotMode: "hold",
    watchlistMode: "hold",
    moversMode: "hold",
  };
  const now = new Date().toISOString();
  const emptyWatchlistBody = {
    generatedAt: now,
    items: [],
    availableSymbols: [
      {
        symbol: "BTC-USD",
        name: "Bitcoin",
        assetClass: "crypto",
        precision: 2,
        currency: "USD",
      },
    ],
  };
  const gapMoversBody = {
    generatedAt: now,
    crypto: {
      id: "crypto",
      label: "Crypto movers",
      state: "gap",
      gap: "Coinbase crypto movers unavailable: fixture error.",
      items: [],
      covered: 0,
      universe: 4,
      missingSymbols: [],
      detail: null,
      source: null,
      sourceLabel: null,
      venue: null,
      delayTier: null,
      freshness: "missing",
      asOf: null,
      fetchedAt: null,
      staleAfterMs: null,
      error: null,
    },
    usLargeCaps: {
      id: "us_large_caps",
      label: "US large-cap movers",
      state: "gap",
      gap: "Alpaca API key ID and API secret are not configured.",
      items: [],
      covered: 0,
      universe: 20,
      missingSymbols: [],
      detail: null,
      source: null,
      sourceLabel: null,
      venue: null,
      delayTier: null,
      freshness: "missing",
      asOf: null,
      fetchedAt: null,
      staleAfterMs: null,
      error: null,
    },
  };

  await page.route(/\/api\/market\/snapshot$/, async (route) => {
    if (controls.snapshotMode === "hold") {
      await new Promise<void>((resolve) => {
        controls.releaseSnapshot = resolve;
      });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ generatedAt: now, tiles: [] }),
      });
      return;
    }
    if (controls.snapshotMode === "error") {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "provider_http_error",
            message: "Snapshot fixture failure",
          },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ generatedAt: now, tiles: [] }),
    });
  });
  await page.route(/\/api\/market\/watchlist$/, async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    if (controls.watchlistMode === "hold") {
      await new Promise<void>((resolve) => {
        controls.releaseWatchlist = resolve;
      });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(emptyWatchlistBody),
      });
      return;
    }
    if (controls.watchlistMode === "error") {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "provider_http_error",
            message: "Watchlist fixture failure",
          },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(emptyWatchlistBody),
    });
  });
  await page.route(/\/api\/market\/movers$/, async (route) => {
    if (controls.moversMode === "hold") {
      await new Promise<void>((resolve) => {
        controls.releaseMovers = resolve;
      });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(gapMoversBody),
      });
      return;
    }
    if (controls.moversMode === "error") {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "provider_http_error",
            message: "Top Movers fixture failure",
          },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(gapMoversBody),
    });
  });

  await page.reload();
  await expect.poll(() => controls.releaseSnapshot !== null).toBe(true);
  await expect.poll(() => controls.releaseWatchlist !== null).toBe(true);
  await expect.poll(() => controls.releaseMovers !== null).toBe(true);

  await expect(page.getByTestId("snapshot-loading")).toBeVisible();
  await expect(page.getByTestId("snapshot-loading")).toHaveAttribute(
    "role",
    "status",
  );
  await expect(page.getByTestId("snapshot-loading")).toContainText(
    "Loading validated market snapshot tiles",
  );
  await expect(page.getByTestId("watchlist-loading")).toBeVisible();
  await expect(page.getByTestId("watchlist-loading")).toContainText(
    "Loading Watchlist",
  );
  await expect(page.getByTestId("top-movers-loading")).toBeVisible();
  await expect(page.getByTestId("top-movers-loading")).toContainText(
    "Loading Top Movers",
  );

  controls.releaseSnapshot?.();
  controls.releaseWatchlist?.();
  controls.releaseMovers?.();
  await expect(page.getByTestId("snapshot-empty")).toBeVisible();
  await expect(page.getByTestId("snapshot-empty")).toContainText(
    "No snapshot tiles available",
  );
  await expect(page.getByTestId("watchlist-empty")).toBeVisible();
  await expect(page.getByTestId("watchlist-empty")).toContainText(
    "Watchlist is empty",
  );
  await expect(page.getByTestId("movers-gap-crypto")).toContainText(
    "Coinbase crypto movers unavailable",
  );
  await expect(page.getByTestId("movers-gap-us_large_caps")).toContainText(
    "Alpaca API key ID and API secret are not configured",
  );

  controls.snapshotMode = "error";
  controls.watchlistMode = "error";
  controls.moversMode = "error";
  await page.reload();

  await expect(page.getByTestId("snapshot-error")).toBeVisible();
  await expect(page.getByTestId("snapshot-error")).toHaveAttribute(
    "role",
    "alert",
  );
  await expect(page.getByTestId("snapshot-error")).toContainText(
    "Snapshot fixture failure",
  );
  await expect(page.getByTestId("watchlist-error")).toBeVisible();
  await expect(page.getByTestId("watchlist-error")).toHaveAttribute(
    "role",
    "alert",
  );
  await expect(page.getByTestId("watchlist-error")).toContainText(
    "Watchlist fixture failure",
  );
  await expect(page.getByTestId("top-movers-error")).toBeVisible();
  await expect(page.getByTestId("top-movers-error")).toHaveAttribute(
    "role",
    "alert",
  );
  await expect(page.getByTestId("top-movers-error")).toContainText(
    "Top Movers fixture failure",
  );

  controls.snapshotMode = "empty";
  controls.watchlistMode = "empty";
  controls.moversMode = "gap";
  await page.reload();
  await expect(page.getByTestId("snapshot-empty")).toBeVisible();
  await expect(page.getByTestId("watchlist-empty")).toBeVisible();
  await expect(page.getByTestId("movers-gap-us_large_caps")).toBeVisible();
});
