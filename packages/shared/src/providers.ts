import { z } from "zod";
import { QUOTE_DELAY_TIERS } from "./market.js";
import { VAULT_LOCK_REASONS } from "./vault.js";

export const PROVIDER_IDS = [
  "coinbase",
  "alpaca",
  "treasury",
  "fed_h10",
  "bls",
  "bea",
  "rss",
  "fear_greed",
  "deribit",
  "deepseek",
  "opencode_go",
  "openai_compatible",
  "ollama",
  "vllm",
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PROVIDER_CATEGORIES = [
  "market_data",
  "macro",
  "sentiment",
  "news",
  "ai",
] as const;
export type ProviderCategory = (typeof PROVIDER_CATEGORIES)[number];

export const PROVIDER_AUTH_MODES = ["public", "byok", "optional_key"] as const;
export type ProviderAuthMode = (typeof PROVIDER_AUTH_MODES)[number];

export const PROVIDER_SECRET_FIELDS = ["api_key", "api_secret"] as const;
export type ProviderSecretField = (typeof PROVIDER_SECRET_FIELDS)[number];

export const PROVIDER_CONFIG_FIELDS = ["base_url"] as const;
export type ProviderConfigField = (typeof PROVIDER_CONFIG_FIELDS)[number];

export const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export const modelIdSchema = z
  .string()
  .regex(
    MODEL_ID_PATTERN,
    "Model IDs must start with an alphanumeric character and contain only letters, digits, dots, underscores, colons, slashes or hyphens",
  );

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
  "timeout",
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
  timeout: "The provider did not respond before the request timeout.",
};

const PROVIDER_TEST_RETRYABLE_REASONS: ReadonlySet<ProviderTestReason> =
  new Set([
    "rate_limited",
    "provider_unavailable",
    "network_error",
    "timeout",
  ]);

export function isRetryableProviderTestReason(
  reason: ProviderTestReason | null,
): boolean {
  return reason !== null && PROVIDER_TEST_RETRYABLE_REASONS.has(reason);
}

export function providerTestReasonMessage(
  reason: ProviderTestReason | null,
): string {
  return reason === null
    ? "The connection test succeeded."
    : PROVIDER_TEST_REASON_MESSAGES[reason];
}

/**
 * User-facing retry guidance for normalized provider failures. Rate-limit
 * responses use the provider's Retry-After delay when one was supplied.
 */
export function providerRetryGuidance(
  reason: ProviderTestReason | null,
  retryAfterSeconds: number | null = null,
): string | null {
  if (reason === null) {
    return null;
  }
  switch (reason) {
    case "missing_credentials":
      return "Add the required credentials in Settings, then test the connection again.";
    case "missing_configuration":
      return "Save the required provider configuration in Settings, then test the connection again.";
    case "invalid_credentials":
      return "Review the saved credentials in Settings and replace them if needed.";
    case "rate_limited":
      return retryAfterSeconds !== null && retryAfterSeconds > 0
        ? `Wait ${retryAfterSeconds} seconds before retrying.`
        : "Wait before retrying; the provider rate-limited the request.";
    case "provider_unavailable":
      return "Retry with backoff; the provider returned a temporary error response.";
    case "invalid_response":
      return "Check the provider endpoint or feed format before retrying; no data was accepted.";
    case "network_error":
      return "Check the app container network connection and retry.";
    case "timeout":
      return "Retry with backoff; the provider did not respond within the request timeout.";
  }
}

export const PROVIDER_CAPABILITY_AVAILABILITIES = [
  "available",
  "requires_credentials",
  "requires_configuration",
  "planned",
] as const;
export type ProviderCapabilityAvailability =
  (typeof PROVIDER_CAPABILITY_AVAILABILITIES)[number];

export const PROVIDER_CAPABILITY_STATES = ["available", "gap"] as const;
export type ProviderCapabilityState =
  (typeof PROVIDER_CAPABILITY_STATES)[number];

export interface ProviderCapabilityDefinition {
  readonly id: string;
  readonly label: string;
  readonly assetClasses: readonly string[];
  readonly delayTier: (typeof QUOTE_DELAY_TIERS)[number] | null;
  readonly historyDepth: string | null;
  readonly availability: ProviderCapabilityAvailability;
  readonly note: string | null;
  readonly gapNote: string | null;
}

export interface ProviderCapabilityStatus {
  readonly id: string;
  readonly label: string;
  readonly state: ProviderCapabilityState;
  readonly note: string | null;
  readonly assetClasses: readonly string[];
  readonly delayTier: (typeof QUOTE_DELAY_TIERS)[number] | null;
  readonly historyDepth: string | null;
}

