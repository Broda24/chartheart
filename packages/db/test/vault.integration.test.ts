import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresAuditStore,
  createPostgresSecretVaultStore,
  rotateVaultSecrets,
  runMigrations,
  type SecretVaultStore,
} from "@chartheart/db";
import {
  VaultKeyring,
  VaultLockedError,
  openSecret,
  sealSecret,
} from "@chartheart/shared";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;

function keyringDocument(
  activeVersion: number,
  keysByVersion: Readonly<Record<number, Buffer>>,
): string {
  const keys: Record<string, string> = {};
  for (const [version, bytes] of Object.entries(keysByVersion)) {
    keys[version] = bytes.toString("base64");
  }
  return JSON.stringify({ activeVersion, keys });
}

function makeKeyringMaterial(
  activeVersion: number,
  versions: readonly number[],
): { readonly json: string; readonly keys: ReadonlyMap<number, Buffer> } {
  const keys = new Map<number, Buffer>();
  for (const version of new Set([activeVersion, ...versions])) {
    keys.set(version, randomBytes(32));
  }
  return { json: keyringDocument(activeVersion, Object.fromEntries(keys)), keys };
}

describe.skipIf(databaseUrl === undefined)("Postgres Secret Vault, rotation and Audit Log integration", () => {
  let pool: Pool;
  let lockPool: Pool;
  let lockClient: PoolClient;
  let store: SecretVaultStore;

  beforeAll(async () => {
    if (databaseUrl === undefined) {
      return;
    }
    lockPool = createDatabasePool(databaseUrl, { max: 1 });
    lockClient = await lockPool.connect();
    await lockClient.query("SELECT pg_advisory_lock(20261225, 25)");
    pool = createDatabasePool(databaseUrl, { max: 4 });
    await runMigrations(pool);
    store = createPostgresSecretVaultStore(pool);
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
    await pool.query("TRUNCATE vault_secrets, provider_configs, audit_events");
  });

  it("stores encrypted rows atomically, replaces and deletes them, and keeps config metadata", async () => {
    const material = makeKeyringMaterial(1, [1]);
    const keyring = VaultKeyring.parse(material.json);
    const apiKey = ["integration", "api", "key", randomBytes(8).toString("hex")].join("-");
    const apiSecret = ["integration", "api", "secret", randomBytes(8).toString("hex")].join("-");

    const sealedKey = sealSecret({
      keyring,
      provider: "alpaca",
      secretType: "api_key",
      plaintext: apiKey,
    });
    const sealedSecret = sealSecret({
      keyring,
      provider: "alpaca",
      secretType: "api_secret",
      plaintext: apiSecret,
    });
    const saved = await store.saveProviderSecrets({
      provider: "alpaca",
      secrets: [
        { provider: "alpaca", secretType: "api_key", ...sealedKey },
        { provider: "alpaca", secretType: "api_secret", ...sealedSecret },
      ],
      now: "2026-12-25T10:00:00.000Z",
    });
    expect(saved.replaced).toBe(false);

    const metadata = await store.listSecretMetadata();
    expect(metadata).toEqual([
      {
        provider: "alpaca",
        secretType: "api_key",
        keyVersion: 1,
        createdAt: "2026-12-25T10:00:00.000Z",
        updatedAt: "2026-12-25T10:00:00.000Z",
      },
      {
        provider: "alpaca",
        secretType: "api_secret",
        keyVersion: 1,
        createdAt: "2026-12-25T10:00:00.000Z",
        updatedAt: "2026-12-25T10:00:00.000Z",
      },
    ]);
    expect(JSON.stringify(metadata)).not.toContain(apiKey);
    expect(JSON.stringify(metadata)).not.toContain(apiSecret);

    const stored = await store.getProviderSecrets("alpaca");
    expect(stored).toHaveLength(2);
    const rawRows = await pool.query<{
      provider: string;
      secret_type: string;
      key_version: number;
      nonce: Buffer;
      ciphertext: Buffer;
      auth_tag: Buffer;
    }>("SELECT provider, secret_type, key_version, nonce, ciphertext, auth_tag FROM vault_secrets");
    expect(rawRows.rows).toHaveLength(2);
    for (const row of rawRows.rows) {
      expect(row.key_version).toBe(1);
      expect(row.nonce.length).toBe(12);
      expect(row.auth_tag.length).toBe(16);
      expect(row.ciphertext.toString("utf8")).not.toContain(apiKey);
      expect(row.ciphertext.toString("utf8")).not.toContain(apiSecret);
      expect(row.ciphertext.toString("base64")).not.toContain(
        Buffer.from(apiKey).toString("base64"),
      );
      expect(row.ciphertext.toString("base64")).not.toContain(
        Buffer.from(apiSecret).toString("base64"),
      );
    }
    expect(new Set(rawRows.rows.map((row) => row.nonce.toString("hex"))).size).toBe(2);

    const keyRow = stored.find((row) => row.secretType === "api_key");
    const secretRow = stored.find((row) => row.secretType === "api_secret");
    expect(
      openSecret({
        keyring,
        provider: "alpaca",
        secretType: "api_key",
        keyVersion: keyRow?.keyVersion ?? 0,
        nonce: keyRow?.nonce ?? Buffer.alloc(0),
        ciphertext: keyRow?.ciphertext ?? Buffer.alloc(0),
        authTag: keyRow?.authTag ?? Buffer.alloc(0),
      }),
    ).toBe(apiKey);
    expect(
      openSecret({
        keyring,
        provider: "alpaca",
        secretType: "api_secret",
        keyVersion: secretRow?.keyVersion ?? 0,
        nonce: secretRow?.nonce ?? Buffer.alloc(0),
        ciphertext: secretRow?.ciphertext ?? Buffer.alloc(0),
        authTag: secretRow?.authTag ?? Buffer.alloc(0),
      }),
    ).toBe(apiSecret);

    const newKey = ["integration", "new", "key", randomBytes(8).toString("hex")].join("-");
    const newSecret = ["integration", "new", "secret", randomBytes(8).toString("hex")].join("-");
    const replaced = await store.saveProviderSecrets({
      provider: "alpaca",
      secrets: [
        {
          provider: "alpaca",
          secretType: "api_key",
          ...sealSecret({
            keyring,
            provider: "alpaca",
            secretType: "api_key",
            plaintext: newKey,
          }),
        },
        {
          provider: "alpaca",
          secretType: "api_secret",
          ...sealSecret({
            keyring,
            provider: "alpaca",
            secretType: "api_secret",
            plaintext: newSecret,
          }),
        },
      ],
      now: "2026-12-25T10:05:00.000Z",
    });
    expect(replaced.replaced).toBe(true);
    const replacedRows = await pool.query<{ ciphertext: Buffer; updated_at: Date }>(
      "SELECT ciphertext, updated_at FROM vault_secrets WHERE provider = 'alpaca'",
    );
    expect(replacedRows.rows).toHaveLength(2);
    for (const row of replacedRows.rows) {
      expect(row.ciphertext.toString("utf8")).not.toContain(apiKey);
      expect(row.ciphertext.toString("utf8")).not.toContain(newKey);
      expect(row.updated_at.toISOString()).toBe("2026-12-25T10:05:00.000Z");
    }

    const openaiKey = ["integration", "openai", "key", randomBytes(8).toString("hex")].join("-");
    const savedConfig = await store.saveProviderSecrets({
      provider: "openai_compatible",
      secrets: [
        {
          provider: "openai_compatible",
          secretType: "api_key",
          ...sealSecret({
            keyring,
            provider: "openai_compatible",
            secretType: "api_key",
            plaintext: openaiKey,
          }),
        },
      ],
      configBaseUrl: "https://llm.fixture.test/v1",
      now: "2026-12-25T10:06:00.000Z",
    });
    expect(savedConfig.replaced).toBe(false);
    const recorded = await store.recordProviderTest({
      provider: "openai_compatible",
      outcome: "failed",
      reason: "invalid_credentials",
      testedAt: "2026-12-25T10:07:00.000Z",
    });
    expect(recorded).toEqual({
      provider: "openai_compatible",
      baseUrl: "https://llm.fixture.test/v1",
      models: [],
      lastTestOutcome: "failed",
      lastTestReason: "invalid_credentials",
      lastTestedAt: "2026-12-25T10:07:00.000Z",
      updatedAt: "2026-12-25T10:07:00.000Z",
    });
    expect(await store.getProviderConfig("openai_compatible")).toEqual(recorded);

    const deleted = await store.deleteProviderSecrets(
      "openai_compatible",
      "2026-12-25T10:08:00.000Z",
    );
    expect(deleted).toBe(1);
    expect(await store.getProviderSecrets("openai_compatible")).toEqual([]);
    const clearedConfig = await store.getProviderConfig("openai_compatible");
    expect(clearedConfig).toMatchObject({
      baseUrl: "https://llm.fixture.test/v1",
      models: [],
      lastTestOutcome: null,
      lastTestReason: null,
      lastTestedAt: null,
    });
  });

  it("rotates all vault rows to the active key version atomically and audits success", async () => {
    const oldMaterial = makeKeyringMaterial(1, [1]);
    const oldRing = VaultKeyring.parse(oldMaterial.json);
    const newKey = randomBytes(32);
    const newRing = VaultKeyring.parse(
      keyringDocument(2, {
        1: oldMaterial.keys.get(1) ?? Buffer.alloc(0),
        2: newKey,
      }),
    );
    const secrets = [
      { provider: "alpaca", secretType: "api_key", value: ["rotate", "key", randomBytes(4).toString("hex")].join("-") },
      { provider: "deepseek", secretType: "api_key", value: ["rotate", "deepseek", randomBytes(4).toString("hex")].join("-") },
    ] as const;
    await store.saveProviderSecrets({
      provider: "alpaca",
      secrets: [
        {
          provider: "alpaca",
          secretType: "api_key",
          ...sealSecret({
            keyring: oldRing,
            provider: "alpaca",
            secretType: "api_key",
            plaintext: secrets[0].value,
          }),
        },
      ],
      now: "2026-12-25T09:00:00.000Z",
    });
    await store.saveProviderSecrets({
      provider: "deepseek",
      secrets: [
        {
          provider: "deepseek",
          secretType: "api_key",
          ...sealSecret({
            keyring: oldRing,
            provider: "deepseek",
            secretType: "api_key",
            plaintext: secrets[1].value,
          }),
        },
      ],
      now: "2026-12-25T09:00:00.000Z",
    });
    const before = await pool.query<{ provider: string; secret_type: string; nonce: Buffer; ciphertext: Buffer }>(
      "SELECT provider, secret_type, nonce, ciphertext FROM vault_secrets ORDER BY provider, secret_type",
    );

    const result = await rotateVaultSecrets(pool, newRing, {
      now: "2026-12-25T11:00:00.000Z",
    });
    expect(result).toEqual({
      rotated: 2,
      activeKeyVersion: 2,
      previousKeyVersions: [1],
    });
    const afterRows = await store.getProviderSecrets("alpaca");
    const afterDeepseek = await store.getProviderSecrets("deepseek");
    expect(afterRows).toHaveLength(1);
    expect(afterDeepseek).toHaveLength(1);
    for (const row of [...afterRows, ...afterDeepseek]) {
      expect(row.keyVersion).toBe(2);
      expect(row.updatedAt).toBe("2026-12-25T11:00:00.000Z");
      expect(
        before.rows.find(
          (old) => old.provider === row.provider && old.secret_type === row.secretType,
        )?.ciphertext.equals(row.ciphertext),
      ).toBe(false);
      expect(
        before.rows.find(
          (old) => old.provider === row.provider && old.secret_type === row.secretType,
        )?.nonce.equals(row.nonce),
      ).toBe(false);
    }
    const rotatedAlpaca = afterRows[0];
    expect(
      openSecret({
        keyring: newRing,
        provider: "alpaca",
        secretType: "api_key",
        keyVersion: rotatedAlpaca?.keyVersion ?? 0,
        nonce: rotatedAlpaca?.nonce ?? Buffer.alloc(0),
        ciphertext: rotatedAlpaca?.ciphertext ?? Buffer.alloc(0),
        authTag: rotatedAlpaca?.authTag ?? Buffer.alloc(0),
      }),
    ).toBe(secrets[0].value);
    expect(rotatedAlpaca?.ciphertext.toString("utf8")).not.toContain(secrets[0].value);

    const auditRows = await pool.query<{
      actor: string;
      action: string;
      outcome: string;
      provider: string | null;
      metadata: Record<string, unknown>;
    }>("SELECT actor, action, outcome, provider, metadata FROM audit_events ORDER BY occurred_at");
    expect(auditRows.rows).toEqual([
      {
        actor: "cli",
        action: "vault.rotated",
        outcome: "success",
        provider: null,
        metadata: {
          keyVersion: 2,
          previousKeyVersions: [1],
          rowsReencrypted: 2,
        },
      },
    ]);
    expect(JSON.stringify(auditRows.rows)).not.toContain(secrets[0].value);
    expect(JSON.stringify(auditRows.rows)).not.toContain(secrets[1].value);
  });

  it("rolls back rotation without overwriting ciphertext on missing key versions or wrong keys", async () => {
    const oldMaterial = makeKeyringMaterial(1, [1]);
    const oldRing = VaultKeyring.parse(oldMaterial.json);
    const value = ["rotation", "rollback", randomBytes(4).toString("hex")].join("-");
    await store.saveProviderSecrets({
      provider: "alpaca",
      secrets: [
        {
          provider: "alpaca",
          secretType: "api_key",
          ...sealSecret({
            keyring: oldRing,
            provider: "alpaca",
            secretType: "api_key",
            plaintext: value,
          }),
        },
      ],
      now: "2026-12-25T09:00:00.000Z",
    });
    const before = await store.getProviderSecrets("alpaca");

    const missingVersionRing = VaultKeyring.parse(
      keyringDocument(2, { 2: randomBytes(32) }),
    );
    await expect(
      rotateVaultSecrets(pool, missingVersionRing, {
        now: "2026-12-25T12:00:00.000Z",
      }),
    ).rejects.toMatchObject({ reason: "unknown_key_version" });
    const afterMissing = await store.getProviderSecrets("alpaca");
    expect(afterMissing[0]?.keyVersion).toBe(1);
    expect(afterMissing[0]?.ciphertext.equals(before[0]?.ciphertext ?? Buffer.alloc(0))).toBe(
      true,
    );
    expect(afterMissing[0]?.nonce.equals(before[0]?.nonce ?? Buffer.alloc(0))).toBe(true);

    const wrongKeyRing = VaultKeyring.parse(
      keyringDocument(1, { 1: randomBytes(32) }),
    );
    await expect(
      rotateVaultSecrets(pool, wrongKeyRing, {
        now: "2026-12-25T12:01:00.000Z",
      }),
    ).rejects.toMatchObject({ reason: "decryption_failed" });
    const afterWrong = await store.getProviderSecrets("alpaca");
    expect(afterWrong[0]?.keyVersion).toBe(1);
    expect(afterWrong[0]?.ciphertext.equals(before[0]?.ciphertext ?? Buffer.alloc(0))).toBe(
      true,
    );

    const audits = await pool.query<{
      action: string;
      outcome: string;
      metadata: Record<string, unknown>;
    }>("SELECT action, outcome, metadata FROM audit_events ORDER BY occurred_at");
    expect(audits.rows).toEqual([
      {
        action: "vault.rotated",
        outcome: "failed",
        metadata: { reason: "unknown_key_version" },
      },
      {
        action: "vault.rotated",
        outcome: "failed",
        metadata: { reason: "decryption_failed" },
      },
    ]);
    expect(JSON.stringify(audits.rows)).not.toContain(value);
  });

  it("keeps the Audit Log insert-only and refuses update or delete", async () => {
    const auditStore = createPostgresAuditStore(pool);
    expect(Object.keys(auditStore)).toEqual(["append"]);
    await auditStore.append({
      actor: "admin:operator@example.test",
      action: "provider.credentials.saved",
      provider: "alpaca",
      outcome: "created",
      occurredAt: "2026-12-25T10:00:00.000Z",
      metadata: { fields: ["api_key", "api_secret"] },
    });
    const rows = await pool.query<{
      id: string;
      actor: string;
      action: string;
      provider: string | null;
      outcome: string;
      occurred_at: Date;
      metadata: Record<string, unknown>;
    }>("SELECT id, actor, action, provider, outcome, occurred_at, metadata FROM audit_events");
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      actor: "admin:operator@example.test",
      action: "provider.credentials.saved",
      provider: "alpaca",
      outcome: "created",
      occurred_at: new Date("2026-12-25T10:00:00.000Z"),
      metadata: { fields: ["api_key", "api_secret"] },
    });

    await expect(
      pool.query("UPDATE audit_events SET outcome = 'tampered'"),
    ).rejects.toThrow(/append-only/i);
    await expect(pool.query("DELETE FROM audit_events")).rejects.toThrow(/append-only/i);
    const after = await pool.query<{ outcome: string }>(
      "SELECT outcome FROM audit_events",
    );
    expect(after.rows.map((row) => row.outcome)).toEqual(["created"]);

    await expect(
      auditStore.append({
        actor: "admin:operator@example.test",
        action: "provider.connection.tested",
        provider: "alpaca",
        outcome: "failed",
        occurredAt: "2026-12-25T10:01:00.000Z",
        metadata: { reason: "invalid_credentials", secret: "synthetic-leak" } as never,
      }),
    ).rejects.toThrow();
    const count = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM audit_events",
    );
    expect(count.rows[0]?.count).toBe("1");
  });

  it("enforces vault column constraints at the database boundary", async () => {
    await expect(
      pool.query(
        `INSERT INTO vault_secrets (
           provider, secret_type, key_version, nonce, ciphertext, auth_tag,
           created_at, updated_at
         )
         VALUES ('alpaca', 'api_key', 1, $1, $2, $3, now(), now())`,
        [Buffer.alloc(11), Buffer.from("cipher"), Buffer.alloc(16)],
      ),
    ).rejects.toThrow();
    await expect(
      pool.query(
        `INSERT INTO vault_secrets (
           provider, secret_type, key_version, nonce, ciphertext, auth_tag,
           created_at, updated_at
         )
         VALUES ('alpaca', 'api_key', 1, $1, $2, $3, now(), now())`,
        [Buffer.alloc(12), Buffer.from("cipher"), Buffer.alloc(15)],
      ),
    ).rejects.toThrow();
    await expect(
      pool.query(
        `INSERT INTO vault_secrets (
           provider, secret_type, key_version, nonce, ciphertext, auth_tag,
           created_at, updated_at
         )
         VALUES ('alpaca', 'api_key', 0, $1, $2, $3, now(), now())`,
        [Buffer.alloc(12), Buffer.from("cipher"), Buffer.alloc(16)],
      ),
    ).rejects.toThrow();
    const ring = VaultKeyring.parse(makeKeyringMaterial(1, [1]).json);
    const sealed = sealSecret({
      keyring: ring,
      provider: "alpaca",
      secretType: "api_key",
      plaintext: "synthetic-valid",
    });
    const valid = await pool.query(
      `INSERT INTO vault_secrets (
         provider, secret_type, key_version, nonce, ciphertext, auth_tag,
         created_at, updated_at
       )
       VALUES ('alpaca', 'api_key', $1, $2, $3, $4, now(), now())`,
      [sealed.keyVersion, sealed.nonce, sealed.ciphertext, sealed.authTag],
    );
    expect(valid.rowCount).toBe(1);
  });
});

describe("VaultLockedError", () => {
  it("exposes a safe message without key material", () => {
    const error = new VaultLockedError("keyring_invalid");
    expect(error.message).toContain("Secret Vault is locked");
    expect(error.reason).toBe("keyring_invalid");
  });
});
