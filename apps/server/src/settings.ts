import type { FastifyInstance, FastifyReply } from "fastify";
import type {
  ProviderConfigRecord,
  SecretVaultStore,
  StoredVaultSecret,
  VaultSecretMetadata,
} from "@chartheart/db";
import {
  PROVIDER_DEFINITIONS,
  VaultLockedError,
  loadVaultKeyring,
  openSecret,
  providerDefinition,
  providerDeleteResponseSchema,
  providerIdSchema,
  providerSaveRequestSchema,
  providerSaveResponseSchema,
  providerSettingsResponseSchema,
  providerStatusSchema,
  providerTestReasonMessage,
  providerTestResponseSchema,
  sealSecret,
  trimTrailingSlashes,
  vaultLockedMessage,
  type AuditStore,
  type ProviderDefinition,
  type ProviderId,
  type ProviderSecretField,
  type ProviderSettingsResponse,
  type ProviderState,
  type ProviderStatus,
  type ProviderTestReason,
  type VaultKeyring,
  type VaultLockReason,
  type VaultStatus,
} from "@chartheart/shared";
import { getRequestAdminEmail } from "./auth.js";
import {
  createFetchProviderTransport,
  runProviderConnectionTest,
  type ProviderTransport,
} from "./providers.js";

export class SettingsHttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "SettingsHttpError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface ProviderSettingsServiceOptions {
  readonly vaultStore: SecretVaultStore;
  readonly auditStore: AuditStore;
  readonly clock: () => Date;
  readonly vaultKeyFile?: string;
  readonly readKeyFile?: (path: string) => string;
  readonly transport?: ProviderTransport;
}

interface KeyringInspection {
  readonly keyring: VaultKeyring | null;
  readonly status: VaultStatus;
}

interface ValidatedCredentials {
  readonly values: ReadonlyArray<{
    readonly field: ProviderSecretField;
    readonly label: string;
    readonly value: string;
  }>;
  readonly configBaseUrl?: string;
}

const PRINTABLE_SECRET_PATTERN = /^[\x21-\x7E]{1,1024}$/;

function uniquePush(target: string[], seen: Set<string>, message: string): void {
  if (!seen.has(message)) {
    seen.add(message);
    target.push(message);
  }
}

function inspectKeyring(
  vaultKeyFile: string | undefined,
  readKeyFile: ((path: string) => string) | undefined,
): KeyringInspection {
  try {
    const keyring =
      readKeyFile === undefined
        ? loadVaultKeyring(vaultKeyFile)
        : loadVaultKeyring(vaultKeyFile, readKeyFile);
    return {
      keyring,
      status: {
        state: "ready",
        activeKeyVersion: keyring.activeVersion,
        keyVersions: [...keyring.keyVersions()],
        reason: null,
        message: null,
      },
    };
  } catch (error) {
    if (error instanceof VaultLockedError) {
      return {
        keyring: null,
        status: {
          state: "locked",
          activeKeyVersion: null,
          keyVersions: [],
          reason: error.reason,
          message: error.message,
        },
      };
    }
    throw error;
  }
}

function normalizeBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 512) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.hostname.length === 0 ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return null;
  }
  const pathname = trimTrailingSlashes(url.pathname);
  return `${url.origin}${pathname}`;
}

