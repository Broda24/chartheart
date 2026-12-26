import { describe, expect, it } from "vitest";
import {
  APP_NAME,
  PROVIDER_DEFINITIONS,
  PROVIDER_IDS,
  SERVICE_IDS,
  VaultLockedError,
  auditEventInputSchema,
  isRetryableProviderTestReason,
  isServiceId,
  providerRetryGuidance,
  providerSettingsResponseSchema,
  providerStatusSchema,
  providerTestReasonMessage,
  vaultLockedMessage,
  vaultStatusSchema,
} from "@chartheart/shared";

describe("shared service contracts", () => {
  it("exposes the application name and known service ids", () => {
    expect(APP_NAME).toBe("Chartheart");
    expect(SERVICE_IDS).toEqual(["web", "server", "worker", "pinets-worker"]);
  });

  it("accepts known service ids and rejects unknown ones", () => {
    expect(isServiceId("server")).toBe(true);
    expect(isServiceId("billing")).toBe(false);
  });
});

describe("provider registry and boundary schemas", () => {
  it("defines public, BYOK and optional-key market, macro, sentiment, news and AI providers", () => {
    expect(PROVIDER_IDS).toEqual([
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
    ]);
    const byId = Object.fromEntries(
      PROVIDER_DEFINITIONS.map((definition) => [definition.id, definition]),
    );
    expect(byId.coinbase).toMatchObject({
      authMode: "public",
      category: "market_data",
      testable: true,
    });
    expect(byId.coinbase?.credentialFields).toEqual([]);
    expect(byId.ollama).toMatchObject({
      authMode: "public",
      category: "ai",
      testable: true,
    });
    expect(byId.ollama?.configFields).toMatchObject([
      { name: "base_url", required: true },
    ]);
    expect(byId.vllm).toMatchObject({
      authMode: "optional_key",
      category: "ai",
      testable: true,
    });
    expect(byId.vllm?.configFields).toMatchObject([
      { name: "base_url", required: true },
    ]);
    expect(byId.opencode_go).toMatchObject({
      authMode: "byok",
      category: "ai",
      testable: true,
    });
    expect(byId.opencode_go?.configFields).toMatchObject([
      { name: "base_url", required: false },
    ]);
    expect(byId.alpaca?.credentialFields.map((field) => field.name)).toEqual([
      "api_key",
      "api_secret",
    ]);
    expect(byId.alpaca?.credentialFields.every((field) => field.required)).toBe(
      true,
    );
    expect(byId.deepseek?.credentialFields.map((field) => field.name)).toEqual(["api_key"]);
    expect(byId.deepseek?.configFields.map((field) => field.name)).toEqual([
      "base_url",
    ]);
    expect(byId.openai_compatible?.configFields.map((field) => field.name)).toEqual([
      "base_url",
    ]);
    expect(byId.deepseek?.capabilities[0]?.availability).toBe(
      "requires_credentials",
    );
    expect(byId.ollama?.capabilities[0]?.availability).toBe(
      "requires_configuration",
    );
    for (const id of [
      "treasury",
      "fed_h10",
      "rss",
      "fear_greed",
      "deribit",
    ] as const) {
      expect(byId[id]).toMatchObject({ authMode: "public", testable: true });
      expect(byId[id]?.credentialFields).toEqual([]);
    }
    for (const id of ["bls", "bea"] as const) {
      expect(byId[id]).toMatchObject({
        authMode: "optional_key",
        testable: true,
      });
      expect(byId[id]?.credentialFields).toMatchObject([
        { name: "api_key", required: false },
      ]);
    }
    expect(byId.treasury?.category).toBe("macro");
    expect(byId.fear_greed?.category).toBe("sentiment");
    expect(byId.deribit?.category).toBe("sentiment");
    expect(byId.rss?.category).toBe("news");
    for (const definition of PROVIDER_DEFINITIONS) {
      expect(definition.description.length).toBeGreaterThan(0);
      expect(definition.capabilities.length).toBeGreaterThan(0);
      for (const capability of definition.capabilities) {
        expect(capability.id.length).toBeGreaterThan(0);
        expect(capability.label.length).toBeGreaterThan(0);
        expect(capability.assetClasses).toBeDefined();
        expect(capability.historyDepth).toBeDefined();
        expect(capability.delayTier).toBeDefined();
      }
    }
    const coinbase = byId.coinbase?.capabilities[0];
    expect(coinbase).toMatchObject({
      id: "crypto_spot_market_data",
      assetClasses: ["crypto"],
      delayTier: "real-time",
      availability: "available",
    });
    expect(coinbase?.historyDepth).toContain("Spot quote");
    const fedH10 = byId.fed_h10?.capabilities[0];
    expect(fedH10).toMatchObject({
      assetClasses: ["usd_fx"],
      delayTier: "eod",
    });
    expect(fedH10?.historyDepth).toContain("H.10");
  });

  it("normalizes provider failure retry guidance and retryability", () => {
    expect(providerTestReasonMessage("rate_limited")).toBe(
      "The provider is rate limiting requests. Try again later.",
    );
    expect(providerRetryGuidance(null)).toBeNull();
    expect(providerRetryGuidance("rate_limited", 7)).toBe(
      "Wait 7 seconds before retrying.",
    );
    expect(providerRetryGuidance("rate_limited")).toBe(
      "Wait before retrying; the provider rate-limited the request.",
    );
    expect(providerRetryGuidance("network_error")).toContain("network connection");
    expect(providerRetryGuidance("timeout")).toContain("timeout");
    expect(providerRetryGuidance("invalid_credentials")).toContain("Review");
    expect(isRetryableProviderTestReason("rate_limited")).toBe(true);
    expect(isRetryableProviderTestReason("network_error")).toBe(true);
    expect(isRetryableProviderTestReason("timeout")).toBe(true);
    expect(isRetryableProviderTestReason("provider_unavailable")).toBe(true);
    expect(isRetryableProviderTestReason("invalid_credentials")).toBe(false);
    expect(isRetryableProviderTestReason(null)).toBe(false);
  });

  it("validates vault status, provider status and audit metadata without secret fields", () => {
    const locked = {
      state: "locked" as const,
      activeKeyVersion: null,
      keyVersions: [],
      reason: "missing_key_file" as const,
      message: vaultLockedMessage("missing_key_file"),
    };
    expect(vaultStatusSchema.parse(locked)).toEqual(locked);
    expect(vaultLockedMessage("keyring_invalid")).toContain("Secret Vault is locked");
    const lockedError = new VaultLockedError("keyring_invalid");
    expect(lockedError.reason).toBe("keyring_invalid");
    expect(lockedError.message).toContain("Secret Vault is locked");

    const provider = {
      id: "alpaca",
      name: "Alpaca",
      category: "market_data",
      authMode: "byok",
      description: "US equities and ETFs market data with your Alpaca API key and secret.",
      credentialFields: [
        {
          name: "api_key",
          label: "API key ID",
          description: "Alpaca API key ID.",
          required: true,
        },
        {
          name: "api_secret",
          label: "API secret",
          description: "Alpaca API secret.",
          required: true,
        },
      ],
      configFields: [],
      testable: true,
      state: "missing_credentials",
      configured: false,
      disabled: false,
      stored: { fields: [], keyVersions: [], updatedAt: null },
      config: { baseUrl: null },
      models: [],
      lastTest: null,
      capabilities: [
        {
          id: "us_equities",
          label: "US equities and ETFs",
          state: "gap",
          note: "Configure credentials.",
          assetClasses: ["us_equities", "etfs"],
          delayTier: "real-time",
          historyDepth: "Daily bars",
        },
      ],
      gaps: ["Alpaca API key and secret are not configured."],
    };
    expect(providerStatusSchema.parse(provider)).toEqual(provider);
    expect(
      providerStatusSchema.safeParse({
        ...provider,
        stored: { ...provider.stored, maskedKey: "****1234" },
      }).success,
    ).toBe(false);
    expect(
      providerStatusSchema.safeParse({ ...provider, apiKey: "leak" }).success,
    ).toBe(false);

    const settingsResponse = { vault: locked, providers: [provider] };
    expect(providerSettingsResponseSchema.parse(settingsResponse)).toEqual(settingsResponse);
  });

  it("rejects audit metadata outside the fixed safe shape", () => {
    const base = {
      actor: "admin:operator@example.test",
      action: "provider.connection.tested",
      provider: "alpaca",
      outcome: "failed",
      occurredAt: "2026-12-25T10:00:00.000Z",
      metadata: { reason: "invalid_credentials" },
    };
    expect(auditEventInputSchema.parse(base)).toEqual(base);
    for (const metadata of [
      { reason: "secret-value" },
      { secret: "value" },
      { fields: ["api_key"], rawPayload: { body: "x" } },
    ]) {
      expect(
        auditEventInputSchema.safeParse({ ...base, metadata }).success,
      ).toBe(false);
    }
    expect(
      auditEventInputSchema.safeParse({ ...base, secret: "value" }).success,
    ).toBe(false);
  });
});
