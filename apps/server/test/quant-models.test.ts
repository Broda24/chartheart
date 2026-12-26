import { describe, expect, it } from "vitest";
import {
  PROVIDER_DEFINITIONS,
  providerSettingsResponseSchema,
  type ProviderSettingsResponse,
} from "@chartheart/shared";
import {
  buildQuantModelCatalog,
  resolveQuantModelSelection,
  sanitizeQuantProviderError,
} from "@chartheart/server";

function settingsWith(
  overrides: Record<
    string,
    {
      readonly configured: boolean;
      readonly disabled?: boolean;
      readonly state?:
        | "available"
        | "configured"
        | "missing_credentials"
        | "missing_configuration"
        | "locked";
      readonly baseUrl?: string | null;
      readonly models?: readonly string[];
      readonly lastTestOutcome?: "success" | "failed" | null;
      readonly gaps?: readonly string[];
    }
  >,
): ProviderSettingsResponse {
  const providers = PROVIDER_DEFINITIONS.filter(
    (definition) => definition.category === "ai",
  ).map((definition) => {
    const override = overrides[definition.id];
    const configured = override?.configured ?? false;
    const state =
      override?.state ??
      (configured
        ? definition.authMode === "optional_key"
          ? "available"
          : "configured"
        : definition.authMode === "public"
          ? "missing_configuration"
          : "missing_credentials");
    return {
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
      disabled: override?.disabled ?? false,
      stored: { fields: [], keyVersions: [], updatedAt: null },
      config: { baseUrl: override?.baseUrl ?? null },
      models: [...(override?.models ?? [])],
      lastTest:
        override?.lastTestOutcome == null
          ? null
          : {
              outcome: override.lastTestOutcome,
              reason:
                override.lastTestOutcome === "failed"
                  ? "provider_unavailable"
                  : null,
              testedAt: "2026-12-26T10:00:00.000Z",
              retryable: override.lastTestOutcome === "failed",
              retryGuidance: null,
            },
      capabilities: definition.capabilities.map((capability) => ({
        id: capability.id,
        label: capability.label,
        state: configured ? "available" : "gap",
        note: capability.note,
        assetClasses: [...capability.assetClasses],
        delayTier: capability.delayTier,
        historyDepth: capability.historyDepth,
      })),
      gaps: [...(override?.gaps ?? [])],
    };
  });
  return providerSettingsResponseSchema.parse({
    vault: {
      state: "ready",
      activeKeyVersion: 1,
      keyVersions: [1],
      reason: null,
      message: null,
    },
    providers,
  });
}

