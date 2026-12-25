import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresAuthStore,
  runMigrations,
} from "@chartheart/db";
import { hashPassword, verifyPassword } from "@chartheart/shared";
import { runCli, type CliIo } from "../src/cli.js";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;

describe.skipIf(databaseUrl === undefined)("db CLI reset-password integration", () => {
  let pool: Pool;
  let lockPool: Pool;
  let lockClient: PoolClient;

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

  it("resets the Admin password from stdin and revokes sessions", async () => {
    if (databaseUrl === undefined) {
      return;
    }
    const store = createPostgresAuthStore(pool);
    await store.createAdmin({
      email: "operator@example.test",
      passwordHash: await hashPassword("initial-admin-password"),
      now: "2026-12-25T10:00:00.000Z",
    });
    await store.createSession({
      tokenHash: "d".repeat(64),
      csrfToken: "csrf-d",
      createdAt: "2026-12-25T10:00:00.000Z",
      lastSeenAt: "2026-12-25T10:00:00.000Z",
      expiresAt: "2027-01-01T10:00:00.000Z",
    });

    const stdout: string[] = [];
    const stderr: string[] = [];
    const stdin: AsyncIterable<string> = {
      async *[Symbol.asyncIterator]() {
        await Promise.resolve();
        yield "cli-new-admin-password\n";
      },
    };
    const io: CliIo = {
      env: { DATABASE_URL: databaseUrl },
      stdin,
      stdout: { write: (chunk: string) => stdout.push(chunk) },
      stderr: { write: (chunk: string) => stderr.push(chunk) },
      isStdinTty: false,
    };

    const code = await runCli(["reset-password"], io);

    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout.join("")).not.toContain("cli-new-admin-password");
    expect(JSON.parse(stdout.join(""))).toEqual({ adminUpdated: true, sessionsRevoked: 1 });

    const admin = await store.getAdmin();
    await expect(verifyPassword(admin?.passwordHash ?? "", "cli-new-admin-password")).resolves.toBe(
      true,
    );
    await expect(
      verifyPassword(admin?.passwordHash ?? "", "initial-admin-password"),
    ).resolves.toBe(false);
    expect((await store.getSessionByTokenHash("d".repeat(64)))?.revokedAt).not.toBeNull();
  });
});
