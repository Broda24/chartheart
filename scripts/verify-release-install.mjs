#!/usr/bin/env node
/**
 * Verifies a running Chartheart stack started from the published release
 * image via compose.release.yaml on a fresh runner.
 *
 * Checks container topology/caps/secret isolation, published image reference,
 * /health, SPA shell and fallback, first-run setup and login, Secret Vault
 * status, Market Pulse endpoint availability, idempotent migrations and the
 * Postgres job queue/worker path. The caller starts and tears down the stack.
 */
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath } from "node:url";

function trimTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2f) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const composeFile = fileURLToPath(new URL("../compose.release.yaml", import.meta.url));
const projectName = process.env.RELEASE_VERIFY_PROJECT ?? "chartheart-release-verify";
const baseUrl = trimTrailingSlashes(
  process.env.RELEASE_VERIFY_BASE_URL ?? "http://127.0.0.1:3000",
);
const setupToken = process.env.CHARTHEART_SETUP_TOKEN;
const adminPassword = process.env.RELEASE_VERIFY_ADMIN_PASSWORD;
const adminEmail = process.env.RELEASE_VERIFY_EMAIL ?? "release-verify@chartheart.invalid";
const expectedImage = process.env.CHARTHEART_IMAGE;

function fail(message) {
  throw new Error(message);
}

if (
  setupToken === undefined ||
  setupToken.length === 0 ||
  adminPassword === undefined ||
  adminPassword.length < 12 ||
  expectedImage === undefined ||
  !/^ghcr\.io\/broda24\/chartheart@sha256:[0-9a-f]{64}$/.test(expectedImage)
) {
  fail(
    "release verification requires CHARTHEART_SETUP_TOKEN, RELEASE_VERIFY_ADMIN_PASSWORD and an immutable CHARTHEART_IMAGE (ghcr.io/broda24/chartheart@sha256:<64 lowercase hex>)",
  );
}
const setupTokenValue = setupToken;
const adminPasswordValue = adminPassword;
const expectedImageValue = expectedImage;

function step(label) {
  process.stdout.write(`release-install: ${label}\n`);
}

