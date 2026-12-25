import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresAuthStore,
  createPostgresSecretVaultStore,
  runMigrations,
} from "@chartheart/db";
import {
  VaultKeyring,
  hashPassword,
  openSecret,
  sealSecret,
  verifyPassword,
} from "@chartheart/shared";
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
    await pool.query(
      "TRUNCATE sessions, admin_users, login_throttles, vault_secrets, provider_configs, audit_events CASCADE",
    );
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

  it("rotate-secrets re-encrypts vault rows, audits metadata and fails closed on missing keys", async () => {
    if (databaseUrl === undefined) {
      return;
    }
    const tempDir = mkdtempSync(join(tmpdir(), "chartheart-cli-secrets-"));
    try {
      const keyPath = join(tempDir, "vault_keyring.json");
      const oldKey = randomBytes(32);
      writeFileSync(
        keyPath,
        JSON.stringify({
          activeVersion: 1,
          keys: { "1": oldKey.toString("base64") },
        }),
        "utf8",
      );
      const oldRing = VaultKeyring.parse(readFileSync(keyPath, "utf8"));
      const secret = ["cli-alpaca-key", randomBytes(4).toString("hex")].join("-");
      const vaultStore = createPostgresSecretVaultStore(pool);
      await vaultStore.saveProviderSecrets({
        provider: "alpaca",
        secrets: [
          {
            provider: "alpaca",
            secretType: "api_key",
            ...sealSecret({
              keyring: oldRing,
              provider: "alpaca",
              secretType: "api_key",
              plaintext: secret,
            }),
          },
        ],
        now: "2026-12-25T09:00:00.000Z",
      });
      const before = await vaultStore.getProviderSecrets("alpaca");

      const newKey = randomBytes(32);
      writeFileSync(
        keyPath,
        JSON.stringify({
          activeVersion: 2,
          keys: {
            "1": oldKey.toString("base64"),
            "2": newKey.toString("base64"),
          },
        }),
        "utf8",
      );
      const stdout: string[] = [];
      const stderr: string[] = [];
      const stdin: AsyncIterable<string> = {
        async *[Symbol.asyncIterator]() {
          await Promise.resolve();
          yield "";
        },
      };
      const io: CliIo = {
        env: {
          DATABASE_URL: databaseUrl,
          CHARTHEART_VAULT_KEY_FILE: keyPath,
        },
        stdin,
        stdout: { write: (chunk: string) => stdout.push(chunk) },
        stderr: { write: (chunk: string) => stderr.push(chunk) },
        isStdinTty: false,
      };

      const code = await runCli(["rotate-secrets"], io);
      expect(code).toBe(0);
      expect(stderr).toEqual([]);
      expect(JSON.parse(stdout.join(""))).toEqual({
        rotated: 1,
        activeKeyVersion: 2,
        previousKeyVersions: [1],
      });
      const output = stdout.join("");
      expect(output).not.toContain(oldKey.toString("base64"));
      expect(output).not.toContain(newKey.toString("base64"));
      expect(output).not.toContain(secret);

      const after = await vaultStore.getProviderSecrets("alpaca");
      expect(after).toHaveLength(1);
      expect(after[0]?.keyVersion).toBe(2);
      expect(after[0]?.ciphertext.equals(before[0]?.ciphertext ?? Buffer.alloc(0))).toBe(false);
      expect(after[0]?.nonce.equals(before[0]?.nonce ?? Buffer.alloc(0))).toBe(false);
      const newRing = VaultKeyring.parse(readFileSync(keyPath, "utf8"));
      expect(
        openSecret({
          keyring: newRing,
          provider: "alpaca",
          secretType: "api_key",
          keyVersion: after[0]?.keyVersion ?? 0,
          nonce: after[0]?.nonce ?? Buffer.alloc(0),
          ciphertext: after[0]?.ciphertext ?? Buffer.alloc(0),
          authTag: after[0]?.authTag ?? Buffer.alloc(0),
        }),
      ).toBe(secret);

      const auditRows = await pool.query<{
        actor: string;
        action: string;
        outcome: string;
        metadata: Record<string, unknown>;
      }>(
        "SELECT actor, action, outcome, metadata FROM audit_events ORDER BY occurred_at",
      );
      expect(auditRows.rows).toEqual([
        {
          actor: "cli",
          action: "vault.rotated",
          outcome: "success",
          metadata: {
            keyVersion: 2,
            previousKeyVersions: [1],
            rowsReencrypted: 1,
          },
        },
      ]);

      const missingKeyOut = { stdout: [] as string[], stderr: [] as string[] };
      const missingIo: CliIo = {
        ...io,
        env: { DATABASE_URL: databaseUrl },
        stdout: { write: (chunk: string) => missingKeyOut.stdout.push(chunk) },
        stderr: { write: (chunk: string) => missingKeyOut.stderr.push(chunk) },
      };
      const missingCode = await runCli(["rotate-secrets"], missingIo);
      expect(missingCode).toBe(1);
      expect(missingKeyOut.stderr.join("")).toContain("Secret Vault is locked");
      expect(missingKeyOut.stderr.join("")).not.toContain(oldKey.toString("base64"));
      expect(missingKeyOut.stderr.join("")).not.toContain(newKey.toString("base64"));
      const afterMissing = await vaultStore.getProviderSecrets("alpaca");
      expect(afterMissing[0]?.keyVersion).toBe(2);
      expect(afterMissing[0]?.ciphertext.equals(after[0]?.ciphertext ?? Buffer.alloc(0))).toBe(
        true,
      );
      const lockedEvents = await pool.query<{
        action: string;
        outcome: string;
        metadata: Record<string, unknown>;
      }>(
        "SELECT action, outcome, metadata FROM audit_events WHERE action = 'vault.locked_denied'",
      );
      expect(lockedEvents.rows).toEqual([
        {
          action: "vault.locked_denied",
          outcome: "denied",
          metadata: { reason: "missing_key_file" },
        },
      ]);
      expect(JSON.stringify(lockedEvents.rows)).not.toContain(secret);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
