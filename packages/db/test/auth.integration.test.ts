import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresAuthStore,
  resetAdminPassword,
  runMigrations,
  type AuthStore,
} from "@chartheart/db";
import { hashPassword, verifyPassword } from "@chartheart/shared";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;

describe.skipIf(databaseUrl === undefined)("Postgres auth store and password reset integration", () => {
  let pool: Pool;
  let lockPool: Pool;
  let lockClient: PoolClient;
  let store: AuthStore;

  beforeAll(async () => {
    if (databaseUrl === undefined) {
      return;
    }
    lockPool = createDatabasePool(databaseUrl, { max: 1 });
    lockClient = await lockPool.connect();
    await lockClient.query("SELECT pg_advisory_lock(20261225, 25)");
    pool = createDatabasePool(databaseUrl, { max: 4 });
    await runMigrations(pool);
    store = createPostgresAuthStore(pool);
  });

  afterAll(async () => {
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

  it("creates exactly one Admin and refuses a second setup", async () => {
    expect(await store.hasAdmin()).toBe(false);
    expect(await store.getAdmin()).toBeNull();

    const passwordHash = await hashPassword("first-admin-password");
    const created = await store.createAdmin({
      email: "operator@example.test",
      passwordHash,
      now: "2026-12-25T10:00:00.000Z",
    });
    expect(created).toBe("created");

    const duplicate = await store.createAdmin({
      email: "second@example.test",
      passwordHash: await hashPassword("second-admin-password"),
      now: "2026-12-25T10:01:00.000Z",
    });
    expect(duplicate).toBe("already_exists");

    const admin = await store.getAdmin();
    expect(admin).toMatchObject({
      email: "operator@example.test",
      passwordHash,
      passwordUpdatedAt: "2026-12-25T10:00:00.000Z",
      createdAt: "2026-12-25T10:00:00.000Z",
    });
    expect(await store.hasAdmin()).toBe(true);

    await expect(
      pool.query(
        `INSERT INTO admin_users (id, email, password_hash, password_updated_at, created_at)
         VALUES (2, 'other@example.test', $1, now(), now())`,
        [passwordHash],
      ),
    ).rejects.toThrow();
  });

  it("stores hashed session tokens, touches activity and revokes sessions", async () => {
    await store.createAdmin({
      email: "operator@example.test",
      passwordHash: await hashPassword("first-admin-password"),
      now: "2026-12-25T10:00:00.000Z",
    });

    const sessionA = await store.createSession({
      tokenHash: "a".repeat(64),
      csrfToken: "csrf-a",
      createdAt: "2026-12-25T10:00:00.000Z",
      lastSeenAt: "2026-12-25T10:00:00.000Z",
      expiresAt: "2027-01-01T10:00:00.000Z",
    });
    const sessionB = await store.createSession({
      tokenHash: "b".repeat(64),
      csrfToken: "csrf-b",
      createdAt: "2026-12-25T10:00:00.000Z",
      lastSeenAt: "2026-12-25T10:00:00.000Z",
      expiresAt: "2027-01-01T10:00:00.000Z",
    });

    const loaded = await store.getSessionByTokenHash("a".repeat(64));
    expect(loaded).toMatchObject({
      id: sessionA.id,
      tokenHash: "a".repeat(64),
      adminEmail: "operator@example.test",
      revokedAt: null,
    });

    await store.touchSession(sessionA.id, "2026-12-25T11:00:00.000Z");
    expect((await store.getSessionByTokenHash("a".repeat(64)))?.lastSeenAt).toBe(
      "2026-12-25T11:00:00.000Z",
    );

    await store.revokeSession(sessionA.id, "2026-12-25T12:00:00.000Z");
    expect((await store.getSessionByTokenHash("a".repeat(64)))?.revokedAt).toBe(
      "2026-12-25T12:00:00.000Z",
    );
    expect((await store.getSessionByTokenHash("b".repeat(64)))?.revokedAt).toBeNull();

    const revokedCount = await store.revokeAllSessions("2026-12-25T13:00:00.000Z");
    expect(revokedCount).toBe(1);
    expect((await store.getSessionByTokenHash("b".repeat(64)))?.revokedAt).toBe(
      "2026-12-25T13:00:00.000Z",
    );
    expect(sessionA.id).not.toBe(sessionB.id);
  });

  it("persists login failures and exponential backoff across store instances", async () => {
    const throttle = { baseDelayMs: 1_000, maxDelayMs: 5_000, freeAttempts: 2 };
    expect(await store.getLoginThrottle("admin-login")).toBeNull();

    const first = await store.recordLoginFailure({
      key: "admin-login",
      now: "2026-12-25T10:00:00.000Z",
      throttle,
    });
    expect(first).toMatchObject({ failedAttempts: 1, nextAttemptAt: null });

    const second = await store.recordLoginFailure({
      key: "admin-login",
      now: "2026-12-25T10:00:01.000Z",
      throttle,
    });
    expect(second).toMatchObject({ failedAttempts: 2, nextAttemptAt: null });

    const third = await store.recordLoginFailure({
      key: "admin-login",
      now: "2026-12-25T10:00:02.000Z",
      throttle,
    });
    expect(third.failedAttempts).toBe(3);
    expect(third.nextAttemptAt).toBe("2026-12-25T10:00:03.000Z");

    const restarted = createPostgresAuthStore(pool);
    expect(await restarted.getLoginThrottle("admin-login")).toMatchObject({
      failedAttempts: 3,
      nextAttemptAt: "2026-12-25T10:00:03.000Z",
    });

    const fourth = await restarted.recordLoginFailure({
      key: "admin-login",
      now: "2026-12-25T10:00:10.000Z",
      throttle,
    });
    expect(fourth.failedAttempts).toBe(4);
    expect(fourth.nextAttemptAt).toBe("2026-12-25T10:00:12.000Z");

    await restarted.resetLoginThrottle("admin-login");
    expect(await store.getLoginThrottle("admin-login")).toBeNull();
  });

  it("resets the Admin password, rehashes Argon2id and revokes all sessions", async () => {
    await expect(resetAdminPassword(pool, "another-valid-password")).rejects.toThrow(
      /not set up/i,
    );

    const oldHash = await hashPassword("old-admin-password");
    await store.createAdmin({
      email: "operator@example.test",
      passwordHash: oldHash,
      now: "2026-12-25T10:00:00.000Z",
    });
    await store.createSession({
      tokenHash: "c".repeat(64),
      csrfToken: "csrf-c",
      createdAt: "2026-12-25T10:00:00.000Z",
      lastSeenAt: "2026-12-25T10:00:00.000Z",
      expiresAt: "2027-01-01T10:00:00.000Z",
    });
    await store.recordLoginFailure({
      key: "admin-login",
      now: "2026-12-25T10:00:00.000Z",
      throttle: { baseDelayMs: 1_000, maxDelayMs: 5_000, freeAttempts: 2 },
    });

    await expect(resetAdminPassword(pool, "short")).rejects.toThrow(/at least 12/);

    const result = await resetAdminPassword(pool, "new-admin-password-123", {
      now: "2026-12-25T14:00:00.000Z",
    });
    expect(result).toEqual({ adminUpdated: true, sessionsRevoked: 1 });

    const admin = await store.getAdmin();
    expect(admin?.passwordHash).not.toBe(oldHash);
    expect(admin?.passwordHash).toMatch(/^\$argon2id\$/);
    await expect(verifyPassword(admin?.passwordHash ?? "", "new-admin-password-123")).resolves.toBe(
      true,
    );
    await expect(verifyPassword(admin?.passwordHash ?? "", "old-admin-password")).resolves.toBe(
      false,
    );
    expect(admin?.passwordUpdatedAt).toBe("2026-12-25T14:00:00.000Z");
    expect((await store.getSessionByTokenHash("c".repeat(64)))?.revokedAt).toBe(
      "2026-12-25T14:00:00.000Z",
    );
    expect(await store.getLoginThrottle("admin-login")).toBeNull();
  });
});
