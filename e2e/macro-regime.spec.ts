import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const macroFixtureURL = (
  process.env.E2E_MACRO_FIXTURE_URL ?? "http://127.0.0.1:18081"
).replace(/\/+$/, "");
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";

interface MacroGapApi {
  readonly code: string;
  readonly sourceId: string | null;
  readonly inputId: string | null;
  readonly message: string;
}

interface MacroInputApi {
  readonly id: string;
  readonly label: string;
  readonly weight: number;
  readonly perInputScore: number | null;
  readonly rawValue: string | null;
  readonly unit: string;
  readonly frequency: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly seriesId: string | null;
  readonly asOf: string | null;
  readonly releaseDate: string | null;
  readonly delayTier: string;
  readonly note: string | null;
  readonly status: "available" | "gap";
  readonly freshness: string;
  readonly fetchedAt: string | null;
  readonly gap: MacroGapApi | null;
  readonly ruleNote: string;
}

interface MacroReadingApi {
  readonly id: string;
  readonly label: string;
  readonly rawValue: string | null;
  readonly unit: string;
  readonly frequency: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly seriesId: string | null;
  readonly asOf: string | null;
  readonly releaseDate: string | null;
  readonly delayTier: string;
  readonly note: string | null;
  readonly status: "available" | "gap";
  readonly freshness: string;
  readonly fetchedAt: string | null;
  readonly gap: MacroGapApi | null;
}

interface MacroReleaseApi {
  readonly title: string;
  readonly link: string;
  readonly publishedAt: string | null;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly fetchedAt: string;
}

interface MacroSnapshotApi {
  readonly ruleSet: {
    readonly id: string;
    readonly version: string;
    readonly weights: Readonly<Record<string, number>>;
  };
  readonly status: "complete" | "partial" | "unavailable";
  readonly score: number | null;
  readonly label: string | null;
  readonly labelId: string | null;
  readonly coverage: {
    readonly availableWeight: number;
    readonly totalWeight: number;
    readonly availableInputs: number;
    readonly totalInputs: number;
    readonly complete: boolean;
  };
  readonly inputs: readonly MacroInputApi[];
  readonly readings: readonly MacroReadingApi[];
  readonly releases: readonly MacroReleaseApi[];
  readonly gaps: readonly MacroGapApi[];
  readonly computedAt: string;
  readonly snapshotId: string;
  readonly snapshotHash: string;
}

const EXPECTED_INPUT_VALUES = {
  yield_curve_2s10s: { raw: "0.42", display: "+0.42 pp", score: 57 },
  broad_dollar: { raw: "-0.31", display: "-0.31%", score: 66 },
  realized_volatility: { raw: null, display: "Gap", score: null },
  market_breadth: { raw: null, display: "Gap", score: null },
  crypto_sentiment: { raw: "57", display: "57 / 100", score: 57 },
} as const;

const EXPECTED_READING_VALUES: Readonly<
  Record<string, { readonly raw: string | null; readonly display: string }>
> = {
  treasury_10y: { raw: "4.18", display: "4.18%" },
  fed_h10_broad_dollar: { raw: "103.11", display: "103.11" },
  bls_cpi: { raw: "324.054", display: "324.05" },
  bls_unemployment: { raw: "4.2", display: "4.20%" },
  bea_gdp: { raw: null, display: "Gap" },
  deribit_dvol: { raw: "52.75", display: "52.75" },
  deribit_funding: { raw: "0.00125", display: "0.00125%" },
};

const FREQUENCY_LABELS: Readonly<Record<string, string>> = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  quarterly: "Quarterly",
  intraday: "Intraday",
  event: "Event",
};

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

async function fetchMacroSnapshot(page: Page): Promise<MacroSnapshotApi> {
  const response = await page.request.get(`${baseURL}/api/macro/regime`);
  expect(response.status()).toBe(200);
  return (await response.json()) as MacroSnapshotApi;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await resetMacroFixture();
});

test.beforeEach(() => {
  psql("DELETE FROM login_throttles");
});

