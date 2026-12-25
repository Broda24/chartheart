import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  createLogger,
  hashSessionToken,
  SESSION_COOKIE_NAME,
  type AuthRuntimeConfig,
  type DestinationStream,
  type LoginThrottleConfig,
} from "@chartheart/shared";
import { buildServer } from "@chartheart/server";
import {
  TEST_ORIGIN,
  TEST_SETUP_TOKEN,
  createMemoryAuthStore,
  testAuthConfig,
  type MemoryAuthStore,
} from "./support/auth-fixtures.js";
import {
  createMemoryAuditStore,
  createMemorySecretVaultStore,
} from "./support/settings-fixtures.js";

const ADMIN_EMAIL = "operator@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";
const BAD_PASSWORD_SECRET = "wrong-password-secret";
const WRONG_PASSWORD_1 = "wrong-password-1";
const WRONG_PASSWORD_123 = "wrong-password-123";
const WRONG_PASSWORD_2 = "wrong-password-2";
const WRONG_PASSWORD_3 = "wrong-password-3";
const WRONG_PASSWORD_4 = "wrong-password-4";
const WRONG_PASSWORD_5 = "wrong-password-5";

const MUTATION_HEADERS = {
  origin: TEST_ORIGIN,
  "sec-fetch-site": "same-origin",
};

const apps: FastifyInstance[] = [];

interface TestClock {
  now(): Date;
  advance(ms: number): void;
  set(iso: string): void;
}

function makeClock(start = "2026-12-25T10:00:00.000Z"): TestClock {
  let current = new Date(start).getTime();
  return {
    now: () => new Date(current),
    advance: (ms) => {
      current += ms;
    },
    set: (iso) => {
      current = new Date(iso).getTime();
    },
  };
}

function makeApp(
  options: {
    readonly config?: AuthRuntimeConfig;
    readonly store?: MemoryAuthStore;
    readonly clock?: TestClock;
    readonly logger?: ReturnType<typeof createLogger>;
  } = {},
): { app: FastifyInstance; store: MemoryAuthStore; clock: TestClock } {
  const store = options.store ?? createMemoryAuthStore();
  const clock = options.clock ?? makeClock();
  const app = buildServer({
    authStore: store,
    authConfig: options.config ?? testAuthConfig(),
    vaultStore: createMemorySecretVaultStore(),
    auditStore: createMemoryAuditStore(),
    databaseCheck: () => Promise.resolve(true),
    clock: () => clock.now(),
    logger: options.logger ?? createLogger({ level: "silent" }),
  });
  apps.push(app);
  return { app, store, clock };
}

function setCookieOf(response: { headers: Record<string, unknown> }): string {
  const header = response.headers["set-cookie"];
  if (Array.isArray(header)) {
    return String(header[0] ?? "");
  }
  return typeof header === "string" ? header : "";
}

function cookiePair(response: { headers: Record<string, unknown> }): string {
  return setCookieOf(response).split(";")[0] ?? "";
}

function cookieToken(response: { headers: Record<string, unknown> }): string {
  const pair = cookiePair(response);
  const prefix = `${SESSION_COOKIE_NAME}=`;
  if (!pair.startsWith(prefix)) {
    return "";
  }
  return pair.slice(prefix.length);
}

async function setupAdmin(
  app: FastifyInstance,
  overrides: {
    readonly setupToken?: string;
    readonly email?: string;
    readonly password?: string;
    readonly headers?: Record<string, string>;
  } = {},
): Promise<{ statusCode: number; body: unknown }> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/setup",
    headers: { ...MUTATION_HEADERS, ...overrides.headers },
    payload: {
      setupToken: overrides.setupToken ?? TEST_SETUP_TOKEN,
      email: overrides.email ?? ADMIN_EMAIL,
      password: overrides.password ?? ADMIN_PASSWORD,
    },
  });
  return { statusCode: response.statusCode, body: response.json() };
}

async function login(
  app: FastifyInstance,
  overrides: {
    readonly email?: string;
    readonly password?: string;
    readonly cookie?: string;
    readonly headers?: Record<string, string>;
  } = {},
) {
  return app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: {
      ...MUTATION_HEADERS,
      ...(overrides.cookie === undefined ? {} : { cookie: overrides.cookie }),
      ...overrides.headers,
    },
    payload: {
      email: overrides.email ?? ADMIN_EMAIL,
      password: overrides.password ?? ADMIN_PASSWORD,
    },
  });
}

