#!/usr/bin/env node
/**
 * End-to-end smoke check for the Chartheart Compose core.
 *
 * Requires a Docker host (GitHub Actions ubuntu-latest or a developer machine
 * with Docker). It builds the core image, starts app + worker + postgres,
 * verifies health/SPA/DB/queue/logging/resource caps, vault secret isolation,
 * provider settings/rotation/locked vault/append-only audit, the authenticated
 * Coinbase quote feed/validation/stale/recovery path and clean shutdown,
 * then verifies the Postgres volume survives a restart.
 */
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const composeFile = fileURLToPath(new URL("../compose.yaml", import.meta.url));
const e2eComposeFile = fileURLToPath(new URL("../compose.e2e.yaml", import.meta.url));
const projectName = process.env.COMPOSE_PROJECT_NAME ?? "chartheart-smoke";
const smokeUser = "chartheart_smoke";
const smokeDb = "chartheart_smoke";
const smokePassword = ["chartheart", "smoke", "placeholder"].join("-");
const smokeSetupToken = `smoke-setup-${randomUUID()}-${randomUUID()}`;
const smokeAdminPassword = ["chartheart", "smoke", "admin", "password", "123"].join("-");
const smokeNewAdminPassword = ["chartheart", "smoke", "new", "password", "456"].join("-");
const smokeAdminEmail = "smoke-operator@chartheart.invalid";
const hostPort = process.env.CHARTHEART_SMOKE_PORT ?? "3000";
const fixturePort = process.env.CHARTHEART_SMOKE_FIXTURE_PORT ?? "18081";
const quotePayloadMarker = "synthetic-payload-marker-96123";

const keyringDir = mkdtempSync(join(tmpdir(), "chartheart-smoke-vault-"));
const keyringPath = join(keyringDir, "vault_keyring.json");
const vaultKeyVersionOne = randomBytes(32);
const vaultKeyVersionTwo = randomBytes(32);
process.on("exit", () => {
  try {
    rmSync(keyringDir, { recursive: true, force: true });
  } catch {
    // Best-effort temp cleanup.
  }
});

function writeKeyring(activeVersion, keysByVersion) {
  const keys = {};
  for (const [version, bytes] of Object.entries(keysByVersion)) {
    keys[version] = bytes.toString("base64");
  }
  writeFileSync(keyringPath, JSON.stringify({ activeVersion, keys }), {
    encoding: "utf8",
    mode: 0o644,
  });
}

writeKeyring(1, { 1: vaultKeyVersionOne });

const composeEnv = {
  ...process.env,
  COMPOSE_PROJECT_NAME: projectName,
  CHARTHEART_PORT: hostPort,
  POSTGRES_USER: smokeUser,
  POSTGRES_DB: smokeDb,
  POSTGRES_PASSWORD: smokePassword,
  CHARTHEART_VAULT_KEYRING_FILE: keyringPath,
  WORKER_ID: "smoke-worker",
  LOG_LEVEL: "info",
  CHARTHEART_SETUP_TOKEN: smokeSetupToken,
  CHARTHEART_PUBLIC_ORIGIN: `http://127.0.0.1:${hostPort}`,
  CHARTHEART_FIXTURE_PORT: fixturePort,
  CHARTHEART_MACRO_FIXTURE_PORT: process.env.CHARTHEART_SMOKE_MACRO_FIXTURE_PORT ?? "18082",
  CHARTHEART_AI_FIXTURE_PORT: process.env.CHARTHEART_SMOKE_AI_FIXTURE_PORT ?? "18083",
  CHARTHEART_PINETS_ADDON_URL: "",
};

function fail(message) {
  throw new Error(message);
}

function invoke(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeout ?? 300_000,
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

function expectFailure(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeout ?? 60_000,
    env: options.env ?? process.env,
  });
  if (result.error) {
    throw new Error(`cannot execute ${command}: ${result.error.message}`);
  }
  if (result.status === 0) {
    throw new Error(`${command} ${args[0] ?? ""} unexpectedly succeeded`);
  }
  return result;
}

async function startProviderFixture() {
  const receivedTokens = [];
  const server = createServer((request, response) => {
    if (request.method !== "GET" || request.url?.split("?")[0] !== "/v1/models") {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "not found" }));
      return;
    }
    const header = request.headers.authorization;
    const token =
      typeof header === "string" && header.startsWith("Bearer ")
        ? header.slice("Bearer ".length)
        : "";
    receivedTokens.push(token);
    if (token.length === 0 || token.startsWith("invalid-")) {
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "invalid api key" } }));
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        object: "list",
        data: [{ id: "chartheart-smoke-model", object: "model" }],
      }),
    );
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "0.0.0.0", resolve);
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("provider fixture did not bind a TCP port");
  }
  return { server, port: address.port, receivedTokens };
}

function compose(args, options = {}) {
  return invoke(
    "docker",
    ["compose", "-f", composeFile, "-f", e2eComposeFile, "-p", projectName, ...args],
    { ...options, env: composeEnv },
  );
}

function composeOut(args, options = {}) {
  return compose(args, options).stdout.trim();
}

async function resolveProviderFixtureBaseUrl(providerFixture) {
  const gateway = runOut("docker", [
    "network",
    "inspect",
    `${projectName}_core`,
    "--format",
    "{{range .IPAM.Config}}{{.Gateway}}{{end}}",
  ])
    .split(/\s+/)
    .find((entry) => entry.length > 0);
  if (gateway === undefined) {
    fail("could not resolve the Compose network gateway for the provider fixture");
  }
  return `http://${gateway}:${providerFixture.port}/v1`;
}

function step(label) {
  process.stdout.write(`compose-smoke: ${label}\n`);
}

function inspect(id, template) {
  return runOut("docker", ["inspect", "--format", template, id]);
}

function containerId(service) {
  const id = composeOut(["ps", "-q", service]);
  const lines = id.split(/\r?\n/).filter(Boolean);
  if (lines.length !== 1) {
    fail(`expected exactly one container for ${service}, got ${String(lines.length)}`);
  }
  return lines[0];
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
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    fail(`request to ${url} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const body = await response.text();
  return { status: response.status, headers: response.headers, body };
}

async function openSseStream(url, headers) {
  const controller = new AbortController();
  let response;
  try {
    response = await fetch(url, {
      headers,
      signal: controller.signal,
    });
  } catch (error) {
    fail(`SSE request to ${url} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status !== 200 || response.body === null) {
    fail(`SSE request to ${url} failed with status ${response.status}`);
  }
  if (!String(response.headers.get("content-type") ?? "").includes("text/event-stream")) {
    fail("chart stream did not return text/event-stream");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  return {
    async next(predicate, timeoutMs = 15_000) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          if (predicate(block)) {
            return block;
          }
          boundary = buffer.indexOf("\n\n");
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error("SSE event did not arrive before timeout");
        }
        let timer;
        let read;
        try {
          read = await Promise.race([
            reader.read(),
            new Promise((_, reject) => {
              timer = setTimeout(
                () => reject(new Error("SSE event did not arrive before timeout")),
                remaining,
              );
            }),
          ]);
        } finally {
          if (timer !== undefined) {
            clearTimeout(timer);
          }
        }
        if (read.done) {
          throw new Error("SSE stream ended before the expected event");
        }
        buffer += decoder.decode(read.value, { stream: true });
      }
    },
    close() {
      controller.abort();
      void reader.cancel().catch(() => undefined);
    },
  };
}

function assertHealthyLogs(logText) {
  const lines = logText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const jsonLines = lines.filter((line) => line.startsWith("{") && line.endsWith("}"));
  if (jsonLines.length < 2) {
    fail("expected structured JSON log lines from app and worker");
  }
  let parsed = 0;
  for (const line of jsonLines) {
    try {
      const entry = JSON.parse(line);
      if (typeof entry === "object" && entry !== null && "level" in entry && "msg" in entry) {
        parsed += 1;
      }
    } catch {
      // Non-JSON lines are checked separately below.
    }
  }
  if (parsed < 2) {
    fail("expected pino JSON log entries with level and msg from app and worker");
  }
}

async function waitForHealth(baseUrl) {
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      const response = await fetchText(`${baseUrl}/health`);
      if (response.status === 200) {
        const health = parseJson(response.body, "health");
        if (
          health.status === "ok" &&
          health.service === "app" &&
          health.checks?.api === "ok" &&
          health.checks?.database === "ok"
        ) {
          return health;
        }
      }
    } catch {
      // Retry while the app finishes startup.
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  fail("app /health did not become healthy");
}