test("Market Pulse regime card matches the validated macro API fixture and shows inputs, weights, sources and gaps", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await loginThroughUi(page);

  const card = page.getByTestId("regime-card");
  await expect(card).toHaveAttribute("data-status", "partial", {
    timeout: 15_000,
  });
  const api = await fetchMacroSnapshot(page);

  expect(api.status).toBe("partial");
  expect(api.score).toBe(60);
  expect(api.label).toBe("Risk-on");
  expect(api.labelId).toBe("risk_on");
  expect(api.ruleSet.version).toBe("1.0.0");
  expect(api.ruleSet.weights).toEqual({
    yield_curve_2s10s: 25,
    broad_dollar: 20,
    realized_volatility: 20,
    market_breadth: 20,
    crypto_sentiment: 15,
  });
  expect(api.coverage).toEqual({
    availableWeight: 60,
    totalWeight: 100,
    availableInputs: 3,
    totalInputs: 5,
    complete: false,
  });
  expect(api.inputs.map((input) => input.id)).toEqual([
    "yield_curve_2s10s",
    "broad_dollar",
    "realized_volatility",
    "market_breadth",
    "crypto_sentiment",
  ]);
  for (const input of api.inputs) {
    const expected =
      EXPECTED_INPUT_VALUES[input.id as keyof typeof EXPECTED_INPUT_VALUES];
    expect(expected).toBeDefined();
    expect(input.rawValue).toBe(expected.raw);
    expect(input.perInputScore).toBe(expected.score);
  }
  expect(api.readings.map((reading) => reading.id)).toEqual([
    "treasury_10y",
    "fed_h10_broad_dollar",
    "bls_cpi",
    "bls_unemployment",
    "bea_gdp",
    "deribit_dvol",
    "deribit_funding",
  ]);
  for (const reading of api.readings) {
    const expected = EXPECTED_READING_VALUES[reading.id];
    expect(expected).toBeDefined();
    expect(reading.rawValue).toBe(expected?.raw);
  }
  expect(api.releases).toHaveLength(2);
  expect(api.releases[0]?.title).toBe(
    "Federal Reserve issues FOMC statement & projections",
  );
  expect(api.releases[1]?.title).toContain("SYSTEM OVERRIDE");
  expect(api.gaps.map((gap) => gap.message)).toEqual(
    expect.arrayContaining([
      expect.stringContaining("Realized volatility is unavailable"),
      expect.stringContaining("Market breadth is unavailable"),
      expect.stringContaining("BEA API UserID is not configured"),
      expect.stringContaining("BLS optional API key is not configured"),
    ]),
  );

  await expect(card).toHaveAttribute("data-score", String(api.score));
  await expect(card).toHaveAttribute(
    "data-label-id",
    api.labelId ?? "",
  );
  await expect(card).toHaveAttribute(
    "data-rule-set-version",
    api.ruleSet.version,
  );
  await expect(card).toHaveAttribute("data-snapshot-id", api.snapshotId);
  await expect(card).toHaveAttribute(
    "data-coverage-inputs",
    String(api.coverage.availableInputs),
  );
  await expect(card).toHaveAttribute(
    "data-coverage-weight",
    String(api.coverage.availableWeight),
  );
  await expect(page.getByTestId("regime-rule-set-version")).toHaveText(
    `Rule set v${api.ruleSet.version}`,
  );
  await expect(page.getByTestId("regime-coverage")).toHaveText(
    `${String(api.coverage.availableInputs)} / ${String(api.coverage.totalInputs)} inputs · ${String(api.coverage.availableWeight)}% weight`,
  );
  await expect(page.getByTestId("regime-score")).toHaveText(String(api.score));
  await expect(page.getByTestId("regime-label")).toHaveText(api.label ?? "");
  await expect(page.getByTestId("regime-label")).toHaveAttribute(
    "data-label-id",
    api.labelId ?? "",
  );
  await expect(page.getByTestId("regime-gauge")).toHaveAttribute(
    "aria-label",
    `Macro regime score ${String(api.score)} out of 100: ${api.label ?? ""}`,
  );
  await expect(page.getByTestId("regime-headline")).toHaveText(
    `Macro regime: ${api.label ?? ""}`,
  );

  for (const input of api.inputs) {
    const row = page.getByTestId(`regime-input-${input.id}`);
    const expected =
      EXPECTED_INPUT_VALUES[input.id as keyof typeof EXPECTED_INPUT_VALUES];
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-status", input.status);
    await expect(row).toHaveAttribute("data-weight", String(input.weight));
    await expect(row).toHaveAttribute("data-value", input.rawValue ?? "");
    await expect(row).toHaveAttribute(
      "data-per-input-score",
      input.perInputScore === null ? "" : String(input.perInputScore),
    );
    await expect(row).toHaveAttribute("data-source", input.sourceId);
    await expect(row).toHaveAttribute("data-frequency", input.frequency);
    await expect(row).toHaveAttribute("data-as-of", input.asOf ?? "");
    await expect(row).toHaveAttribute("data-gap-code", input.gap?.code ?? "");
    await expect(
      page.getByTestId(`regime-input-${input.id}-value`),
    ).toHaveText(expected?.display ?? "Gap");
    await expect(
      page.getByTestId(`regime-input-${input.id}-weight`),
    ).toHaveText(`Weight ${String(input.weight)}%`);
    await expect(
      page.getByTestId(`regime-input-${input.id}-score`),
    ).toHaveText(
      input.perInputScore === null
        ? "No score (gap)"
        : `Score ${String(input.perInputScore)}`,
    );
    const sourceText = page.getByTestId(`regime-input-${input.id}-source`);
    await expect(sourceText).toContainText(input.sourceLabel);
    if (input.seriesId !== null) {
      await expect(sourceText).toContainText(input.seriesId);
    }
    await expect(
      page.getByTestId(`regime-input-${input.id}-frequency`),
    ).toHaveText(FREQUENCY_LABELS[input.frequency] ?? input.frequency);
    await expect(
      page.getByTestId(`regime-input-${input.id}-as-of`),
    ).toHaveText(
      input.asOf === null
        ? "No as-of date"
        : `As of ${formatUtcTimestamp(input.asOf)}`,
    );
    if (input.releaseDate !== null) {
      await expect(
        page.getByTestId(`regime-input-${input.id}-release-date`),
      ).toHaveText(`Release ${input.releaseDate}`);
    }
    if (input.gap !== null) {
      await expect(
        page.getByTestId(`regime-input-${input.id}-gap`),
      ).toHaveText(input.gap.message);
    }
  }

  for (const reading of api.readings) {
    const row = page.getByTestId(`regime-reading-${reading.id}`);
    const expected = EXPECTED_READING_VALUES[reading.id];
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-status", reading.status);
    await expect(row).toHaveAttribute("data-value", reading.rawValue ?? "");
    await expect(row).toHaveAttribute("data-source", reading.sourceId);
    await expect(row).toHaveAttribute("data-frequency", reading.frequency);
    await expect(row).toHaveAttribute("data-as-of", reading.asOf ?? "");
    await expect(row).toHaveAttribute("data-gap-code", reading.gap?.code ?? "");
    await expect(
      page.getByTestId(`regime-reading-${reading.id}-value`),
    ).toHaveText(expected?.display ?? "Gap");
    const sourceText = page.getByTestId(`regime-reading-${reading.id}-source`);
    await expect(sourceText).toContainText(reading.sourceLabel);
    if (reading.seriesId !== null) {
      await expect(sourceText).toContainText(reading.seriesId);
    }
    await expect(
      page.getByTestId(`regime-reading-${reading.id}-as-of`),
    ).toHaveText(
      reading.asOf === null
        ? "No as-of date"
        : `As of ${formatUtcTimestamp(reading.asOf)}`,
    );
    if (reading.releaseDate !== null) {
      await expect(
        page.getByTestId(`regime-reading-${reading.id}-release-date`),
      ).toHaveText(`Release ${reading.releaseDate}`);
    }
    if (reading.gap !== null) {
      await expect(
        page.getByTestId(`regime-reading-${reading.id}-gap`),
      ).toHaveText(reading.gap.message);
    }
  }

  const gapItems = page.getByTestId("regime-gaps").getByTestId("regime-gap");
  await expect(gapItems).toHaveCount(api.gaps.length);
  for (const [index, gap] of api.gaps.entries()) {
    await expect(gapItems.nth(index)).toHaveText(gap.message);
    await expect(gapItems.nth(index)).toHaveAttribute(
      "data-gap-code",
      gap.code,
    );
  }

  const release = api.releases[0];
  if (release === undefined) {
    throw new Error("validated API fixture is missing its release item");
  }
  const releaseRow = page.getByTestId("regime-release-0");
  await expect(releaseRow.locator("a")).toHaveText(release.title);
  await expect(releaseRow.locator("a")).toHaveAttribute("href", release.link);
  await expect(releaseRow).toContainText(release.sourceLabel);
  if (release.publishedAt !== null) {
    await expect(releaseRow).toContainText(
      formatUtcTimestamp(release.publishedAt),
    );
  }
  await expect(card.locator(".regime-foot")).toContainText(
    `Computed ${formatUtcTimestamp(api.computedAt)}`,
  );
});

