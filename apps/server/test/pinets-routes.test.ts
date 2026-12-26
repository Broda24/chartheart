import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger, type DestinationStream } from "@chartheart/shared";
import { buildServer } from "@chartheart/server";
import {
  createMemoryAuthStore,
  TEST_ORIGIN,
  testAuthConfig,
} from "./support/auth-fixtures.js";
import {
  createMemoryAuditStore,
  createMemorySecretVaultStore,
} from "./support/settings-fixtures.js";

const ADMIN_EMAIL = "operator-pinets@example.test";
const ADMIN_PASSWORD = "correct-horse-battery-pinets";
const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};

interface RecordedRequest {
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

interface AddonFixture {
  readonly server: Server;
  readonly baseUrl: string;
  readonly requests: RecordedRequest[];
}

const cleanups: Array<() => Promise<void>> = [];
let app: FastifyInstance | undefined;

async function startAddonFixture(): Promise<AddonFixture> {
  const requests: RecordedRequest[] = [];
  const server = createServer((request, response) => {
    const url = request.url ?? "/";
    requests.push({ url, headers: request.headers });
    if (url === "/index.html") {
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "set-cookie": "upstream_session=must-not-forward",
        "x-upstream-internal": "must-not-forward",
      });
      response.end("<!doctype html><title>PineTS preview</title>");
      return;
    }
    if (url === "/assets/app.js") {
      response.writeHead(200, { "content-type": "application/javascript" });
      response.end("console.log('pine preview');");
      return;
    }
    if (url === "/pine-worker.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end("self.postMessage('ok');");
      return;
    }
    if (url === "/LICENSE" || url === "/NOTICE") {
      response.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      response.end(url === "/LICENSE" ? "GNU AFFERO GENERAL PUBLIC LICENSE" : "AGPL NOTICE");
      return;
    }
    if (url === "/slow.txt") {
      const timer = setTimeout(() => {
        if (!response.destroyed) {
          response.writeHead(200, { "content-type": "text/plain" });
          response.end("late response");
        }
      }, 300);
      timer.unref();
      return;
    }
    if (url === "/slow-body.txt") {
      response.writeHead(200, { "content-type": "text/plain" });
      response.write("partial body");
      const timer = setTimeout(() => {
        if (!response.destroyed) {
          response.end("late body");
        }
      }, 300);
      timer.unref();
      return;
    }
    if (url === "/big.txt") {
      const body = Buffer.alloc(8_192, 65);
      response.writeHead(200, {
        "content-type": "text/plain",
        "content-length": String(body.length),
      });
      response.end(body);
      return;
    }
    if (url === "/redirect.txt") {
      response.writeHead(302, { location: "https://example.invalid/other" });
      response.end();
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  const fixture: AddonFixture = {
    server,
    baseUrl: `http://127.0.0.1:${String(address.port)}`,
    requests,
  };
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  return fixture;
}

async function createApp(options: {
  readonly addonUrl?: string;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly logs?: string[];
} = {}): Promise<{ readonly app: FastifyInstance; readonly cookie: string }> {
  const destination: DestinationStream = {
    write(line: string): void {
      options.logs?.push(line);
    },
  };
  const logger = createLogger({ level: "warn", destination });
  const authConfig = testAuthConfig();
  const clock = () => new Date("2026-12-25T10:00:00.000Z");
  const instance = buildServer({
    authStore: createMemoryAuthStore(),
    authConfig,
    vaultStore: createMemorySecretVaultStore(),
    auditStore: createMemoryAuditStore(),
    clock,
    logger,
    databaseCheck: () => Promise.resolve(true),
    ...(options.addonUrl === undefined
      ? {}
      : { pinetsAddonUrl: options.addonUrl }),
    ...(options.timeoutMs === undefined
      ? {}
      : { pinetsAddonTimeoutMs: options.timeoutMs }),
    ...(options.maxBytes === undefined
      ? {}
      : { pinetsAddonMaxBytes: options.maxBytes }),
  });
  const setup = await instance.inject({
    method: "POST",
    url: "/api/auth/setup",
    headers: MUTATION_HEADERS,
    payload: {
      setupToken: "test-setup-token-0123456789",
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
    },
  });
  expect(setup.statusCode).toBe(201);
  const login = await instance.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: MUTATION_HEADERS,
    payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(login.statusCode).toBe(200);
  const cookie = String(login.headers["set-cookie"] ?? "").split(";")[0] ?? "";
  cleanups.push(async () => {
    await instance.close();
  });
  return { app: instance, cookie };
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
  app = undefined;
});

describe("optional PineTS add-on status and proxy routes", () => {
  it("reports disabled by default and rejects proxy requests while disabled", async () => {
    const harness = await createApp();
    app = harness.app;

    const unauthenticatedStatus = await app.inject({
      method: "GET",
      url: "/api/market/chart/pinets/status",
    });
    expect(unauthenticatedStatus.statusCode).toBe(401);

    const status = await app.inject({
      method: "GET",
      url: "/api/market/chart/pinets/status",
      headers: { cookie: harness.cookie },
    });
    expect(status.statusCode).toBe(200);
    expect(status.headers["cache-control"]).toBe("no-store");
    expect(status.json()).toMatchObject({
      status: "disabled",
      enabled: false,
      addon: "pinets",
      license: "AGPL-3.0-only",
      engine: "PineWorkerEngine",
      workerMode: "self-hosted",
      previewOnly: true,
      previewUrl: null,
      workerUrl: null,
      sourceUrl: null,
      version: null,
    });
    expect(status.body).not.toContain("secret");

    const unauthenticatedProxy = await app.inject({
      method: "GET",
      url: "/pinets-addon/index.html",
    });
    expect(unauthenticatedProxy.statusCode).toBe(401);
    expect(unauthenticatedProxy.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(unauthenticatedProxy.headers["content-security-policy"]).toContain(
      "worker-src 'self'",
    );

    const disabledProxy = await app.inject({
      method: "GET",
      url: "/pinets-addon/index.html",
      headers: { cookie: harness.cookie },
    });
    expect(disabledProxy.statusCode).toBe(404);
    expect(disabledProxy.json()).toMatchObject({
      error: { code: "pinets_addon_disabled" },
    });
  });

  it("exposes enabled status metadata and proxies static assets with strict headers and stripped request credentials", async () => {
    const fixture = await startAddonFixture();
    const harness = await createApp({ addonUrl: fixture.baseUrl });
    app = harness.app;

    const status = await app.inject({
      method: "GET",
      url: "/api/market/chart/pinets/status",
      headers: { cookie: harness.cookie },
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({
      status: "enabled",
      enabled: true,
      addon: "pinets",
      license: "AGPL-3.0-only",
      engine: "PineWorkerEngine",
      workerMode: "self-hosted",
      previewOnly: true,
      previewUrl: "/pinets-addon/index.html",
      workerUrl: "/pinets-addon/pine-worker.js",
      sourceUrl: "https://github.com/Broda24/chartheart/tree/v0.4.0/addons/pinets",
      version: "0.4.0",
    });

    const index = await app.inject({
      method: "GET",
      url: "/pinets-addon/index.html?symbol=BTC-USD&timeframe=1h&range=1M&theme=dark",
      headers: {
        cookie: harness.cookie,
        authorization: "Bearer synthetic-must-not-forward",
        "x-csrf-token": "synthetic-csrf-must-not-forward",
        "x-forwarded-for": "203.0.113.9",
        "x-secret-header": "synthetic-must-not-forward",
      },
    });
    expect(index.statusCode).toBe(200);
    expect(index.body).toContain("PineTS preview");
    expect(index.headers["content-type"]).toContain("text/html");
    expect(index.headers["cache-control"]).toBe("no-store");
    expect(index.headers["x-content-type-options"]).toBe("nosniff");
    expect(index.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(index.headers["referrer-policy"]).toBe("no-referrer");
    expect(index.headers["set-cookie"]).toBeUndefined();
    expect(index.headers["x-upstream-internal"]).toBeUndefined();
    const csp = String(index.headers["content-security-policy"] ?? "");
    for (const directive of [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "connect-src 'self'",
      "worker-src 'self'",
      "frame-ancestors 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "object-src 'none'",
    ]) {
      expect(csp).toContain(directive);
    }
    expect(csp).not.toContain("unsafe-eval");
    const forwarded = fixture.requests.at(-1);
    expect(forwarded?.url).toBe("/index.html");
    expect(forwarded?.headers.cookie).toBeUndefined();
    expect(forwarded?.headers.authorization).toBeUndefined();
    expect(forwarded?.headers["x-csrf-token"]).toBeUndefined();
    expect(forwarded?.headers["x-forwarded-for"]).toBeUndefined();
    expect(forwarded?.headers["x-secret-header"]).toBeUndefined();
    expect(forwarded?.headers["accept-encoding"]).toBe("identity");

    const worker = await app.inject({
      method: "GET",
      url: "/pinets-addon/pine-worker.js",
      headers: { cookie: harness.cookie },
    });
    expect(worker.statusCode).toBe(200);
    expect(worker.headers["content-type"]).toContain("javascript");
    const workerCsp = String(worker.headers["content-security-policy"] ?? "");
    expect(workerCsp).toContain("default-src 'none'");
    expect(workerCsp).toContain("script-src 'self' 'unsafe-eval'");
    expect(workerCsp).toContain("connect-src 'none'");
    expect(workerCsp).toContain("worker-src 'none'");
    expect(workerCsp).not.toContain("connect-src 'self'");
    expect(worker.body).toContain("postMessage");

    const license = await app.inject({
      method: "GET",
      url: "/pinets-addon/LICENSE",
      headers: { cookie: harness.cookie },
    });
    expect(license.statusCode).toBe(200);
    expect(license.headers["content-type"]).toContain("text/plain");
    expect(license.body).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
  });

  it("blocks traversal, denied internal paths, methods, redirects and missing upstream files", async () => {
    const fixture = await startAddonFixture();
    const harness = await createApp({ addonUrl: fixture.baseUrl });
    app = harness.app;
    const before = fixture.requests.length;

    for (const url of [
      "/pinets-addon/..%2fsecret",
      "/pinets-addon/%2e%2e%2fsecret",
      "/pinets-addon/assets/..%2fsecret",
      "/pinets-addon/assets/%2e%2e%2fpackage.json",
      "/pinets-addon/assets/..%5csecret",
      "/pinets-addon//etc/passwd",
      "/pinets-addon/package.json",
      "/pinets-addon/package-lock.json",
      "/pinets-addon/server.mjs",
      "/pinets-addon/health",
      "/pinets-addon/scripts/build-worker.mjs",
      "/pinets-addon/src/main.ts",
    ]) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { cookie: harness.cookie },
      });
      expect([400, 404], url).toContain(response.statusCode);
    }
    expect(fixture.requests.length).toBe(before);

    const missing = await app.inject({
      method: "GET",
      url: "/pinets-addon/missing.html",
      headers: { cookie: harness.cookie },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: "pinets_addon_not_found" } });

    const redirect = await app.inject({
      method: "GET",
      url: "/pinets-addon/redirect.txt",
      headers: { cookie: harness.cookie },
    });
    expect(redirect.statusCode).toBe(502);
    expect(redirect.json()).toMatchObject({ error: { code: "pinets_addon_unreachable" } });

    const beforePost = fixture.requests.length;
    const post = await app.inject({
      method: "POST",
      url: "/pinets-addon/index.html",
      headers: { cookie: harness.cookie },
      payload: {},
    });
    expect([404, 405]).toContain(post.statusCode);
    expect(fixture.requests.length).toBe(beforePost);
  });

  it("fails closed on upstream timeouts, oversized responses and unreachable services without leaking secrets", async () => {
    const fixture = await startAddonFixture();
    const logs: string[] = [];
    const harness = await createApp({
      addonUrl: fixture.baseUrl,
      timeoutMs: 80,
      maxBytes: 1_024,
      logs,
    });
    app = harness.app;

    const slow = await app.inject({
      method: "GET",
      url: "/pinets-addon/slow.txt",
      headers: { cookie: harness.cookie },
    });
    expect(slow.statusCode).toBe(504);
    expect(slow.json()).toMatchObject({ error: { code: "pinets_addon_timeout" } });

    const slowBody = await app.inject({
      method: "GET",
      url: "/pinets-addon/slow-body.txt",
      headers: { cookie: harness.cookie },
    });
    expect(slowBody.statusCode).toBe(504);
    expect(slowBody.json()).toMatchObject({ error: { code: "pinets_addon_timeout" } });

    const big = await app.inject({
      method: "GET",
      url: "/pinets-addon/big.txt",
      headers: { cookie: harness.cookie },
    });
    expect(big.statusCode).toBe(502);
    expect(big.json()).toMatchObject({
      error: { code: "pinets_addon_response_too_large" },
    });
    expect(big.body).not.toContain("AAAA");

    const unreachable = await createApp({
      addonUrl: "http://127.0.0.1:1",
      timeoutMs: 150,
      logs,
    });
    const failed = await unreachable.app.inject({
      method: "GET",
      url: "/pinets-addon/index.html",
      headers: { cookie: unreachable.cookie },
    });
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toMatchObject({ error: { code: "pinets_addon_unreachable" } });

    const logText = logs.join("\n");
    expect(logText).not.toContain("synthetic-must-not-forward");
    expect(logText).not.toContain("upstream_session");
    for (const line of logs) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      expect(parsed.service).toBe("app");
    }
  });
});