describe("Quant model catalog and routing", () => {
  it("builds Auto and Local-only options only from configured, usable providers", () => {
    const catalog = buildQuantModelCatalog(
      settingsWith({
        deepseek: {
          configured: true,
          models: ["deepseek-v4-pro", "deepseek-flash"],
          lastTestOutcome: "success",
        },
        openai_compatible: {
          configured: false,
        },
        ollama: {
          configured: true,
          state: "available",
          baseUrl: "http://localhost:11434/v1",
          models: ["local-ollama-model"],
          lastTestOutcome: "success",
        },
        vllm: {
          configured: false,
        },
      }),
    );
    expect(catalog.auto).toMatchObject({
      provider: "deepseek",
      model: "deepseek-v4-pro",
      local: false,
      source: "discovered",
    });
    expect(catalog.localOnly).toMatchObject({
      provider: "ollama",
      model: "local-ollama-model",
      local: true,
    });
    expect(catalog.models.map((option) => option.key)).toEqual([
      "deepseek:deepseek-v4-pro",
      "deepseek:deepseek-flash",
      "ollama:local-ollama-model",
    ]);
    expect(
      catalog.providers.find((provider) => provider.id === "deepseek"),
    ).toMatchObject({
      local: false,
      configured: true,
      available: true,
    });
    expect(
      catalog.providers.find((provider) => provider.id === "ollama"),
    ).toMatchObject({ local: true, available: true });

    const failedDeepseek = buildQuantModelCatalog(
      settingsWith({
        deepseek: {
          configured: true,
          lastTestOutcome: "failed",
          models: ["deepseek-flash"],
        },
        vllm: {
          configured: true,
          state: "available",
          baseUrl: "http://localhost:8000/v1",
          models: ["local-vllm-model"],
          lastTestOutcome: "success",
        },
      }),
    );
    expect(failedDeepseek.auto).toMatchObject({
      provider: "vllm",
      model: "local-vllm-model",
    });
    expect(failedDeepseek.localOnly?.provider).toBe("vllm");
    expect(
      resolveQuantModelSelection({ mode: "auto" }, failedDeepseek),
    ).toMatchObject({
      ok: true,
      mode: "auto",
      option: { provider: "vllm", model: "local-vllm-model", local: true },
    });
    expect(
      resolveQuantModelSelection({ mode: "local_only" }, failedDeepseek),
    ).toMatchObject({
      ok: true,
      mode: "local_only",
      option: { provider: "vllm", model: "local-vllm-model", local: true },
    });
  });

  it("refuses Local-only without a configured local provider and never resolves cloud", () => {
    const catalog = buildQuantModelCatalog(
      settingsWith({
        deepseek: {
          configured: true,
          models: ["deepseek-flash"],
          lastTestOutcome: "success",
        },
        openai_compatible: {
          configured: true,
          baseUrl: "https://llm.example.test/v1",
          models: ["cloud-model"],
          lastTestOutcome: "success",
        },
      }),
    );
    expect(catalog.auto?.provider).toBe("deepseek");
    expect(catalog.localOnly).toBeNull();
    expect(
      resolveQuantModelSelection({ mode: "local_only" }, catalog),
    ).toMatchObject({
      ok: false,
      statusCode: 409,
      code: "local_provider_unavailable",
    });
    expect(
      resolveQuantModelSelection(
        {
          mode: "explicit",
          provider: "openai_compatible",
          model: "cloud-model",
        },
        catalog,
      ),
    ).toMatchObject({
      ok: true,
      mode: "explicit",
      option: { provider: "openai_compatible", model: "cloud-model" },
    });
    expect(
      resolveQuantModelSelection(
        {
          mode: "explicit",
          provider: "openai_compatible",
          model: "missing-model",
        },
        catalog,
      ),
    ).toMatchObject({
      ok: false,
      statusCode: 400,
      code: "invalid_model_selection",
    });
  });

  it("merges curated and discovered models and deduplicates them", () => {
    const catalog = buildQuantModelCatalog(
      settingsWith({
        deepseek: {
          configured: true,
          models: ["deepseek-flash", "deepseek-v4-pro", "deepseek-flash"],
        },
      }),
    );
    expect(
      catalog.providers.find((provider) => provider.id === "deepseek")?.models,
    ).toEqual(["deepseek-flash", "deepseek-v4-pro"]);
    expect(
      catalog.models.map((option) => ({
        model: option.model,
        source: option.source,
      })),
    ).toEqual([
      { model: "deepseek-flash", source: "discovered" },
      { model: "deepseek-v4-pro", source: "discovered" },
    ]);
  });

  it("sanitizes provider errors into fixed secret-free messages", () => {
    const secret = "synthetic-secret-value-that-must-not-leak";
    const cases: Array<{
      readonly error: unknown;
      readonly expected: string;
      readonly code: string;
    }> = [
      {
        error: Object.assign(new Error(secret), { statusCode: 401 }),
        expected: "invalid_credentials",
        code: "invalid_credentials",
      },
      {
        error: Object.assign(new Error(secret), { status: 403 }),
        expected: "invalid_credentials",
        code: "invalid_credentials",
      },
      {
        error: Object.assign(new Error(secret), { statusCode: 429 }),
        expected: "rate_limited",
        code: "rate_limited",
      },
      {
        error: Object.assign(new Error(secret), { statusCode: 404 }),
        expected: "model_not_found",
        code: "model_not_found",
      },
      {
        error: Object.assign(new Error(secret), { statusCode: 503 }),
        expected: "provider_unavailable",
        code: "provider_unavailable",
      },
      {
        error: new TypeError(secret),
        expected: "provider_unavailable",
        code: "provider_unavailable",
      },
      {
        error: Object.assign(new Error(secret), { name: "TimeoutError" }),
        expected: "timeout",
        code: "timeout",
      },
      {
        error: Object.assign(new Error(secret), { name: "AbortError" }),
        expected: "aborted",
        code: "aborted",
      },
    ];
    for (const entry of cases) {
      const sanitized = sanitizeQuantProviderError(entry.error, "DeepSeek");
      expect(sanitized.code).toBe(entry.code);
      expect(sanitized.message).not.toContain(secret);
      if (entry.code !== "timeout" && entry.code !== "aborted") {
        expect(sanitized.message).toContain("DeepSeek");
      }
      expect(sanitized.statusCode === null || sanitized.statusCode >= 400).toBe(
        true,
      );
    }
    expect(
      sanitizeQuantProviderError(
        Object.assign(new Error(secret), { statusCode: 401 }),
        "DeepSeek",
      ).message,
    ).toBe(
      "DeepSeek rejected the API key. Check the key in Settings and try again.",
    );
  });
});