function invoke(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeout ?? 120_000,
    env: options.env ?? process.env,
    ...(options.input === undefined ? {} : { input: options.input }),
  });
  if (result.error) {
    throw new Error(`cannot execute ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.trim().slice(-2_000);
    throw new Error(`${command} ${args[0] ?? ""} exited ${String(result.status)}: ${detail}`);
  }
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function runOut(command, args, options = {}) {
  return invoke(command, args, options).stdout.trim();
}

function compose(args, options = {}) {
  return invoke(
    "docker",
    ["compose", "-f", composeFile, "-p", projectName, ...args],
    options,
  );
}

function composeOut(args, options = {}) {
  return compose(args, options).stdout.trim();
}

function inspect(id, template) {
  return runOut("docker", ["inspect", "--format", template, id]);
}

function containerId(service) {
  const ids = composeOut(["ps", "-q", service])
    .split(/\r?\n/)
    .filter(Boolean);
  if (ids.length !== 1) {
    fail(`expected exactly one container for ${service}, got ${String(ids.length)}`);
  }
  return ids[0];
}

function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    fail(`${label} did not return JSON`);
  }
}

async function fetchText(url, init = {}) {
  let response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    fail(`request to ${url} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const body = await response.text();
  return { status: response.status, headers: response.headers, body };
}

async function waitForHealth() {
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      const response = await fetchText(`${baseUrl}/health`);
      if (response.status === 200) {
        const health = parseJson(response.body, "health");
        if (
          health.status === "ok" &&
          health.checks?.api === "ok" &&
          health.checks?.database === "ok"
        ) {
          return health;
        }
      }
    } catch {
      // Retry while startup completes.
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  fail("release stack /health did not become healthy");
}

async function main() {
  if (!existsSync(composeFile)) {
    fail("compose.release.yaml is missing");
  }
  const releaseCompose = readFileSync(composeFile, "utf8");
  if (/^\s*build:\s*/m.test(releaseCompose)) {
    fail("compose.release.yaml must not define a build section");
  }

  step("checking release container topology, image reference, caps and secret isolation");
  const postgresId = containerId("postgres");
  const appId = containerId("app");
  const workerId = containerId("worker");
  const expectedMemory = {
    postgres: 768 * 1024 * 1024,
    app: 768 * 1024 * 1024,
    worker: 512 * 1024 * 1024,
  };
  for (const [service, id] of [
    ["postgres", postgresId],
    ["app", appId],
    ["worker", workerId],
  ]) {
    const actualMemory = Number(inspect(id, "{{.HostConfig.Memory}}"));
    if (actualMemory !== expectedMemory[service]) {
      fail(
        `memory cap mismatch for ${service}: expected ${String(expectedMemory[service])}, got ${String(actualMemory)}`,
      );
    }
  }
  for (const [service, id] of [
    ["app", appId],
    ["worker", workerId],
  ]) {
    const expectedImageId = runOut("docker", [
      "image",
      "inspect",
      "--format",
      "{{.Id}}",
      expectedImageValue,
    ]);
    const runningImageId = inspect(id, "{{.Image}}");
    if (expectedImageId.length === 0 || runningImageId !== expectedImageId) {
      fail(
        `${service} is not running the published release image: expected image ID ${expectedImageId || "<missing>"}, got ${runningImageId}`,
      );
    }
  }
  const appPorts = parseJson(inspect(appId, "{{json .NetworkSettings.Ports}}"), "app ports");
  const appBindings = appPorts?.["3000/tcp"];
  if (!Array.isArray(appBindings) || appBindings.length === 0) {
    fail("release app container does not publish port 3000");
  }
  for (const [service, id] of [
    ["postgres", postgresId],
    ["worker", workerId],
  ]) {
    const ports = parseJson(inspect(id, "{{json .NetworkSettings.Ports}}"), `${service} ports`);
    const values = ports === null ? [] : Object.values(ports);
    if (values.some((bindings) => Array.isArray(bindings) && bindings.length > 0)) {
      fail(`${service} must stay internal in the release stack`);
    }
  }
  const appMounts = parseJson(inspect(appId, "{{json .Mounts}}"), "app mounts");
  if (
    !Array.isArray(appMounts) ||
    !appMounts.some(
      (mount) =>
        typeof mount === "object" &&
        mount !== null &&
        mount.Destination === "/run/secrets/chartheart_vault_keyring",
    )
  ) {
    fail("release app container is missing the vault keyring secret mount");
  }
  const workerMounts = parseJson(inspect(workerId, "{{json .Mounts}}"), "worker mounts");
  if (
    Array.isArray(workerMounts) &&
    workerMounts.some(
      (mount) =>
        typeof mount === "object" &&
        mount !== null &&
        mount.Destination === "/run/secrets/chartheart_vault_keyring",
    )
  ) {
    fail("release worker must not receive the vault keyring secret");
  }
  const workerEnv = parseJson(inspect(workerId, "{{json .Config.Env}}"), "worker env");
  if (
    Array.isArray(workerEnv) &&
    workerEnv.some(
      (entry) =>
        typeof entry === "string" &&
        (entry.startsWith("CHARTHEART_VAULT_KEY_FILE=") ||
          entry.startsWith("CHARTHEART_VAULT_KEYRING_FILE=")),
    )
  ) {
    fail("release worker must not receive the vault key path environment");
  }

  step("checking /health, SPA shell, asset serving and SPA fallback");
  await waitForHealth();
  const index = await fetchText(`${baseUrl}/`);
  if (index.status !== 200 || !index.headers.get("content-type")?.includes("text/html")) {
    fail("release stack did not serve the SPA index as HTML");
  }
  if (!index.body.includes('<div id="root"></div>')) {
    fail("release stack SPA index is missing the root mount element");
  }
  const scriptMatch = index.body.match(/<script[^>]+src="([^"]+\.js)"/);
  if (scriptMatch === null) {
    fail("release stack SPA index does not reference a built JavaScript asset");
  }
  const asset = await fetchText(new URL(scriptMatch[1], baseUrl));
  if (asset.status !== 200 || asset.body.length === 0) {
    fail("release stack did not serve the built SPA JavaScript asset");
  }
  const fallback = await fetchText(`${baseUrl}/charts?symbol=BTC-USD`, {
    headers: { accept: "text/html" },
  });
  if (fallback.status !== 200 || !fallback.body.includes('<div id="root"></div>')) {
    fail("release stack SPA fallback route did not serve the app shell");
  }

  step("checking first-run setup, login, vault status, Market Pulse endpoint, DB and worker");
  const origin = new URL(baseUrl).origin;
  const mutationHeaders = {
    origin,
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
  };
  const setupResponse = await fetchText(`${baseUrl}/api/auth/setup`, {
    method: "POST",
    headers: mutationHeaders,
    body: JSON.stringify({
      setupToken: setupTokenValue,
      email: adminEmail,
      password: adminPasswordValue,
    }),
  });
  if (setupResponse.status !== 201) {
    fail(`release first-run setup failed with status ${setupResponse.status}`);
  }
  const closedResponse = await fetchText(`${baseUrl}/api/auth/setup`, {
    method: "POST",
    headers: mutationHeaders,
    body: JSON.stringify({
      setupToken: setupTokenValue,
      email: adminEmail,
      password: adminPasswordValue,
    }),
  });
  if (closedResponse.status !== 409) {
    fail(`release setup did not close after Admin creation (status ${closedResponse.status})`);
  }
  const loginResponse = await fetchText(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: mutationHeaders,
    body: JSON.stringify({ email: adminEmail, password: adminPasswordValue }),
  });
  if (loginResponse.status !== 200) {
    fail(`release login failed with status ${loginResponse.status}`);
  }
  const loginCookie = (loginResponse.headers.get("set-cookie") ?? "").split(";")[0];
  if (!loginCookie.startsWith("chartheart_session=")) {
    fail("release login did not set the session cookie");
  }
  const loginBody = parseJson(loginResponse.body, "release login");
  if (typeof loginBody.csrfToken !== "string" || loginBody.csrfToken.length < 20) {
    fail("release login did not return a CSRF token");
  }
  const csrfToken = loginBody.csrfToken;
  const session = await fetchText(`${baseUrl}/api/auth/me`, {
    headers: { cookie: loginCookie },
  });
  if (session.status !== 200) {
    fail(`release protected session route failed with status ${session.status}`);
  }
  const settingsResponse = await fetchText(`${baseUrl}/api/settings/providers`, {
    headers: { cookie: loginCookie },
  });
  if (settingsResponse.status !== 200) {
    fail(`release provider settings route failed with status ${settingsResponse.status}`);
  }
  const settings = parseJson(settingsResponse.body, "provider settings");
  if (settings.vault?.state !== "ready") {
    fail("release Secret Vault did not start ready with the mounted keyring");
  }
  const controlUnauth = await fetchText(`${baseUrl}/api/control/state`);
  if (controlUnauth.status !== 401) {
    fail("release control state endpoint is accessible without a session");
  }
  const controlStateResponse = await fetchText(`${baseUrl}/api/control/state`, {
    headers: { cookie: loginCookie },
  });
  if (controlStateResponse.status !== 200) {
    fail(`release control state endpoint failed with status ${controlStateResponse.status}`);
  }
  const controlState = parseJson(controlStateResponse.body, "release control state");
  if (
    controlState.schemaVersion !== 1 ||
    controlState.killSwitch?.paused !== false ||
    !Array.isArray(controlState.providers) ||
    controlState.providers.length !== 0
  ) {
    fail("release control state did not start default-off with no disabled providers");
  }
  const auditUnauth = await fetchText(`${baseUrl}/api/audit/events`);
  if (auditUnauth.status !== 401) {
    fail("release Audit Log endpoint is accessible without a session");
  }
  const auditListResponse = await fetchText(`${baseUrl}/api/audit/events?limit=5`, {
    headers: { cookie: loginCookie },
  });
  if (auditListResponse.status !== 200) {
    fail(`release Audit Log endpoint failed with status ${auditListResponse.status}`);
  }
  const auditList = parseJson(auditListResponse.body, "release audit list");
  if (
    auditList.schemaVersion !== 1 ||
    !Array.isArray(auditList.events) ||
    typeof auditList.total !== "number" ||
    auditList.total < 1
  ) {
    fail("release Audit Log endpoint returned an invalid shape");
  }
  const auditExportResponse = await fetchText(`${baseUrl}/api/audit/export`, {
    headers: { cookie: loginCookie },
  });
  if (auditExportResponse.status !== 200) {
    fail(
      `release Audit Log export failed with status ${auditExportResponse.status}`,
    );
  }
  if (
    !String(auditExportResponse.headers.get("content-type") ?? "").includes(
      "application/json",
    ) ||
    !/^attachment; filename="chartheart-audit-/.test(
      String(auditExportResponse.headers.get("content-disposition") ?? ""),
    ) ||
    auditExportResponse.headers.get("cache-control") !== "no-store" ||
    auditExportResponse.body.includes(adminPasswordValue)
  ) {
    fail("release Audit Log export headers/body failed safety checks");
  }
  const unauthQuote = await fetchText(`${baseUrl}/api/market/quote/BTC-USD`);
  if (unauthQuote.status !== 401) {
    fail("release Market Pulse endpoint is accessible without a session");
  }
  const quoteResponse = await fetchText(`${baseUrl}/api/market/quote/BTC-USD`, {
    headers: { cookie: loginCookie },
  });
  if (quoteResponse.status !== 200) {
    fail(`release Market Pulse endpoint failed with status ${quoteResponse.status}`);
  }
  const quote = parseJson(quoteResponse.body, "market quote");
  if (!["live", "stale", "empty", "error"].includes(quote.status)) {
    fail(`release Market Pulse endpoint returned unexpected status ${String(quote.status)}`);
  }
  const dailyBriefUnauth = await fetchText(`${baseUrl}/api/quant/daily-brief`);
  if (dailyBriefUnauth.status !== 401) {
    fail("release AI Daily Brief endpoint is accessible without a session");
  }
  const dailyBriefResponse = await fetchText(
    `${baseUrl}/api/quant/daily-brief`,
    { headers: { cookie: loginCookie } },
  );
  if (dailyBriefResponse.status !== 200) {
    fail(
      `release AI Daily Brief endpoint failed with status ${dailyBriefResponse.status}`,
    );
  }
  const releaseDailyBrief = parseJson(
    dailyBriefResponse.body,
    "release AI Daily Brief",
  );
  if (
    releaseDailyBrief.status !== "unavailable" ||
    releaseDailyBrief.snapshot !== null ||
    releaseDailyBrief.brief !== null ||
    !String(releaseDailyBrief.reason ?? "").includes("AI provider") ||
    !String(releaseDailyBrief.reason ?? "").includes("Settings")
  ) {
    fail("release AI Daily Brief did not return an explicit unavailable state without a provider");
  }
  const newsCalendarUnauth = await fetchText(`${baseUrl}/api/news/calendar`);
  if (newsCalendarUnauth.status !== 401) {
    fail("release news calendar endpoint is accessible without a session");
  }
  const newsCalendarResponse = await fetchText(`${baseUrl}/api/news/calendar`, {
    headers: { cookie: loginCookie },
  });
  if (newsCalendarResponse.status !== 200) {
    fail(
      `release news calendar endpoint failed with status ${newsCalendarResponse.status}`,
    );
  }
  const newsCalendar = parseJson(
    newsCalendarResponse.body,
    "release news calendar",
  );
  if (
    !Array.isArray(newsCalendar.news) ||
    !Array.isArray(newsCalendar.releases) ||
    !Array.isArray(newsCalendar.sources) ||
    !Array.isArray(newsCalendar.gaps) ||
    typeof newsCalendar.snapshotId !== "string" ||
    !/^sha256:[0-9a-f]{64}$/.test(newsCalendar.snapshotId)
  ) {
    fail("release news calendar endpoint returned an invalid snapshot shape");
  }

  const chartUnauth = await fetchText(
    `${baseUrl}/api/market/chart/bars?symbol=BTC-USD&timeframe=1h`,
  );
  if (chartUnauth.status !== 401) {
    fail("release chart history endpoint is accessible without a session");
  }
  const chartStreamUnauth = await fetchText(
    `${baseUrl}/api/market/chart/stream?symbol=BTC-USD&timeframe=1h`,
  );
  if (chartStreamUnauth.status !== 401) {
    fail("release chart stream endpoint is accessible without a session");
  }
  const chartSymbolsUnauth = await fetchText(
    `${baseUrl}/api/market/chart/symbols?query=btc`,
  );
  if (chartSymbolsUnauth.status !== 401) {
    fail("release chart symbol search endpoint is accessible without a session");
  }
  const chartResponse = await fetchText(
    `${baseUrl}/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=1M`,
    { headers: { cookie: loginCookie } },
  );
  if (chartResponse.status === 200) {
    const chartHistory = parseJson(chartResponse.body, "release chart history");
    if (
      chartHistory.symbol !== "BTC-USD" ||
      chartHistory.timeframe !== "1h" ||
      chartHistory.source !== "coinbase" ||
      chartHistory.venue !== "Coinbase" ||
      !Array.isArray(chartHistory.bars) ||
      !["ready", "empty"].includes(chartHistory.status) ||
      chartHistory.aggregation?.aggregated !== false ||
      chartHistory.aggregation?.sourceTimeframe !== "1h" ||
      typeof chartHistory.aggregation?.label !== "string" ||
      typeof chartHistory.coverage?.requestedBars !== "number" ||
      typeof chartHistory.coverage?.returnedBars !== "number" ||
      typeof chartHistory.coverage?.truncated !== "boolean" ||
      chartHistory.coverage?.rangePreset !== "1M" ||
      chartHistory.bars.length > 5_000
    ) {
      fail("release chart history endpoint returned an invalid shape");
    }
  } else if (chartResponse.status === 502 || chartResponse.status === 503) {
    const chartError = parseJson(chartResponse.body, "release chart error");
    if (
      typeof chartError.error?.code !== "string" ||
      typeof chartError.error?.message !== "string"
    ) {
      fail("release chart history endpoint returned an invalid provider error");
    }
  } else {
    fail(
      `release chart history endpoint failed with status ${chartResponse.status}`,
    );
  }
  const chartEquityResponse = await fetchText(
    `${baseUrl}/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1M`,
    { headers: { cookie: loginCookie } },
  );
  if (chartEquityResponse.status !== 409) {
    fail(
      `release chart equity request without Alpaca key returned ${chartEquityResponse.status} instead of 409`,
    );
  }
  const chartEquityGap = parseJson(
    chartEquityResponse.body,
    "release chart equity gap",
  );
  if (
    chartEquityGap.error?.code !== "missing_credentials" ||
    !String(chartEquityGap.error?.message ?? "").includes("Settings") ||
    JSON.stringify(chartEquityGap).includes('"bars"')
  ) {
    fail("release Alpaca chart request did not return a clear settings gap without bars");
  }
  const chartEquitySearch = await fetchText(
    `${baseUrl}/api/market/chart/symbols?query=spy`,
    { headers: { cookie: loginCookie } },
  );
  if (chartEquitySearch.status !== 200) {
    fail(
      `release chart equity search failed with status ${chartEquitySearch.status}`,
    );
  }
  const equitySearch = parseJson(
    chartEquitySearch.body,
    "release chart equity search",
  );
  if (
    equitySearch.source !== "alpaca" ||
    equitySearch.venue !== "Alpaca" ||
    equitySearch.symbols?.[0]?.symbol !== "SPY" ||
    equitySearch.symbols?.[0]?.assetClass !== "us_etf" ||
    equitySearch.symbols?.[0]?.source !== "alpaca" ||
    JSON.stringify(equitySearch.symbols?.[0]?.supportedTimeframes) !==
      JSON.stringify(["5m", "15m", "1h", "1d"]) ||
    equitySearch.providers?.find((provider) => provider.id === "alpaca")?.state !==
      "gap"
  ) {
    fail("release Alpaca symbol search metadata or key gap was invalid");
  }
  const chartWorkspaceUnauth = await fetchText(
    `${baseUrl}/api/market/chart/workspace`,
  );
  if (chartWorkspaceUnauth.status !== 401) {
    fail("release chart workspace endpoint is accessible without a session");
  }
  const chartWorkspaceEmpty = await fetchText(
    `${baseUrl}/api/market/chart/workspace`,
    { headers: { cookie: loginCookie } },
  );
  if (
    chartWorkspaceEmpty.status !== 200 ||
    parseJson(chartWorkspaceEmpty.body, "release chart workspace").status !== "empty"
  ) {
    fail("release chart workspace endpoint did not start empty");
  }
  const releaseWorkspaceIndicators = [
    { id: "ind-1", type: "ema", inputs: { length: 20 }, hidden: false },
  ];
  const releaseWorkspaceCells = [
    {
      id: "cell-1",
      selection: { symbol: "BTC-USD", timeframe: "1h", rangePreset: "1M" },
      indicators: releaseWorkspaceIndicators,
    },
    {
      id: "cell-2",
      selection: { symbol: "ETH-USD", timeframe: "1h", rangePreset: "1M" },
      indicators: [],
    },
    {
      id: "cell-3",
      selection: { symbol: "SOL-USD", timeframe: "1h", rangePreset: "1M" },
      indicators: [],
    },
    {
      id: "cell-4",
      selection: { symbol: "BTC-USD", timeframe: "4h", rangePreset: "1M" },
      indicators: [],
    },
  ];
  const releaseWorkspaceState = {
    schemaVersion: 2,
    layout: "single",
    activeCellId: "cell-1",
    cells: releaseWorkspaceCells,
    selection: { symbol: "BTC-USD", timeframe: "1h", rangePreset: "1M" },
    panel: "objects",
    indicators: releaseWorkspaceIndicators,
    drawingsBySymbol: { "BTC-USD": { version: 1, drawings: [] } },
    drawingTools: { magnet: "off", stay: false },
    watchlist: { selectedSymbol: "BTC-USD" },
  };
  const workspaceSave = await fetchText(
    `${baseUrl}/api/market/chart/workspace`,
    {
      method: "PUT",
      headers: {
        ...mutationHeaders,
        cookie: loginCookie,
        "x-csrf-token": csrfToken,
      },
      body: JSON.stringify(releaseWorkspaceState),
    },
  );
  if (workspaceSave.status !== 200) {
    fail(`release chart workspace save failed with status ${workspaceSave.status}`);
  }
  const workspaceSaveBody = parseJson(workspaceSave.body, "release chart workspace save");
  if (
    workspaceSaveBody.status !== "saved" ||
    JSON.stringify(workspaceSaveBody.state) !== JSON.stringify(releaseWorkspaceState)
  ) {
    fail("release chart workspace save did not return the validated state");
  }
  const workspaceLoaded = await fetchText(
    `${baseUrl}/api/market/chart/workspace`,
    { headers: { cookie: loginCookie } },
  );
  if (
    workspaceLoaded.status !== 200 ||
    parseJson(workspaceLoaded.body, "release chart workspace loaded").status !== "ok" ||
    parseJson(workspaceLoaded.body, "release chart workspace loaded").state
      ?.indicators?.[0]?.type !== "ema"
  ) {
    fail("release chart workspace did not persist in Postgres");
  }
  const releaseSavedLayout = {
    schemaVersion: 1,
    id: "release-layout-grid",
    name: "Release 2x2 grid",
    layout: "grid",
    activeCellId: "cell-2",
    cells: releaseWorkspaceCells,
  };
  const releaseLayoutSave = await fetchText(
    `${baseUrl}/api/market/chart/layouts/${releaseSavedLayout.id}`,
    {
      method: "PUT",
      headers: {
        ...mutationHeaders,
        cookie: loginCookie,
        "x-csrf-token": csrfToken,
      },
      body: JSON.stringify(releaseSavedLayout),
    },
  );
  if (releaseLayoutSave.status !== 200) {
    fail(
      `release chart layout save failed with status ${releaseLayoutSave.status}`,
    );
  }
  const releaseLayoutList = await fetchText(
    `${baseUrl}/api/market/chart/layouts`,
    { headers: { cookie: loginCookie } },
  );
  if (
    releaseLayoutList.status !== 200 ||
    parseJson(releaseLayoutList.body, "release chart layouts").layouts?.[0]?.id !==
      releaseSavedLayout.id
  ) {
    fail("release chart layouts did not persist in Postgres");
  }
  step("checking optional PineTS add-on is disabled by default and the core image is Pine-free");
  const pinetsStatusUnauth = await fetchText(
    `${baseUrl}/api/market/chart/pinets/status`,
  );
  if (pinetsStatusUnauth.status !== 401) {
    fail("release PineTS add-on status endpoint is accessible without a session");
  }
  const pinetsStatusResponse = await fetchText(
    `${baseUrl}/api/market/chart/pinets/status`,
    { headers: { cookie: loginCookie } },
  );
  if (pinetsStatusResponse.status !== 200) {
    fail(
      `release PineTS add-on status failed with status ${pinetsStatusResponse.status}`,
    );
  }
  const pinetsStatus = parseJson(pinetsStatusResponse.body, "release pinets status");
  if (
    pinetsStatus.status !== "disabled" ||
    pinetsStatus.enabled !== false ||
    pinetsStatus.license !== "AGPL-3.0-only" ||
    pinetsStatus.previewUrl !== null
  ) {
    fail("release stack did not report the optional PineTS add-on as disabled by default");
  }
  const pinetsProxyUnauth = await fetchText(`${baseUrl}/pinets-addon/index.html`);
  if (pinetsProxyUnauth.status !== 401) {
    fail("release PineTS proxy is accessible without a session");
  }
  const pinetsProxyDisabled = await fetchText(`${baseUrl}/pinets-addon/index.html`, {
    headers: { cookie: loginCookie },
  });
  if (pinetsProxyDisabled.status !== 404) {
    fail("release PineTS proxy answered while the optional add-on was disabled");
  }
  const appEnv = parseJson(inspect(appId, "{{json .Config.Env}}"), "release app env");
  if (
    Array.isArray(appEnv) &&
    appEnv.some(
      (entry) =>
        typeof entry === "string" &&
        entry.startsWith("CHARTHEART_PINETS_ADDON_URL=") &&
        entry !== "CHARTHEART_PINETS_ADDON_URL=",
    )
  ) {
    fail("release core-only app must not receive a configured PineTS add-on URL");
  }
  const runningServices = composeOut(["ps", "--services", "--status", "running"])
    .split(/\r?\n/)
    .filter(Boolean);
  if (
    runningServices.includes("pinets-worker") ||
    runningServices.includes("pinets-preview")
  ) {
    fail("release stack started the optional pinets services without opting in");
  }
  const coreImageProbe = runOut("docker", [
    "run",
    "--rm",
    "--entrypoint",
    "node",
    expectedImageValue,
    "-e",
    [
      "const fs=require('node:fs');",
      "if(fs.existsSync('/app/addons')){console.error('addons directory present');process.exit(2)}",
      "for(const file of ['/app/package.json','/app/pnpm-lock.yaml']){",
      "const text=fs.readFileSync(file,'utf8');",
      "if(/(^|[^A-Za-z0-9_-])(pinets|@luxalgo\\/vela-pinets|@vela-pinets)(?=$|[^A-Za-z0-9_-])/.test(text)){console.error('PineTS reference in '+file);process.exit(3)}",
      "}",
      "for(const path of ['/app/node_modules/pinets','/app/node_modules/@luxalgo/vela-pinets','/app/apps/web/node_modules/pinets','/app/apps/web/node_modules/@luxalgo/vela-pinets']){",
      "if(fs.existsSync(path)){console.error('PineTS package present: '+path);process.exit(4)}",
      "}",
      "console.log('release-core-image-pine-free');",
    ].join(""),
  ]);
  if (coreImageProbe !== "release-core-image-pine-free") {
    fail(`release core image contains PineTS add-on files or dependencies: ${coreImageProbe}`);
  }

  const noticesResponse = await fetchText(`${baseUrl}/third-party-notices.txt`);
  if (
    noticesResponse.status !== 200 ||
    !noticesResponse.body.includes("LuxAlgo") ||
    !noticesResponse.body.includes("ATTRIBUTION REQUIREMENT")
  ) {
    fail("release image did not serve the Vela attribution notice");
  }

  const migrated = parseJson(
    composeOut(["exec", "-T", "app", "node", "packages/db/dist/cli.js", "migrate"]),
    "migrate",
  );
  if (!Array.isArray(migrated.applied) || migrated.applied.length !== 0) {
    fail("release stack did not start with all migrations applied");
  }
  const workerHealth = parseJson(
    composeOut([
      "exec",
      "-T",
      "worker",
      "node",
      "packages/db/dist/cli.js",
      "worker-health",
    ]),
    "worker-health",
  );
  if (workerHealth.healthy !== true) {
    fail("release worker heartbeat is not healthy");
  }
  const smokeMessage = `release-verify-${randomUUID()}`;
  const enqueued = parseJson(
    composeOut([
      "exec",
      "-T",
      "app",
      "node",
      "packages/db/dist/cli.js",
      "enqueue",
      "smoke",
      JSON.stringify({ message: smokeMessage }),
    ]),
    "enqueue",
  );
  const completed = parseJson(
    composeOut(
      [
        "exec",
        "-T",
        "app",
        "node",
        "packages/db/dist/cli.js",
        "wait",
        enqueued.id,
        "--timeout-ms",
        "15000",
      ],
      { timeout: 30_000 },
    ),
    "wait",
  );
  if (completed.status !== "succeeded" || completed.result?.echoedMessage !== smokeMessage) {
    fail("release worker did not process the queued smoke job");
  }
  if (
    !Array.isArray(settings.providers) ||
    !settings.providers.some((provider) => provider.id === "coinbase" && provider.authMode === "public")
  ) {
    fail("release provider settings did not expose keyless public Coinbase");
  }

  const marker = randomBytes(8).toString("hex");
  process.stdout.write(
    `release-install: PASS (${expectedImageValue}; health, SPA, setup/login, vault, Market Pulse, news calendar, chart workspace, DB migrations, queue/worker, optional PineTS add-on disabled by default, core image Pine-free, caps, secret isolation; marker=${marker})\n`,
  );
}

try {
  await main();
} catch (error) {
  process.stderr.write(
    `release-install: FAIL: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