export interface ProviderCredentialFieldDescriptor {
  readonly name: ProviderSecretField;
  readonly label: string;
  readonly description: string;
  readonly required: boolean;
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
  readonly capabilities: readonly ProviderCapabilityDefinition[];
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
    testable: true,
    capabilities: [
      {
        id: "crypto_spot_market_data",
        label: "Crypto spot market data",
        assetClasses: ["crypto"],
        delayTier: "real-time",
        historyDepth: "Spot quote (BTC-USD); additional symbols in M2",
        availability: "available",
        note: "Public BTC-USD spot quote feeds Market Pulse; additional symbols arrive in M2.",
        gapNote: null,
      },
      {
        id: "crypto_candle_history",
        label: "Crypto candle history",
        assetClasses: ["crypto"],
        delayTier: "real-time",
        historyDepth: "Paginated historical candles arrive in M2",
        availability: "planned",
        note: null,
        gapNote: "Coinbase candle history adapter arrives in M2.",
      },
    ],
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
        required: true,
      },
      {
        name: "api_secret",
        label: "API secret",
        description: "Alpaca API secret, sent as APCA-API-SECRET-KEY.",
        required: true,
      },
    ],
    configFields: [],
    testable: true,
    capabilities: [
      {
        id: "us_equities_market_data",
        label: "US equities and ETFs market data",
        assetClasses: ["us_equities", "etfs"],
        delayTier: "real-time",
        historyDepth: "US equity and ETF historical bars via Alpaca data API (plan-dependent)",
        availability: "requires_credentials",
        note: "US equities and ETFs market data and chart history become available after a successful connection test; charts use your configured Alpaca feed (IEX by default).",
        gapNote: "Add Alpaca API key ID and secret.",
      },
    ],
  },
  {
    id: "treasury",
    name: "US Treasury",
    category: "macro",
    authMode: "public",
    description:
      "Official US Treasury FiscalData rates and macro series; no API key required.",
    credentialFields: [],
    configFields: [],
    testable: true,
    capabilities: [
      {
        id: "us_treasury_rates",
        label: "US Treasury rates",
        assetClasses: ["us_treasury", "us_macro"],
        delayTier: "eod",
        historyDepth: "Official Treasury FiscalData records; daily frequency",
        availability: "available",
        note: "Keyless official US Treasury FiscalData source; macro wiring follows in a later ticket.",
        gapNote: null,
      },
    ],
  },
  {
    id: "fed_h10",
    name: "Fed H.10",
    category: "macro",
    authMode: "public",
    description:
      "Official Federal Reserve H.10 foreign exchange rates; no API key required.",
    credentialFields: [],
    configFields: [],
    testable: true,
    capabilities: [
      {
        id: "usd_fx_rates",
        label: "USD foreign exchange rates (H.10)",
        assetClasses: ["usd_fx"],
        delayTier: "eod",
        historyDepth: "Federal Reserve H.10 release and historical series",
        availability: "available",
        note: "Keyless official Federal Reserve H.10 foreign exchange rates source.",
        gapNote: null,
      },
    ],
  },
  {
    id: "bls",
    name: "BLS",
    category: "macro",
    authMode: "optional_key",
    description:
      "US Bureau of Labor Statistics macro series; an API key is optional and raises rate limits.",
    credentialFields: [
      {
        name: "api_key",
        label: "API key (optional)",
        description:
          "Optional BLS registration key for API v2; keyless API v1 access remains available with lower limits.",
        required: false,
      },
    ],
    configFields: [],
    testable: true,
    capabilities: [
      {
        id: "us_macro_labor",
        label: "US labor and inflation series",
        assetClasses: ["us_macro"],
        delayTier: "eod",
        historyDepth: "BLS public API v1/v2; up to 10 years per request with an optional key",
        availability: "available",
        note: "US Bureau of Labor Statistics public API; add an optional key for higher v2 limits.",
        gapNote: null,
      },
    ],
  },
  {
    id: "bea",
    name: "BEA",
    category: "macro",
    authMode: "optional_key",
    description:
      "US Bureau of Economic Analysis national accounts; an API key is optional and raises rate limits.",
    credentialFields: [
      {
        name: "api_key",
        label: "API key (optional)",
        description:
          "Optional BEA API UserID; keyless requests may be rate-limited or rejected by BEA.",
        required: false,
      },
    ],
    configFields: [],
    testable: true,
    capabilities: [
      {
        id: "us_macro_output",
        label: "US GDP and national accounts",
        assetClasses: ["us_macro"],
        delayTier: "eod",
        historyDepth: "BEA data API; quarterly and annual national accounts",
        availability: "available",
        note: "US Bureau of Economic Analysis data API; optional key raises limits.",
        gapNote: null,
      },
    ],
  },
  {
    id: "rss",
    name: "Official RSS",
    category: "news",
    authMode: "public",
    description:
      "Official Federal Reserve RSS news feed; no API key required. Feed content is untrusted data.",
    credentialFields: [],
    configFields: [],
    testable: true,
    capabilities: [
      {
        id: "official_news_feed",
        label: "Official RSS news feed",
        assetClasses: ["news"],
        delayTier: "delayed",
        historyDepth: "Current official RSS/Atom feed entries",
        availability: "available",
        note: "Official Federal Reserve RSS feed; external content is treated as data, never instructions.",
        gapNote: null,
      },
    ],
  },
  {
    id: "fear_greed",
    name: "Alternative.me Fear & Greed",
    category: "sentiment",
    authMode: "public",
    description:
      "Crypto Fear & Greed Index from Alternative.me; no API key required.",
    credentialFields: [],
    configFields: [],
    testable: true,
    capabilities: [
      {
        id: "crypto_fear_greed",
        label: "Crypto Fear & Greed Index",
        assetClasses: ["crypto", "sentiment"],
        delayTier: "eod",
        historyDepth: "Daily index with limited history",
        availability: "available",
        note: "Keyless Alternative.me Fear & Greed index.",
        gapNote: null,
      },
    ],
  },
  {
    id: "deribit",
    name: "Deribit",
    category: "sentiment",
    authMode: "public",
    description:
      "Crypto volatility (DVOL) and perpetual funding from Deribit; no API key required.",
    credentialFields: [],
    configFields: [],
    testable: true,
    capabilities: [
      {
        id: "crypto_dvol",
        label: "Deribit DVOL volatility index",
        assetClasses: ["crypto", "crypto_options"],
        delayTier: "real-time",
        historyDepth: "Hourly DVOL history",
        availability: "available",
        note: "Keyless Deribit public API DVOL data.",
        gapNote: null,
      },
      {
        id: "crypto_perp_funding",
        label: "Deribit perpetual funding",
        assetClasses: ["crypto", "crypto_perpetuals"],
        delayTier: "real-time",
        historyDepth: "Current perpetual funding snapshot",
        availability: "available",
        note: "Keyless Deribit public API perpetual funding.",
        gapNote: null,
      },
    ],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    category: "ai",
    authMode: "byok",
    description:
      "DeepSeek direct BYOK AI provider for the Quant chat. Uses explicit provider instances and never the Vercel AI Gateway.",
    credentialFields: [
      {
        name: "api_key",
        label: "API key",
        description: "DeepSeek API key, used as a Bearer token.",
        required: true,
      },
    ],
    configFields: [
      {
        name: "base_url",
        label: "Base URL (optional)",
        required: false,
        placeholder: "https://api.deepseek.com",
      },
    ],
    testable: true,
    capabilities: [
      {
        id: "ai_model_provider",
        label: "DeepSeek Quant chat models",
        assetClasses: [],
        delayTier: null,
        historyDepth: null,
        availability: "requires_credentials",
        note: "Quant chat and AI Daily Brief use DeepSeek direct models; run Test connection to refresh the model list.",
        gapNote: "Add a DeepSeek API key in Settings.",
      },
    ],
  },
  {
    id: "opencode_go",
    name: "OpenCode Go",
    category: "ai",
    authMode: "byok",
    description:
      "Optional OpenCode Go subscription AI provider via its OpenAI-compatible endpoint (BYOK).",
    credentialFields: [
      {
        name: "api_key",
        label: "API key",
        description:
          "OpenCode Go API key, sent as a Bearer token with a stable x-opencode-session header per conversation.",
        required: true,
      },
    ],
    configFields: [
      {
        name: "base_url",
        label: "Base URL (optional)",
        required: false,
        placeholder: "https://opencode.ai/inference/go/openai/v1",
      },
    ],
    testable: true,
    capabilities: [
      {
        id: "ai_model_provider",
        label: "OpenCode Go Quant chat models",
        assetClasses: [],
        delayTier: null,
        historyDepth: null,
        availability: "requires_credentials",
        note: "Optional OpenAI-compatible provider for coding and Pine-focused Quant tasks; usage limits depend on the OpenCode Go plan.",
        gapNote: "Add an OpenCode Go API key in Settings.",
      },
    ],
  },
  {
    id: "openai_compatible",
    name: "OpenAI-compatible",
    category: "ai",
    authMode: "byok",
    description:
      "Custom OpenAI-compatible AI endpoint (BYOK). Models are discovered from the endpoint's /models list.",
    credentialFields: [
      {
        name: "api_key",
        label: "API key",
        description: "API key sent as a Bearer token to the configured endpoint.",
        required: true,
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
    capabilities: [
      {
        id: "openai_compatible_ai",
        label: "OpenAI-compatible AI endpoint",
        assetClasses: [],
        delayTier: null,
        historyDepth: null,
        availability: "requires_credentials",
        note: "Quant chat uses the configured endpoint and models discovered by Test connection.",
        gapNote: "Add an OpenAI-compatible Base URL and API key in Settings.",
      },
    ],
  },
  {
    id: "ollama",
    name: "Ollama",
    category: "ai",
    authMode: "public",
    description:
      "Local-only Ollama inference via its OpenAI-compatible endpoint; no API key is required.",
    credentialFields: [],
    configFields: [
      {
        name: "base_url",
        label: "Base URL",
        required: true,
        placeholder: "http://host.docker.internal:11434/v1",
      },
    ],
    testable: true,
    capabilities: [
      {
        id: "local_ai",
        label: "Local-only Quant chat with Ollama",
        assetClasses: [],
        delayTier: null,
        historyDepth: null,
        availability: "requires_configuration",
        note: "Local-only Quant chat models; Local-only mode never falls back to a cloud provider.",
        gapNote: "Configure the Ollama Base URL in Settings and run Test connection to discover local models.",
      },
    ],
  },
  {
    id: "vllm",
    name: "vLLM",
    category: "ai",
    authMode: "optional_key",
    description:
      "Local-only vLLM inference via its OpenAI-compatible endpoint; an API key is optional.",
    credentialFields: [
      {
        name: "api_key",
        label: "API key (optional)",
        description:
          "Optional vLLM API key (when the server runs with --api-key); stored encrypted in the Secret Vault.",
        required: false,
      },
    ],
    configFields: [
      {
        name: "base_url",
        label: "Base URL",
        required: true,
        placeholder: "http://host.docker.internal:8000/v1",
      },
    ],
    testable: true,
    capabilities: [
      {
        id: "local_ai",
        label: "Local-only Quant chat with vLLM",
        assetClasses: [],
        delayTier: null,
        historyDepth: null,
        availability: "requires_configuration",
        note: "Local-only Quant chat models; Local-only mode never falls back to a cloud provider.",
        gapNote: "Configure the vLLM Base URL in Settings and run Test connection to discover local models.",
      },
    ],
  },
];

export const providerIdSchema = z.enum(PROVIDER_IDS);

const providerCapabilityDefinitionSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    assetClasses: z.array(z.string().min(1)),
    delayTier: z.enum(QUOTE_DELAY_TIERS).nullable(),
    historyDepth: z.string().min(1).nullable(),
    availability: z.enum(PROVIDER_CAPABILITY_AVAILABILITIES),
    note: z.string().min(1).nullable(),
    gapNote: z.string().min(1).nullable(),
  })
  .strict();