function buildProviderStatus(
  definition: ProviderDefinition,
  vaultStatus: VaultStatus,
  keyring: VaultKeyring | null,
  metadata: readonly VaultSecretMetadata[],
  config: ProviderConfigRecord | null,
): ProviderStatus {
  const storedTypes = new Set(metadata.map((row) => row.secretType));
  const storedFields = definition.credentialFields
    .map((field) => field.name)
    .filter((name) => storedTypes.has(name));
  const keyVersions = [...new Set(metadata.map((row) => row.keyVersion))].sort(
    (left, right) => left - right,
  );
  const updatedAt =
    metadata.length === 0
      ? null
      : metadata
          .map((row) => row.updatedAt)
          .sort()
          .at(-1) ?? null;
  const configBaseUrl = config?.baseUrl ?? null;
  const lastTest =
    config?.lastTestOutcome != null && config.lastTestedAt !== null
      ? {
          outcome: config.lastTestOutcome,
          reason:
            config.lastTestOutcome === "success" ? null : config.lastTestReason,
          testedAt: config.lastTestedAt,
        }
      : null;

  const missingFields = definition.credentialFields.filter(
    (field) => !storedTypes.has(field.name),
  );
  const missingConfig =
    definition.configFields.some((field) => field.required) &&
    (configBaseUrl === null || configBaseUrl.length === 0);
  const unknownVersions =
    keyring === null
      ? []
      : keyVersions.filter((version) => !keyring.hasKeyVersion(version));

  let state: ProviderState;
  let configured: boolean;
  const gaps: string[] = [];
  const seenGaps = new Set<string>();

  if (vaultStatus.state === "locked") {
    state = "locked";
    configured = false;
    uniquePush(
      gaps,
      seenGaps,
      vaultStatus.message ?? "Secret Vault is locked.",
    );
  } else if (unknownVersions.length > 0) {
    state = "locked";
    configured = false;
    uniquePush(
      gaps,
      seenGaps,
      `Stored credentials use key version ${unknownVersions.join(", ")} which is missing from the vault keyring. Restore the key version or delete and re-enter the credentials.`,
    );
  } else if (definition.authMode === "public") {
    state = "available";
    configured = true;
  } else if (missingFields.length > 0) {
    state = "missing_credentials";
    configured = false;
    uniquePush(
      gaps,
      seenGaps,
      `${definition.name} ${missingFields
        .map((field) => field.label)
        .join(" and ")} ${missingFields.length > 1 ? "are" : "is"} not configured.`,
    );
  } else if (missingConfig) {
    state = "missing_configuration";
    configured = false;
    uniquePush(gaps, seenGaps, `${definition.name} Base URL is not configured.`);
  } else {
    state = "configured";
    configured = true;
    if (lastTest?.outcome === "failed") {
      uniquePush(
        gaps,
        seenGaps,
        `Last connection test failed: ${providerTestReasonMessage(
          lastTest.reason ?? "provider_unavailable",
        )}`,
      );
    }
  }

  const credentialUsable =
    configured &&
    state === "configured" &&
    lastTest?.outcome !== "failed";

  const capabilities: ProviderStatus["capabilities"] = [];
  switch (definition.id) {
    case "coinbase":
      capabilities.push(
        {
          id: "crypto_spot_market_data",
          label: "Crypto spot market data",
          state: "available",
          note: "Public BTC-USD spot quote feeds Market Pulse; additional symbols arrive in M2.",
        },
        {
          id: "crypto_candle_history",
          label: "Crypto candle history",
          state: "gap",
          note: "Coinbase candle history adapter arrives in M2.",
        },
      );
      break;
    case "alpaca":
      capabilities.push({
        id: "us_equities_market_data",
        label: "US equities and ETFs market data",
        state: credentialUsable ? "available" : "gap",
        note: credentialUsable
          ? lastTest?.outcome === "success"
            ? "Connection test succeeded; quote adapter wiring follows in a later ticket."
            : "Credentials stored; run Test connection to validate them."
          : lastTest?.outcome === "failed"
            ? providerTestReasonMessage(lastTest.reason ?? "provider_unavailable")
            : "Add Alpaca API key ID and secret.",
      });
      break;
    case "deepseek":
      capabilities.push({
        id: "ai_model_provider",
        label: "DeepSeek AI provider",
        state: "gap",
        note: "AI chat and Daily Brief arrive in Ticket 40.",
      });
      break;
    case "openai_compatible":
      capabilities.push({
        id: "openai_compatible_ai",
        label: "OpenAI-compatible AI endpoint",
        state: "gap",
        note: "AI chat and Daily Brief arrive in Ticket 40.",
      });
      break;
    case "ollama":
      capabilities.push({
        id: "local_ai",
        label: "Local-only AI mode with Ollama",
        state: "gap",
        note: "Local-only AI mode and the Ollama adapter arrive in Ticket 40.",
      });
      break;
  }
  for (const capability of capabilities) {
    if (capability.state === "gap" && capability.note !== null) {
      uniquePush(gaps, seenGaps, capability.note);
    }
  }

  return providerStatusSchema.parse({
    ...definition,
    state,
    configured,
    stored: {
      fields: storedFields,
      keyVersions,
      updatedAt,
    },
    config: {
      baseUrl: configBaseUrl,
    },
    lastTest,
    capabilities,
    gaps,
  });
}

export class ProviderSettingsService {
  readonly #vaultStore: SecretVaultStore;
  readonly #auditStore: AuditStore;
  readonly #clock: () => Date;
  readonly #vaultKeyFile: string | undefined;
  readonly #readKeyFile: ((path: string) => string) | undefined;
  readonly #transport: ProviderTransport;

