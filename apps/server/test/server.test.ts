import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  REDACT_CENSOR,
  createLogger,
  healthResponseSchema,
  type DestinationStream,
} from "@chartheart/shared";
import { buildServer } from "@chartheart/server";
import { createMemoryAuthStore, testAuthConfig } from "./support/auth-fixtures.js";
import {
  createMemoryAuditStore,
  createMemorySecretVaultStore,
} from "./support/settings-fixtures.js";

const tempDirs: string[] = [];
let app: FastifyInstance | undefined;

interface LogCapture {
  readonly lines: string[];
  readonly destination: DestinationStream;
}

function captureLogs(): LogCapture {
  const lines: string[] = [];
  return {
    lines,
    destination: {
      write(line: string): void {
        lines.push(line);
      },
    },
  };
}

function makeWebDist(): string {
  const dir = mkdtempSync(join(tmpdir(), "chartheart-web-dist-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(
    join(dir, "index.html"),
    '<!doctype html><html><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>',
    "utf8",
  );
  writeFileSync(join(dir, "assets", "app.js"), "console.log('chartheart shell');\n", "utf8");
  return dir;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Fastify app health endpoint", () => {
  it("reports API and database status when healthy with a deterministic timestamp", async () => {
    app = buildServer({
      authStore: createMemoryAuthStore(),
      vaultStore: createMemorySecretVaultStore(),
      auditStore: createMemoryAuditStore(),
      authConfig: testAuthConfig(),
      databaseCheck: () => Promise.resolve(true),
      clock: () => new Date("2026-12-25T10:00:00.000Z"),
      logger: createLogger({ level: "silent" }),
    });

    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    const body = healthResponseSchema.parse(response.json());
    expect(body).toEqual({
      status: "ok",
      service: "app",
      app: "Chartheart",
      checks: { api: "ok", database: "ok" },
      timestamp: "2026-12-25T10:00:00.000Z",
    });
  });

  it("returns 503 degraded when the database check fails or returns false", async () => {
    app = buildServer({
      authStore: createMemoryAuthStore(),
      vaultStore: createMemorySecretVaultStore(),
      auditStore: createMemoryAuditStore(),
      authConfig: testAuthConfig(),
      databaseCheck: () => Promise.resolve(false),
      clock: () => new Date("2026-12-25T10:00:00.000Z"),
      logger: createLogger({ level: "silent" }),
    });

    const response = await app.inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(503);
    expect(healthResponseSchema.parse(response.json())).toEqual({
      status: "degraded",
      service: "app",
      app: "Chartheart",
      checks: { api: "ok", database: "unavailable" },
      timestamp: "2026-12-25T10:00:00.000Z",
    });
  });

  it("does not leak database error details into responses or logs", async () => {
    const capture = captureLogs();
    const databaseSecret = ["postgres", "://", "user", ":", "synthetic-db-secret", "@postgres/app"].join("");
    app = buildServer({
      authStore: createMemoryAuthStore(),
      vaultStore: createMemorySecretVaultStore(),
      auditStore: createMemoryAuditStore(),
      authConfig: testAuthConfig(),
      databaseCheck: () => {
        const error = new Error(
          `connection failed for ${databaseSecret}`,
        ) as Error & { code?: string };
        error.code = "ECONNREFUSED";
        return Promise.reject(error);
      },
      logger: createLogger({ level: "error", destination: capture.destination }),
    });

    const response = await app.inject({ method: "GET", url: "/health" });
    const output = `${response.body}\n${capture.lines.join("\n")}`;

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      status: "degraded",
      checks: { database: "unavailable" },
    });
    expect(output).not.toContain(databaseSecret);
    expect(output).not.toContain("synthetic-db-secret");
    expect(capture.lines.length).toBeGreaterThan(0);
    const logged = JSON.parse(capture.lines[0] ?? "{}") as Record<string, unknown>;
    expect(logged).toMatchObject({
      service: "app",
      errorName: "Error",
      errorCode: "ECONNREFUSED",
      msg: "database health check failed",
    });
  });
});

