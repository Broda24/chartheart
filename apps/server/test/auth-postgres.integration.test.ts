import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresAuthStore,
  runMigrations,
  type DatabaseClient,
  type DatabasePool,
} from "@chartheart/db";
import { buildServer } from "@chartheart/server";
import {
  createMemoryAuditStore,
  createMemorySecretVaultStore,
} from "./support/settings-fixtures.js";
import {
  DEFAULT_AUTH_RATE_LIMIT,
  createLogger,
  hashSessionToken,
  SESSION_COOKIE_NAME,
} from "@chartheart/shared";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;
const ORIGIN = "http://localhost:3000";
const SETUP_TOKEN = "postgres-integration-setup-token-0123456789";
const ADMIN_EMAIL = "operator@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";

const MUTATION_HEADERS = {
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
};

describe.skipIf(databaseUrl === undefined)(
  "Fastify auth against real Postgres",
  () => {
    let pool: DatabasePool;
    let lockPool: DatabasePool;
    let lockClient: DatabaseClient;
    const apps: FastifyInstance[] = [];

    beforeAll(async () => {
      if (databaseUrl === undefined) {
        return;
      }
      lockPool = createDatabasePool(databaseUrl, { max: 1 });
      lockClient = await lockPool.connect();
      await lockClient.query("SELECT pg_advisory_lock(20261225, 25)");
      pool = createDatabasePool(databaseUrl, { max: 4 });
      await runMigrations(pool);
    });

    afterAll(async () => {
      while (apps.length > 0) {
        await apps.pop()?.close();
      }
      await pool?.end();
      if (lockClient !== undefined) {
        await lockClient.query("SELECT pg_advisory_unlock(20261225, 25)");
        lockClient.release();
      }
      await lockPool?.end();
    });

    beforeEach(async () => {
      if (databaseUrl === undefined) {
        return;
      }
      await pool.query("TRUNCATE sessions, admin_users, login_throttles CASCADE");
    });

    function makeApp(nowMs: () => number): FastifyInstance {
      const app = buildServer({
        authStore: createPostgresAuthStore(pool),
        vaultStore: createMemorySecretVaultStore(),
        auditStore: createMemoryAuditStore(),
        authConfig: {
          setupToken: SETUP_TOKEN,
          publicOrigin: ORIGIN,
          trustProxy: false,
          sessionIdleTimeoutMs: 12 * 60 * 60 * 1_000,
          sessionAbsoluteTimeoutMs: 7 * 24 * 60 * 60 * 1_000,
          loginThrottle: { baseDelayMs: 1_000, maxDelayMs: 5_000, freeAttempts: 2 },
          rateLimit: DEFAULT_AUTH_RATE_LIMIT,
        },
        databaseCheck: async () => {
          await pool.query("SELECT 1");
          return true;
        },
        clock: () => new Date(nowMs()),
        logger: createLogger({ level: "silent" }),
      });
      apps.push(app);
      return app;
    }

    it("persists setup, hashed sessions and authentication across app restarts", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      let nowMs = Date.parse("2026-12-25T10:00:00.000Z");
      const app = makeApp(() => nowMs);

      const setup = await app.inject({
        method: "POST",
        url: "/api/auth/setup",
        headers: MUTATION_HEADERS,
        payload: {
          setupToken: SETUP_TOKEN,
          email: ADMIN_EMAIL,
          password: ADMIN_PASSWORD,
        },
      });
      expect(setup.statusCode).toBe(201);

      const secondSetup = await app.inject({
        method: "POST",
        url: "/api/auth/setup",
        headers: MUTATION_HEADERS,
        payload: {
          setupToken: SETUP_TOKEN,
          email: "second@example.test",
          password: ADMIN_PASSWORD,
        },
      });
      expect(secondSetup.statusCode).toBe(409);

      const login = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: MUTATION_HEADERS,
        payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(login.statusCode).toBe(200);
      const setCookie = String(login.headers["set-cookie"] ?? "");
      const cookie = setCookie.split(";")[0] ?? "";
      const rawToken = cookie.slice(`${SESSION_COOKIE_NAME}=`.length);

      const rows = await pool.query<{ token_hash: string; csrf_token: string }>(
        "SELECT token_hash, csrf_token FROM sessions",
      );
      expect(rows.rows).toHaveLength(1);
      expect(rows.rows[0]?.token_hash).toBe(hashSessionToken(rawToken));
      expect(rows.rows[0]?.token_hash).not.toBe(rawToken);
      expect(rows.rows[0]?.csrf_token).toBe(
        login.json<{ csrfToken: string }>().csrfToken,
      );

      const restarted = makeApp(() => nowMs);
      const me = await restarted.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { cookie },
      });
      expect(me.statusCode).toBe(200);

      nowMs += 30 * 60 * 1_000;
      const logout = await restarted.inject({
        method: "POST",
        url: "/api/auth/logout",
        headers: {
          ...MUTATION_HEADERS,
          cookie,
          "x-csrf-token": login.json<{ csrfToken: string }>().csrfToken,
        },
      });
      expect(logout.statusCode).toBe(200);

      const rejected = await restarted.inject({
        method: "GET",
        url: "/api/auth/me",
        headers: { cookie },
      });
      expect(rejected.statusCode).toBe(401);
      const revoked = await pool.query<{ revoked_at: Date | null }>(
        "SELECT revoked_at FROM sessions",
      );
      expect(revoked.rows[0]?.revoked_at).not.toBeNull();
    });

    it("persists login throttling across app restarts and resets on success", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      let nowMs = Date.parse("2026-12-25T10:00:00.000Z");
      const app = makeApp(() => nowMs);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/auth/setup",
            headers: MUTATION_HEADERS,
            payload: {
              setupToken: SETUP_TOKEN,
              email: ADMIN_EMAIL,
              password: ADMIN_PASSWORD,
            },
          })
        ).statusCode,
      ).toBe(201);

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const response = await app.inject({
          method: "POST",
          url: "/api/auth/login",
          headers: MUTATION_HEADERS,
          payload: { email: ADMIN_EMAIL, password: `wrong-password-${attempt}` },
        });
        expect(response.statusCode).toBe(401);
      }

      const restarted = makeApp(() => nowMs);
      const locked = await restarted.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: MUTATION_HEADERS,
        payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(locked.statusCode).toBe(429);
      expect(locked.headers["retry-after"]).toBe("1");

      nowMs += 1_000;
      const success = await restarted.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: MUTATION_HEADERS,
        payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      });
      expect(success.statusCode).toBe(200);
      const throttles = await pool.query("SELECT 1 FROM login_throttles");
      expect(throttles.rows).toHaveLength(0);
    });
  },
);