  constructor(options: ProviderSettingsServiceOptions) {
    this.#vaultStore = options.vaultStore;
    this.#auditStore = options.auditStore;
    this.#clock = options.clock;
    this.#vaultKeyFile = options.vaultKeyFile;
    this.#readKeyFile = options.readKeyFile;
    this.#transport =
      options.transport ?? createFetchProviderTransport();
  }

  #inspectKeyring(): KeyringInspection {
    return inspectKeyring(this.#vaultKeyFile, this.#readKeyFile);
  }

  #parseProvider(raw: unknown): ProviderDefinition {
    const parsed = providerIdSchema.safeParse(raw);
    if (!parsed.success) {
      throw new SettingsHttpError(404, "unknown_provider", "Unknown provider");
    }
    return providerDefinition(parsed.data);
  }

  async #denyLocked(
    actor: string,
    provider: ProviderId,
    reason: VaultLockReason,
    occurredAt: string,
    extra?: string,
  ): Promise<never> {
    await this.#auditStore.append({
      actor,
      action: "vault.locked_denied",
      provider,
      outcome: "denied",
      occurredAt,
      metadata: { reason },
    });
    const base = vaultLockedMessage(reason);
    throw new SettingsHttpError(
      423,
      "vault_locked",
      extra === undefined ? base : `${base} ${extra}`,
    );
  }

  async #requireKeyring(
    actor: string,
    provider: ProviderId,
    occurredAt: string,
  ): Promise<VaultKeyring> {
    const inspection = this.#inspectKeyring();
    if (inspection.keyring === null) {
      return this.#denyLocked(
        actor,
        provider,
        inspection.status.reason ?? "keyring_invalid",
        occurredAt,
      );
    }
    return inspection.keyring;
  }

  #validateSaveInput(
    definition: ProviderDefinition,
    body: unknown,
  ): ValidatedCredentials {
    if (definition.credentialFields.length === 0) {
      throw new SettingsHttpError(
        400,
        "provider_not_configurable",
        `${definition.name} is public and does not accept credentials`,
      );
    }
    const parsed = providerSaveRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new SettingsHttpError(
        400,
        "validation_error",
        "Request body is invalid",
      );
    }
    if (parsed.data.credentials === undefined) {
      throw new SettingsHttpError(
        400,
        "validation_error",
        "Credentials are required",
      );
    }
    const allowedFields = new Set<string>(
      definition.credentialFields.map((field) => field.name),
    );
    for (const key of Object.keys(parsed.data.credentials)) {
      if (!allowedFields.has(key)) {
        throw new SettingsHttpError(
          400,
          "validation_error",
          "Credentials contain an unsupported field",
        );
      }
    }

    const values: Array<{
      readonly field: ProviderSecretField;
      readonly label: string;
      readonly value: string;
    }> = [];
    for (const field of definition.credentialFields) {
      const value = parsed.data.credentials[field.name];
      if (typeof value !== "string" || !PRINTABLE_SECRET_PATTERN.test(value)) {
        throw new SettingsHttpError(
          400,
          "validation_error",
          `Enter a valid ${field.label}`,
        );
      }
      values.push({ field: field.name, label: field.label, value });
    }

    if (definition.configFields.length === 0) {
      if (parsed.data.config !== undefined) {
        throw new SettingsHttpError(
          400,
          "validation_error",
          `${definition.name} does not accept configuration`,
        );
      }
      return { values };
    }

    const baseUrlField = definition.configFields.find(
      (field) => field.name === "base_url",
    );
    if (baseUrlField === undefined) {
      throw new SettingsHttpError(
        400,
        "validation_error",
        "Unsupported provider configuration",
      );
    }
    const rawBaseUrl = parsed.data.config?.base_url;
    if (rawBaseUrl === undefined) {
      if (baseUrlField.required) {
        throw new SettingsHttpError(
          400,
          "validation_error",
          `${definition.name} Base URL is required`,
        );
      }
      return { values };
    }
    const normalized = normalizeBaseUrl(rawBaseUrl);
    if (normalized === null) {
      throw new SettingsHttpError(
        400,
        "validation_error",
        "Enter a valid Base URL (http or https)",
      );
    }
    return { values, configBaseUrl: normalized };
  }

  async getSettings(): Promise<ProviderSettingsResponse> {
    const inspection = this.#inspectKeyring();
    const [metadata, configs] = await Promise.all([
      this.#vaultStore.listSecretMetadata(),
      this.#vaultStore.listProviderConfigs(),
    ]);
    const providers = PROVIDER_DEFINITIONS.map((definition) =>
      buildProviderStatus(
        definition,
        inspection.status,
        inspection.keyring,
        metadata.filter((row) => row.provider === definition.id),
        configs.find((config) => config.provider === definition.id) ?? null,
      ),
    );
    return providerSettingsResponseSchema.parse({
      vault: inspection.status,
      providers,
    });
  }

  async saveCredentials(
    actor: string,
    rawProvider: unknown,
    body: unknown,
  ): Promise<ReturnType<typeof providerSaveResponseSchema.parse>> {
    const definition = this.#parseProvider(rawProvider);
    const validated = this.#validateSaveInput(definition, body);
    const now = this.#clock().toISOString();
    const keyring = await this.#requireKeyring(actor, definition.id, now);

    const existing = await this.#vaultStore.getProviderSecrets(definition.id);
    for (const row of existing) {
      try {
        openSecret({
          keyring,
          provider: row.provider,
          secretType: row.secretType,
          keyVersion: row.keyVersion,
          nonce: row.nonce,
          ciphertext: row.ciphertext,
          authTag: row.authTag,
        });
      } catch (error) {
        if (error instanceof VaultLockedError) {
          return this.#denyLocked(
            actor,
            definition.id,
            error.reason,
            now,
            "Existing stored credentials were left unchanged; delete them before saving replacements.",
          );
        }
        throw error;
      }
    }

    const secrets = validated.values.map(({ field, value }) => {
      const sealed = sealSecret({
        keyring,
        provider: definition.id,
        secretType: field,
        plaintext: value,
      });
      return {
        provider: definition.id,
        secretType: field,
        keyVersion: sealed.keyVersion,
        nonce: sealed.nonce,
        ciphertext: sealed.ciphertext,
        authTag: sealed.authTag,
      };
    });

    const saved = await this.#vaultStore.saveProviderSecrets({
      provider: definition.id,
      secrets,
      now,
      ...(validated.configBaseUrl === undefined
        ? {}
        : { configBaseUrl: validated.configBaseUrl }),
    });
    const fields = validated.values.map(({ field }) => field);
    await this.#auditStore.append({
      actor,
      action: "provider.credentials.saved",
      provider: definition.id,
      outcome: saved.replaced ? "replaced" : "created",
      occurredAt: now,
      metadata: { fields },
    });

    const settings = await this.getSettings();
    const provider = settings.providers.find(
      (entry) => entry.id === definition.id,
    );
    if (provider === undefined) {
      throw new Error("Saved provider is missing from settings response");
    }
    return providerSaveResponseSchema.parse({
      vault: settings.vault,
      provider,
      result: {
        outcome: saved.replaced ? "replaced" : "created",
        fields,
        savedAt: now,
      },
    });
  }

  async deleteCredentials(
    actor: string,
    rawProvider: unknown,
  ): Promise<ReturnType<typeof providerDeleteResponseSchema.parse>> {
    const definition = this.#parseProvider(rawProvider);
    if (definition.credentialFields.length === 0) {
      throw new SettingsHttpError(
        400,
        "provider_not_configurable",
        `${definition.name} is public and does not store credentials`,
      );
    }
    const now = this.#clock().toISOString();
    await this.#requireKeyring(actor, definition.id, now);

    const metadata = await this.#vaultStore.listSecretMetadata();
    const storedTypes = new Set(
      metadata
        .filter((row) => row.provider === definition.id)
        .map((row) => row.secretType),
    );
    const fields = definition.credentialFields
      .map((field) => field.name)
      .filter((name) => storedTypes.has(name));
    await this.#vaultStore.deleteProviderSecrets(definition.id, now);
    await this.#auditStore.append({
      actor,
      action: "provider.credentials.deleted",
      provider: definition.id,
      outcome: "deleted",
      occurredAt: now,
      metadata: { fields },
    });

    const settings = await this.getSettings();
    const provider = settings.providers.find(
      (entry) => entry.id === definition.id,
    );
    if (provider === undefined) {
      throw new Error("Deleted provider is missing from settings response");
    }
    return providerDeleteResponseSchema.parse({
      vault: settings.vault,
      provider,
      result: {
        outcome: "deleted",
        fields,
        deletedAt: now,
      },
    });
  }

  async testConnection(
    actor: string,
    rawProvider: unknown,
  ): Promise<ReturnType<typeof providerTestResponseSchema.parse>> {
    const definition = this.#parseProvider(rawProvider);
    if (!definition.testable) {
      throw new SettingsHttpError(
        400,
        "provider_not_testable",
        `${definition.name} does not support a connection test`,
      );
    }
    const now = this.#clock().toISOString();
    const keyring = await this.#requireKeyring(actor, definition.id, now);
    const rows = await this.#vaultStore.getProviderSecrets(definition.id);
    const rowsByType = new Map<string, StoredVaultSecret>(
      rows.map((row) => [row.secretType, row]),
    );
    const config = await this.#vaultStore.getProviderConfig(definition.id);
    const baseUrl = config?.baseUrl ?? null;

    const finish = async (
      reason: ProviderTestReason | null,
    ): Promise<ReturnType<typeof providerTestResponseSchema.parse>> => {
      const outcome = reason === null ? "success" : "failed";
      const testedAt = now;
      await this.#vaultStore.recordProviderTest({
        provider: definition.id,
        outcome,
        reason,
        testedAt,
      });
      await this.#auditStore.append({
        actor,
        action: "provider.connection.tested",
        provider: definition.id,
        outcome,
        occurredAt: testedAt,
        ...(reason === null ? {} : { metadata: { reason } }),
      });
      const settings = await this.getSettings();
      const provider = settings.providers.find(
        (entry) => entry.id === definition.id,
      );
      if (provider === undefined) {
        throw new Error("Tested provider is missing from settings response");
      }
      return providerTestResponseSchema.parse({
        vault: settings.vault,
        provider,
        result: {
          outcome,
          reason,
          message: providerTestReasonMessage(reason),
          testedAt,
        },
      });
    };

    if (definition.credentialFields.some((field) => !rowsByType.has(field.name))) {
      return finish("missing_credentials");
    }
    if (
      definition.configFields.some((field) => field.required) &&
      (baseUrl === null || baseUrl.length === 0)
    ) {
      return finish("missing_configuration");
    }

    const secrets: Partial<Record<"api_key" | "api_secret", string>> = {};
    for (const field of definition.credentialFields) {
      const row = rowsByType.get(field.name);
      if (row === undefined) {
        return finish("missing_credentials");
      }
      try {
        secrets[field.name] = openSecret({
          keyring,
          provider: row.provider,
          secretType: row.secretType,
          keyVersion: row.keyVersion,
          nonce: row.nonce,
          ciphertext: row.ciphertext,
          authTag: row.authTag,
        });
      } catch (error) {
        if (error instanceof VaultLockedError) {
          return this.#denyLocked(actor, definition.id, error.reason, now);
        }
        throw error;
      }
    }

    const result = await runProviderConnectionTest(
      {
        provider: definition.id,
        secrets,
        baseUrl,
      },
      this.#transport,
    );
    return finish(
      result.outcome === "success"
        ? null
        : (result.reason ?? "provider_unavailable"),
    );
  }
}