function captureLogs(): {
  lines: string[];
  logger: ReturnType<typeof createLogger>;
} {
  const lines: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      lines.push(line);
    },
  };
  return { lines, logger: createLogger({ level: "info", destination }) };
}

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop();
    await app?.close();
  }
});

describe("first-run Admin setup", () => {
  it("requires a configured one-time setup token and closes permanently after Admin exists", async () => {
    const unconfigured = makeApp({ config: testAuthConfig({ setupToken: null }) });
    const status = await unconfigured.app.inject({ method: "GET", url: "/api/auth/session" });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({ authenticated: false, setupRequired: true });

    const unavailable = await setupAdmin(unconfigured.app);
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.body).toMatchObject({
      error: { code: "setup_unavailable" },
    });
    expect(JSON.stringify(unavailable.body)).toContain("CHARTHEART_SETUP_TOKEN");
    expect(unconfigured.store.snapshotAdmins()).toEqual([]);

    const { app, store } = makeApp();

    const beforeSetup = await app.inject({ method: "GET", url: "/api/auth/session" });
    expect(beforeSetup.json()).toEqual({ authenticated: false, setupRequired: true });

    const missingToken = await app.inject({
      method: "POST",
      url: "/api/auth/setup",
      headers: MUTATION_HEADERS,
      payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    });
    expect(missingToken.statusCode).toBe(403);
    expect(missingToken.json()).toMatchObject({ error: { code: "invalid_setup_token" } });

    const wrongToken = await setupAdmin(app, { setupToken: "wrong-setup-token-123456" });
    expect(wrongToken.statusCode).toBe(403);
    expect(JSON.stringify(wrongToken.body)).not.toContain("wrong-setup-token-123456");
    expect(store.snapshotAdmins()).toEqual([]);

    const shortPassword = await setupAdmin(app, { password: "short" });
    expect(shortPassword.statusCode).toBe(400);
    expect(JSON.stringify(shortPassword.body)).toContain("at least 12");
    expect(JSON.stringify(shortPassword.body)).not.toContain("short");

    const badEmail = await setupAdmin(app, { email: "not-an-email" });
    expect(badEmail.statusCode).toBe(400);
    expect(JSON.stringify(badEmail.body)).toContain("valid email");

    const created = await setupAdmin(app, { email: " Operator@Example.TEST " });
    expect(created.statusCode).toBe(201);
    expect(created.body).toEqual({ created: true, admin: { email: ADMIN_EMAIL } });
    expect(JSON.stringify(created.body)).not.toContain(ADMIN_PASSWORD);

    const admins = store.snapshotAdmins();
    expect(admins).toHaveLength(1);
    expect(admins[0]?.email).toBe(ADMIN_EMAIL);
    expect(admins[0]?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(admins[0]?.passwordHash).not.toContain(ADMIN_PASSWORD);

    const closed = await setupAdmin(app, { email: "second@example.test" });
    expect(closed.statusCode).toBe(409);
    expect(closed.body).toMatchObject({ error: { code: "setup_closed" } });
    expect(store.snapshotAdmins()).toHaveLength(1);

    const afterSetup = await app.inject({ method: "GET", url: "/api/auth/session" });
    expect(afterSetup.json()).toEqual({ authenticated: false, setupRequired: false });
  });

  it("has no default credentials: login before setup reports setup required", async () => {
    const { app } = makeApp();

    const response = await login(app, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: { code: "setup_required" } });
    expect(setCookieOf(response)).toBe("");
  });

  it("does not leak setup token or password into responses or logs", async () => {
    const capture = captureLogs();
    const { app } = makeApp({ logger: capture.logger });

    await setupAdmin(app, { setupToken: "wrong-secret-token-987654" });
    const created = await setupAdmin(app);
    expect(created.statusCode).toBe(201);
    const badLogin = await login(app, { password: BAD_PASSWORD_SECRET });
    expect(badLogin.statusCode).toBe(401);
    const goodLogin = await login(app);
    expect(goodLogin.statusCode).toBe(200);

    const output = capture.lines.join("\n");
    expect(output).not.toContain(TEST_SETUP_TOKEN);
    expect(output).not.toContain("wrong-secret-token-987654");
    expect(output).not.toContain(ADMIN_PASSWORD);
    expect(output).not.toContain("wrong-password-secret");
    expect(output).not.toContain(cookieToken(goodLogin));
    expect(capture.lines.length).toBeGreaterThan(0);
  });
});

