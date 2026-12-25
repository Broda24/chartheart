import { describe, expect, it } from "vitest";
import {
  APP_NAME,
  PROVIDER_DEFINITIONS,
  PROVIDER_IDS,
  SERVICE_IDS,
  VaultLockedError,
  auditEventInputSchema,
  isServiceId,
  providerSettingsResponseSchema,
  providerStatusSchema,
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
  it("defines public Coinbase and Ollama plus BYOK market and placeholder AI providers", () => {
    expect(PROVIDER_IDS).toEqual([
      "coinbase",
      "alpaca",
      "deepseek",
      "openai_compatible",
      "ollama",
    ]);
    const byId = Object.fromEntries(
      PROVIDER_DEFINITIONS.map((definition) => [definition.id, definition]),
    );
    expect(byId.coinbase).toMatchObject({ authMode: "public", testable: false });
    expect(byId.coinbase?.credentialFields).toEqual([]);
    expect(byId.ollama).toMatchObject({ authMode: "public", testable: false });
    expect(byId.alpaca?.credentialFields.map((field) => field.name)).toEqual([
      "api_key",
      "api_secret",
    ]);
    expect(byId.deepseek?.credentialFields.map((field) => field.name)).toEqual(["api_key"]);
    expect(byId.openai_compatible?.configFields.map((field) => field.name)).toEqual([
      "base_url",
    ]);
    for (const definition of PROVIDER_DEFINITIONS) {
      expect(definition.description.length).toBeGreaterThan(0);
    }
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
        { name: "api_key", label: "API key ID", description: "Alpaca API key ID." },
        { name: "api_secret", label: "API secret", description: "Alpaca API secret." },
      ],
      configFields: [],
      testable: true,
      state: "missing_credentials",
      configured: false,
      stored: { fields: [], keyVersions: [], updatedAt: null },
      config: { baseUrl: null },
      lastTest: null,
      capabilities: [
        { id: "us_equities", label: "US equities and ETFs", state: "gap", note: "Configure credentials." },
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
