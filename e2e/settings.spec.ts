import { spawnSync, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const baseURL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const composeProject = process.env.E2E_COMPOSE_PROJECT ?? "chartheart-e2e";
const keyringPath = resolve(
  process.cwd(),
  process.env.E2E_VAULT_KEYRING_PATH ?? "secrets/vault_keyring.json",
);
const ADMIN_EMAIL = "operator@chartheart.test";
const ADMIN_PASSWORD = "chartheart-e2e-admin-password-25";
const MUTATION_HEADERS = {
  origin: baseURL,
  "sec-fetch-site": "same-origin",
};
const fixtureTokens: string[] = [];
let fixtureServer: Server | undefined;
let providerFixtureBaseUrl = "";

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

function psqlFails(query: string): boolean {
  const result = spawnSync(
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
      "-c",
      query,
    ]),
    { cwd: process.cwd(), encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  return result.status !== 0;
}

function containerLogs(): string {
  const result = spawnSync(
    "docker",
    composeArgs(["logs", "--no-color", "app", "worker"]),
    { cwd: process.cwd(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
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
  const workspaceHeading = page.getByRole("heading", {
    name: "Market Pulse",
    exact: true,
  });

  // Wait for the SPA to resolve its initial session request and redirect to
  // /setup, /login or render the authenticated workspace.
  await expect(setupHeading.or(loginHeading).or(workspaceHeading)).toBeVisible();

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
  await expect(workspaceHeading).toBeVisible();
}

async function openSettings(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(
    page.getByRole("heading", { name: "Provider settings", exact: true }),
  ).toBeVisible();
}

const E2E_RESET_SQL =
  "TRUNCATE sessions, admin_users, login_throttles, vault_secrets, provider_configs, audit_events CASCADE";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  psql(E2E_RESET_SQL);
  fixtureServer = createServer((request, response) => {
    if (
      request.method !== "GET" ||
      request.url?.split("?")[0] !== "/v1/models"
    ) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "not found" }));
      return;
    }
    const header = request.headers.authorization;
    const token =
      typeof header === "string" && header.startsWith("Bearer ")
        ? header.slice("Bearer ".length)
        : "";
    fixtureTokens.push(token);
    if (token.length === 0 || token.startsWith("invalid-")) {
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "invalid api key" } }));
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        object: "list",
        data: [{ id: "chartheart-e2e-fixture-model", object: "model" }],
      }),
    );
  });
  await new Promise<void>((resolveListen, reject) => {
    fixtureServer?.once("error", reject);
    fixtureServer?.listen(0, "0.0.0.0", () => resolveListen());
  });
  const address = fixtureServer.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("provider fixture did not bind a TCP port");
  }
  const gateway = execFileSync(
    "docker",
    [
      "network",
      "inspect",
      `${composeProject}_core`,
      "--format",
      "{{range .IPAM.Config}}{{.Gateway}}{{end}}",
    ],
    { cwd: process.cwd(), encoding: "utf8" },
  )
    .trim()
    .split(/\s+/)
    .find((entry) => entry.length > 0);
  if (gateway === undefined) {
    throw new Error("could not resolve the Compose network gateway for the provider fixture");
  }
  providerFixtureBaseUrl = `http://${gateway}:${address.port}/v1`;
});

test.beforeEach(() => {
  psql("DELETE FROM login_throttles");
});

test.afterAll(async () => {
  try {
    psql(E2E_RESET_SQL);
  } finally {
    if (fixtureServer !== undefined) {
      const server = fixtureServer;
      fixtureServer = undefined;
      server.closeAllConnections();
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      });
    }
  }
});

