#!/usr/bin/env node
/**
 * End-to-end smoke check for the Chartheart Compose core.
 *
 * Requires a Docker host (GitHub Actions ubuntu-latest or a developer machine
 * with Docker). It builds the core image, starts app + worker + postgres,
 * verifies health/SPA/DB/queue/logging/resource caps and clean shutdown, then
 * verifies the Postgres volume survives a restart.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const composeFile = fileURLToPath(new URL("../compose.yaml", import.meta.url));
const projectName = process.env.COMPOSE_PROJECT_NAME ?? "chartheart-smoke";
const smokeUser = "chartheart_smoke";
const smokeDb = "chartheart_smoke";
const smokePassword = ["chartheart", "smoke", "placeholder"].join("-");
const smokeSetupToken = `smoke-setup-${randomUUID()}-${randomUUID()}`;
const smokeAdminPassword = ["chartheart", "smoke", "admin", "password", "123"].join("-");
const smokeNewAdminPassword = ["chartheart", "smoke", "new", "password", "456"].join("-");
const smokeAdminEmail = "smoke-operator@chartheart.invalid";
const hostPort = process.env.CHARTHEART_SMOKE_PORT ?? "3000";

const composeEnv = {
  ...process.env,
  COMPOSE_PROJECT_NAME: projectName,
  CHARTHEART_PORT: hostPort,
  POSTGRES_USER: smokeUser,
  POSTGRES_DB: smokeDb,
  POSTGRES_PASSWORD: smokePassword,
  WORKER_ID: "smoke-worker",
  LOG_LEVEL: "info",
  CHARTHEART_SETUP_TOKEN: smokeSetupToken,
  CHARTHEART_PUBLIC_ORIGIN: `http://127.0.0.1:${hostPort}`,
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

function compose(args, options = {}) {
  return invoke(
    "docker",
    ["compose", "-f", composeFile, "-p", projectName, ...args],
    { ...options, env: composeEnv },
  );
}

function composeOut(args, options = {}) {
  return compose(args, options).stdout.trim();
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

async function main() {
  step("building core image");
  compose(["build"], { timeout: 600_000 });

  step("starting app, worker and postgres");
  compose(["up", "-d", "--wait", "--wait-timeout", "180"], { timeout: 240_000 });

  const postgresId = containerId("postgres");
  const appId = containerId("app");
  const workerId = containerId("worker");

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
  if (typeof loginBody.csrfToken !== "string" || loginBody.csrfToken.length < 20) {
    fail("login response did not include a CSRF token");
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
  if (!Number.isFinite(migrationCount) || migrationCount < 4) {
    fail("expected expand and contract migrations to be recorded");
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
    authToken,
    cookieValue,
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
    "compose-smoke: PASS (health, SPA, DB, migrations, queue/worker, caps, logs, shutdown, volume)\n",
  );
}

await main();
