/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles return Promise-returning interfaces */
import { randomBytes, randomUUID } from "node:crypto";
import type {
  AuditEventInput,
  AuditEventRecord,
  AuditStore,
  ProviderTestOutcome,
  ProviderTestReason,
} from "@chartheart/shared";
import { auditEventInputSchema } from "@chartheart/shared";
import type {
  ProviderConfigRecord as DbProviderConfigRecord,
  RecordProviderTestInput,
  SaveProviderConfigInput,
  SaveProviderSecretsInput,
  SecretVaultStore,
  StoredVaultSecret,
  VaultSecretMetadata,
} from "@chartheart/db";

type ProviderConfigRecord = DbProviderConfigRecord;

export interface MemoryAuditStore extends AuditStore {
  snapshotEvents(): readonly AuditEventRecord[];
}

export function createMemoryAuditStore(): MemoryAuditStore {
  const events: AuditEventRecord[] = [];
  return {
    async append(input: AuditEventInput): Promise<void> {
      const parsed = auditEventInputSchema.parse(input);
      events.push({
        id: randomUUID(),
        ...parsed,
        metadata: parsed.metadata ?? {},
      });
    },
    snapshotEvents(): readonly AuditEventRecord[] {
      return events.map((event) => ({
        ...event,
        metadata: { ...event.metadata },
      }));
    },
  };
}

export interface MemorySecretVaultStore extends SecretVaultStore {
  snapshotSecrets(): readonly StoredVaultSecret[];
  snapshotConfigs(): readonly DbProviderConfigRecord[];
}

function cloneSecret(secret: StoredVaultSecret): StoredVaultSecret {
  return {
    ...secret,
    nonce: Buffer.from(secret.nonce),
    ciphertext: Buffer.from(secret.ciphertext),
    authTag: Buffer.from(secret.authTag),
  };
}

function cloneConfig(config: ProviderConfigRecord): DbProviderConfigRecord {
  return { ...config, models: [...config.models] };
}