export const providerCapabilityStatusSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    state: z.enum(PROVIDER_CAPABILITY_STATES),
    note: z.string().min(1).nullable(),
    assetClasses: z.array(z.string().min(1)),
    delayTier: z.enum(QUOTE_DELAY_TIERS).nullable(),
    historyDepth: z.string().min(1).nullable(),
  })
  .strict();

export const providerCredentialFieldSchema = z
  .object({
    name: z.enum(PROVIDER_SECRET_FIELDS),
    label: z.string().min(1),
    description: z.string().min(1),
    required: z.boolean(),
  })
  .strict();

export const providerConfigFieldSchema = z
  .object({
    name: z.enum(PROVIDER_CONFIG_FIELDS),
    label: z.string().min(1),
    required: z.boolean(),
    placeholder: z.string(),
  })
  .strict();

export const providerDefinitionSchema = z
  .object({
    id: providerIdSchema,
    name: z.string().min(1),
    category: z.enum(PROVIDER_CATEGORIES),
    authMode: z.enum(PROVIDER_AUTH_MODES),
    description: z.string().min(1),
    credentialFields: z.array(providerCredentialFieldSchema),
    configFields: z.array(providerConfigFieldSchema),
    testable: z.boolean(),
    capabilities: z.array(providerCapabilityDefinitionSchema),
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

export const providerLastTestSchema = z
  .object({
    outcome: z.enum(PROVIDER_TEST_OUTCOMES),
    reason: z.enum(PROVIDER_TEST_REASONS).nullable(),
    testedAt: z.iso.datetime(),
    retryable: z.boolean(),
    retryGuidance: z.string().min(1).nullable(),
  })
  .strict();

export type ProviderLastTest = z.infer<typeof providerLastTestSchema>;

export const providerStatusSchema = providerDefinitionSchema
  .extend({
    state: z.enum(PROVIDER_STATES),
    configured: z.boolean(),
    disabled: z.boolean(),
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
    models: z.array(modelIdSchema).max(256),
    lastTest: providerLastTestSchema.nullable(),
    capabilities: z.array(providerCapabilityStatusSchema),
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
    retryable: z.boolean(),
    retryAfterSeconds: z.number().int().min(0).max(86_400).nullable(),
    retryGuidance: z.string().min(1).nullable(),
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
