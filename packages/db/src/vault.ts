import type { Pool, PoolClient } from "pg";
import {
  PROVIDER_TEST_REASONS,
  auditEventInputSchema,
  openSecret,
  sealSecret,
  type ProviderTestOutcome,
  type ProviderTestReason,
  type VaultKeyring,
} from "@chartheart/shared";
import { insertAuditEvent } from "./audit.js";

export interface VaultSecretMetadata {
  readonly provider: string;
  readonly secretType: string;
  readonly keyVersion: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StoredVaultSecret extends VaultSecretMetadata {
  readonly nonce: Buffer;
  readonly ciphertext: Buffer;
  readonly authTag: Buffer;
}

export interface SaveEncryptedSecretInput {
  readonly provider: string;
  readonly secretType: string;
  readonly keyVersion: number;
  readonly nonce: Buffer;
  readonly ciphertext: Buffer;
  readonly authTag: Buffer;
}

export interface SaveProviderSecretsInput {
  readonly provider: string;
  readonly secrets: readonly SaveEncryptedSecretInput[];
  readonly configBaseUrl?: string | null;
  readonly now: string;
}

export interface ProviderConfigRecord {
  readonly provider: string;
  readonly baseUrl: string | null;
  readonly models: readonly string[];
  readonly lastTestOutcome: ProviderTestOutcome | null;
  readonly lastTestReason: ProviderTestReason | null;
  readonly lastTestedAt: string | null;
  readonly updatedAt: string;
}

export interface RecordProviderTestInput {
  readonly provider: string;
  readonly outcome: ProviderTestOutcome;
  readonly reason: ProviderTestReason | null;
  readonly testedAt: string;
  readonly models?: readonly string[];
}

export interface SaveProviderConfigInput {
  readonly provider: string;
  readonly baseUrl: string;
  readonly now: string;
}

export interface SecretVaultStore {
  listSecretMetadata(): Promise<readonly VaultSecretMetadata[]>;
  getProviderSecrets(provider: string): Promise<readonly StoredVaultSecret[]>;
  saveProviderSecrets(
    input: SaveProviderSecretsInput,
  ): Promise<{ readonly replaced: boolean }>;
  saveProviderConfig(
    input: SaveProviderConfigInput,
  ): Promise<{ readonly replaced: boolean }>;
  deleteProviderSecrets(provider: string, now: string): Promise<number>;
  listProviderConfigs(): Promise<readonly ProviderConfigRecord[]>;
  getProviderConfig(provider: string): Promise<ProviderConfigRecord | null>;
  recordProviderTest(input: RecordProviderTestInput): Promise<ProviderConfigRecord>;
}

interface SecretRow {
  provider: string;
  secret_type: string;
  key_version: number;
  nonce: Buffer;
  ciphertext: Buffer;
  auth_tag: Buffer;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ConfigRow {
  provider: string;
  base_url: string | null;
  models: unknown;
  last_test_outcome: string | null;
  last_test_reason: string | null;
  last_tested_at: Date | string | null;
  updated_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toIsoOrNull(value: Date | string | null): string | null {
  return value === null ? null : toIso(value);
}

function toTestOutcome(value: string | null): ProviderTestOutcome | null {
  return value === "success" || value === "failed" ? value : null;
}

function toTestReason(value: string | null): ProviderTestReason | null {
  if (
    value !== null &&
    (PROVIDER_TEST_REASONS as readonly string[]).includes(value)
  ) {
    return value as ProviderTestReason;
  }
  return null;
}

function mapSecretRow(row: SecretRow): StoredVaultSecret {
  return {
    provider: row.provider,
    secretType: row.secret_type,
    keyVersion: row.key_version,
    nonce: Buffer.from(row.nonce),
    ciphertext: Buffer.from(row.ciphertext),
    authTag: Buffer.from(row.auth_tag),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapSecretMetadata(row: SecretRow): VaultSecretMetadata {
  return {
    provider: row.provider,
    secretType: row.secret_type,
    keyVersion: row.key_version,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function toModels(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

function mapConfigRow(row: ConfigRow): ProviderConfigRecord {
  return {
    provider: row.provider,
    baseUrl: row.base_url,
    models: toModels(row.models),
    lastTestOutcome: toTestOutcome(row.last_test_outcome),
    lastTestReason: toTestReason(row.last_test_reason),
    lastTestedAt: toIsoOrNull(row.last_tested_at),
    updatedAt: toIso(row.updated_at),
  };
}

async function withTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const SECRET_COLUMNS = `
  provider,
  secret_type,
  key_version,
  nonce,
  ciphertext,
  auth_tag,
  created_at,
  updated_at
`;

const CONFIG_COLUMNS = `
  provider,
  base_url,
  models,
  last_test_outcome,
  last_test_reason,
  last_tested_at,
  updated_at
`;

export function createPostgresSecretVaultStore(pool: Pool): SecretVaultStore {
  return {
    async listSecretMetadata(): Promise<readonly VaultSecretMetadata[]> {
      const result = await pool.query<SecretRow>(
        `SELECT ${SECRET_COLUMNS}
         FROM vault_secrets
         ORDER BY provider ASC, secret_type ASC`,
      );
      return result.rows.map(mapSecretMetadata);
    },

    async getProviderSecrets(
      provider: string,
    ): Promise<readonly StoredVaultSecret[]> {
      const result = await pool.query<SecretRow>(
        `SELECT ${SECRET_COLUMNS}
         FROM vault_secrets
         WHERE provider = $1
         ORDER BY secret_type ASC`,
        [provider],
      );
      return result.rows.map(mapSecretRow);
    },

    async saveProviderSecrets(
      input: SaveProviderSecretsInput,
    ): Promise<{ readonly replaced: boolean }> {
      return withTransaction(pool, async (client) => {
        const existing = await client.query<{ secret_type: string }>(
          `SELECT secret_type
           FROM vault_secrets
           WHERE provider = $1
           FOR UPDATE`,
          [input.provider],
        );
        const replaced = existing.rowCount !== null && existing.rowCount > 0;

        await client.query("DELETE FROM vault_secrets WHERE provider = $1", [
          input.provider,
        ]);
        for (const secret of input.secrets) {
          await client.query(
            `INSERT INTO vault_secrets (
               provider, secret_type, key_version, nonce, ciphertext, auth_tag,
               created_at, updated_at
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
            [
              secret.provider,
              secret.secretType,
              secret.keyVersion,
              secret.nonce,
              secret.ciphertext,
              secret.authTag,
              input.now,
            ],
          );
        }

        const configProvided = input.configBaseUrl !== undefined;
        const updated = await client.query(
          `UPDATE provider_configs
           SET base_url = CASE WHEN $2::boolean THEN $3 ELSE base_url END,
               models = '[]'::jsonb,
               last_test_outcome = NULL,
               last_test_reason = NULL,
               last_tested_at = NULL,
               updated_at = $4
           WHERE provider = $1`,
          [
            input.provider,
            configProvided,
            input.configBaseUrl ?? null,
            input.now,
          ],
        );
        if ((updated.rowCount ?? 0) === 0 && configProvided) {
          await client.query(
            `INSERT INTO provider_configs (provider, base_url, models, updated_at)
             VALUES ($1, $2, '[]'::jsonb, $3)`,
            [input.provider, input.configBaseUrl ?? null, input.now],
          );
        }
        return { replaced };
      });
    },

    async saveProviderConfig(
      input: SaveProviderConfigInput,
    ): Promise<{ readonly replaced: boolean }> {
      return withTransaction(pool, async (client) => {
        const existing = await client.query<{ provider: string }>(
          `SELECT provider
           FROM provider_configs
           WHERE provider = $1
           FOR UPDATE`,
          [input.provider],
        );
        const replaced = existing.rowCount !== null && existing.rowCount > 0;
        await client.query(
          `INSERT INTO provider_configs (
             provider, base_url, models, last_test_outcome, last_test_reason,
             last_tested_at, updated_at
           )
           VALUES ($1, $2, '[]'::jsonb, NULL, NULL, NULL, $3)
           ON CONFLICT (provider) DO UPDATE SET
             base_url = EXCLUDED.base_url,
             models = '[]'::jsonb,
             last_test_outcome = NULL,
             last_test_reason = NULL,
             last_tested_at = NULL,
             updated_at = EXCLUDED.updated_at`,
          [input.provider, input.baseUrl, input.now],
        );
        return { replaced };
      });
    },

    async deleteProviderSecrets(provider: string, now: string): Promise<number> {
      return withTransaction(pool, async (client) => {
        const deleted = await client.query(
          "DELETE FROM vault_secrets WHERE provider = $1",
          [provider],
        );
        await client.query(
          `UPDATE provider_configs
           SET models = '[]'::jsonb,
               last_test_outcome = NULL,
               last_test_reason = NULL,
               last_tested_at = NULL,
               updated_at = $2
           WHERE provider = $1`,
          [provider, now],
        );
        return deleted.rowCount ?? 0;
      });
    },

    async listProviderConfigs(): Promise<readonly ProviderConfigRecord[]> {
      const result = await pool.query<ConfigRow>(
        `SELECT ${CONFIG_COLUMNS}
         FROM provider_configs
         ORDER BY provider ASC`,
      );
      return result.rows.map(mapConfigRow);
    },

    async getProviderConfig(provider: string): Promise<ProviderConfigRecord | null> {
      const result = await pool.query<ConfigRow>(
        `SELECT ${CONFIG_COLUMNS}
         FROM provider_configs
         WHERE provider = $1`,
        [provider],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapConfigRow(row);
    },

    async recordProviderTest(
      input: RecordProviderTestInput,
    ): Promise<ProviderConfigRecord> {
      const modelsJson =
        input.models === undefined ? null : JSON.stringify([...input.models]);
      const result = await pool.query<ConfigRow>(
        `INSERT INTO provider_configs (
           provider, base_url, models, last_test_outcome, last_test_reason,
           last_tested_at, updated_at
         )
         VALUES ($1, NULL, COALESCE($5::jsonb, '[]'::jsonb), $2, $3, $4, $4)
         ON CONFLICT (provider)
         DO UPDATE SET
           models = COALESCE($5::jsonb, provider_configs.models),
           last_test_outcome = EXCLUDED.last_test_outcome,
           last_test_reason = EXCLUDED.last_test_reason,
           last_tested_at = EXCLUDED.last_tested_at,
           updated_at = EXCLUDED.updated_at
         RETURNING ${CONFIG_COLUMNS}`,
        [
          input.provider,
          input.outcome,
          input.reason,
          input.testedAt,
          modelsJson,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("Postgres did not return the updated provider config");
      }
      return mapConfigRow(row);
    },
  };
}

export interface RotateVaultSecretsResult {
  readonly rotated: number;
  readonly activeKeyVersion: number;
  readonly previousKeyVersions: readonly number[];
}

export interface RotateVaultSecretsOptions {
  readonly now: string;
  readonly actor?: string;
}

function auditReasonOf(error: unknown): "decryption_failed" | "unknown_key_version" | null {
  if (
    typeof error === "object" &&
    error !== null &&
    "reason" in error &&
    ((error as { reason?: unknown }).reason === "decryption_failed" ||
      (error as { reason?: unknown }).reason === "unknown_key_version")
  ) {
    return (error as { reason: "decryption_failed" | "unknown_key_version" }).reason;
  }
  return null;
}

/**
 * Re-encrypt every vault row with the keyring's active version inside one
 * transaction. Any decryption or encryption failure rolls the whole rotation
 * back, leaving existing ciphertext untouched.
 */
export async function rotateVaultSecrets(
  pool: Pool,
  keyring: VaultKeyring,
  options: RotateVaultSecretsOptions,
): Promise<RotateVaultSecretsResult> {
  const actor = options.actor ?? "cli";
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query<SecretRow>(
      `SELECT ${SECRET_COLUMNS}
       FROM vault_secrets
       ORDER BY provider ASC, secret_type ASC
       FOR UPDATE`,
    );
    const previousVersions = new Set<number>();
    const updates: Array<{
      readonly provider: string;
      readonly secretType: string;
      readonly keyVersion: number;
      readonly nonce: Buffer;
      readonly ciphertext: Buffer;
      readonly authTag: Buffer;
    }> = [];

    for (const row of existing.rows) {
      previousVersions.add(row.key_version);
      const plaintext = openSecret({
        keyring,
        provider: row.provider,
        secretType: row.secret_type,
        keyVersion: row.key_version,
        nonce: Buffer.from(row.nonce),
        ciphertext: Buffer.from(row.ciphertext),
        authTag: Buffer.from(row.auth_tag),
      });
      const sealed = sealSecret({
        keyring,
        provider: row.provider,
        secretType: row.secret_type,
        plaintext,
      });
      updates.push({
        provider: row.provider,
        secretType: row.secret_type,
        keyVersion: sealed.keyVersion,
        nonce: sealed.nonce,
        ciphertext: sealed.ciphertext,
        authTag: sealed.authTag,
      });
    }

    for (const update of updates) {
      await client.query(
        `UPDATE vault_secrets
         SET key_version = $1,
             nonce = $2,
             ciphertext = $3,
             auth_tag = $4,
             updated_at = $5
         WHERE provider = $6 AND secret_type = $7`,
        [
          update.keyVersion,
          update.nonce,
          update.ciphertext,
          update.authTag,
          options.now,
          update.provider,
          update.secretType,
        ],
      );
    }

    const previousKeyVersions = [...previousVersions].sort(
      (left, right) => left - right,
    );
    const audit = auditEventInputSchema.parse({
      actor,
      action: "vault.rotated",
      provider: null,
      outcome: "success",
      occurredAt: options.now,
      metadata: {
        keyVersion: keyring.activeVersion,
        previousKeyVersions,
        rowsReencrypted: updates.length,
      },
    });
    await insertAuditEvent(client, audit);
    await client.query("COMMIT");
    return {
      rotated: updates.length,
      activeKeyVersion: keyring.activeVersion,
      previousKeyVersions,
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const reason = auditReasonOf(error);
    if (reason !== null) {
      try {
        const audit = auditEventInputSchema.parse({
          actor,
          action: "vault.rotated",
          provider: null,
          outcome: "failed",
          occurredAt: options.now,
          metadata: { reason },
        });
        await insertAuditEvent(pool, audit);
      } catch {
        // Preserve the original rotation failure if the audit insert fails.
      }
    }
    throw error;
  } finally {
    client.release();
  }
}