describe("auth route rate limiting", () => {
  it("rate-limits setup attempts and creates no Admin once the limit is hit", async () => {
    const { app, store } = makeApp({
      config: testAuthConfig({
        rateLimit: {
          setup: { max: 2, windowMs: 60_000 },
          login: { max: 1_000, windowMs: 60_000 },
        },
      }),
    });

    expect((await setupAdmin(app, { setupToken: "wrong-setup-token-1" })).statusCode).toBe(403);
    expect((await setupAdmin(app, { setupToken: "wrong-setup-token-2" })).statusCode).toBe(403);
    const limited = await app.inject({
      method: "POST",
      url: "/api/auth/setup",
      headers: MUTATION_HEADERS,
      payload: {
        setupToken: TEST_SETUP_TOKEN,
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
      },
    });

    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toMatch(/^\d+$/);
    expect(limited.json()).toEqual({
      error: {
        code: "rate_limited",
        message: "Too many requests. Try again later.",
      },
    });
    expect(JSON.stringify(limited.json())).not.toContain(TEST_SETUP_TOKEN);
    expect(store.snapshotAdmins()).toEqual([]);
  });

  it("rate-limits login attempts while keeping the persisted login throttle intact", async () => {
    const config = testAuthConfig({
      loginThrottle: { baseDelayMs: 1_000, maxDelayMs: 5_000, freeAttempts: 5 },
      rateLimit: {
        setup: { max: 1_000, windowMs: 60_000 },
        login: { max: 2, windowMs: 60_000 },
      },
    });
    const { app, store } = makeApp({ config });
    expect((await setupAdmin(app)).statusCode).toBe(201);

    expect((await login(app, { password: WRONG_PASSWORD_1 })).statusCode).toBe(401);
    expect((await login(app, { password: WRONG_PASSWORD_2 })).statusCode).toBe(401);
    const limited = await login(app);

    expect(limited.statusCode).toBe(429);
    expect(limited.headers["retry-after"]).toMatch(/^\d+$/);
    expect(limited.json()).toEqual({
      error: {
        code: "rate_limited",
        message: "Too many requests. Try again later.",
      },
    });
    expect(store.snapshotSessions()).toEqual([]);
    expect(store.snapshotThrottles().get("admin-login")?.failedAttempts).toBe(2);
  });
});

