import type { FastifyInstance, FastifyReply } from "fastify";
import type {
  ProviderConfigRecord,
  SecretVaultStore,
  StoredVaultSecret,
  VaultSecretMetadata,
} from "@chartheart/db";
import {
  PROVIDER_DEFINITIONS,
  PROVIDER_DISABLED_CODE,
  VaultLockedError,
  isRetryableProviderTestReason,
  loadVaultKeyring,
  openSecret,
  providerDefinition,
  providerDisabledMessage,
  defaultAiBaseUrl,
  isAiProviderId,
  normalizeModelIds,
  providerDeleteResponseSchema,
  providerIdSchema,
  providerRetryGuidance,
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
  type ControlStore,
  type ProviderCapabilityDefinition,
  type ProviderDefinition,
  type ProviderId,
  type ProviderSecretField,
  type ProviderSettingsResponse,
  type ProviderState,
  type ProviderStatus,
  type VaultKeyring,
  type VaultLockReason,
  type VaultStatus,
} from "@chartheart/shared";
import { getRequestAdminEmail } from "./auth.js";
import {
  createFetchProviderTransport,
  runProviderConnectionTest,
  type ProviderConnectionTestResult,
  type ProviderTransport,
} from "./providers.js";
import { failureResult } from "./provider/types.js";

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
  readonly controlStore?: Pick<ControlStore, "isProviderDisabled" | "listProviderControls">;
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
  readonly configOnly: boolean;
}