export function createMemorySecretVaultStore(
  initialSecrets: readonly StoredVaultSecret[] = [],
  initialConfigs: readonly ProviderConfigRecord[] = [],
): MemorySecretVaultStore {
  const secrets = new Map<string, StoredVaultSecret>();
  const configs = new Map<string, ProviderConfigRecord>();
  const key = (provider: string, secretType: string): string =>
    `${provider}:${secretType}`;
  for (const secret of initialSecrets) {
    secrets.set(key(secret.provider, secret.secretType), cloneSecret(secret));
  }
  for (const config of initialConfigs) {
    configs.set(config.provider, cloneConfig(config));
  }

  return {
    async listSecretMetadata(): Promise<readonly VaultSecretMetadata[]> {
      return [...secrets.values()]
        .map((secret) => ({
          provider: secret.provider,
          secretType: secret.secretType,
          keyVersion: secret.keyVersion,
          createdAt: secret.createdAt,
          updatedAt: secret.updatedAt,
        }))
        .sort((left, right) =>
          `${left.provider}:${left.secretType}`.localeCompare(
            `${right.provider}:${right.secretType}`,
          ),
        );
    },

    async getProviderSecrets(
      provider: string,
    ): Promise<readonly StoredVaultSecret[]> {
      return [...secrets.values()]
        .filter((secret) => secret.provider === provider)
        .sort((left, right) => left.secretType.localeCompare(right.secretType))
        .map(cloneSecret);
    },

    async saveProviderSecrets(
      input: SaveProviderSecretsInput,
    ): Promise<{ readonly replaced: boolean }> {
      const existing = [...secrets.values()].some(
        (secret) => secret.provider === input.provider,
      );
      for (const [secretKey, secret] of [...secrets.entries()]) {
        if (secret.provider === input.provider) {
          secrets.delete(secretKey);
        }
      }
      for (const secret of input.secrets) {
        secrets.set(key(secret.provider, secret.secretType), {
          provider: secret.provider,
          secretType: secret.secretType,
          keyVersion: secret.keyVersion,
          nonce: Buffer.from(secret.nonce),
          ciphertext: Buffer.from(secret.ciphertext),
          authTag: Buffer.from(secret.authTag),
          createdAt: input.now,
          updatedAt: input.now,
        });
      }
      const existingConfig = configs.get(input.provider);
      if (existingConfig !== undefined) {
        configs.set(input.provider, {
          ...existingConfig,
          baseUrl:
            input.configBaseUrl === undefined
              ? existingConfig.baseUrl
              : input.configBaseUrl,
          models: [],
          lastTestOutcome: null,
          lastTestReason: null,
          lastTestedAt: null,
          updatedAt: input.now,
        });
      } else if (input.configBaseUrl !== undefined) {
        configs.set(input.provider, {
          provider: input.provider,
          baseUrl: input.configBaseUrl,
          models: [],
          lastTestOutcome: null,
          lastTestReason: null,
          lastTestedAt: null,
          updatedAt: input.now,
        });
      }
      return { replaced: existing };
    },

    async saveProviderConfig(
      input: SaveProviderConfigInput,
    ): Promise<{ readonly replaced: boolean }> {
      const existing = configs.get(input.provider);
      configs.set(input.provider, {
        provider: input.provider,
        baseUrl: input.baseUrl,
        models: [],
        lastTestOutcome: null,
        lastTestReason: null,
        lastTestedAt: null,
        updatedAt: input.now,
      });
      return { replaced: existing !== undefined };
    },

    async deleteProviderSecrets(provider: string, now: string): Promise<number> {
      let deleted = 0;
      for (const [secretKey, secret] of [...secrets.entries()]) {
        if (secret.provider === provider) {
          secrets.delete(secretKey);
          deleted += 1;
        }
      }
      const existingConfig = configs.get(provider);
      if (existingConfig !== undefined) {
        configs.set(provider, {
          ...existingConfig,
          models: [],
          lastTestOutcome: null,
          lastTestReason: null,
          lastTestedAt: null,
          updatedAt: now,
        });
      }
      return deleted;
    },

    async listProviderConfigs(): Promise<readonly DbProviderConfigRecord[]> {
      return [...configs.values()]
        .map(cloneConfig)
        .sort((left, right) => left.provider.localeCompare(right.provider));
    },

    async getProviderConfig(
      provider: string,
    ): Promise<DbProviderConfigRecord | null> {
      const config = configs.get(provider);
      return config === undefined ? null : cloneConfig(config);
    },

    async recordProviderTest(
      input: RecordProviderTestInput,
    ): Promise<DbProviderConfigRecord> {
      const existing = configs.get(input.provider);
      const next: DbProviderConfigRecord = {
        provider: input.provider,
        baseUrl: existing?.baseUrl ?? null,
        models:
          input.models === undefined
            ? [...(existing?.models ?? [])]
            : [...input.models],
        lastTestOutcome: input.outcome,
        lastTestReason: input.reason,
        lastTestedAt: input.testedAt,
        updatedAt: input.testedAt,
      };
      configs.set(input.provider, next);
      return cloneConfig(next);
    },

    snapshotSecrets(): readonly StoredVaultSecret[] {
      return [...secrets.values()].map(cloneSecret);
    },

    snapshotConfigs(): readonly DbProviderConfigRecord[] {
      return [...configs.values()].map(cloneConfig);
    },
  };
}

export interface TestKeyringMaterial {
  readonly activeVersion: number;
  readonly keyBase64ByVersion: Readonly<Record<number, string>>;
  readonly json: string;
}

export function createTestKeyringMaterial(
  activeVersion: number,
  versions: readonly number[],
): TestKeyringMaterial {
  const keyBase64ByVersion: Record<number, string> = {};
  const keys: Record<string, string> = {};
  for (const version of new Set([activeVersion, ...versions])) {
    const encoded = randomBytes(32).toString("base64");
    keyBase64ByVersion[version] = encoded;
    keys[String(version)] = encoded;
  }
  return {
    activeVersion,
    keyBase64ByVersion,
    json: JSON.stringify({ activeVersion, keys }),
  };
}

export function keyringReader(json: string): (path: string) => string {
  return (path: string) => {
    if (path.length === 0) {
      throw new Error("missing path");
    }
    return json;
  };
}

export type { ProviderTestOutcome, ProviderTestReason };