describe("login, sessions and password hashing", () => {
  it("verifies Argon2id, returns generic failures, rotates sessions and stores hashes", async () => {
    const { app, store } = makeApp();
    expect((await setupAdmin(app)).statusCode).toBe(201);

    const wrongPassword = await login(app, { password: WRONG_PASSWORD_123 });
    const wrongEmail = await login(app, { email: "someone-else@example.test" });
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongEmail.statusCode).toBe(401);
    expect(wrongPassword.json()).toEqual(wrongEmail.json());
    expect(wrongPassword.json()).toMatchObject({
      error: { code: "invalid_credentials", message: "Invalid email or password" },
    });
    expect(setCookieOf(wrongPassword)).toBe("");

    const firstLogin = await login(app);
    expect(firstLogin.statusCode).toBe(200);
    expect(firstLogin.json()).toMatchObject({
      authenticated: true,
      setupRequired: false,
      admin: { email: ADMIN_EMAIL },
    });
    const firstCsrf = firstLogin.json<{ csrfToken: string }>().csrfToken;
    expect(firstCsrf.length).toBeGreaterThanOrEqual(40);
    expect(firstLogin.json()).toMatchObject({
      expiresAt: "2027-01-01T10:00:00.000Z",
      idleExpiresAt: "2026-12-25T22:00:00.000Z",
    });

    const setCookie = setCookieOf(firstLogin);
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain("Max-Age=604800");
    expect(setCookie).not.toContain("Secure");

    const firstToken = cookieToken(firstLogin);
    expect(firstToken.length).toBeGreaterThanOrEqual(40);

    const sessions = store.snapshotSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.tokenHash).toBe(hashSessionToken(firstToken));
    expect(sessions[0]?.tokenHash).not.toBe(firstToken);
    expect(sessions[0]?.tokenHash).not.toContain(firstToken);

    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: cookiePair(firstLogin) },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toEqual({
      authenticated: true,
      admin: { email: ADMIN_EMAIL },
      expiresAt: "2027-01-01T10:00:00.000Z",
      idleExpiresAt: "2026-12-25T22:00:00.000Z",
    });

    const unauthenticated = await app.inject({ method: "GET", url: "/api/auth/me" });
    expect(unauthenticated.statusCode).toBe(401);
    expect(unauthenticated.json()).toMatchObject({ error: { code: "unauthenticated" } });

    const rotatedLogin = await login(app, { cookie: cookiePair(firstLogin) });
    expect(rotatedLogin.statusCode).toBe(200);
    const secondToken = cookieToken(rotatedLogin);
    expect(secondToken).not.toBe(firstToken);

    const sessionsAfterRotation = store.snapshotSessions();
    expect(sessionsAfterRotation).toHaveLength(2);
    expect(sessionsAfterRotation.filter((session) => session.revokedAt === null)).toHaveLength(1);

    const oldCookieMe = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: cookiePair(firstLogin) },
    });
    expect(oldCookieMe.statusCode).toBe(401);

    const newCookieMe = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: cookiePair(rotatedLogin) },
    });
    expect(newCookieMe.statusCode).toBe(200);

    const sessionProbe = await app.inject({
      method: "GET",
      url: "/api/auth/session",
      headers: { cookie: cookiePair(rotatedLogin) },
    });
    expect(sessionProbe.statusCode).toBe(200);
    expect(sessionProbe.json()).toMatchObject({
      authenticated: true,
      setupRequired: false,
      admin: { email: ADMIN_EMAIL },
    });
    expect(sessionProbe.json<{ csrfToken: string }>().csrfToken.length).toBeGreaterThanOrEqual(40);

    const staleProbe = await app.inject({
      method: "GET",
      url: "/api/auth/session",
      headers: { cookie: cookiePair(firstLogin) },
    });
    expect(staleProbe.json()).toEqual({ authenticated: false, setupRequired: false });
  });

  it("throttles failed logins with exponential backoff persisted across restarts", async () => {
    const clock = makeClock();
    const store = createMemoryAuthStore();
    const throttle: LoginThrottleConfig = {
      baseDelayMs: 1_000,
      maxDelayMs: 5_000,
      freeAttempts: 2,
    };
    const config = testAuthConfig({ loginThrottle: throttle });
    const { app } = makeApp({ store, config, clock });
    expect((await setupAdmin(app)).statusCode).toBe(201);

    expect((await login(app, { password: WRONG_PASSWORD_1 })).statusCode).toBe(401);
    expect((await login(app, { password: WRONG_PASSWORD_2 })).statusCode).toBe(401);
    expect((await login(app, { password: WRONG_PASSWORD_3 })).statusCode).toBe(401);

    const locked = await login(app);
    expect(locked.statusCode).toBe(429);
    expect(locked.headers["retry-after"]).toBe("1");
    expect(locked.json()).toMatchObject({
      error: {
        code: "too_many_attempts",
        retryAfterSeconds: 1,
      },
    });
    expect(setCookieOf(locked)).toBe("");

    const restarted = makeApp({ store, config, clock });
    const stillLocked = await login(restarted.app);
    expect(stillLocked.statusCode).toBe(429);

    clock.advance(500);
    const partially = await login(app);
    expect(partially.statusCode).toBe(429);
    expect(partially.headers["retry-after"]).toBe("1");

    clock.advance(500);
    const fourthFailure = await login(app, { password: WRONG_PASSWORD_4 });
    expect(fourthFailure.statusCode).toBe(401);
    expect(store.snapshotThrottles().get("admin-login")?.nextAttemptAt).toBe(
      "2026-12-25T10:00:03.000Z",
    );

    clock.advance(1_999);
    expect((await login(app)).statusCode).toBe(429);
    clock.advance(1);
    const fifthFailure = await login(app, { password: WRONG_PASSWORD_5 });
    expect(fifthFailure.statusCode).toBe(401);
    expect(store.snapshotThrottles().get("admin-login")?.nextAttemptAt).toBe(
      "2026-12-25T10:00:07.000Z",
    );

    clock.advance(4_000);
    const success = await login(app);
    expect(success.statusCode).toBe(200);
    expect(store.snapshotThrottles().size).toBe(0);
  });

  it("enforces the 12-hour idle timeout with sliding activity and 7-day absolute expiry", async () => {
    const clock = makeClock();
    const { app } = makeApp({ clock });
    expect((await setupAdmin(app)).statusCode).toBe(201);

    const loginResponse = await login(app);
    const cookie = cookiePair(loginResponse);

    const elevenHours = 11 * 60 * 60 * 1_000;
    clock.advance(elevenHours);
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode).toBe(200);

    clock.advance(elevenHours);
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode).toBe(200);

    clock.advance(12 * 60 * 60 * 1_000 - 1);
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } })).statusCode).toBe(200);

    clock.advance(12 * 60 * 60 * 1_000);
    const idleExpired = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(idleExpired.statusCode).toBe(401);
    const probe = await app.inject({ method: "GET", url: "/api/auth/session", headers: { cookie } });
    expect(probe.json()).toEqual({ authenticated: false, setupRequired: false });

    const secondClock = makeClock("2026-12-25T10:00:00.000Z");
    const second = makeApp({ clock: secondClock });
    expect((await setupAdmin(second.app)).statusCode).toBe(201);
    const secondLogin = await login(second.app);
    const secondCookie = cookiePair(secondLogin);
    const sixHours = 6 * 60 * 60 * 1_000;
    const startMs = Date.parse("2026-12-25T10:00:00.000Z");
    for (let step = 1; step <= 27; step += 1) {
      secondClock.set(new Date(startMs + step * sixHours).toISOString());
      const response = await second.app.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { cookie: secondCookie },
      });
      expect(response.statusCode).toBe(200);
    }
    secondClock.set("2027-01-01T09:59:59.999Z");
    expect(
      (
        await second.app.inject({
          method: "GET",
          url: "/api/auth/me",
          headers: { cookie: secondCookie },
        })
      ).statusCode,
    ).toBe(200);
    secondClock.set("2027-01-01T10:00:00.000Z");
    expect(
      (
        await second.app.inject({
          method: "GET",
          url: "/api/auth/me",
          headers: { cookie: secondCookie },
        })
      ).statusCode,
    ).toBe(401);
  });

  it("logs out, logs out all sessions and clears cookies", async () => {
    const { app, store } = makeApp();
    expect((await setupAdmin(app)).statusCode).toBe(201);

    const loginA = await login(app);
    const loginB = await login(app);
    const loginC = await login(app);
    const cookieA = cookiePair(loginA);
    const cookieB = cookiePair(loginB);
    const cookieC = cookiePair(loginC);
    const csrfA = loginA.json<{ csrfToken: string }>().csrfToken;
    const csrfC = loginC.json<{ csrfToken: string }>().csrfToken;

    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { ...MUTATION_HEADERS, cookie: cookieA, "x-csrf-token": csrfA },
    });
    expect(logout.statusCode).toBe(200);
    expect(logout.json()).toEqual({ authenticated: false });
    expect(setCookieOf(logout)).toContain("Max-Age=0");

    expect(
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: cookieA } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: cookieB } }))
        .statusCode,
    ).toBe(200);

    const logoutAll = await app.inject({
      method: "POST",
      url: "/api/auth/logout-all",
      headers: { ...MUTATION_HEADERS, cookie: cookieC, "x-csrf-token": csrfC },
    });
    expect(logoutAll.statusCode).toBe(200);
    expect(logoutAll.json()).toEqual({ authenticated: false, sessionsRevoked: 2 });
    expect(setCookieOf(logoutAll)).toContain("Max-Age=0");

    expect(store.snapshotSessions().every((session) => session.revokedAt !== null)).toBe(true);
    expect(
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: cookieB } }))
        .statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: cookieC } }))
        .statusCode,
    ).toBe(401);
  });
});