test("Admin saves, stores, tests, replaces and deletes provider credentials without secret leaks", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const secretOne = ["e2e", "provider", "key", randomUUID()].join("-");
  const secretTwo = ["e2e", "provider", "key", randomUUID()].join("-");
  const invalidSecret = ["invalid", randomUUID()].join("-");
  const allSecrets = [secretOne, secretTwo, invalidSecret];

  await loginThroughUi(page);
  await openSettings(page);

  const vaultReady = page
    .getByRole("status")
    .filter({ hasText: "Secret Vault ready" });
  await expect(vaultReady).toBeVisible();
  await expect(vaultReady).toContainText(/Active key version \d+/);
  const coinbaseCard = page.locator('[data-provider="coinbase"]');
  await expect(
    coinbaseCard.getByText("Keyless public", { exact: true }),
  ).toBeVisible();
  await expect(
    coinbaseCard.getByText("No API key or secret is required for this provider.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    coinbaseCard
      .getByText(
        "Public BTC-USD spot quote feeds Market Pulse; additional symbols arrive in M2.",
        { exact: true },
      )
      .first(),
  ).toBeVisible();
  await expect(
    coinbaseCard
      .getByText("Coinbase candle history adapter arrives in M2.", {
        exact: true,
      })
      .first(),
  ).toBeVisible();
  const alpacaCard = page.locator('[data-provider="alpaca"]');
  await expect(
    alpacaCard.getByText("Missing credentials", { exact: true }),
  ).toBeVisible();
  await expect(
    alpacaCard.getByText(
      "Alpaca API key ID and API secret are not configured.",
      { exact: true },
    ),
  ).toBeVisible();
  const card = page.locator('[data-provider="openai_compatible"]');
  await expect(
    card.getByText("Missing credentials", { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByText("OpenAI-compatible API key is not configured.", {
      exact: true,
    }),
  ).toBeVisible();

  await card
    .getByLabel("OpenAI-compatible Base URL", { exact: true })
    .fill(providerFixtureBaseUrl);
  await card
    .getByLabel("OpenAI-compatible API key", { exact: true })
    .fill(secretOne);
  const saveResponsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/openai_compatible/credentials") &&
      response.request().method() === "PUT",
  );
  await card
    .getByRole("button", { name: "Save credentials", exact: true })
    .click();
  const saveResponse = await saveResponsePromise;
  expect(saveResponse.status()).toBe(200);
  const saveBody = await saveResponse.text();
  expect(saveBody).toContain('"outcome":"created"');
  for (const secret of allSecrets) {
    expect(saveBody.includes(secret)).toBe(false);
  }
  await expect(
    card.getByText("Configured", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("OpenAI-compatible credentials saved.", { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByLabel("OpenAI-compatible API key", { exact: true }),
  ).toHaveValue("");
  expect((await page.content()).includes(secretOne)).toBe(false);

  const storedRows = JSON.parse(
    psql(
      "SELECT coalesce(json_agg(json_build_object('keyVersion', key_version, 'nonce', encode(nonce, 'base64'), 'ciphertext', encode(ciphertext, 'base64'), 'authTag', encode(auth_tag, 'base64'))), '[]'::json) FROM vault_secrets WHERE provider = 'openai_compatible'",
    ),
  ) as Array<{
    keyVersion: number;
    nonce: string;
    ciphertext: string;
    authTag: string;
  }>;
  expect(storedRows).toHaveLength(1);
  expect(storedRows[0]?.keyVersion).toBe(1);
  expect(Buffer.from(storedRows[0]?.nonce ?? "", "base64").length).toBe(12);
  expect(Buffer.from(storedRows[0]?.authTag ?? "", "base64").length).toBe(16);
  expect(
    Buffer.from(storedRows[0]?.ciphertext ?? "", "base64")
      .toString("utf8")
      .includes(secretOne),
  ).toBe(false);

  const testResponsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/openai_compatible/test") &&
      response.request().method() === "POST",
  );
  await card
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  const testResponse = await testResponsePromise;
  expect(testResponse.status()).toBe(200);
  const testBody = await testResponse.text();
  expect(testBody).toContain('"outcome":"success"');
  expect(testBody.includes(secretOne)).toBe(false);
  await expect(
    page.getByText("OpenAI-compatible connection test succeeded.", {
      exact: true,
    }),
  ).toBeVisible();
  expect(fixtureTokens.at(-1) === secretOne).toBe(true);

  const settingsResponse = await page.request.get(
    `${baseURL}/api/settings/providers`,
  );
  expect(settingsResponse.status()).toBe(200);
  const settingsText = await settingsResponse.text();
  expect(settingsText.includes(secretOne)).toBe(false);

  await card
    .getByLabel("OpenAI-compatible API key", { exact: true })
    .fill(secretTwo);
  const replaceResponsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/openai_compatible/credentials") &&
      response.request().method() === "PUT",
  );
  await card
    .getByRole("button", { name: "Replace credentials", exact: true })
    .click();
  const replaceResponse = await replaceResponsePromise;
  expect(replaceResponse.status()).toBe(200);
  const replaceBody = await replaceResponse.text();
  expect(replaceBody).toContain('"outcome":"replaced"');
  for (const secret of allSecrets) {
    expect(replaceBody.includes(secret)).toBe(false);
  }
  await expect(
    page.getByText("OpenAI-compatible credentials replaced.", { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByLabel("OpenAI-compatible API key", { exact: true }),
  ).toHaveValue("");
  expect((await page.content()).includes(secretTwo)).toBe(false);

  const replacedRows = JSON.parse(
    psql(
      "SELECT coalesce(json_agg(json_build_object('keyVersion', key_version, 'nonce', encode(nonce, 'base64'), 'ciphertext', encode(ciphertext, 'base64'), 'authTag', encode(auth_tag, 'base64'))), '[]'::json) FROM vault_secrets WHERE provider = 'openai_compatible'",
    ),
  ) as Array<{
    keyVersion: number;
    nonce: string;
    ciphertext: string;
    authTag: string;
  }>;
  expect(replacedRows).toHaveLength(1);
  expect(replacedRows[0]?.ciphertext === storedRows[0]?.ciphertext).toBe(false);
  expect(replacedRows[0]?.nonce === storedRows[0]?.nonce).toBe(false);

  const retestResponsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/openai_compatible/test") &&
      response.request().method() === "POST",
  );
  await card
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  const retestResponse = await retestResponsePromise;
  expect(retestResponse.status()).toBe(200);
  expect(await retestResponse.text()).toContain('"outcome":"success"');
  expect(fixtureTokens.at(-1) === secretTwo).toBe(true);

  await card
    .getByLabel("OpenAI-compatible API key", { exact: true })
    .fill(invalidSecret);
  const invalidReplacePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/openai_compatible/credentials") &&
      response.request().method() === "PUT",
  );
  await card
    .getByRole("button", { name: "Replace credentials", exact: true })
    .click();
  expect((await invalidReplacePromise).status()).toBe(200);
  const invalidTestPromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/openai_compatible/test") &&
      response.request().method() === "POST",
  );
  await card
    .getByRole("button", { name: "Test connection", exact: true })
    .click();
  const invalidTestResponse = await invalidTestPromise;
  expect(invalidTestResponse.status()).toBe(200);
  const invalidTestText = await invalidTestResponse.text();
  expect(invalidTestText).toContain('"outcome":"failed"');
  expect(invalidTestText).toContain('"reason":"invalid_credentials"');
  expect(invalidTestText.includes(invalidSecret)).toBe(false);
  await expect(
    page.getByRole("alert").filter({ hasText: /connection test failed/ }),
  ).toBeVisible();
  await expect(
    card.getByText(
      /Last connection test failed: the provider rejected the credentials/,
    ),
  ).toBeVisible();
  await expect(
    card.getByText(
      "Last connection test failed: The provider rejected the credentials.",
      { exact: true },
    ),
  ).toBeVisible();
  expect(fixtureTokens.at(-1) === invalidSecret).toBe(true);

  await card
    .getByLabel("OpenAI-compatible API key", { exact: true })
    .fill(secretTwo);
  const restoreResponsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/openai_compatible/credentials") &&
      response.request().method() === "PUT",
  );
  await card
    .getByRole("button", { name: "Replace credentials", exact: true })
    .click();
  expect((await restoreResponsePromise).status()).toBe(200);
  await expect(
    page.getByText("OpenAI-compatible credentials replaced.", { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByText("Configured", { exact: true }),
  ).toBeVisible();

  const deleteResponsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/settings/providers/openai_compatible/credentials") &&
      response.request().method() === "DELETE",
  );
  await card
    .getByRole("button", { name: "Delete credentials", exact: true })
    .click();
  const deleteResponse = await deleteResponsePromise;
  expect(deleteResponse.status()).toBe(200);
  const deleteBody = await deleteResponse.text();
  expect(deleteBody).toContain('"outcome":"deleted"');
  for (const secret of allSecrets) {
    expect(deleteBody.includes(secret)).toBe(false);
  }
  await expect(
    card.getByText("Missing credentials", { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByRole("button", { name: "Delete credentials", exact: true }),
  ).toHaveCount(0);
  await expect(
    card.getByRole("button", { name: "Test connection", exact: true }),
  ).toBeDisabled();
  expect(Number(psql("SELECT count(*) FROM vault_secrets"))).toBe(0);
  expect(psql("SELECT count(*) FROM provider_configs WHERE provider = 'openai_compatible'")).toBe("1");

  const auditRows = JSON.parse(
    psql(
      "SELECT coalesce(json_agg(json_build_object('actor', actor, 'action', action, 'provider', provider, 'outcome', outcome, 'metadata', metadata) ORDER BY occurred_at, id), '[]'::json) FROM audit_events",
    ),
  ) as Array<{
    actor: string;
    action: string;
    provider: string | null;
    outcome: string;
    metadata: Record<string, unknown>;
  }>;
  const auditSummaries = new Set(
    auditRows.map((row) => `${row.action}:${row.outcome}`),
  );
  for (const expected of [
    "provider.credentials.saved:created",
    "provider.credentials.saved:replaced",
    "provider.connection.tested:success",
    "provider.connection.tested:failed",
    "provider.credentials.deleted:deleted",
  ]) {
    expect(auditSummaries.has(expected)).toBe(true);
  }
  for (const row of auditRows) {
    expect(row.actor).toBe(`admin:${ADMIN_EMAIL}`);
  }
  const auditText = JSON.stringify(auditRows);
  for (const secret of allSecrets) {
    expect(auditText.includes(secret)).toBe(false);
  }
  expect(psqlFails("UPDATE audit_events SET outcome = 'tampered'")).toBe(true);
  expect(psqlFails("DELETE FROM audit_events")).toBe(true);
  const auditCount = Number(psql("SELECT count(*) FROM audit_events"));
  expect(auditCount).toBeGreaterThanOrEqual(auditRows.length);

  const keyringText = readFileSync(keyringPath, "utf8");
  const keyring = JSON.parse(keyringText) as {
    keys?: Record<string, string>;
  };
  const logs = containerLogs();
  for (const secret of [
    ...allSecrets,
    ...Object.values(keyring.keys ?? {}),
  ]) {
    expect(secret.length > 0).toBe(true);
    expect(logs.includes(secret)).toBe(false);
  }
});

test("locked vault shows a clear Admin message and blocks provider operations", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const originalKeyring = readFileSync(keyringPath, "utf8");
  writeFileSync(keyringPath, "{invalid-e2e-keyring", "utf8");
  try {
    await loginThroughUi(page);
    await openSettings(page);

    const lockedAlert = page
      .getByRole("alert")
      .filter({ hasText: "Secret Vault is locked" });
    await expect(lockedAlert).toBeVisible();
    await expect(lockedAlert).toContainText("Secret Vault locked");
    await expect(lockedAlert).toContainText(
      "the vault keyring file is invalid",
    );
    const card = page.locator('[data-provider="openai_compatible"]');
    await expect(
      card.getByText("Vault locked", { exact: true }),
    ).toBeVisible();
    await expect(
      card.getByLabel("OpenAI-compatible Base URL", { exact: true }),
    ).toBeDisabled();
    await expect(
      card.getByLabel("OpenAI-compatible API key", { exact: true }),
    ).toBeDisabled();
    await expect(
      card.getByRole("button", { name: "Save credentials", exact: true }),
    ).toBeDisabled();
    await expect(
      card.getByRole("button", { name: "Test connection", exact: true }),
    ).toBeDisabled();

    const sessionResponse = await page.request.get(`${baseURL}/api/auth/session`);
    expect(sessionResponse.status()).toBe(200);
    const sessionBody = (await sessionResponse.json()) as { csrfToken?: string };
    const csrfToken = sessionBody.csrfToken;
    if (typeof csrfToken !== "string" || csrfToken.length < 20) {
      throw new Error("settings E2E session is missing a CSRF token");
    }
    const headers = {
      ...MUTATION_HEADERS,
      "x-csrf-token": csrfToken,
    };
    const lockedSecret = ["e2e", "locked", "secret", randomUUID()].join("-");
    const lockedSave = await page.request.put(
      `${baseURL}/api/settings/providers/openai_compatible/credentials`,
      {
        headers,
        data: {
          credentials: { api_key: lockedSecret },
          config: { base_url: providerFixtureBaseUrl },
        },
      },
    );
    expect(lockedSave.status()).toBe(423);
    const lockedSaveText = await lockedSave.text();
    expect(lockedSaveText).toContain("vault_locked");
    expect(lockedSaveText.includes(lockedSecret)).toBe(false);

    const tokensBeforeLockedTest = fixtureTokens.length;
    const lockedTest = await page.request.post(
      `${baseURL}/api/settings/providers/openai_compatible/test`,
      { headers, data: {} },
    );
    expect(lockedTest.status()).toBe(423);
    expect((await lockedTest.text()).includes("vault_locked")).toBe(true);
    expect(fixtureTokens.length).toBe(tokensBeforeLockedTest);
    expect(psql("SELECT count(*) FROM vault_secrets")).toBe("0");

    const lockedAudit = JSON.parse(
      psql(
        "SELECT coalesce(json_agg(json_build_object('action', action, 'outcome', outcome, 'metadata', metadata)), '[]'::json) FROM audit_events WHERE action = 'vault.locked_denied'",
      ),
    ) as Array<{ action: string; outcome: string; metadata: Record<string, unknown> }>;
    expect(lockedAudit.length).toBeGreaterThanOrEqual(2);
    for (const row of lockedAudit) {
      expect(row.outcome).toBe("denied");
      expect(row.metadata.reason).toBe("keyring_invalid");
    }

    const health = await page.request.get(`${baseURL}/health`);
    expect(health.status()).toBe(200);
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Market Pulse", exact: true }),
    ).toBeVisible();
  } finally {
    writeFileSync(keyringPath, originalKeyring, "utf8");
  }

  await page.goto("/settings");
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Secret Vault ready" }),
  ).toBeVisible();
});