function sendSettingsError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof SettingsHttpError) {
    return reply.code(error.statusCode).send({
      error: {
        code: error.code,
        message: error.message,
      },
    });
  }
  throw error;
}

function providerParam(request: {
  readonly params: unknown;
}): unknown {
  const params = request.params;
  if (typeof params === "object" && params !== null && "provider" in params) {
    return (params as { provider?: unknown }).provider;
  }
  return undefined;
}

export function registerSettingsRoutes(
  app: FastifyInstance,
  service: ProviderSettingsService,
): void {
  app.get("/api/settings/providers", async (_request, reply) => {
    return reply.code(200).send(await service.getSettings());
  });

  app.put("/api/settings/providers/:provider/credentials", async (request, reply) => {
    const actor = `admin:${getRequestAdminEmail(request)}`;
    try {
      const response = await service.saveCredentials(
        actor,
        providerParam(request),
        request.body,
      );
      return reply.code(200).send(response);
    } catch (error) {
      return sendSettingsError(reply, error);
    }
  });

  app.delete(
    "/api/settings/providers/:provider/credentials",
    async (request, reply) => {
      const actor = `admin:${getRequestAdminEmail(request)}`;
      try {
        const response = await service.deleteCredentials(
          actor,
          providerParam(request),
        );
        return reply.code(200).send(response);
      } catch (error) {
        return sendSettingsError(reply, error);
      }
    },
  );

  app.post("/api/settings/providers/:provider/test", async (request, reply) => {
    const actor = `admin:${getRequestAdminEmail(request)}`;
    try {
      const response = await service.testConnection(
        actor,
        providerParam(request),
      );
      return reply.code(200).send(response);
    } catch (error) {
      return sendSettingsError(reply, error);
    }
  });
}