describe("Origin, Sec-Fetch-Site, CSRF and CORS boundaries", () => {
  it("rejects missing or invalid Origin and Sec-Fetch-Site on setup and login mutations", async () => {
    const { app, store } = makeApp();

    const missingOrigin = await setupAdmin(app, {
      headers: { origin: "", "sec-fetch-site": "same-origin" },
    });
    const missingFetchSite = await setupAdmin(app, {
      headers: { "sec-fetch-site": "" },
    });
    const crossSite = await setupAdmin(app, {
      headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    });
    expect(missingOrigin.statusCode).toBe(403);
    expect(missingFetchSite.statusCode).toBe(403);
    expect(crossSite.statusCode).toBe(403);
    expect(store.snapshotAdmins()).toEqual([]);

    expect((await setupAdmin(app)).statusCode).toBe(201);

    const badLoginOrigin = await login(app, {
      headers: { origin: "https://evil.example" },
    });
    const missingLoginFetchSite = await login(app, {
      headers: { "sec-fetch-site": "" },
    });
    const sameSiteOnly = await login(app, {
      headers: { "sec-fetch-site": "same-site" },
    });
    expect(badLoginOrigin.statusCode).toBe(403);
    expect(missingLoginFetchSite.statusCode).toBe(403);
    expect(sameSiteOnly.statusCode).toBe(403);
    expect(badLoginOrigin.json()).toMatchObject({ error: { code: "forbidden_origin" } });
    expect(store.snapshotSessions()).toEqual([]);
  });

  it("requires Origin, Sec-Fetch-Site and CSRF tokens for authenticated mutations", async () => {
    const { app, store } = makeApp();
    expect((await setupAdmin(app)).statusCode).toBe(201);
    const loginResponse = await login(app);
    const cookie = cookiePair(loginResponse);
    const csrfToken = loginResponse.json<{ csrfToken: string }>().csrfToken;

    const missingOrigin = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie, "sec-fetch-site": "same-origin", "x-csrf-token": csrfToken },
    });
    const badOrigin = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: {
        cookie,
        origin: "https://evil.example",
        "sec-fetch-site": "cross-site",
        "x-csrf-token": csrfToken,
      },
    });
    const missingFetchSite = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie, origin: TEST_ORIGIN, "x-csrf-token": csrfToken },
    });
    const missingCsrf = await app.inject({
      method: "POST",
      url: "/api/auth/logout-all",
      headers: { ...MUTATION_HEADERS, cookie },
    });
    const wrongCsrf = await app.inject({
      method: "POST",
      url: "/api/auth/logout-all",
      headers: { ...MUTATION_HEADERS, cookie, "x-csrf-token": "wrong-csrf-token" },
    });

    expect(missingOrigin.statusCode).toBe(403);
    expect(badOrigin.statusCode).toBe(403);
    expect(missingFetchSite.statusCode).toBe(403);
    expect(missingCsrf.statusCode).toBe(403);
    expect(missingCsrf.json()).toMatchObject({ error: { code: "invalid_csrf_token" } });
    expect(wrongCsrf.statusCode).toBe(403);
    expect(store.snapshotSessions().filter((session) => session.revokedAt === null)).toHaveLength(
      1,
    );

    const unauthenticatedMutation = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: MUTATION_HEADERS,
    });
    expect(unauthenticatedMutation.statusCode).toBe(401);

    const ok = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { ...MUTATION_HEADERS, cookie, "x-csrf-token": csrfToken },
    });
    expect(ok.statusCode).toBe(200);
  });

  it("keeps /health public, returns 404 for unknown API routes and never emits wildcard CORS", async () => {
    const { app } = makeApp();

    const health = await app.inject({
      method: "GET",
      url: "/health",
      headers: { origin: "https://evil.example" },
    });
    expect(health.statusCode).toBe(200);
    expect(health.headers["access-control-allow-origin"]).toBeUndefined();

    const api = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { origin: "https://evil.example" },
    });
    expect(api.statusCode).toBe(401);
    expect(api.headers["access-control-allow-origin"]).toBeUndefined();

    const preflight = await app.inject({
      method: "OPTIONS",
      url: "/api/auth/login",
      headers: {
        origin: "https://evil.example",
        "access-control-request-method": "POST",
      },
    });
    expect(preflight.headers["access-control-allow-origin"]).toBeUndefined();

    const missing = await app.inject({ method: "GET", url: "/api/unknown" });
    expect(missing.statusCode).toBe(404);
  });

  it("derives the expected origin from Host safely and sets Secure cookies behind TLS", async () => {
    const secureConfig = testAuthConfig({
      publicOrigin: "https://chartheart.example.test",
    });
    const { app } = makeApp({ config: secureConfig });
    const headers = {
      origin: "https://chartheart.example.test",
      "sec-fetch-site": "same-origin",
    };
    expect((await setupAdmin(app, { headers })).statusCode).toBe(201);
    const loginResponse = await login(app, { headers });
    expect(loginResponse.statusCode).toBe(200);
    const setCookie = setCookieOf(loginResponse);
    expect(setCookie).toMatch(/;\s*Secure/);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Lax");

    const csrf = loginResponse.json<{ csrfToken: string }>().csrfToken;
    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: {
        ...headers,
        cookie: cookiePair(loginResponse),
        "x-csrf-token": csrf,
      },
    });
    expect(logout.statusCode).toBe(200);
    expect(setCookieOf(logout)).toMatch(/Max-Age=0/);
    expect(setCookieOf(logout)).toMatch(/;\s*Secure/);

    const proxyConfig = testAuthConfig({ publicOrigin: null, trustProxy: true });
    const proxyApp = makeApp({ config: proxyConfig });
    const proxyHeaders = {
      host: "chartheart.example.test",
      "x-forwarded-proto": "https",
      origin: "https://chartheart.example.test",
      "sec-fetch-site": "same-origin",
    };
    expect((await setupAdmin(proxyApp.app, { headers: proxyHeaders })).statusCode).toBe(201);
    const proxyLogin = await login(proxyApp.app, { headers: proxyHeaders });
    expect(proxyLogin.statusCode).toBe(200);
    expect(setCookieOf(proxyLogin)).toMatch(/;\s*Secure/);

    const directConfig = testAuthConfig({ publicOrigin: null, trustProxy: false });
    const directApp = makeApp({ config: directConfig });
    const spoofed = await setupAdmin(directApp.app, {
      headers: {
        host: "chartheart.example.test",
        "x-forwarded-proto": "https",
        origin: "https://chartheart.example.test",
        "sec-fetch-site": "same-origin",
      },
    });
    expect(spoofed.statusCode).toBe(403);

    const httpOrigin = await setupAdmin(directApp.app, {
      headers: {
        host: "chartheart.example.test",
        origin: "http://chartheart.example.test",
        "sec-fetch-site": "same-origin",
      },
    });
    expect(httpOrigin.statusCode).toBe(201);
    const directLogin = await login(directApp.app, {
      headers: {
        host: "chartheart.example.test",
        origin: "http://chartheart.example.test",
        "sec-fetch-site": "same-origin",
      },
    });
    expect(directLogin.statusCode).toBe(200);
    expect(setCookieOf(directLogin)).not.toContain("Secure");
  });

  it("rejects cross-origin and missing-header setup/login mutations before state changes", async () => {
    const { app } = makeApp();

    const invalidBodies = [
      {},
      { setupToken: TEST_SETUP_TOKEN, email: ADMIN_EMAIL, password: ADMIN_PASSWORD, extra: 1 },
    ];
    for (const headers of [
      {},
      { origin: TEST_ORIGIN },
      { "sec-fetch-site": "same-origin" },
      { origin: "https://evil.example", "sec-fetch-site": "same-origin" },
      { origin: TEST_ORIGIN, "sec-fetch-site": "cross-site" },
    ]) {
      for (const payload of invalidBodies) {
        const response = await app.inject({
          method: "POST",
          url: "/api/auth/setup",
          headers,
          payload,
        });
        expect(response.statusCode).toBe(403);
      }
    }
  });
});