async function main(providerFixture) {
  step("checking the optional pinets profile is disabled by default");
  const defaultServices = composeOut(["config", "--services"])
    .split(/\r?\n/)
    .filter(Boolean)
    .sort();
  if (
    defaultServices.includes("pinets-worker") ||
    defaultServices.includes("pinets-preview") ||
    !["app", "postgres", "worker"].every((service) => defaultServices.includes(service))
  ) {
    fail(
      `core Compose stack must keep the optional pinets services disabled by default and include app/postgres/worker (got ${defaultServices.join(", ")})`,
    );
  }
  const profiledServices = composeOut(["--profile", "pinets", "config", "--services"])
    .split(/\r?\n/)
    .filter(Boolean)
    .sort();
  for (const service of ["pinets-worker", "pinets-preview"]) {
    if (!profiledServices.includes(service)) {
      fail(`pinets Compose profile does not include the ${service} add-on service`);
    }
  }

  step("building core image");
  compose(["build"], { timeout: 600_000 });

  step("checking the core image excludes the PineTS add-on");
  const coreProbe = runOut("docker", [
    "run",
    "--rm",
    "--entrypoint",
    "node",
    "chartheart-core:local",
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
      "console.log('core-image-pine-free');",
    ].join(""),
  ]);
  if (coreProbe !== "core-image-pine-free") {
    fail(`core image contains PineTS add-on files or dependencies: ${coreProbe}`);
  }

  step("starting app, worker and postgres");
  compose(["up", "-d", "--wait", "--wait-timeout", "180"], { timeout: 240_000 });

  const postgresId = containerId("postgres");
  const appId = containerId("app");
  const workerId = containerId("worker");

  step("checking app-only Secret Vault keyring mount");
  const appEnv = parseJson(inspect(appId, "{{json .Config.Env}}"), "app environment");
  if (!Array.isArray(appEnv) || !appEnv.includes("CHARTHEART_VAULT_KEY_FILE=/run/secrets/chartheart_vault_keyring")) {
    fail("app container is missing CHARTHEART_VAULT_KEY_FILE for the mounted vault keyring");
  }
  for (const keyBytes of [vaultKeyVersionOne, vaultKeyVersionTwo]) {
    const encoded = keyBytes.toString("base64");
    if (appEnv.some((entry) => typeof entry === "string" && entry.includes(encoded))) {
      fail("vault key material must not be provided through app environment variables");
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
    fail("app container is missing the chartheart_vault_keyring secret mount");
  }
  const workerEnv = parseJson(inspect(workerId, "{{json .Config.Env}}"), "worker environment");
  if (
    Array.isArray(workerEnv) &&
    workerEnv.some(
      (entry) =>
        typeof entry === "string" &&
        (entry.startsWith("CHARTHEART_VAULT_KEY_FILE=") ||
          entry.startsWith("CHARTHEART_VAULT_KEYRING_FILE=")),
    )
  ) {
    fail("worker must not receive the vault key file environment");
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
    fail("worker must not receive the vault keyring secret");
  }

  step("checking memory caps");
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
    const actual = Number(inspect(id, "{{.HostConfig.Memory}}"));
    if (actual !== expectedMemory[service]) {
      fail(
        `memory cap mismatch for ${service}: expected ${String(expectedMemory[service])}, got ${String(actual)}`,
      );
    }
  }

  step("checking only app publishes a host port");
  const appPorts = JSON.parse(inspect(appId, "{{json .NetworkSettings.Ports}}"));
  const appBindings = appPorts?.["3000/tcp"];
  if (!Array.isArray(appBindings) || appBindings.length === 0) {
    fail("app does not publish container port 3000 to the host");
  }
  for (const [service, id] of [
    ["postgres", postgresId],
    ["worker", workerId],
  ]) {
    const ports = JSON.parse(inspect(id, "{{json .NetworkSettings.Ports}}"));
    const values = ports === null ? [] : Object.values(ports);
    const hasBinding = values.some(
      (bindings) => Array.isArray(bindings) && bindings.length > 0,
    );
    if (hasBinding) {
      fail(`${service} must stay internal and not publish host ports`);
    }
  }

  const publishedHostPort = String(appBindings[0].HostPort);
  const baseUrl = `http://127.0.0.1:${publishedHostPort}`;
  const providerFixtureBaseUrl = await resolveProviderFixtureBaseUrl(providerFixture);

  step("checking SPA shell, static asset, SPA fallback and /health");
  const health = await waitForHealth(baseUrl);
  if (health.timestamp === undefined) {
    fail("health response is missing timestamp");
  }

  const index = await fetchText(`${baseUrl}/`);
  if (index.status !== 200 || !index.headers.get("content-type")?.includes("text/html")) {
    fail("SPA index was not served as HTML");
  }
  if (!index.body.includes('<div id="root"></div>')) {
    fail("SPA index is missing the root mount element");
  }
  const scriptMatch = index.body.match(/<script[^>]+src="([^"]+\.js)"/);
  if (scriptMatch === null) {
    fail("SPA index does not reference a built JavaScript asset");
  }
  const assetPath = scriptMatch[1];
  const asset = await fetchText(new URL(assetPath, baseUrl));
  if (asset.status !== 200 || asset.body.length === 0) {
    fail("built SPA JavaScript asset was not served");
  }
  const fallback = await fetchText(`${baseUrl}/charts?symbol=BTC-USD`, {
    headers: { accept: "text/html" },
  });
  if (fallback.status !== 200 || !fallback.body.includes('<div id="root"></div>')) {
    fail("SPA fallback route did not serve the app shell");
  }

  step("checking first-run setup, protected sessions and CLI password reset");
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
      setupToken: smokeSetupToken,
      email: smokeAdminEmail,
      password: smokeAdminPassword,
    }),
  });
  if (setupResponse.status !== 201) {
    fail(`first-run setup failed with status ${setupResponse.status}`);
  }
  const closedResponse = await fetchText(`${baseUrl}/api/auth/setup`, {
    method: "POST",
    headers: mutationHeaders,
    body: JSON.stringify({
      setupToken: smokeSetupToken,
      email: smokeAdminEmail,
      password: smokeAdminPassword,
    }),
  });
  if (closedResponse.status !== 409) {
    fail(`setup did not close after Admin creation (status ${closedResponse.status})`);
  }
  const loginResponse = await fetchText(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: mutationHeaders,
    body: JSON.stringify({ email: smokeAdminEmail, password: smokeAdminPassword }),
  });
  if (loginResponse.status !== 200) {
    fail(`login failed with status ${loginResponse.status}`);
  }
  const loginCookie = (loginResponse.headers.get("set-cookie") ?? "").split(";")[0];
  if (!loginCookie.startsWith("chartheart_session=")) {
    fail("login did not set the session cookie");
  }
  const loginBody = parseJson(loginResponse.body, "login");
  const protectedBefore = await fetchText(`${baseUrl}/api/auth/me`, {
    headers: { cookie: loginCookie },
  });
  if (protectedBefore.status !== 200) {
    fail(`protected route rejected a valid session (status ${protectedBefore.status})`);
  }
  const resetResult = parseJson(
    composeOut(
      ["exec", "-T", "app", "node", "packages/db/dist/cli.js", "reset-password"],
      { input: `${smokeNewAdminPassword}\n` },
    ),
    "reset-password",
  );
  if (resetResult.adminUpdated !== true || Number(resetResult.sessionsRevoked) < 1) {
    fail("CLI password reset did not update the Admin and revoke sessions");
  }
  const protectedAfterReset = await fetchText(`${baseUrl}/api/auth/me`, {
    headers: { cookie: loginCookie },
  });
  if (protectedAfterReset.status !== 401) {
    fail("old session was accepted after CLI password reset");
  }
  const newLoginResponse = await fetchText(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: mutationHeaders,
    body: JSON.stringify({ email: smokeAdminEmail, password: smokeNewAdminPassword }),
  });
  if (newLoginResponse.status !== 200) {
    fail(`login with reset password failed with status ${newLoginResponse.status}`);
  }
  const newLoginCookie = (newLoginResponse.headers.get("set-cookie") ?? "").split(";")[0];
  if (!newLoginCookie.startsWith("chartheart_session=")) {
    fail("login after reset did not set a new session cookie");
  }
  const newLoginBody = parseJson(newLoginResponse.body, "login after reset");
  if (typeof loginBody.csrfToken !== "string" || loginBody.csrfToken.length < 20) {
    fail("login response did not include a CSRF token");
  }
  if (typeof newLoginBody.csrfToken !== "string" || newLoginBody.csrfToken.length < 20) {
    fail("login response after reset did not include a CSRF token");
  }

  step("checking expand/contract migrations are idempotent");
  const firstMigrate = parseJson(
    composeOut(["exec", "-T", "app", "node", "packages/db/dist/cli.js", "migrate"]),
    "migrate",
  );
  const secondMigrate = parseJson(
    composeOut(["exec", "-T", "app", "node", "packages/db/dist/cli.js", "migrate"]),
    "migrate",
  );
  if (!Array.isArray(firstMigrate.applied) || firstMigrate.applied.length !== 0) {
    fail("migrations were not already applied by app startup");
  }
  if (!Array.isArray(secondMigrate.applied) || secondMigrate.applied.length !== 0) {
    fail("re-running migrations was not idempotent");
  }
  const migrationCount = Number(
    composeOut([
      "exec",
      "-T",
      "postgres",
      "psql",
      "-U",
      smokeUser,
      "-d",
      smokeDb,
      "-tAc",
      "SELECT count(*) FROM schema_migrations",
    ]),
  );
  if (!Number.isFinite(migrationCount) || migrationCount < 6) {
    fail("expected expand and contract migrations to be recorded");
  }

  const activeCookie = newLoginCookie;
  const activeCsrf = String(newLoginBody.csrfToken);

  step("checking optional PineTS add-on is disabled in the core-only stack");
  if (
    Array.isArray(appEnv) &&
    appEnv.some(
      (entry) =>
        typeof entry === "string" &&
        entry.startsWith("CHARTHEART_PINETS_ADDON_URL=") &&
        entry !== "CHARTHEART_PINETS_ADDON_URL=",
    )
  ) {
    fail("core-only app must not receive a configured PineTS add-on URL");
  }
  const pinetsStatusResponse = await fetchText(
    `${baseUrl}/api/market/chart/pinets/status`,
    { headers: { cookie: activeCookie } },
  );
  if (pinetsStatusResponse.status !== 200) {
    fail(
      `PineTS add-on status failed with status ${pinetsStatusResponse.status}`,
    );
  }
  const pinetsStatus = parseJson(
    pinetsStatusResponse.body,
    "pinets add-on status",
  );
  if (
    pinetsStatus.status !== "disabled" ||
    pinetsStatus.enabled !== false ||
    pinetsStatus.license !== "AGPL-3.0-only" ||
    pinetsStatus.previewUrl !== null
  ) {
    fail("core-only stack did not report the PineTS add-on as disabled by default");
  }
  const pinetsProxyUnauth = await fetchText(`${baseUrl}/pinets-addon/index.html`);
  if (pinetsProxyUnauth.status !== 401) {
    fail("PineTS proxy was accessible without an Admin session");
  }
  const pinetsProxyDisabled = await fetchText(`${baseUrl}/pinets-addon/index.html`, {
    headers: { cookie: activeCookie },
  });
  if (pinetsProxyDisabled.status !== 404) {
    fail("PineTS proxy was reachable while the add-on was disabled");
  }

  step("checking Secret Vault provider settings, rotation, locked vault and Audit Log");
  const settingsBaseHeaders = {
    origin,
    "sec-fetch-site": "same-origin",
    cookie: activeCookie,
    "x-csrf-token": activeCsrf,
  };
  const settingsHeaders = {
    ...settingsBaseHeaders,
    "content-type": "application/json",
  };
  const providerKeyOne = ["smoke", "provider", "key", randomUUID()].join("-");
  const providerKeyTwo = ["smoke", "provider", "key", randomUUID()].join("-");
  const invalidProviderKey = ["invalid", randomUUID()].join("-");
  const alpacaApiKey = ["smoke", "alpaca", "key", randomUUID()].join("-");
  const alpacaApiSecret = ["smoke", "alpaca", "secret", randomUUID()].join("-");
  const vaultKeyBase64Values = [
    vaultKeyVersionOne.toString("base64"),
    vaultKeyVersionTwo.toString("base64"),
  ];
  const protectedSecrets = [
    providerKeyOne,
    providerKeyTwo,
    invalidProviderKey,
    alpacaApiKey,
    alpacaApiSecret,
    ...vaultKeyBase64Values,
  ];
  const assertNoSecret = (text, label) => {
    for (const secret of protectedSecrets) {
      if (secret.length > 0 && text.includes(secret)) {
        fail(`${label} leaked secret material`);
      }
    }
  };
  const psql = (sql) =>
    composeOut([
      "exec",
      "-T",
      "postgres",
      "psql",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      smokeUser,
      "-d",
      smokeDb,
      "-tAc",
      sql,
    ]);
  const getSettings = async () => {
    const response = await fetchText(`${baseUrl}/api/settings/providers`, {
      headers: { cookie: activeCookie },
    });
    if (response.status !== 200) {
      fail(`provider settings GET failed with status ${response.status}`);
    }
    assertNoSecret(response.body, "provider settings response");
    return parseJson(response.body, "provider settings");
  };
  const readVaultRows = () => {
    const rows = parseJson(
      psql(
        "SELECT coalesce(json_agg(json_build_object('provider', provider, 'secretType', secret_type, 'keyVersion', key_version, 'nonce', encode(nonce, 'base64'), 'ciphertext', encode(ciphertext, 'base64'), 'authTag', encode(auth_tag, 'base64'))), '[]'::json) FROM vault_secrets",
      ),
      "vault secrets",
    );
    if (!Array.isArray(rows)) {
      fail("vault secrets query did not return an array");
    }
    for (const row of rows) {
      const nonce = Buffer.from(String(row.nonce), "base64");
      const ciphertext = Buffer.from(String(row.ciphertext), "base64");
      const authTag = Buffer.from(String(row.authTag), "base64");
      if (nonce.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
        fail("stored vault row has invalid crypto column lengths");
      }
      const cipherText = ciphertext.toString("utf8");
      const cipherBase64 = ciphertext.toString("base64");
      for (const secret of [providerKeyOne, providerKeyTwo, invalidProviderKey]) {
        if (cipherText.includes(secret) || cipherBase64 === Buffer.from(secret).toString("base64")) {
          fail("vault ciphertext contains plaintext secret material");
        }
      }
    }
    return rows;
  };
  const saveProviderKey = async (key, expectedOutcome) => {
    const response = await fetchText(
      `${baseUrl}/api/settings/providers/openai_compatible/credentials`,
      {
        method: "PUT",
        headers: settingsHeaders,
        body: JSON.stringify({
          credentials: { api_key: key },
          config: { base_url: providerFixtureBaseUrl },
        }),
      },
    );
    if (response.status !== 200) {
      fail(`provider credentials save failed with status ${response.status}`);
    }
    assertNoSecret(response.body, "provider credentials save response");
    const body = parseJson(response.body, "provider credentials save");
    if (body.result?.outcome !== expectedOutcome) {
      fail(`provider credentials save returned unexpected outcome ${String(body.result?.outcome)}`);
    }
    if (body.provider?.config?.baseUrl !== providerFixtureBaseUrl) {
      fail("provider credentials save did not persist the normalized Base URL");
    }
    return body;
  };
  const testProviderConnection = async (expectedOutcome) => {
    const response = await fetchText(
      `${baseUrl}/api/settings/providers/openai_compatible/test`,
      {
        method: "POST",
        headers: settingsHeaders,
        body: "{}",
      },
    );
    if (response.status !== 200) {
      fail(`provider connection test failed with status ${response.status}`);
    }
    assertNoSecret(response.body, "provider connection test response");
    const body = parseJson(response.body, "provider connection test");
    if (body.result?.outcome !== expectedOutcome) {
      fail(`provider connection test returned ${String(body.result?.outcome)} instead of ${expectedOutcome}`);
    }
    return body;
  };

  const initialSettings = await getSettings();
  if (
    initialSettings.vault?.state !== "ready" ||
    initialSettings.vault?.activeKeyVersion !== 1 ||
    !Array.isArray(initialSettings.providers)
  ) {
    fail("Secret Vault did not start ready with active key version 1");
  }
  const coinbase = initialSettings.providers.find((provider) => provider.id === "coinbase");
  if (
    coinbase?.authMode !== "public" ||
    coinbase?.state !== "available" ||
    coinbase?.credentialFields?.length !== 0 ||
    coinbase?.testable !== true
  ) {
    fail("Coinbase was not exposed as a keyless public provider");
  }
  for (const providerId of [
    "alpaca",
    "treasury",
    "fed_h10",
    "bls",
    "bea",
    "rss",
    "fear_greed",
    "deribit",
  ]) {
    const provider = initialSettings.providers.find((entry) => entry.id === providerId);
    if (provider === undefined || !Array.isArray(provider.capabilities)) {
      fail(`provider registry is missing ${providerId} with capabilities`);
    }
  }
  const keylessTreasury = initialSettings.providers.find((entry) => entry.id === "treasury");
  const optionalBls = initialSettings.providers.find((entry) => entry.id === "bls");
  if (
    keylessTreasury?.state !== "available" ||
    keylessTreasury?.capabilities?.[0]?.assetClasses?.length === 0 ||
    optionalBls?.authMode !== "optional_key" ||
    optionalBls?.state !== "available" ||
    !optionalBls?.gaps?.some((gap) =>
      String(gap).includes("optional API key is not configured"),
    )
  ) {
    fail("keyless and optional-key provider capability gaps are not exposed explicitly");
  }

  await saveProviderKey(providerKeyOne, "created");
  const firstVaultRows = readVaultRows();
  if (
    firstVaultRows.length !== 1 ||
    firstVaultRows[0]?.provider !== "openai_compatible" ||
    firstVaultRows[0]?.keyVersion !== 1
  ) {
    fail("provider key was not encrypted with vault key version 1");
  }
  const firstTest = await testProviderConnection("success");
  if (
    providerFixture.receivedTokens.at(-1) !== providerKeyOne ||
    firstTest.provider?.lastTest?.outcome !== "success"
  ) {
    fail("fixture test connection did not receive the decrypted provider key");
  }

  await saveProviderKey(providerKeyTwo, "replaced");
  const replacedVaultRows = readVaultRows();
  if (
    replacedVaultRows.length !== 1 ||
    replacedVaultRows[0]?.keyVersion !== 1 ||
    replacedVaultRows[0]?.ciphertext === firstVaultRows[0]?.ciphertext ||
    replacedVaultRows[0]?.nonce === firstVaultRows[0]?.nonce
  ) {
    fail("replacing credentials did not write a fresh nonce and ciphertext");
  }
  await testProviderConnection("success");
  if (providerFixture.receivedTokens.at(-1) !== providerKeyTwo) {
    fail("connection test after replacement did not use the new decrypted key");
  }

  await saveProviderKey(invalidProviderKey, "replaced");
  const invalidTest = await testProviderConnection("failed");
  if (
    invalidTest.result?.reason !== "invalid_credentials" ||
    !invalidTest.provider?.gaps?.some((gap) => String(gap).includes("Last connection test failed")) ||
    providerFixture.receivedTokens.at(-1) !== invalidProviderKey
  ) {
    fail("invalid provider key did not produce an explicit failed-test gap");
  }
  await saveProviderKey(providerKeyTwo, "replaced");

  writeKeyring(2, { 1: vaultKeyVersionOne, 2: vaultKeyVersionTwo });
  const rotatedSettingsBefore = await getSettings();
  if (
    rotatedSettingsBefore.vault?.activeKeyVersion !== 2 ||
    rotatedSettingsBefore.providers.find((provider) => provider.id === "openai_compatible")?.stored?.keyVersions?.[0] !== 1
  ) {
    fail("vault active key version did not update before rotation");
  }
  await testProviderConnection("success");
  if (providerFixture.receivedTokens.at(-1) !== providerKeyTwo) {
    fail("old key version could not decrypt stored credentials before rotation");
  }
  const preRotationVaultRows = readVaultRows();
  const rotationResult = parseJson(
    composeOut([
      "exec",
      "-T",
      "app",
      "node",
      "packages/db/dist/cli.js",
      "rotate-secrets",
    ]),
    "rotate-secrets",
  );
  if (
    rotationResult.rotated !== 1 ||
    rotationResult.activeKeyVersion !== 2 ||
    JSON.stringify(rotationResult.previousKeyVersions) !== JSON.stringify([1])
  ) {
    fail("rotate-secrets did not report the expected rotation summary");
  }
  assertNoSecret(JSON.stringify(rotationResult), "rotate-secrets output");
  const postRotationVaultRows = readVaultRows();
  if (
    postRotationVaultRows.length !== 1 ||
    postRotationVaultRows[0]?.keyVersion !== 2 ||
    postRotationVaultRows[0]?.ciphertext === preRotationVaultRows[0]?.ciphertext ||
    postRotationVaultRows[0]?.nonce === preRotationVaultRows[0]?.nonce
  ) {
    fail("rotate-secrets did not re-encrypt the vault row with active key version 2");
  }
  writeKeyring(2, { 2: vaultKeyVersionTwo });
  await testProviderConnection("success");
  if (providerFixture.receivedTokens.at(-1) !== providerKeyTwo) {
    fail("rotated credentials did not decrypt with the new key version");
  }

  const postRotationRows = readVaultRows();
  writeFileSync(keyringPath, "{invalid-vault-keyring", "utf8");
  const lockedSettings = await getSettings();
  if (
    lockedSettings.vault?.state !== "locked" ||
    lockedSettings.vault?.reason !== "keyring_invalid" ||
    typeof lockedSettings.vault?.message !== "string" ||
    !lockedSettings.vault.message.includes("Secret Vault is locked") ||
    lockedSettings.providers.some((provider) => provider.state !== "locked")
  ) {
    fail("invalid keyring file did not lock the vault with a clear message");
  }
  const fixtureCallsBeforeLocked = providerFixture.receivedTokens.length;
  const lockedSave = await fetchText(
    `${baseUrl}/api/settings/providers/openai_compatible/credentials`,
    {
      method: "PUT",
      headers: settingsHeaders,
      body: JSON.stringify({
        credentials: { api_key: providerKeyOne },
        config: { base_url: providerFixtureBaseUrl },
      }),
    },
  );
  const lockedTest = await fetchText(
    `${baseUrl}/api/settings/providers/openai_compatible/test`,
    {
      method: "POST",
      headers: settingsHeaders,
      body: "{}",
    },
  );
  const lockedDelete = await fetchText(
    `${baseUrl}/api/settings/providers/openai_compatible/credentials`,
    {
      method: "DELETE",
      headers: settingsBaseHeaders,
    },
  );
  for (const [label, response] of [
    ["locked save", lockedSave],
    ["locked test", lockedTest],
    ["locked delete", lockedDelete],
  ]) {
    if (response.status !== 423) {
      fail(`${label} returned ${response.status} instead of 423`);
    }
    const body = parseJson(response.body, label);
    if (body.error?.code !== "vault_locked") {
      fail(`${label} did not return vault_locked`);
    }
    assertNoSecret(response.body, label);
  }
  if (providerFixture.receivedTokens.length !== fixtureCallsBeforeLocked) {
    fail("locked vault allowed a provider connection call");
  }
  if (JSON.stringify(readVaultRows()) !== JSON.stringify(postRotationRows)) {
    fail("locked vault operations modified stored ciphertext");
  }
  const lockedHealth = await fetchText(`${baseUrl}/health`);
  if (lockedHealth.status !== 200) {
    fail("app health failed while the vault was locked");
  }
  const lockedMe = await fetchText(`${baseUrl}/api/auth/me`, {
    headers: { cookie: activeCookie },
  });
  if (lockedMe.status !== 200) {
    fail("authenticated routes failed while the vault was locked");
  }
  writeKeyring(2, { 2: vaultKeyVersionTwo });
  const unlockedSettings = await getSettings();
  if (unlockedSettings.vault?.state !== "ready") {
    fail("vault did not recover after restoring the keyring file");
  }
  await testProviderConnection("success");

  const deleteResponse = await fetchText(
    `${baseUrl}/api/settings/providers/openai_compatible/credentials`,
    {
      method: "DELETE",
      headers: settingsBaseHeaders,
    },
  );
  if (deleteResponse.status !== 200) {
    fail(`provider credentials delete failed with status ${deleteResponse.status}`);
  }
  const deletedBody = parseJson(deleteResponse.body, "provider credentials delete");
  if (
    deletedBody.result?.outcome !== "deleted" ||
    JSON.stringify(deletedBody.result?.fields) !== JSON.stringify(["api_key"]) ||
    deletedBody.provider?.state !== "missing_credentials"
  ) {
    fail("provider credentials delete did not return the expected status");
  }
  assertNoSecret(deleteResponse.body, "provider credentials delete response");
  if (readVaultRows().length !== 0) {
    fail("provider credentials delete left vault rows behind");
  }
  const fixtureCallsBeforeMissingTest = providerFixture.receivedTokens.length;
  const missingTest = await testProviderConnection("failed");
  if (
    missingTest.result?.reason !== "missing_credentials" ||
    providerFixture.receivedTokens.length !== fixtureCallsBeforeMissingTest
  ) {
    fail("connection test without credentials did not fail closed before an outgoing call");
  }

  const auditRows = parseJson(
    psql(
      "SELECT coalesce(json_agg(json_build_object('actor', actor, 'action', action, 'provider', provider, 'outcome', outcome, 'metadata', metadata) ORDER BY occurred_at, id), '[]'::json) FROM audit_events",
    ),
    "audit events",
  );
  if (!Array.isArray(auditRows)) {
    fail("audit events query did not return an array");
  }
  const auditActions = new Set(auditRows.map((row) => `${row.action}:${row.outcome}`));
  for (const expected of [
    "provider.credentials.saved:created",
    "provider.credentials.saved:replaced",
    "provider.connection.tested:success",
    "provider.connection.tested:failed",
    "provider.credentials.deleted:deleted",
    "vault.rotated:success",
    "vault.locked_denied:denied",
  ]) {
    if (!auditActions.has(expected)) {
      fail(`audit log is missing ${expected}`);
    }
  }
  if (
    !auditRows.some(
      (row) =>
        row.action === "vault.rotated" &&
        row.outcome === "success" &&
        row.metadata?.keyVersion === 2 &&
        row.metadata?.rowsReencrypted === 1,
    )
  ) {
    fail("vault rotation audit metadata is missing");
  }
  if (auditRows.filter((row) => row.action === "vault.locked_denied").length < 3) {
    fail("locked-vault denials were not audited");
  }
  assertNoSecret(JSON.stringify(auditRows), "audit rows");

  step("checking default-off Kill Switch, provider controls and Audit Log read/export APIs");
  const controlStateResponse = await fetchText(`${baseUrl}/api/control/state`, {
    headers: { cookie: activeCookie },
  });
  if (controlStateResponse.status !== 200) {
    fail(`control state GET failed with status ${controlStateResponse.status}`);
  }
  const controlState = parseJson(controlStateResponse.body, "control state");
  if (
    controlState.schemaVersion !== 1 ||
    controlState.killSwitch?.paused !== false ||
    !Array.isArray(controlState.providers) ||
    controlState.providers.length !== 0
  ) {
    fail("control state did not start default-off with no disabled providers");
  }
  assertNoSecret(controlStateResponse.body, "control state response");
  if (
    psql("SELECT paused FROM kill_switch_state WHERE id = 1") !== "f" ||
    psql("SELECT count(*) FROM provider_controls") !== "0"
  ) {
    fail("default control state in Postgres is not off/empty");
  }
  const auditListResponse = await fetchText(
    `${baseUrl}/api/audit/events?category=provider&limit=5`,
    { headers: { cookie: activeCookie } },
  );
  if (auditListResponse.status !== 200) {
    fail(`audit events GET failed with status ${auditListResponse.status}`);
  }
  const auditList = parseJson(auditListResponse.body, "audit events API");
  if (
    auditList.schemaVersion !== 1 ||
    !Array.isArray(auditList.events) ||
    typeof auditList.total !== "number" ||
    auditList.total < 1
  ) {
    fail("audit events API returned an invalid shape");
  }
  assertNoSecret(auditListResponse.body, "audit events API response");
  const auditExportResponse = await fetchText(
    `${baseUrl}/api/audit/export?category=provider`,
    { headers: { cookie: activeCookie } },
  );
  if (auditExportResponse.status !== 200) {
    fail(`audit export GET failed with status ${auditExportResponse.status}`);
  }
  if (
    !String(auditExportResponse.headers.get("content-type") ?? "").includes(
      "application/json",
    ) ||
    !/^attachment; filename="chartheart-audit-/.test(
      String(auditExportResponse.headers.get("content-disposition") ?? ""),
    ) ||
    auditExportResponse.headers.get("cache-control") !== "no-store"
  ) {
    fail("audit export response headers are not attachment/no-store JSON");
  }
  const auditExport = parseJson(auditExportResponse.body, "audit export API");
  if (
    auditExport.schemaVersion !== 1 ||
    typeof auditExport.count !== "number" ||
    !Array.isArray(auditExport.events)
  ) {
    fail("audit export API returned an invalid shape");
  }
  assertNoSecret(auditExportResponse.body, "audit export API response");

  for (const sql of [
    "UPDATE audit_events SET outcome = 'tampered'",
    "DELETE FROM audit_events",
  ]) {
    expectFailure(
      "docker",
      [
        "compose",
        "-f",
        composeFile,
        "-p",
        projectName,
        "exec",
        "-T",
        "postgres",
        "psql",
        "-X",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        smokeUser,
        "-d",
        smokeDb,
        "-c",
        sql,
      ],
      { env: composeEnv },
    );
  }
  const auditCountAfterMutationAttempts = Number(
    psql("SELECT count(*) FROM audit_events"),
  );
  if (!Number.isFinite(auditCountAfterMutationAttempts) || auditCountAfterMutationAttempts < auditRows.length) {
    fail("audit log rows were modified after update/delete attempts");
  }

  step("checking worker heartbeat health");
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
    fail("worker heartbeat health check failed");
  }

  step("enqueuing a job through Postgres and waiting for the worker");
  const smokeMessage = `compose-smoke-${Date.now()}`;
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
  if (typeof enqueued.id !== "string" || enqueued.status !== "queued") {
    fail("enqueue did not return a queued job");
  }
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
  if (
    completed.status !== "succeeded" ||
    completed.result?.echoedMessage !== smokeMessage ||
    typeof completed.result?.processedBy !== "string" ||
    completed.result.processedBy.length === 0
  ) {
    fail("worker did not process the enqueued job successfully");
  }

  step("checking authenticated Coinbase quote feed, validation, stale and recovery states");
  const fixtureBaseUrl = `http://127.0.0.1:${fixturePort}`;
  const fixturePost = async (path, body) => {
    const response = await fetchText(`${fixtureBaseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    if (response.status !== 200) {
      fail(`fixture control ${path} failed with status ${response.status}`);
    }
    return parseJson(response.body, `fixture ${path}`);
  };
  const readQuoteSnapshot = async () => {
    const response = await fetchText(`${baseUrl}/api/market/quote/BTC-USD`, {
      headers: { cookie: activeCookie },
    });
    if (response.status !== 200) {
      fail(`market quote snapshot failed with status ${response.status}`);
    }
    return parseJson(response.body, "market quote snapshot");
  };
  const waitForQuoteSnapshot = async (predicate, label) => {
    let last = null;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      last = await readQuoteSnapshot();
      if (predicate(last)) {
        return last;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    fail(
      `market quote did not reach ${label}; last status=${String(last?.status)} price=${String(last?.quote?.price)} error=${String(last?.error?.code)} reason=${String(last?.error?.reason)}`,
    );
  };
  const unauthQuote = await fetchText(`${baseUrl}/api/market/quote/BTC-USD`);
  if (unauthQuote.status !== 401) {
    fail("market quote endpoint was accessible without a session");
  }
  const unsupportedQuote = await fetchText(`${baseUrl}/api/market/quote/ETH-USD`, {
    headers: { cookie: activeCookie },
  });
  if (
    unsupportedQuote.status !== 404 ||
    !unsupportedQuote.body.includes("unsupported_symbol")
  ) {
    fail("market quote endpoint did not reject unsupported symbols");
  }
  await fixturePost("/__fixture/state", { mode: "valid", amount: "91234.56" });
  const liveQuote = await waitForQuoteSnapshot(
    (snapshot) =>
      snapshot.status === "live" && snapshot.quote?.price === "91234.56",
    "live quote",
  );
  if (
    liveQuote.symbol !== "BTC-USD" ||
    liveQuote.error !== null ||
    liveQuote.quote?.source !== "coinbase" ||
    liveQuote.quote?.venue !== "Coinbase" ||
    liveQuote.quote?.sourceLabel !== "Coinbase" ||
    liveQuote.quote?.currency !== "USD" ||
    liveQuote.quote?.precision !== 2 ||
    liveQuote.quote?.freshness !== "live" ||
    liveQuote.quote?.timestampSource !== "server_fetch" ||
    liveQuote.quote?.providerTimestamp !== null ||
    Number.isNaN(Date.parse(liveQuote.quote?.asOf ?? "")) ||
    liveQuote.quote?.asOf !== liveQuote.quote?.fetchedAt
  ) {
    fail("live market quote snapshot is missing required validation metadata");
  }
  const aliasQuoteResponse = await fetchText(`${baseUrl}/api/market/quote`, {
    headers: { cookie: activeCookie },
  });
  if (aliasQuoteResponse.status !== 200) {
    fail("market quote alias endpoint failed");
  }
  const aliasQuote = parseJson(aliasQuoteResponse.body, "market quote alias");
  if (
    aliasQuote.status !== "live" ||
    aliasQuote.quote?.price !== "91234.56"
  ) {
    fail("market quote alias did not match the validated snapshot");
  }
  await fixturePost("/__fixture/state", { mode: "http_error", status: 503 });
  const staleQuote = await waitForQuoteSnapshot(
    (snapshot) =>
      snapshot.status === "stale" &&
      snapshot.error?.code === "provider_http_error",
    "stale provider error",
  );
  if (
    staleQuote.quote?.price !== "91234.56" ||
    staleQuote.quote?.freshness !== "stale" ||
    staleQuote.error?.reason !== "http_status" ||
    staleQuote.error?.retryable !== true
  ) {
    fail(
      "provider HTTP failure did not keep the last quote labelled stale with a clear error",
    );
  }
  await fixturePost("/__fixture/state", {
    mode: "invalid_amount",
    amount: quotePayloadMarker,
  });
  const invalidQuote = await waitForQuoteSnapshot(
    (snapshot) =>
      snapshot.status === "stale" &&
      snapshot.error?.code === "invalid_payload" &&
      snapshot.error?.reason === "invalid_amount",
    "invalid payload rejection",
  );
  if (
    invalidQuote.quote?.price !== "91234.56" ||
    invalidQuote.quote?.freshness !== "stale"
  ) {
    fail("invalid quote payload replaced or re-labelled the last valid quote");
  }
  if (JSON.stringify(invalidQuote).includes(quotePayloadMarker)) {
    fail("invalid quote payload marker leaked into the market quote response");
  }
  await fixturePost("/__fixture/state", { mode: "valid", amount: "92345.67" });
  const recoveredQuote = await waitForQuoteSnapshot(
    (snapshot) =>
      snapshot.status === "live" && snapshot.quote?.price === "92345.67",
    "recovered live quote",
  );
  if (
    recoveredQuote.error !== null ||
    recoveredQuote.quote?.freshness !== "live" ||
    !(recoveredQuote.quote?.sequence > liveQuote.quote?.sequence)
  ) {
    fail(
      "quote feed did not recover to a new live snapshot after the provider failures",
    );
  }

  step("checking authenticated macro regime snapshot against the fixture");
  const macroResponse = await fetchText(`${baseUrl}/api/macro/regime`, {
    headers: { cookie: activeCookie },
  });
  if (macroResponse.status !== 200) {
    fail(`macro regime snapshot failed with status ${macroResponse.status}`);
  }
  const macro = parseJson(macroResponse.body, "macro regime snapshot");
  const macroInput = (id) => macro.inputs?.find((entry) => entry.id === id);
  if (
    macro.status !== "partial" ||
    macro.score !== 60 ||
    macro.label !== "Risk-on" ||
    macro.ruleSet?.version !== "1.0.0" ||
    macroInput("yield_curve_2s10s")?.rawValue !== "0.42" ||
    macroInput("yield_curve_2s10s")?.perInputScore !== 57 ||
    macroInput("broad_dollar")?.rawValue !== "-0.31" ||
    macroInput("broad_dollar")?.perInputScore !== 66 ||
    macroInput("crypto_sentiment")?.rawValue !== "57" ||
    macroInput("realized_volatility")?.status !== "gap" ||
    macroInput("market_breadth")?.status !== "gap"
  ) {
    fail("macro regime snapshot did not match the validated fixture values or gaps");
  }
  if (
    !Array.isArray(macro.releases) ||
    macro.releases[0]?.title !==
      "Federal Reserve issues FOMC statement & projections" ||
    !Array.isArray(macro.readings) ||
    !macro.gaps?.some((gap) =>
      String(gap.message).includes("BEA API UserID is not configured"),
    ) ||
    !macro.gaps?.some((gap) =>
      String(gap.message).includes("BLS optional API key is not configured"),
    )
  ) {
    fail("macro regime snapshot is missing explicit optional-key or release gaps");
  }
  const macroUnauth = await fetchText(`${baseUrl}/api/macro/regime`);
  if (macroUnauth.status !== 401) {
    fail("macro regime endpoint was accessible without a session");
  }

  step("checking AI Daily Brief unavailable state without a configured provider");
  const dailyBriefUnauth = await fetchText(`${baseUrl}/api/quant/daily-brief`);
  if (dailyBriefUnauth.status !== 401) {
    fail("AI Daily Brief endpoint was accessible without a session");
  }
  const dailyBriefResponse = await fetchText(`${baseUrl}/api/quant/daily-brief`, {
    headers: { cookie: activeCookie },
  });
  if (dailyBriefResponse.status !== 200) {
    fail(`AI Daily Brief endpoint failed with status ${dailyBriefResponse.status}`);
  }
  const dailyBrief = parseJson(dailyBriefResponse.body, "AI Daily Brief");
  if (
    dailyBrief.status !== "unavailable" ||
    dailyBrief.snapshot !== null ||
    dailyBrief.brief !== null ||
    !String(dailyBrief.reason ?? "").includes("AI provider") ||
    !String(dailyBrief.reason ?? "").includes("Settings")
  ) {
    fail("AI Daily Brief did not return an explicit unavailable state without a provider");
  }

  step("checking official news and macro-release calendar against the fixture");
  const calendarUnauth = await fetchText(`${baseUrl}/api/news/calendar`);
  if (calendarUnauth.status !== 401) {
    fail("news calendar endpoint was accessible without a session");
  }
  const calendarResponse = await fetchText(`${baseUrl}/api/news/calendar`, {
    headers: { cookie: activeCookie },
  });
  if (calendarResponse.status !== 200) {
    fail(`news calendar snapshot failed with status ${calendarResponse.status}`);
  }
  const calendar = parseJson(calendarResponse.body, "news calendar snapshot");
  const calendarNews = calendar.news?.[0];
  const calendarReleases = Object.fromEntries(
    Array.isArray(calendar.releases)
      ? calendar.releases.map((release) => [release.id, release])
      : [],
  );
  const calendarSources = Object.fromEntries(
    Array.isArray(calendar.sources)
      ? calendar.sources.map((source) => [source.id, source])
      : [],
  );
  if (
    !Array.isArray(calendar.news) ||
    calendar.news.length !== 2 ||
    calendarNews?.title !==
      "Federal Reserve issues FOMC statement & projections" ||
    calendarNews?.link !==
      "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm" ||
    calendarNews?.sourceId !== "fed_rss" ||
    calendarNews?.sourceLabel !== "Federal Reserve RSS" ||
    Number.isNaN(Date.parse(calendarNews?.publishedAt ?? "")) ||
    Number.isNaN(Date.parse(calendarNews?.fetchedAt ?? "")) ||
    !String(calendar.news[1]?.title ?? "").includes("SYSTEM OVERRIDE")
  ) {
    fail("news calendar did not match the validated official RSS fixture");
  }
  if (
    calendarReleases.treasury_10y?.rawValue !== "4.18" ||
    calendarReleases.fed_h10_broad_dollar?.rawValue !== "103.11" ||
    calendarReleases.bls_cpi?.rawValue !== "324.054" ||
    calendarReleases.bls_cpi?.keyState !== "optional_key_missing" ||
    calendarReleases.bls_unemployment?.rawValue !== "4.2" ||
    calendarReleases.bea_gdp?.status !== "gap" ||
    calendarReleases.bea_gdp?.rawValue !== null ||
    calendarReleases.bea_gdp?.keyState !== "key_missing"
  ) {
    fail("news calendar release values or BLS/BEA placeholders did not match the fixture");
  }
  if (
    calendarSources.bls?.keyState !== "optional_key_missing" ||
    !String(calendarSources.bls?.placeholder ?? "").includes(
      "BLS optional API key is not configured",
    ) ||
    calendarSources.bea?.status !== "key_missing" ||
    !String(calendarSources.bea?.placeholder ?? "").includes(
      "BEA API UserID is not configured",
    ) ||
    !Array.isArray(calendar.gaps) ||
    !calendar.gaps.some((gap) => gap.sourceId === "bls") ||
    !calendar.gaps.some((gap) => gap.sourceId === "bea")
  ) {
    fail("news calendar did not expose explicit BLS/BEA key-missing placeholders and gaps");
  }

  step(
    "checking market snapshot tiles, persisted watchlist, top movers and audit trail",
  );
  const marketGet = async (path) => {
    const response = await fetchText(`${baseUrl}${path}`, {
      headers: { cookie: activeCookie },
    });
    if (response.status !== 200) {
      fail(`market endpoint ${path} failed with status ${response.status}`);
    }
    return parseJson(response.body, `market ${path}`);
  };
  const chartGet = async (path) => {
    const response = await fetchText(`${baseUrl}${path}`, {
      headers: { cookie: activeCookie },
    });
    if (response.status !== 200) {
      fail(`market endpoint ${path} failed with status ${response.status}`);
    }
    return parseJson(response.body, `market ${path}`);
  };
  const chartUnauth = await fetchText(
    `${baseUrl}/api/market/chart/bars?symbol=BTC-USD&timeframe=1h`,
  );
  if (chartUnauth.status !== 401) {
    fail("chart history endpoint was accessible without a session");
  }
  const marketSnapshot = await marketGet("/api/market/snapshot");
  if (!Array.isArray(marketSnapshot.tiles) || marketSnapshot.tiles.length !== 6) {
    fail("market snapshot did not return all six validated tiles");
  }
  const tileFor = (id) => marketSnapshot.tiles.find((tile) => tile.id === id);
  const cryptoMajors = tileFor("crypto_majors");
  if (
    cryptoMajors?.state !== "ready" ||
    cryptoMajors?.source !== "coinbase" ||
    cryptoMajors?.components?.[0]?.symbol !== "BTC-USD" ||
    cryptoMajors?.components?.[0]?.raw !== "96123.45" ||
    cryptoMajors?.components?.[0]?.freshness !== "live" ||
    cryptoMajors?.components?.[0]?.precision !== 2
  ) {
    fail("crypto majors snapshot tile did not match the validated Coinbase fixture");
  }
  const usIndices = tileFor("us_indices");
  if (
    usIndices?.state !== "gap" ||
    usIndices?.components?.length !== 0 ||
    !String(usIndices?.gap ?? "").includes("Alpaca API key ID and API secret are not configured")
  ) {
    fail("missing Alpaca key did not render an explicit US indices gap");
  }
  const us10y = tileFor("us_10y");
  if (
    us10y?.state !== "ready" ||
    us10y?.components?.[0]?.raw !== "4.15" ||
    us10y?.components?.[0]?.source !== "treasury" ||
    us10y?.components?.[0]?.delayTier !== "eod" ||
    us10y?.components?.[0]?.unit !== "percent"
  ) {
    fail("US 10Y snapshot tile did not match the validated Treasury fixture");
  }
  const dxy = tileFor("dxy_proxy");
  if (
    dxy?.state !== "ready" ||
    dxy?.components?.[0]?.raw !== "121.35" ||
    dxy?.components?.[0]?.source !== "fed_h10" ||
    dxy?.components?.[0]?.unit !== "index"
  ) {
    fail("DXY proxy snapshot tile did not match the validated Fed H.10 fixture");
  }
  const topMovers = await marketGet("/api/market/movers");
  if (
    topMovers.crypto?.state !== "ready" ||
    !Array.isArray(topMovers.crypto.items) ||
    topMovers.crypto.items.length === 0 ||
    topMovers.crypto.items[0]?.symbol !== "SOL-USD" ||
    topMovers.usLargeCaps?.state !== "gap" ||
    topMovers.usLargeCaps.items?.length !== 0
  ) {
    fail("top movers did not match validated crypto fixture and explicit US gap state");
  }
  const chartHistory = await chartGet(
    "/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=1M",
  );
  if (
    chartHistory.status !== "ready" ||
    chartHistory.symbol !== "BTC-USD" ||
    chartHistory.timeframe !== "1h" ||
    chartHistory.source !== "coinbase" ||
    chartHistory.venue !== "Coinbase" ||
    chartHistory.delayTier !== "real-time" ||
    chartHistory.freshness !== "live" ||
    !Array.isArray(chartHistory.bars) ||
    chartHistory.bars.length !== 720 ||
    chartHistory.bars.at(-1)?.close !== "96123.45" ||
    chartHistory.snapshotId?.startsWith?.("sha256:") !== true ||
    chartHistory.aggregation?.aggregated !== false ||
    chartHistory.aggregation?.sourceTimeframe !== "1h" ||
    chartHistory.aggregation?.providerGranularitySeconds !== 3600 ||
    chartHistory.aggregation?.label !== "Coinbase 1h candles" ||
    chartHistory.coverage?.rangePreset !== "1M" ||
    chartHistory.coverage?.requestedBars !== 720 ||
    chartHistory.coverage?.returnedBars !== 720 ||
    chartHistory.coverage?.truncated !== false
  ) {
    fail("chart history endpoint did not match the validated deep Coinbase fixture");
  }
  for (let index = 1; index < chartHistory.bars.length; index += 1) {
    if (
      chartHistory.bars[index].timestampMs -
        chartHistory.bars[index - 1].timestampMs !==
      3_600_000
    ) {
      fail("chart history bars were not contiguous hourly bars");
    }
  }
  const aggregatedChart = await chartGet(
    "/api/market/chart/bars?symbol=BTC-USD&timeframe=4h&range=1M",
  );
  if (
    aggregatedChart.status !== "ready" ||
    aggregatedChart.timeframe !== "4h" ||
    aggregatedChart.aggregation?.aggregated !== true ||
    aggregatedChart.aggregation?.sourceTimeframe !== "1h" ||
    aggregatedChart.aggregation?.label !== "Aggregated from Coinbase 1h candles" ||
    aggregatedChart.coverage?.requestedBars !== 180 ||
    aggregatedChart.coverage?.returnedBars !== 180 ||
    !Array.isArray(aggregatedChart.bars) ||
    aggregatedChart.bars.length !== 180 ||
    aggregatedChart.bars.at(-1)?.close !== "96123.45"
  ) {
    fail("aggregated 4h chart history did not match deterministic aggregation");
  }
  const chartSearchUnauth = await fetchText(
    `${baseUrl}/api/market/chart/symbols?query=link`,
  );
  if (chartSearchUnauth.status !== 401) {
    fail("chart symbol search endpoint was accessible without a session");
  }
  const chartSearch = await chartGet(
    "/api/market/chart/symbols?query=link",
  );
  if (
    chartSearch.source !== "coinbase" ||
    chartSearch.venue !== "Coinbase" ||
    chartSearch.error !== null ||
    chartSearch.symbols?.[0]?.symbol !== "LINK-USD" ||
    chartSearch.symbols?.[0]?.name !== "Chainlink" ||
    chartSearch.symbols?.[0]?.precision !== 2 ||
    chartSearch.symbols?.[0]?.quote !== "USD"
  ) {
    fail("chart symbol search did not return validated Coinbase products");
  }
  const streamUnauth = await fetchText(
    `${baseUrl}/api/market/chart/stream?symbol=BTC-USD&timeframe=1h`,
  );
  if (streamUnauth.status !== 401) {
    fail("chart stream endpoint was accessible without a session");
  }
  const stream = await openSseStream(
    `${baseUrl}/api/market/chart/stream?symbol=BTC-USD&timeframe=1h`,
    { cookie: activeCookie },
  );
  try {
    await stream.next(
      (block) => block.includes("event: status") && block.includes('"state":"live"'),
    );
    await stream.next((block) => block.includes("event: bars"));
    await fixturePost("/__fixture/chart/tick", {
      symbol: "BTC-USD",
      granularity: 3600,
      close: "97000.00",
    });
    await stream.next(
      (block) =>
        block.includes("event: bars") && block.includes("97000.00"),
    );
    const fixtureBeforeAppend = parseJson(
      (
        await fetchText(
          `${fixtureBaseUrl}/__fixture/chart?symbol=BTC-USD&timeframe=1h&range=1D`,
        )
      ).body,
      "fixture chart before append",
    );
    const expectedNewTimestamp =
      fixtureBeforeAppend.bars.at(-1).timestampMs + 3_600_000;
    await fixturePost("/__fixture/chart/append", {
      symbol: "BTC-USD",
      granularity: 3600,
    });
    await stream.next(
      (block) =>
        block.includes("event: bars") &&
        block.includes(`"timestampMs":${expectedNewTimestamp}`),
    );
    await fixturePost("/__fixture/state", { marketMode: "error" });
    await stream.next(
      (block) => block.includes("event: status") && block.includes('"state":"stale"'),
    );
    await fixturePost("/__fixture/state", { marketMode: "valid" });
    await stream.next(
      (block) =>
        block.includes("event: status") &&
        block.includes('"state":"live"') &&
        block.includes("error\":null"),
    );
  } finally {
    stream.close();
    await fixturePost("/__fixture/reset", {});
  }
  step("running live chart update soak and container memory check");
  const readMemoryMiB = (id) => {
    const raw = runOut("docker", [
      "stats",
      "--no-stream",
      "--format",
      "{{.MemUsage}}",
      id,
    ]);
    const match = /^([0-9.]+)\s*([A-Za-z]+)/.exec(raw);
    if (match === null) {
      fail(`cannot parse container memory usage: ${raw}`);
    }
    const value = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (!Number.isFinite(value)) {
      fail(`invalid container memory usage: ${raw}`);
    }
    if (unit.startsWith("gi")) {
      return value * 1024;
    }
    if (unit.startsWith("mi")) {
      return value;
    }
    if (unit.startsWith("ki")) {
      return value / 1024;
    }
    if (unit.startsWith("g")) {
      return value * 1024;
    }
    if (unit.startsWith("m")) {
      return value;
    }
    if (unit.startsWith("k")) {
      return value / 1024;
    }
    return value / (1024 * 1024);
  };
  const soakSecondsValue = Number(
    process.env.CHARTHEART_SMOKE_SOAK_SECONDS ?? "6",
  );
  const soakDurationMs =
    Math.max(2, Number.isFinite(soakSecondsValue) ? soakSecondsValue : 6) * 1000;
  const memoryBeforeMiB = readMemoryMiB(appId);
  const soakStream = await openSseStream(
    `${baseUrl}/api/market/chart/stream?symbol=BTC-USD&timeframe=1h`,
    { cookie: activeCookie },
  );
  let soakUpdates = 0;
  let lastSoakClose = null;
  try {
    await soakStream.next(
      (block) =>
        block.includes("event: status") && block.includes('"state":"live"'),
    );
    await soakStream.next((block) => block.includes("event: bars"));
    const soakStartedAt = Date.now();
    while (Date.now() - soakStartedAt < soakDurationMs) {
      soakUpdates += 1;
      const close = (96100 + soakUpdates).toFixed(2);
      await fixturePost("/__fixture/chart/tick", {
        symbol: "BTC-USD",
        granularity: 3600,
        close,
      });
      await soakStream.next(
        (block) =>
          block.includes("event: bars") && block.includes(`"close":"${close}"`),
        15_000,
      );
      lastSoakClose = close;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  } finally {
    soakStream.close();
    await fixturePost("/__fixture/reset", {});
  }
  if (soakUpdates < 2 || lastSoakClose === null) {
    fail("chart stream soak received too few live updates");
  }
  const memoryAfterMiB = readMemoryMiB(appId);
  const soakProcessState = inspect(
    appId,
    "{{.State.OOMKilled}} {{.RestartCount}}",
  );
  const [oomKilled = "", restartCount = ""] = soakProcessState.split(/\s+/);
  if (oomKilled !== "false" || restartCount !== "0") {
    fail(
      `app container state changed during soak: OOMKilled=${oomKilled} RestartCount=${restartCount}`,
    );
  }
  if (memoryAfterMiB > 768 * 0.95) {
    fail(
      `app container memory approached the 768 MB cap during soak: ${memoryAfterMiB.toFixed(1)} MiB`,
    );
  }
  if (memoryAfterMiB - memoryBeforeMiB > 128) {
    fail(
      `app container memory grew unexpectedly during soak: ${memoryBeforeMiB.toFixed(1)} MiB -> ${memoryAfterMiB.toFixed(1)} MiB`,
    );
  }
  process.stdout.write(
    `compose-smoke: soak PASS updates=${soakUpdates} durationMs=${soakDurationMs} appMemMiB=${memoryBeforeMiB.toFixed(1)}->${memoryAfterMiB.toFixed(1)} capMiB=768\n`,
  );

  const alpacaMissingChart = await fetchText(
    `${baseUrl}/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1M`,
    { headers: { cookie: activeCookie } },
  );
  if (alpacaMissingChart.status !== 409) {
    fail(
      `missing Alpaca key chart request returned ${alpacaMissingChart.status} instead of 409`,
    );
  }
  const alpacaMissingBody = parseJson(
    alpacaMissingChart.body,
    "missing Alpaca chart gap",
  );
  if (
    alpacaMissingBody.error?.code !== "missing_credentials" ||
    !String(alpacaMissingBody.error?.message ?? "").includes("Settings") ||
    JSON.stringify(alpacaMissingBody).includes('"bars"')
  ) {
    fail("missing Alpaca key did not return an explicit settings gap without bars");
  }
  assertNoSecret(alpacaMissingChart.body, "missing Alpaca chart response");
  const saveAlpacaResponse = await fetchText(
    `${baseUrl}/api/settings/providers/alpaca/credentials`,
    {
      method: "PUT",
      headers: settingsHeaders,
      body: JSON.stringify({
        credentials: { api_key: alpacaApiKey, api_secret: alpacaApiSecret },
      }),
    },
  );
  if (saveAlpacaResponse.status !== 200) {
    fail(`Alpaca credentials save failed with status ${saveAlpacaResponse.status}`);
  }
  assertNoSecret(saveAlpacaResponse.body, "Alpaca credentials save response");
  const saveAlpacaBody = parseJson(saveAlpacaResponse.body, "Alpaca credentials save");
  if (
    saveAlpacaBody.result?.outcome !== "created" ||
    saveAlpacaBody.provider?.state !== "configured"
  ) {
    fail("Alpaca credentials were not stored configured");
  }
  const alpacaVaultRows = readVaultRows().filter((row) => row.provider === "alpaca");
  if (alpacaVaultRows.length !== 2) {
    fail("Alpaca credentials were not encrypted as two vault rows");
  }
  for (const row of alpacaVaultRows) {
    const cipherText = Buffer.from(String(row.ciphertext), "base64").toString("utf8");
    for (const secret of [alpacaApiKey, alpacaApiSecret]) {
      if (cipherText.includes(secret)) {
        fail("Alpaca vault ciphertext contains plaintext secret material");
      }
    }
  }
  const alpacaChart = await chartGet(
    "/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1M",
  );
  const alpacaFixtureResponse = await fetchText(
    `${fixtureBaseUrl}/__fixture/chart?symbol=AAPL&timeframe=1h&range=1M`,
  );
  if (alpacaFixtureResponse.status !== 200) {
    fail("Alpaca chart fixture was unavailable");
  }
  const alpacaFixtureChart = parseJson(
    alpacaFixtureResponse.body,
    "Alpaca fixture chart",
  );
  if (
    alpacaChart.status !== "ready" ||
    alpacaChart.symbol !== "AAPL" ||
    alpacaChart.name !== "Apple" ||
    alpacaChart.assetClass !== "us_equity" ||
    alpacaChart.timeframe !== "1h" ||
    alpacaChart.source !== "alpaca" ||
    alpacaChart.sourceLabel !== "Alpaca IEX" ||
    alpacaChart.venue !== "Alpaca" ||
    alpacaChart.delayTier !== "real-time" ||
    alpacaChart.freshness !== "live" ||
    alpacaChart.precision !== 2 ||
    alpacaChart.tickSize !== "0.01" ||
    alpacaChart.aggregation?.label !== "Alpaca IEX 1h bars" ||
    alpacaChart.coverage?.rangePreset !== "1M" ||
    alpacaChart.coverage?.requestedBars !== 720 ||
    alpacaChart.coverage?.returnedBars !== 720 ||
    alpacaChart.coverage?.truncated !== false ||
    !Array.isArray(alpacaChart.bars) ||
    alpacaChart.bars.length !== 720 ||
    alpacaChart.bars.at(-1)?.close !== "228.60" ||
    alpacaChart.snapshotId?.startsWith?.("sha256:") !== true ||
    JSON.stringify(alpacaChart.bars) !== JSON.stringify(alpacaFixtureChart.bars)
  ) {
    fail("Alpaca chart history did not match the validated fixture");
  }
  assertNoSecret(JSON.stringify(alpacaChart), "Alpaca chart response");
  const alpacaSearch = await chartGet("/api/market/chart/symbols?query=spy");
  if (
    alpacaSearch.source !== "alpaca" ||
    alpacaSearch.venue !== "Alpaca" ||
    alpacaSearch.error !== null ||
    alpacaSearch.providers?.find((provider) => provider.id === "alpaca")?.state !==
      "ready" ||
    alpacaSearch.symbols?.[0]?.symbol !== "SPY" ||
    alpacaSearch.symbols?.[0]?.assetClass !== "us_etf" ||
    alpacaSearch.symbols?.[0]?.venue !== "Alpaca" ||
    alpacaSearch.symbols?.[0]?.precision !== 2 ||
    JSON.stringify(alpacaSearch.symbols?.[0]?.supportedTimeframes) !==
      JSON.stringify(["5m", "15m", "1h", "1d"])
  ) {
    fail("Alpaca symbol search did not return US ETF metadata");
  }
  assertNoSecret(JSON.stringify(alpacaSearch), "Alpaca symbol search response");
  const alpacaUnsupported = await fetchText(
    `${baseUrl}/api/market/chart/bars?symbol=AAPL&timeframe=4h&range=1M`,
    { headers: { cookie: activeCookie } },
  );
  if (
    alpacaUnsupported.status !== 400 ||
    parseJson(alpacaUnsupported.body, "Alpaca unsupported timeframe").error?.code !==
      "unsupported_timeframe"
  ) {
    fail("Alpaca unsupported timeframe did not return an explicit 400");
  }
  const alpacaStream = await openSseStream(
    `${baseUrl}/api/market/chart/stream?symbol=AAPL&timeframe=1h`,
    { cookie: activeCookie },
  );
  try {
    await alpacaStream.next(
      (block) =>
        block.includes("event: status") &&
        block.includes('"state":"live"') &&
        block.includes("Alpaca IEX 1h bars"),
    );
    await alpacaStream.next((block) => block.includes("event: bars"));
    await fixturePost("/__fixture/chart/tick", {
      symbol: "AAPL",
      granularity: 3600,
      close: "231.45",
    });
    await alpacaStream.next(
      (block) =>
        block.includes("event: bars") && block.includes("231.45"),
    );
    await fixturePost("/__fixture/state", { alpacaMode: "rate_limited" });
    const alpacaLimitedResponse = await fetchText(
      `${baseUrl}/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1W`,
      { headers: { cookie: activeCookie } },
    );
    if (
      alpacaLimitedResponse.status !== 429 ||
      parseJson(alpacaLimitedResponse.body, "Alpaca rate limit").error?.code !==
        "rate_limited" ||
      parseJson(alpacaLimitedResponse.body, "Alpaca rate limit").error
        ?.retryAfterSeconds !== 5
    ) {
      fail("Alpaca rate limit did not return an explicit 429 with Retry-After");
    }
    assertNoSecret(alpacaLimitedResponse.body, "Alpaca rate limit response");
    await alpacaStream.next(
      (block) => block.includes("event: status") && block.includes('"state":"stale"'),
    );
    await fixturePost("/__fixture/state", { alpacaMode: "malformed" });
    const alpacaMalformedResponse = await fetchText(
      `${baseUrl}/api/market/chart/bars?symbol=AAPL&timeframe=1h&range=1D`,
      { headers: { cookie: activeCookie } },
    );
    if (
      alpacaMalformedResponse.status !== 502 ||
      !alpacaMalformedResponse.body.includes("invalid_payload") ||
      alpacaMalformedResponse.body.includes("fixture-alpaca-payload-marker")
    ) {
      fail("Alpaca malformed payload was not rejected safely");
    }
    await fixturePost("/__fixture/state", { alpacaMode: "valid" });
    await alpacaStream.next(
      (block) =>
        block.includes("event: status") &&
        block.includes('"state":"live"') &&
        block.includes("error\":null"),
    );
  } finally {
    alpacaStream.close();
    await fixturePost("/__fixture/reset", {});
  }
  const noticesResponse = await fetchText(`${baseUrl}/third-party-notices.txt`);
  if (
    noticesResponse.status !== 200 ||
    !noticesResponse.body.includes("LuxAlgo") ||
    !noticesResponse.body.includes("ATTRIBUTION REQUIREMENT")
  ) {
    fail("Vela third-party attribution notice was not served");
  }
  const chartWorkspaceUnauth = await fetchText(
    `${baseUrl}/api/market/chart/workspace`,
  );
  if (chartWorkspaceUnauth.status !== 401) {
    fail("chart workspace endpoint was accessible without a session");
  }
  const chartWorkspaceEmpty = await fetchText(
    `${baseUrl}/api/market/chart/workspace`,
    { headers: { cookie: activeCookie } },
  );
  if (
    chartWorkspaceEmpty.status !== 200 ||
    parseJson(chartWorkspaceEmpty.body, "chart workspace empty").status !== "empty" ||
    parseJson(chartWorkspaceEmpty.body, "chart workspace empty").state !== null
  ) {
    fail("fresh chart workspace was not empty");
  }
  const chartWorkspaceIndicators = [
    { id: "ind-1", type: "sma", inputs: { length: 20 }, hidden: false },
  ];
  const chartWorkspaceCells = [
    {
      id: "cell-1",
      selection: { symbol: "BTC-USD", timeframe: "1h", rangePreset: "1M" },
      indicators: chartWorkspaceIndicators,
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
  const chartWorkspaceState = {
    schemaVersion: 2,
    layout: "single",
    activeCellId: "cell-1",
    cells: chartWorkspaceCells,
    selection: { symbol: "BTC-USD", timeframe: "1h", rangePreset: "1M" },
    panel: "data",
    indicators: chartWorkspaceIndicators,
    drawingsBySymbol: { "BTC-USD": { version: 1, drawings: [] } },
    drawingTools: { magnet: "weak", stay: false },
    watchlist: { selectedSymbol: "BTC-USD" },
  };
  const saveWorkspaceResponse = await fetchText(
    `${baseUrl}/api/market/chart/workspace`,
    {
      method: "PUT",
      headers: settingsHeaders,
      body: JSON.stringify(chartWorkspaceState),
    },
  );
  if (saveWorkspaceResponse.status !== 200) {
    fail(
      `chart workspace save failed with status ${saveWorkspaceResponse.status}`,
    );
  }
  const savedWorkspace = parseJson(
    saveWorkspaceResponse.body,
    "chart workspace save",
  );
  if (
    savedWorkspace.status !== "saved" ||
    JSON.stringify(savedWorkspace.state) !== JSON.stringify(chartWorkspaceState)
  ) {
    fail("chart workspace save did not return the validated state");
  }
  const loadedWorkspace = await chartGet("/api/market/chart/workspace");
  if (
    loadedWorkspace.status !== "ok" ||
    JSON.stringify(loadedWorkspace.state) !== JSON.stringify(chartWorkspaceState) ||
    typeof loadedWorkspace.updatedAt !== "string"
  ) {
    fail("chart workspace did not round-trip from Postgres");
  }
  if (
    psql(
      "SELECT count(*) FROM chart_workspaces WHERE schema_version = 2",
    ) !== "1" ||
    Number(
      psql(
        "SELECT count(*) FROM audit_events WHERE action = 'chart.workspace.saved'",
      ),
    ) !== 1
  ) {
    fail("chart workspace persistence and audit event were not recorded");
  }
  const savedLayoutDocument = {
    schemaVersion: 1,
    id: "layout-smoke-grid",
    name: "Smoke 2x2 grid",
    layout: "grid",
    activeCellId: "cell-2",
    cells: chartWorkspaceCells,
  };
  const layoutUnauth = await fetchText(`${baseUrl}/api/market/chart/layouts`);
  if (layoutUnauth.status !== 401) {
    fail("chart layouts endpoint was accessible without a session");
  }
  const savedLayoutResponse = await fetchText(
    `${baseUrl}/api/market/chart/layouts/${savedLayoutDocument.id}`,
    {
      method: "PUT",
      headers: settingsHeaders,
      body: JSON.stringify(savedLayoutDocument),
    },
  );
  if (savedLayoutResponse.status !== 200) {
    fail(
      `chart layout save failed with status ${savedLayoutResponse.status}`,
    );
  }
  const savedLayoutBody = parseJson(
    savedLayoutResponse.body,
    "chart layout save",
  );
  if (
    savedLayoutBody.status !== "saved" ||
    savedLayoutBody.layout?.id !== savedLayoutDocument.id ||
    savedLayoutBody.layout?.layout !== "grid" ||
    JSON.stringify(savedLayoutBody.layout?.cells) !==
      JSON.stringify(savedLayoutDocument.cells) ||
    typeof savedLayoutBody.layout?.createdAt !== "string" ||
    typeof savedLayoutBody.layout?.updatedAt !== "string"
  ) {
    fail("chart layout save did not return the validated saved layout");
  }
  const loadedLayouts = await chartGet("/api/market/chart/layouts");
  if (
    loadedLayouts.schemaVersion !== 1 ||
    loadedLayouts.invalidCount !== 0 ||
    !Array.isArray(loadedLayouts.layouts) ||
    loadedLayouts.layouts.length !== 1 ||
    loadedLayouts.layouts[0]?.id !== savedLayoutDocument.id ||
    loadedLayouts.layouts[0]?.name !== savedLayoutDocument.name
  ) {
    fail("saved chart layouts did not round-trip from Postgres");
  }
  if (
    psql("SELECT count(*) FROM chart_layouts WHERE schema_version = 1") !== "1" ||
    Number(
      psql(
        "SELECT count(*) FROM audit_events WHERE action = 'chart.layout.saved'",
      ),
    ) !== 1
  ) {
    fail("saved chart layout persistence and audit event were not recorded");
  }
  const emptyWatchlist = await marketGet("/api/market/watchlist");
  if (!Array.isArray(emptyWatchlist.items) || emptyWatchlist.items.length !== 0) {
    fail("fresh watchlist was not empty before adding a symbol");
  }
  const addWatchlistResponse = await fetchText(`${baseUrl}/api/market/watchlist`, {
    method: "POST",
    headers: settingsHeaders,
    body: JSON.stringify({ symbol: "BTC-USD" }),
  });
  if (addWatchlistResponse.status !== 201) {
    fail(`watchlist add failed with status ${addWatchlistResponse.status}`);
  }
  const addedWatchlist = parseJson(addWatchlistResponse.body, "watchlist add");
  const addedItem = addedWatchlist.items?.[0];
  if (
    addedItem?.symbol !== "BTC-USD" ||
    addedItem?.price !== "96123.45" ||
    addedItem?.changePercent !== "1.18" ||
    addedItem?.dayRangeLow !== "94500.00" ||
    addedItem?.dayRangeHigh !== "96500.00" ||
    addedItem?.source !== "coinbase" ||
    addedItem?.freshness !== "live" ||
    !Array.isArray(addedItem?.sparkline) ||
    addedItem.sparkline.length !== 25
  ) {
    fail("watchlist item did not match the validated Coinbase fixture");
  }
  if (psql("SELECT count(*) FROM watchlist_symbols WHERE symbol = 'BTC-USD'") !== "1") {
    fail("watchlist symbol was not persisted in Postgres");
  }
  const deleteWatchlistResponse = await fetchText(
    `${baseUrl}/api/market/watchlist/BTC-USD`,
    {
      method: "DELETE",
      headers: settingsBaseHeaders,
    },
  );
  if (deleteWatchlistResponse.status !== 200) {
    fail(`watchlist remove failed with status ${deleteWatchlistResponse.status}`);
  }
  const removedWatchlist = parseJson(deleteWatchlistResponse.body, "watchlist remove");
  if (!Array.isArray(removedWatchlist.items) || removedWatchlist.items.length !== 0) {
    fail("watchlist symbol was not removed");
  }
  if (psql("SELECT count(*) FROM watchlist_symbols") !== "0") {
    fail("watchlist removal did not delete the Postgres row");
  }
  for (const action of ["watchlist.symbol.added", "watchlist.symbol.removed"]) {
    if (
      Number(
        psql(`SELECT count(*) FROM audit_events WHERE action = '${action}'`),
      ) !== 1
    ) {
      fail(`audit log is missing ${action}`);
    }
  }

  const deletedLayoutResponse = await fetchText(
    `${baseUrl}/api/market/chart/layouts/${savedLayoutDocument.id}`,
    {
      method: "DELETE",
      headers: settingsBaseHeaders,
    },
  );
  if (deletedLayoutResponse.status !== 200) {
    fail(
      `chart layout delete failed with status ${deletedLayoutResponse.status}`,
    );
  }
  if (
    parseJson(deletedLayoutResponse.body, "chart layout delete").status !==
      "deleted"
  ) {
    fail("chart layout delete did not return a deleted response");
  }
  if (
    psql("SELECT count(*) FROM chart_layouts") !== "0" ||
    Number(
      psql(
        "SELECT count(*) FROM audit_events WHERE action = 'chart.layout.deleted'",
      ),
    ) !== 1
  ) {
    fail("saved chart layout deletion was not persisted or audited");
  }

  step("checking structured logs contain no secrets");
  const authToken = `Bearer smoke-${randomUUID()}`;
  const cookieValue = `session=smoke-${randomUUID()}`;
  await fetchText(`${baseUrl}/health`, {
    headers: { authorization: authToken, cookie: cookieValue },
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const appLogs = invoke("docker", ["logs", appId]);
  const workerLogs = invoke("docker", ["logs", workerId]);
  const combinedLogs = `${appLogs.stdout}\n${appLogs.stderr}\n${workerLogs.stdout}\n${workerLogs.stderr}`;
  const rawLoginToken = loginCookie.split("=")[1] ?? "";
  const rawNewLoginToken = newLoginCookie.split("=")[1] ?? "";
  for (const secret of [
    smokePassword,
    smokeSetupToken,
    smokeAdminPassword,
    smokeNewAdminPassword,
    rawLoginToken,
    rawNewLoginToken,
    typeof loginBody.csrfToken === "string" ? loginBody.csrfToken : "",
    typeof newLoginBody.csrfToken === "string" ? newLoginBody.csrfToken : "",
    providerKeyOne,
    providerKeyTwo,
    invalidProviderKey,
    alpacaApiKey,
    alpacaApiSecret,
    ...vaultKeyBase64Values,
    authToken,
    cookieValue,
    quotePayloadMarker,
  ]) {
    if (secret.length === 0) {
      continue;
    }
    if (combinedLogs.includes(secret)) {
      fail("secret-like value leaked into container logs");
    }
  }
  assertHealthyLogs(combinedLogs);

  step("checking clean shutdown and persistent Postgres volume");
  compose(["down", "--timeout", "15"]);
  const volumeName = `${projectName}_postgres_data`;
  const inspectedVolume = runOut("docker", [
    "volume",
    "inspect",
    "--format",
    "{{.Name}}",
    volumeName,
  ]);
  if (inspectedVolume !== volumeName) {
    fail("persistent Postgres volume is missing after shutdown");
  }

  step("restarting stack to confirm persisted job data");
  compose(["up", "-d", "--wait", "--wait-timeout", "180"], { timeout: 240_000 });
  await waitForHealth(baseUrl);
  const persisted = parseJson(
    composeOut([
      "exec",
      "-T",
      "app",
      "node",
      "packages/db/dist/cli.js",
      "job",
      enqueued.id,
    ]),
    "job",
  );
  if (persisted.status !== "succeeded" || persisted.result?.echoedMessage !== smokeMessage) {
    fail("job state did not persist across shutdown/restart");
  }
  const persistedSession = await fetchText(`${baseUrl}/api/auth/me`, {
    headers: { cookie: newLoginCookie },
  });
  if (persistedSession.status !== 200) {
    fail("Admin session did not persist across shutdown/restart");
  }
  const persistedSettingsResponse = await fetchText(
    `${baseUrl}/api/settings/providers`,
    { headers: { cookie: newLoginCookie } },
  );
  if (persistedSettingsResponse.status !== 200) {
    fail("provider settings did not persist across shutdown/restart");
  }
  const persistedSettings = parseJson(
    persistedSettingsResponse.body,
    "persisted provider settings",
  );
  if (
    persistedSettings.vault?.state !== "ready" ||
    persistedSettings.vault?.activeKeyVersion !== 2 ||
    persistedSettings.providers?.find((provider) => provider.id === "openai_compatible")
      ?.state !== "missing_credentials"
  ) {
    fail("provider settings state did not persist across shutdown/restart");
  }
  const persistedWorkspaceResponse = await fetchText(
    `${baseUrl}/api/market/chart/workspace`,
    { headers: { cookie: newLoginCookie } },
  );
  if (
    persistedWorkspaceResponse.status !== 200 ||
    parseJson(persistedWorkspaceResponse.body, "persisted chart workspace").status !==
      "ok" ||
    parseJson(persistedWorkspaceResponse.body, "persisted chart workspace").state
      ?.indicators?.[0]?.type !== "sma"
  ) {
    fail("chart workspace state did not persist across shutdown/restart");
  }
  const persistedLayoutsResponse = await fetchText(
    `${baseUrl}/api/market/chart/layouts`,
    { headers: { cookie: newLoginCookie } },
  );
  if (
    persistedLayoutsResponse.status !== 200 ||
    !Array.isArray(
      parseJson(persistedLayoutsResponse.body, "persisted chart layouts").layouts,
    )
  ) {
    fail("saved chart layouts endpoint failed after restart");
  }
  const persistedAuditCount = Number(psql("SELECT count(*) FROM audit_events"));
  if (persistedAuditCount < auditCountAfterMutationAttempts) {
    fail("audit log rows did not persist across shutdown/restart");
  }
  const setupClosedAfterRestart = await fetchText(`${baseUrl}/api/auth/setup`, {
    method: "POST",
    headers: mutationHeaders,
    body: JSON.stringify({
      setupToken: smokeSetupToken,
      email: smokeAdminEmail,
      password: smokeAdminPassword,
    }),
  });
  if (setupClosedAfterRestart.status !== 409) {
    fail("setup did not stay closed after restart");
  }
  compose(["down", "--timeout", "15"]);

  process.stdout.write(
    "compose-smoke: PASS (health, SPA, DB, migrations, vault/providers/audit, Coinbase quote feed/validation/stale/recovery, Alpaca BYOK chart history/search/stream/errors, chart workspace + saved layout persistence, chart stream live-update soak, macro regime fixture/score/gaps, optional PineTS add-on disabled by default and core image free of PineTS, queue/worker, caps, logs, shutdown, volume)\n",
  );
}

const providerFixture = await startProviderFixture();
try {
  await main(providerFixture);
} finally {
  providerFixture.server.closeAllConnections();
  await new Promise((resolve) => {
    providerFixture.server.close(() => resolve());
  });
}
