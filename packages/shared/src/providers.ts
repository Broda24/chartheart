import { z } from "zod";
import { VAULT_LOCK_REASONS } from "./vault.js";

export const PROVIDER_IDS = [
  "coinbase",
  "alpaca",
  "deepseek",
  "openai_compatible",
  "ollama",
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PROVIDER_CATEGORIES = ["market_data", "ai"] as const;
export type ProviderCategory = (typeof PROVIDER_CATEGORIES)[number];

export const PROVIDER_AUTH_MODES = ["public", "byok"] as const;
export type ProviderAuthMode = (typeof PROVIDER_AUTH_MODES)[number];

export const PROVIDER_SECRET_FIELDS = ["api_key", "api_secret"] as const;
export type ProviderSecretField = (typeof PROVIDER_SECRET_FIELDS)[number];

export const PROVIDER_CONFIG_FIELDS = ["base_url"] as const;
export type ProviderConfigField = (typeof PROVIDER_CONFIG_FIELDS)[number];

export const PROVIDER_STATES = [
  "available",
  "configured",
  "missing_credentials",
  "missing_configuration",
  "locked",
] as const;
export type ProviderState = (typeof PROVIDER_STATES)[number];

export const PROVIDER_TEST_OUTCOMES = ["success", "failed"] as const;
export type ProviderTestOutcome = (typeof PROVIDER_TEST_OUTCOMES)[number];

export const PROVIDER_TEST_REASONS = [
  "missing_credentials",
  "missing_configuration",
  "invalid_credentials",
  "rate_limited",
  "provider_unavailable",
  "invalid_response",
  "network_error",
] as const;
export type ProviderTestReason = (typeof PROVIDER_TEST_REASONS)[number];

const PROVIDER_TEST_REASON_MESSAGES: Record<ProviderTestReason, string> = {
  missing_credentials:
    "Configure all required credentials before testing the connection.",
  missing_configuration:
    "Configure the provider Base URL before testing the connection.",
  invalid_credentials: "The provider rejected the credentials.",
  rate_limited: "The provider is rate limiting requests. Try again later.",
  provider_unavailable: "The provider returned an unexpected error response.",
  invalid_response: "The provider returned an invalid connection test response.",
  network_error: "The provider could not be reached.",
};

export function providerTestReasonMessage(
  reason: ProviderTestReason | null,
): string {
  return reason === null
    ? "The connection test succeeded."
    : PROVIDER_TEST_REASON_MESSAGES[reason];
}

export interface ProviderCredentialFieldDescriptor {
  readonly name: ProviderSecretField;
  readonly label: string;
  readonly description: string;
}

export interface ProviderConfigFieldDescriptor {
  readonly name: ProviderConfigField;
  readonly label: string;
  readonly required: boolean;
  readonly placeholder: string;
}

export interface ProviderDefinition {
  readonly id: ProviderId;
  readonly name: string;
  readonly category: ProviderCategory;
  readonly authMode: ProviderAuthMode;
  readonly description: string;
  readonly credentialFields: readonly ProviderCredentialFieldDescriptor[];
  readonly configFields: readonly ProviderConfigFieldDescriptor[];
  readonly testable: boolean;
}

export const PROVIDER_DEFINITIONS: readonly ProviderDefinition[] = [
  {
    id: "coinbase",
    name: "Coinbase",
    category: "market_data",
    authMode: "public",
    description: "Public crypto spot market data from Coinbase; no API key required.",
    credentialFields: [],
    configFields: [],
    testable: false,
  },
  {
    id: "alpaca",
    name: "Alpaca",
    category: "market_data",
    authMode: "byok",
    description: "US equities and ETFs market data with your Alpaca API key and secret.",
    credentialFields: [
      {
        name: "api_key",
        label: "API key ID",
        description: "Alpaca API key ID, sent as APCA-API-KEY-ID.",
      },
      {
        name: "api_secret",
        label: "API secret",
        description: "Alpaca API secret, sent as APCA-API-SECRET-KEY.",
      },
    ],
    configFields: [],
    testable: true,
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    category: "ai",
    authMode: "byok",
    description:
      "Placeholder configuration for DeepSeek as an AI model provider; AI features arrive in Ticket 40.",
    credentialFields: [
      {
        name: "api_key",
        label: "API key",
        description: "DeepSeek API key, used as a Bearer token.",
      },
    ],
    configFields: [],
    testable: true,
  },
  {
    id: "openai_compatible",
    name: "OpenAI-compatible",
    category: "ai",
    authMode: "byok",
    description:
      "Placeholder configuration for an OpenAI-compatible endpoint; AI features arrive in Ticket 40.",
    credentialFields: [
      {
        name: "api_key",
        label: "API key",
        description: "API key sent as a Bearer token to the configured endpoint.",
      },
    ],
    configFields: [
      {
        name: "base_url",
        label: "Base URL",
        required: true,
        placeholder: "https://llm.example.test/v1",
      },
    ],
    testable: true,
  },
  {
    id: "ollama",
    name: "Ollama",
    category: "ai",
    authMode: "public",
    description:
      "Placeholder for local-only Ollama inference; no secret is required and AI features arrive in Ticket 40.",
    credentialFields: [],
    configFields: [],
    testable: false,
  },
];

export const providerIdSchema = z.enum(PROVIDER_IDS);

export const providerDefinitionSchema = z
  .object({
    id: providerIdSchema,
    name: z.string().min(1),
    category: z.enum(PROVIDER_CATEGORIES),
    authMode: z.enum(PROVIDER_AUTH_MODES),
    description: z.string().min(1),
    credentialFields: z.array(
      z
        .object({
          name: z.enum(PROVIDER_SECRET_FIELDS),
          label: z.string().min(1),
          description: z.string().min(1),
        })
        .strict(),
    ),
    configFields: z.array(
      z
        .object({
          name: z.enum(PROVIDER_CONFIG_FIELDS),
          label: z.string().min(1),
          required: z.boolean(),
          placeholder: z.string(),
        })
        .strict(),
    ),
    testable: z.boolean(),
  })
  .strict();

export const vaultStatusSchema = z
  .object({
    state: z.enum(["ready", "locked"]),
    activeKeyVersion: z.number().int().positive().nullable(),
    keyVersions: z.array(z.number().int().positive()),
    reason: z.enum(VAULT_LOCK_REASONS).nullable(),
    message: z.string().nullable(),
  })
  .strict();

export type VaultStatus = z.infer<typeof vaultStatusSchema>;

export const providerStatusSchema = providerDefinitionSchema
  .extend({
    state: z.enum(PROVIDER_STATES),
    configured: z.boolean(),
    stored: z
      .object({
        fields: z.array(z.enum(PROVIDER_SECRET_FIELDS)),
        keyVersions: z.array(z.number().int().positive()),
        updatedAt: z.iso.datetime().nullable(),
      })
      .strict(),
    config: z
      .object({
        baseUrl: z.string().nullable(),
      })
      .strict(),
    lastTest: z
      .object({
        outcome: z.enum(PROVIDER_TEST_OUTCOMES),
        reason: z.enum(PROVIDER_TEST_REASONS).nullable(),
        testedAt: z.iso.datetime(),
      })
      .strict()
      .nullable(),
    capabilities: z.array(
      z
        .object({
          id: z.string().min(1),
          label: z.string().min(1),
          state: z.enum(["available", "gap"]),
          note: z.string().nullable(),
        })
        .strict(),
    ),
    gaps: z.array(z.string().min(1)),
  })
  .strict();

export type ProviderStatus = z.infer<typeof providerStatusSchema>;

export const providerSettingsResponseSchema = z
  .object({
    vault: vaultStatusSchema,
    providers: z.array(providerStatusSchema),
  })
  .strict();

export type ProviderSettingsResponse = z.infer<
  typeof providerSettingsResponseSchema
>;

export const providerSaveResultSchema = z
  .object({
    outcome: z.enum(["created", "replaced"]),
    fields: z.array(z.enum(PROVIDER_SECRET_FIELDS)),
    savedAt: z.iso.datetime(),
  })
  .strict();

export const providerSaveResponseSchema = z
  .object({
    vault: vaultStatusSchema,
    provider: providerStatusSchema,
    result: providerSaveResultSchema,
  })
  .strict();

export type ProviderSaveResponse = z.infer<typeof providerSaveResponseSchema>;

export const providerDeleteResultSchema = z
  .object({
    outcome: z.literal("deleted"),
    fields: z.array(z.enum(PROVIDER_SECRET_FIELDS)),
    deletedAt: z.iso.datetime(),
  })
  .strict();

export const providerDeleteResponseSchema = z
  .object({
    vault: vaultStatusSchema,
    provider: providerStatusSchema,
    result: providerDeleteResultSchema,
  })
  .strict();

export type ProviderDeleteResponse = z.infer<
  typeof providerDeleteResponseSchema
>;

export const providerTestResultSchema = z
  .object({
    outcome: z.enum(PROVIDER_TEST_OUTCOMES),
    reason: z.enum(PROVIDER_TEST_REASONS).nullable(),
    message: z.string().min(1),
    testedAt: z.iso.datetime(),
  })
  .strict();

export const providerTestResponseSchema = z
  .object({
    vault: vaultStatusSchema,
    provider: providerStatusSchema,
    result: providerTestResultSchema,
  })
  .strict();

export type ProviderTestResponse = z.infer<typeof providerTestResponseSchema>;

export const providerSaveRequestSchema = z
  .object({
    credentials: z.record(z.string(), z.string()).optional(),
    config: z
      .object({
        base_url: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type ProviderSaveRequest = z.infer<typeof providerSaveRequestSchema>;

export function providerDefinition(id: ProviderId): ProviderDefinition {
  const definition = PROVIDER_DEFINITIONS.find((entry) => entry.id === id);
  if (definition === undefined) {
    throw new Error(`Unknown provider: ${id}`);
  }
  return definition;
}