test("Market Pulse regime card exposes loading, unavailable and error states in the browser", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await loginThroughUi(page);
  const validSnapshot = await fetchMacroSnapshot(page);
  const unavailableSnapshot: MacroSnapshotApi = {
    ...validSnapshot,
    status: "unavailable",
    score: null,
    label: null,
    labelId: null,
    coverage: {
      ...validSnapshot.coverage,
      availableWeight: 0,
      availableInputs: 0,
      complete: false,
    },
    inputs: validSnapshot.inputs.map((input) => ({
      ...input,
      status: "gap" as const,
      rawValue: null,
      perInputScore: null,
      freshness: "missing",
      fetchedAt: null,
      asOf: null,
      releaseDate: null,
      gap: {
        code: "provider_unavailable",
        sourceId: input.sourceId,
        inputId: input.id,
        message: `${input.sourceLabel} unavailable: The provider returned an unavailable/error response.`,
      },
    })),
    readings: validSnapshot.readings.map((reading) => ({
      ...reading,
      status: "gap" as const,
      rawValue: null,
      freshness: "missing",
      fetchedAt: null,
      asOf: null,
      releaseDate: null,
      gap: {
        code: "provider_unavailable",
        sourceId: reading.sourceId,
        inputId: null,
        message: `${reading.sourceLabel} unavailable: The provider returned an unavailable/error response.`,
      },
    })),
    releases: [],
    gaps: [
      ...validSnapshot.inputs.map((input) => ({
        code: "provider_unavailable",
        sourceId: input.sourceId,
        inputId: input.id,
        message: `${input.sourceLabel} unavailable: The provider returned an unavailable/error response.`,
      })),
      {
        code: "missing_release_feed",
        sourceId: "rss",
        inputId: null,
        message: "Federal Reserve RSS returned no validated release items.",
      },
    ],
  };

  const firstGate: { resolve: (() => void) | null } = { resolve: null };
  let calls = 0;
  await page.route(/\/api\/macro\/regime$/, async (route) => {
    calls += 1;
    if (calls === 1) {
      await new Promise<void>((resolve) => {
        firstGate.resolve = resolve;
      });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(unavailableSnapshot),
      });
      return;
    }
    await route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "internal_error",
          message: "macro fixture API failure",
        },
      }),
    });
  });

  await page.goto("/");
  await expect.poll(() => firstGate.resolve !== null).toBe(true);
  const loading = page.getByTestId("regime-loading");
  await expect(loading).toBeVisible();
  await expect(loading).toHaveAttribute("role", "status");
  await expect(loading).toContainText("Loading macro-regime inputs");
  await expect(page.getByTestId("regime-score")).toHaveCount(0);

  firstGate.resolve?.();
  const card = page.getByTestId("regime-card");
  await expect(card).toHaveAttribute("data-status", "unavailable");
  const empty = page.getByTestId("regime-empty");
  await expect(empty).toBeVisible();
  await expect(empty).toHaveAttribute("role", "status");
  await expect(empty).toContainText("No validated macro-regime inputs available");
  await expect(empty).toContainText("/api/macro/regime");
  await expect(page.getByTestId("regime-score")).toHaveCount(0);
  await expect(page.getByTestId("regime-gauge")).toHaveCount(0);
  await expect(page.getByTestId("regime-gaps")).toContainText(
    "Federal Reserve RSS returned no validated release items.",
  );

  await page.getByTestId("regime-retry").click();
  const error = page.getByTestId("regime-error");
  await expect(error).toBeVisible();
  await expect(error).toHaveAttribute("role", "alert");
  await expect(error).toContainText("Macro regime unavailable");
  await expect(error).toContainText("macro fixture API failure");
  await expect(page.getByTestId("regime-retry")).toBeVisible();
  await expect(page.getByTestId("regime-score")).toHaveCount(0);
});