describe("SPA static shell and request boundaries", () => {
  it("serves the built index shell, static assets and SPA fallback routes", async () => {
    const webDistDir = makeWebDist();
    app = buildServer({
      authStore: createMemoryAuthStore(),
      vaultStore: createMemorySecretVaultStore(),
      auditStore: createMemoryAuditStore(),
      authConfig: testAuthConfig(),
      databaseCheck: () => Promise.resolve(true),
      webDistDir,
      logger: createLogger({ level: "silent" }),
    });

    const index = await app.inject({ method: "GET", url: "/" });
    expect(index.statusCode).toBe(200);
    expect(index.headers["content-type"]).toContain("text/html");
    expect(index.body).toContain('<div id="root"></div>');
    expect(index.body).toContain("/assets/app.js");

    const asset = await app.inject({ method: "GET", url: "/assets/app.js" });
    expect(asset.statusCode).toBe(200);
    expect(asset.body).toContain("chartheart shell");

    const spaRoute = await app.inject({
      method: "GET",
      url: "/charts?symbol=BTC-USD",
      headers: { accept: "text/html" },
    });
    expect(spaRoute.statusCode).toBe(200);
    expect(spaRoute.headers["content-type"]).toContain("text/html");
    expect(spaRoute.body).toContain('<div id="root"></div>');

    const missingAsset = await app.inject({ method: "GET", url: "/assets/missing.js" });
    expect(missingAsset.statusCode).toBe(404);
  });

  it("returns JSON 404s for API routes and keeps health JSON", async () => {
    app = buildServer({
      authStore: createMemoryAuthStore(),
      vaultStore: createMemorySecretVaultStore(),
      auditStore: createMemoryAuditStore(),
      authConfig: testAuthConfig(),
      databaseCheck: () => Promise.resolve(true),
      webDistDir: makeWebDist(),
      logger: createLogger({ level: "silent" }),
    });

    const apiMissing = await app.inject({ method: "GET", url: "/api/unknown" });
    expect(apiMissing.statusCode).toBe(404);
    expect(apiMissing.json()).toEqual({
      error: { code: "not_found", message: "Route not found" },
    });

    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
    expect(health.headers["content-type"]).toContain("application/json");
  });

  it("logs JSON request records without leaking synthetic authorization headers", async () => {
    const capture = captureLogs();
    const authorizationSecret = ["Bearer", "synthetic", "header", "token"].join(" ");
    app = buildServer({
      authStore: createMemoryAuthStore(),
      vaultStore: createMemorySecretVaultStore(),
      auditStore: createMemoryAuditStore(),
      authConfig: testAuthConfig(),
      databaseCheck: () => Promise.resolve(true),
      webDistDir: makeWebDist(),
      logger: createLogger({ level: "info", destination: capture.destination }),
    });

    const response = await app.inject({
      method: "GET",
      url: "/health",
      headers: {
        authorization: authorizationSecret,
        cookie: ["session", "synthetic-cookie"].join("="),
      },
    });

    expect(response.statusCode).toBe(200);
    const cookieSecret = ["session", "synthetic-cookie"].join("=");
    const passwordSecret = ["synthetic", "password"].join("-");
    app.log.info(
      {
        headers: {
          authorization: authorizationSecret,
          cookie: cookieSecret,
        },
        password: passwordSecret,
        credentials: { token: authorizationSecret },
      },
      "redaction probe",
    );
    const output = capture.lines.join("\n");
    expect(output).not.toContain(authorizationSecret);
    expect(output).not.toContain("synthetic-cookie");
    expect(output).not.toContain(passwordSecret);
    expect(output).toContain(REDACT_CENSOR);
    expect(capture.lines.length).toBeGreaterThan(0);
    for (const line of capture.lines) {
      expect(() => JSON.parse(line) as unknown).not.toThrow();
    }
  });
});
