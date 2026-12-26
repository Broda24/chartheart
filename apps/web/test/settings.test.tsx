import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ProviderSettingsResponse, ProviderStatus } from "../src/api";
import { SettingsPage, SettingsPanel } from "../src/SettingsPage";

const noop = (): void => undefined;

function providerStatus(
  overrides: Partial<ProviderStatus> & Pick<ProviderStatus, "id" | "name" | "category">,
): ProviderStatus {
  return {
    authMode: overrides.category === "ai" ? "byok" : "byok",
    description: `${overrides.name} provider description.`,
    credentialFields: [],
    configFields: [],
    testable: false,
    state: "missing_credentials",
    configured: false,
    disabled: false,
    stored: { fields: [], keyVersions: [], updatedAt: null },
    config: { baseUrl: null },
    models: [],
    lastTest: null,
    capabilities: [],
    gaps: [],
    ...overrides,
  };
}

function readySettings(): ProviderSettingsResponse {
  return {
    vault: {
      state: "ready",
      activeKeyVersion: 2,
      keyVersions: [1, 2],
      reason: null,
      message: null,
    },
    providers: [
      providerStatus({
        id: "coinbase",
        name: "Coinbase",
        category: "market_data",
        authMode: "public",
        testable: true,
        state: "available",
        configured: true,
        description: "Public crypto spot market data from Coinbase; no API key required.",
        capabilities: [
          {
            id: "crypto_spot_market_data",
            label: "Crypto spot market data",
            state: "available",
            note: "Public BTC-USD spot quote feeds Market Pulse; additional symbols arrive in M2.",
            assetClasses: ["crypto"],
            delayTier: "real-time",
            historyDepth: "Spot quote (BTC-USD); additional symbols in M2",
          },
          {
            id: "crypto_candle_history",
            label: "Crypto candle history",
            state: "gap",
            note: "Coinbase candle history adapter arrives in M2.",
            assetClasses: ["crypto"],
            delayTier: "real-time",
            historyDepth: "Paginated historical candles arrive in M2",
          },
        ],
        gaps: ["Coinbase candle history adapter arrives in M2."],
      }),
      providerStatus({
        id: "alpaca",
        name: "Alpaca",
        category: "market_data",
        description: "US equities and ETFs market data with your Alpaca API key and secret.",
        credentialFields: [
          { name: "api_key", label: "API key ID", description: "Alpaca API key ID.", required: true },
          { name: "api_secret", label: "API secret", description: "Alpaca API secret.", required: true },
        ],
        testable: true,
        state: "missing_credentials",
        configured: false,
        capabilities: [
          {
            id: "us_equities_market_data",
            label: "US equities and ETFs market data",
            state: "gap",
            note: "Add Alpaca API key ID and secret.",
            assetClasses: ["us_equities", "etfs"],
            delayTier: "real-time",
            historyDepth: "US equity and ETF bars via Alpaca data API (plan-dependent)",
          },
        ],
        gaps: ["Alpaca API key ID and API secret are not configured."],
      }),
      providerStatus({
        id: "openai_compatible",
        name: "OpenAI-compatible",
        category: "ai",
        description: "Custom OpenAI-compatible AI endpoint (BYOK).",
        credentialFields: [
          { name: "api_key", label: "API key", description: "API key sent as a Bearer token.", required: true },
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
        state: "configured",
        configured: true,
        config: { baseUrl: "https://llm.example.test/v1" },
        models: ["chartheart-fixture-model"],
        stored: {
          fields: ["api_key"],
          keyVersions: [1],
          updatedAt: "2026-12-25T10:00:00.000Z",
        },
        capabilities: [
          {
            id: "openai_compatible_ai",
            label: "OpenAI-compatible AI endpoint",
            state: "available",
            note: "Quant chat uses the configured endpoint and models discovered by Test connection.",
            assetClasses: [],
            delayTier: null,
            historyDepth: null,
          },
        ],
        gaps: [],
      }),
    ],
  };
}

describe("Provider settings view", () => {
  it("renders keyless public providers, byok fields, gaps and accessible labels in ready state", () => {
    const settings = readySettings();
    const html = renderToStaticMarkup(
      <SettingsPanel
        settings={settings}
        drafts={{
          coinbase: {},
          alpaca: { api_key: "", api_secret: "" },
          openai_compatible: {
            api_key: "",
            base_url: "https://llm.example.test/v1",
          },
        }}
        pending={null}
        notice="Alpaca credentials saved."
        error={null}
        onDraftChange={noop}
        onSave={noop}
        onDelete={noop}
        onTest={noop}
        onToggleDisabled={noop}
      />,
    );

    expect(html).toContain('aria-labelledby="settings-title"');
    expect(html).toContain("Provider settings");
    expect(html).toContain("Secret Vault ready");
    expect(html).toContain("Active key version 2");
    expect(html).toContain("available versions 1, 2");
    expect(html).toContain("Keyless public");
    expect(html).toContain("No API key or secret is required");
    expect(html).toContain(
      "Public BTC-USD spot quote feeds Market Pulse; additional symbols arrive in M2.",
    );
    expect(html).toContain("Coinbase candle history adapter arrives in M2.");
    expect(html).toContain("Capability gaps");
    expect(html).toContain('for="alpaca-api_key"');
    expect(html).toContain('for="alpaca-api_secret"');
    expect(html).toContain('aria-label="Alpaca API key ID"');
    expect(html).toContain('aria-label="Alpaca API secret"');
    expect(html).toContain('type="password"');
    expect(html).toContain("Stored encrypted; existing values are never displayed");
    expect(html).toContain('for="openai_compatible-base_url"');
    expect(html).toContain('aria-label="OpenAI-compatible Base URL"');
    expect(html).toContain('data-testid="provider-openai_compatible-models"');
    expect(html).toContain("chartheart-fixture-model");
    expect(html).toContain("Replace credentials");
    expect(html).toContain("Save credentials");
    expect(html).toContain("Test connection");
    const coinbaseCard =
      html.match(/<article[^>]*data-provider="coinbase"[\s\S]*?<\/article>/)?.[0] ??
      "";
    expect(coinbaseCard).toContain("Test connection");
    expect(html).toContain("Alpaca credentials saved.");
    expect(html).toContain("Alpaca API key ID and API secret are not configured.");
    expect(html).not.toContain("masked");
    expect(html).not.toContain("•••");
  });

  it("renders disabled provider state with retained credentials, disabled Test and Enable control", () => {
    const settings = readySettings();
    const html = renderToStaticMarkup(
      <SettingsPanel
        settings={{
          ...settings,
          providers: settings.providers.map((provider) =>
            provider.id === "openai_compatible"
              ? {
                  ...provider,
                  disabled: true,
                  gaps: ["OpenAI-compatible is disabled in Settings. Re-enable it to use this provider."],
                }
              : provider,
          ),
        }}
        drafts={{
          coinbase: {},
          alpaca: { api_key: "", api_secret: "" },
          openai_compatible: {
            api_key: "",
            base_url: "https://llm.example.test/v1",
          },
        }}
        pending={null}
        notice="OpenAI-compatible disabled. Stored credentials are retained."
        error={null}
        onDraftChange={noop}
        onSave={noop}
        onDelete={noop}
        onTest={noop}
        onToggleDisabled={noop}
      />,
    );
    const card =
      html.match(/<article[^>]*data-provider="openai_compatible"[\s\S]*?<\/article>/)?.[0] ??
      "";
    expect(card).toContain('data-provider-disabled="true"');
    expect(card).toContain("Disabled");
    expect(card).toContain("Enable provider");
    expect(card).toContain("Stored credentials");
    expect(card).toContain("Enable provider");
    expect(card).toContain("Replace credentials");
    expect(card).toContain("Delete credentials");
    const testButton = card.match(/<button[^>]*>Test connection<\/button>/)?.[0] ?? "";
    expect(testButton).toContain("disabled");
    expect(card).toContain("Provider is disabled in Settings");
    expect(html).toContain("Stored credentials are retained.");
    expect(html).not.toContain("masked");
  });

  it("shows explicit last-test gaps and replace/delete metadata without stored key values", () => {
    const settings = readySettings();
    const alpaca = settings.providers[1];
    if (alpaca === undefined) {
      throw new Error("fixture missing alpaca");
    }
    const html = renderToStaticMarkup(
      <SettingsPanel
        settings={{
          ...settings,
          providers: settings.providers.map((provider) =>
            provider.id === "alpaca"
              ? {
                  ...provider,
                  state: "configured",
                  configured: true,
                  stored: {
                    fields: ["api_key", "api_secret"],
                    keyVersions: [1],
                    updatedAt: "2026-12-25T10:00:00.000Z",
                  },
                  lastTest: {
                    outcome: "failed",
                    reason: "invalid_credentials",
                    testedAt: "2026-12-25T10:05:00.000Z",
                    retryable: false,
                    retryGuidance:
                      "Review the saved credentials in Settings and replace them if needed.",
                  },
                  gaps: [
                    "Last connection test failed: The provider rejected the credentials.",
                  ],
                }
              : provider,
          ),
        }}
        drafts={{ alpaca: { api_key: "", api_secret: "" } }}
        pending={null}
        notice={null}
        error={null}
        onDraftChange={noop}
        onSave={noop}
        onDelete={noop}
        onTest={noop}
        onToggleDisabled={noop}
      />,
    );

    expect(html).toContain("Stored credentials");
    expect(html).toContain("API key ID, API secret");
    expect(html).toContain("key version 1");
    expect(html).toContain("updated 2026-12-25 10:00:00 UTC");
    expect(html).toContain("Last connection test failed");
    expect(html).toContain("the provider rejected the credentials");
    expect(html).toContain("Last connection test failed: The provider rejected the credentials.");
    expect(html).toContain(
      "Review the saved credentials in Settings and replace them if needed.",
    );
    expect(html).toContain(
      "Asset classes: us_equities, etfs · Delay: Real-time · History: US equity and ETF bars via Alpaca data API (plan-dependent)",
    );
    expect(html).toContain('data-provider="alpaca"');
    expect(html).toContain('data-provider-state="configured"');
    expect(html).toContain('data-capability="us_equities_market_data"');
    expect(html).toContain("Replace credentials");
    expect(html).toContain("Delete credentials");
    expect(html).not.toContain('value="synthetic');
  });

  it("renders optional-key providers, key-missing gaps and rate-limit retry guidance", () => {
    const settings = readySettings();
    const blsStatus = providerStatus({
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
          description: "Optional BLS registration key for API v2.",
          required: false,
        },
      ],
      testable: true,
      state: "available",
      configured: true,
      capabilities: [
        {
          id: "us_macro_labor",
          label: "US labor and inflation series",
          state: "available",
          note: "US Bureau of Labor Statistics public API; add an optional key for higher v2 limits.",
          assetClasses: ["us_macro"],
          delayTier: "eod",
          historyDepth: "BLS public API v1/v2; up to 10 years per request with an optional key",
        },
      ],
      gaps: [
        "BLS optional API key is not configured; keyless requests use the public rate limit.",
      ],
    });
    const html = renderToStaticMarkup(
      <SettingsPanel
        settings={{
          ...settings,
          providers: [
            ...settings.providers,
            blsStatus,
            providerStatus({
              id: "deribit",
              name: "Deribit",
              category: "sentiment",
              authMode: "public",
              state: "available",
              configured: true,
              testable: true,
              lastTest: {
                outcome: "failed",
                reason: "rate_limited",
                testedAt: "2026-12-25T10:15:00.000Z",
                retryable: true,
                retryGuidance: "Wait 7 seconds before retrying.",
              },
              capabilities: [
                {
                  id: "crypto_dvol",
                  label: "Deribit DVOL volatility index",
                  state: "available",
                  note: "Keyless Deribit public API DVOL data.",
                  assetClasses: ["crypto", "crypto_options"],
                  delayTier: "real-time",
                  historyDepth: "Hourly DVOL history",
                },
              ],
              gaps: [
                "Last connection test failed: The provider is rate limiting requests. Try again later.",
              ],
            }),
          ],
        }}
        drafts={{ bls: { api_key: "" } }}
        pending={null}
        notice={null}
        error={null}
        onDraftChange={noop}
        onSave={noop}
        onDelete={noop}
        onTest={noop}
        onToggleDisabled={noop}
      />,
    );
    expect(html).toContain('data-provider="bls"');
    expect(html).toContain('data-auth-mode="optional_key"');
    expect(html).toContain("Optional key");
    expect(html).toContain("Macro");
    expect(html).toContain("BLS API key (optional)");
    expect(html).toContain("Enter optional key");
    const blsInputTag =
      /<input[^>]*id="bls-api_key"[^>]*>/.exec(html)?.[0] ?? "";
    expect(blsInputTag).toContain('type="password"');
    expect(blsInputTag).not.toContain("required");
    expect(html).toContain(
      "BLS optional API key is not configured; keyless requests use the public rate limit.",
    );
    expect(html).toContain("Sentiment");
    expect(html).toContain("Wait 7 seconds before retrying.");
    expect(html).toContain("last-test-guidance");
    expect(html).toContain("Asset classes: crypto, crypto_options · Delay: Real-time · History: Hourly DVOL history");
  });

  it("renders a clear locked-vault alert and disables save, test and delete actions", () => {
    const settings = readySettings();
    const lockedMessage =
      "Secret Vault is locked: the vault keyring file is invalid.";
    const html = renderToStaticMarkup(
      <SettingsPanel
        settings={{
          vault: {
            state: "locked",
            activeKeyVersion: null,
            keyVersions: [],
            reason: "keyring_invalid",
            message: lockedMessage,
          },
          providers: settings.providers.map((provider) => ({
            ...provider,
            state: "locked",
            configured: false,
            ...(provider.id === "alpaca"
              ? {
                  stored: {
                    fields: ["api_key", "api_secret"],
                    keyVersions: [1],
                    updatedAt: "2026-12-25T10:00:00.000Z",
                  },
                }
              : {}),
            gaps: [lockedMessage],
          })),
        }}
        drafts={{}}
        pending={null}
        notice={null}
        error={{ providerId: null, message: lockedMessage }}
        onDraftChange={noop}
        onSave={noop}
        onDelete={noop}
        onTest={noop}
        onToggleDisabled={noop}
      />,
    );

    expect(html).toMatch(/role="alert"[^>]*>[\s\S]*Secret Vault locked/);
    expect(html).toContain(lockedMessage);
    expect(html).toContain("Vault locked");
    expect(html).toContain("Secret Vault locked");
    expect(html).toContain("Provider credentials cannot be saved, tested or decrypted");
    expect(html).toContain('disabled=""');
    expect(html).toContain("Delete credentials");
    expect(html).not.toContain("Masked");
    expect(html).not.toContain("•••");
  });

  it("renders config-only local AI providers with a Base URL form and Save configuration", () => {
    const settings = readySettings();
    const html = renderToStaticMarkup(
      <SettingsPanel
        settings={{
          ...settings,
          providers: [
            ...settings.providers,
            providerStatus({
              id: "ollama",
              name: "Ollama",
              category: "ai",
              authMode: "public",
              description:
                "Local-only Ollama inference via its OpenAI-compatible endpoint.",
              configFields: [
                {
                  name: "base_url",
                  label: "Base URL",
                  required: true,
                  placeholder: "http://host.docker.internal:11434/v1",
                },
              ],
              testable: true,
              state: "missing_configuration",
              configured: false,
              capabilities: [
                {
                  id: "local_ai",
                  label: "Local-only Quant chat with Ollama",
                  state: "gap",
                  note: "Local-only Quant chat models.",
                  assetClasses: [],
                  delayTier: null,
                  historyDepth: null,
                },
              ],
              gaps: ["Ollama Base URL is not configured."],
            }),
          ],
        }}
        drafts={{ ollama: { base_url: "" } }}
        pending={null}
        notice={null}
        error={null}
        onDraftChange={noop}
        onSave={noop}
        onDelete={noop}
        onTest={noop}
        onToggleDisabled={noop}
      />,
    );
    expect(html).toContain('data-provider="ollama"');
    expect(html).toContain('for="ollama-base_url"');
    expect(html).toContain('aria-label="Ollama Base URL"');
    expect(html).toContain("Save configuration");
    expect(html).toContain("No API key or secret is required");
    expect(html).toContain("Missing configuration");
  });

  it("renders a loading state before provider settings resolve", () => {
    const html = renderToStaticMarkup(
      <SettingsPage csrfToken="synthetic-csrf-token" onRefreshSession={() => Promise.resolve()} />,
    );
    expect(html).toContain("Provider settings");
    expect(html).toContain('role="status"');
    expect(html).toContain("Loading provider settings");
  });
});