export interface ProviderRuntimeConnection {
  readonly provider: ProviderId;
  readonly definition: ProviderDefinition;
  readonly baseUrl: string | null;
  readonly secrets: Readonly<Partial<Record<ProviderSecretField, string>>>;
  readonly models: readonly string[];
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

function resolveProviderCapabilities(
  definition: ProviderDefinition,
  usable: boolean,
  lastTest: ProviderStatus["lastTest"],
  disabled: boolean,
): ProviderStatus["capabilities"] {
  return definition.capabilities.map(
    (capability: ProviderCapabilityDefinition) => {
      let state: "available" | "gap";
      let note: string | null;
      if (disabled) {
        state = "gap";
        note = providerDisabledMessage(definition.name);
      } else if (capability.availability === "planned") {
        state = "gap";
        note = capability.gapNote ?? capability.note;
      } else if (
        capability.availability === "requires_credentials" ||
        capability.availability === "requires_configuration"
      ) {
        if (usable) {
          state = "available";
          note = capability.note;
        } else {
          state = "gap";
          note =
            lastTest?.outcome === "failed"
              ? providerTestReasonMessage(
                  lastTest.reason ?? "provider_unavailable",
                )
              : (capability.gapNote ?? capability.note);
        }
      } else {
        state = "available";
        note = capability.note;
      }

      if (
        definition.id === "alpaca" &&
        capability.id === "us_equities_market_data"
      ) {
        if (usable) {
          note =
            lastTest?.outcome === "success"
              ? "Connection test succeeded; Alpaca US equity and ETF chart data is available."
              : "Credentials stored; run Test connection to validate them.";
        } else {
          note =
            lastTest?.outcome === "failed"
              ? providerTestReasonMessage(
                  lastTest.reason ?? "provider_unavailable",
                )
              : "Add Alpaca API key ID and secret.";
        }
      }

      return {
        id: capability.id,
        label: capability.label,
        state,
        note,
        assetClasses: [...capability.assetClasses],
        delayTier: capability.delayTier,
        historyDepth: capability.historyDepth,
      };
    },
  );
}

function buildProviderStatus(
  definition: ProviderDefinition,
  vaultStatus: VaultStatus,
  keyring: VaultKeyring | null,
  metadata: readonly VaultSecretMetadata[],
  config: ProviderConfigRecord | null,
  disabled: boolean,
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
  const models = normalizeModelIds(config?.models ?? []);
  const lastTest =
    config?.lastTestOutcome != null && config.lastTestedAt !== null
      ? {
          outcome: config.lastTestOutcome,
          reason:
            config.lastTestOutcome === "success" ? null : config.lastTestReason,
          testedAt: config.lastTestedAt,
          retryable:
            config.lastTestOutcome === "failed" &&
            isRetryableProviderTestReason(config.lastTestReason),
          retryGuidance:
            config.lastTestOutcome === "failed"
              ? providerRetryGuidance(config.lastTestReason)
              : null,
        }
      : null;

  const requiredFields = definition.credentialFields.filter(
    (field) => field.required,
  );
  const optionalFields = definition.credentialFields.filter(
    (field) => !field.required,
  );
  const missingRequired = requiredFields.filter(
    (field) => !storedTypes.has(field.name),
  );
  const missingOptional = optionalFields.filter(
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
    if (missingConfig) {
      state = "missing_configuration";
      configured = false;
      uniquePush(gaps, seenGaps, `${definition.name} Base URL is not configured.`);
    } else {
      state = "available";
      configured = true;
    }
  } else if (definition.authMode === "optional_key") {
    if (missingConfig) {
      state = "missing_configuration";
      configured = false;
      uniquePush(gaps, seenGaps, `${definition.name} Base URL is not configured.`);
    } else if (missingOptional.length > 0) {
      state = "available";
      configured = true;
      const labels = missingOptional
        .map((field) => field.label.replace(/\s*\(optional\)$/i, ""))
        .join(" and ");
      uniquePush(
        gaps,
        seenGaps,
        `${definition.name} optional ${labels} is not configured; keyless requests use the public rate limit.`,
      );
    } else {
      state = "configured";
      configured = true;
    }
  } else if (missingRequired.length > 0) {
    state = "missing_credentials";
    configured = false;
    uniquePush(
      gaps,
      seenGaps,
      `${definition.name} ${missingRequired
        .map((field) => field.label)
        .join(" and ")} ${missingRequired.length > 1 ? "are" : "is"} not configured.`,
    );
  } else if (missingConfig) {
    state = "missing_configuration";
    configured = false;
    uniquePush(gaps, seenGaps, `${definition.name} Base URL is not configured.`);
  } else {
    state = "configured";
    configured = true;
  }

  if (
    state !== "locked" &&
    lastTest?.outcome === "failed"
  ) {
    uniquePush(
      gaps,
      seenGaps,
      `Last connection test failed: ${providerTestReasonMessage(
        lastTest.reason ?? "provider_unavailable",
      )}`,
    );
  }
  if (disabled) {
    uniquePush(gaps, seenGaps, providerDisabledMessage(definition.name));
  }

  const usable = configured && lastTest?.outcome !== "failed" && !disabled;
  const capabilities = resolveProviderCapabilities(
    definition,
    usable,
    lastTest,
    disabled,
  );
  for (const capability of capabilities) {
    if (capability.state === "gap" && capability.note !== null) {
      uniquePush(gaps, seenGaps, capability.note);
    }
  }

  return providerStatusSchema.parse({
    id: definition.id,
    name: definition.name,
    category: definition.category,
    authMode: definition.authMode,
    description: definition.description,
    credentialFields: definition.credentialFields.map((field) => ({
      name: field.name,
      label: field.label,
      description: field.description,
      required: field.required,
    })),
    configFields: definition.configFields.map((field) => ({
      name: field.name,
      label: field.label,
      required: field.required,
      placeholder: field.placeholder,
    })),
    testable: definition.testable,
    state,
    configured,
    disabled,
    stored: {
      fields: storedFields,
      keyVersions,
      updatedAt,
    },
    config: {
      baseUrl: configBaseUrl,
    },
    models,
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
  readonly #controlStore:
    | Pick<ControlStore, "isProviderDisabled" | "listProviderControls">
    | undefined;

  constructor(options: ProviderSettingsServiceOptions) {
    this.#vaultStore = options.vaultStore;
    this.#auditStore = options.auditStore;
    this.#clock = options.clock;
    this.#vaultKeyFile = options.vaultKeyFile;
    this.#readKeyFile = options.readKeyFile;
    this.#transport =
      options.transport ?? createFetchProviderTransport();
    this.#controlStore = options.controlStore;
  }

  async #isProviderDisabled(provider: ProviderId): Promise<boolean> {
    if (this.#controlStore === undefined) {
      return false;
    }
    return this.#controlStore.isProviderDisabled(provider);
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
    if (
      definition.credentialFields.length === 0 &&
      definition.configFields.length === 0
    ) {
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
    const credentialInput = parsed.data.credentials ?? {};
    const allowedFields = new Set<string>(
      definition.credentialFields.map((field) => field.name),
    );
    for (const key of Object.keys(credentialInput)) {
      if (!allowedFields.has(key)) {
        if (definition.credentialFields.length === 0) {
          throw new SettingsHttpError(
            400,
            "provider_not_configurable",
            `${definition.name} does not accept credentials`,
          );
        }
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
      const value = credentialInput[field.name];
      if (value === undefined) {
        if (field.required) {
          if (
            parsed.data.credentials !== undefined &&
            Object.keys(credentialInput).length > 0
          ) {
            throw new SettingsHttpError(
              400,
              "validation_error",
              `Enter a valid ${field.label}`,
            );
          }
          // Allow an existing stored required credential to be kept when only
          // configuration is updated? Required-credential providers still need
          // a full credential save in the MVP; reject missing credentials.
          throw new SettingsHttpError(
            400,
            "validation_error",
            `Enter a valid ${field.label}`,
          );
        }
        continue;
      }
      if (typeof value !== "string" || !PRINTABLE_SECRET_PATTERN.test(value)) {
        throw new SettingsHttpError(
          400,
          "validation_error",
          `Enter a valid ${field.label}`,
        );
      }
      values.push({ field: field.name, label: field.label, value });
    }

    const configOnly = values.length === 0;
    if (configOnly && definition.configFields.length === 0) {
      throw new SettingsHttpError(
        400,
        "validation_error",
        "Enter at least one credential value",
      );
    }

    if (definition.configFields.length === 0) {
      if (parsed.data.config !== undefined) {
        throw new SettingsHttpError(
          400,
          "validation_error",
          `${definition.name} does not accept configuration`,
        );
      }
      return { values, configOnly };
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
      if (configOnly) {
        throw new SettingsHttpError(
          400,
          "validation_error",
          "Enter at least one credential or configuration value",
        );
      }
      return { values, configOnly };
    }
    const normalized = normalizeBaseUrl(rawBaseUrl);
    if (normalized === null) {
      throw new SettingsHttpError(
        400,
        "validation_error",
        "Enter a valid Base URL (http or https)",
      );
    }
    return { values, configBaseUrl: normalized, configOnly };
  }

  async getSettings(): Promise<ProviderSettingsResponse> {
    const inspection = this.#inspectKeyring();
    const [metadata, configs, controls] = await Promise.all([
      this.#vaultStore.listSecretMetadata(),
      this.#vaultStore.listProviderConfigs(),
      this.#controlStore === undefined
        ? Promise.resolve([])
        : this.#controlStore.listProviderControls(),
    ]);
    const disabledProviders = new Set(
      controls.filter((entry) => entry.disabled).map((entry) => entry.provider),
    );
    const providers = PROVIDER_DEFINITIONS.map((definition) =>
      buildProviderStatus(
        definition,
        inspection.status,
        inspection.keyring,
        metadata.filter((row) => row.provider === definition.id),
        configs.find((config) => config.provider === definition.id) ?? null,
        disabledProviders.has(definition.id),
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

    let saved: { readonly replaced: boolean };
    let fields: readonly ProviderSecretField[];
    if (validated.configOnly) {
      if (validated.configBaseUrl === undefined) {
        throw new SettingsHttpError(
          400,
          "validation_error",
          "Enter at least one credential or configuration value",
        );
      }
      saved = await this.#vaultStore.saveProviderConfig({
        provider: definition.id,
        baseUrl: validated.configBaseUrl,
        now,
      });
      fields = [];
      await this.#auditStore.append({
        actor,
        action: "provider.configuration.saved",
        provider: definition.id,
        outcome: saved.replaced ? "replaced" : "created",
        occurredAt: now,
        metadata: { fields: [...fields] },
      });
    } else {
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

      saved = await this.#vaultStore.saveProviderSecrets({
        provider: definition.id,
        secrets,
        now,
        ...(validated.configBaseUrl === undefined
          ? {}
          : { configBaseUrl: validated.configBaseUrl }),
      });
      fields = validated.values.map(({ field }) => field);
      await this.#auditStore.append({
        actor,
        action: "provider.credentials.saved",
        provider: definition.id,
        outcome: saved.replaced ? "replaced" : "created",
        occurredAt: now,
        metadata: { fields: [...fields] },
      });
    }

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
        fields: [...fields],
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
    if (await this.#isProviderDisabled(definition.id)) {
      throw new SettingsHttpError(
        409,
        PROVIDER_DISABLED_CODE,
        providerDisabledMessage(definition.name),
      );
    }
    const keyring = await this.#requireKeyring(actor, definition.id, now);
    const rows = await this.#vaultStore.getProviderSecrets(definition.id);
    const rowsByType = new Map<string, StoredVaultSecret>(
      rows.map((row) => [row.secretType, row]),
    );
    const config = await this.#vaultStore.getProviderConfig(definition.id);
    const baseUrl = config?.baseUrl ?? null;

    const finish = async (
      result: ProviderConnectionTestResult,
    ): Promise<ReturnType<typeof providerTestResponseSchema.parse>> => {
      const outcome = result.outcome;
      const reason = result.reason;
      const testedAt = now;
      await this.#vaultStore.recordProviderTest({
        provider: definition.id,
        outcome,
        reason,
        testedAt,
        ...(result.models === undefined
          ? {}
          : { models: normalizeModelIds(result.models) }),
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
          message: result.message,
          retryable: result.retryable,
          retryAfterSeconds: result.retryAfterSeconds,
          retryGuidance: result.retryGuidance,
          testedAt,
        },
      });
    };

    if (
      definition.credentialFields.some(
        (field) => field.required && !rowsByType.has(field.name),
      )
    ) {
      return finish(failureResult("missing_credentials"));
    }
    if (
      definition.configFields.some((field) => field.required) &&
      (baseUrl === null || baseUrl.length === 0)
    ) {
      return finish(failureResult("missing_configuration"));
    }

    const secrets: Partial<Record<"api_key" | "api_secret", string>> = {};
    for (const field of definition.credentialFields) {
      const row = rowsByType.get(field.name);
      if (row === undefined) {
        if (field.required) {
          return finish(failureResult("missing_credentials"));
        }
        continue;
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
    return finish(result);
  }

  /**
   * Resolves a provider's non-secret runtime metadata plus decrypted secrets
   * for an outgoing server-side call. Secrets stay in this process and must
   * never be serialized into responses, logs, audit metadata or chat context.
   */
  async getProviderRuntime(
    actor: string,
    rawProvider: unknown,
  ): Promise<ProviderRuntimeConnection> {
    const definition = this.#parseProvider(rawProvider);
    const now = this.#clock().toISOString();
    if (await this.#isProviderDisabled(definition.id)) {
      throw new SettingsHttpError(
        409,
        PROVIDER_DISABLED_CODE,
        providerDisabledMessage(definition.name),
      );
    }
    const inspection = this.#inspectKeyring();
    if (inspection.keyring === null) {
      return this.#denyLocked(
        actor,
        definition.id,
        inspection.status.reason ?? "keyring_invalid",
        now,
      );
    }
    const keyring = inspection.keyring;
    const [rows, config] = await Promise.all([
      this.#vaultStore.getProviderSecrets(definition.id),
      this.#vaultStore.getProviderConfig(definition.id),
    ]);
    const secrets: Partial<Record<ProviderSecretField, string>> = {};
    for (const row of rows) {
      try {
        const plaintext = openSecret({
          keyring,
          provider: row.provider,
          secretType: row.secretType,
          keyVersion: row.keyVersion,
          nonce: row.nonce,
          ciphertext: row.ciphertext,
          authTag: row.authTag,
        });
        if (
          row.secretType === "api_key" ||
          row.secretType === "api_secret"
        ) {
          secrets[row.secretType] = plaintext;
        }
      } catch (error) {
        if (error instanceof VaultLockedError) {
          return this.#denyLocked(actor, definition.id, error.reason, now);
        }
        throw error;
      }
    }
    const baseUrl =
      config?.baseUrl ??
      (isAiProviderId(definition.id)
        ? defaultAiBaseUrl(definition.id)
        : null);
    return {
      provider: definition.id,
      definition,
      baseUrl,
      secrets,
      models: normalizeModelIds(config?.models ?? []),
    };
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
