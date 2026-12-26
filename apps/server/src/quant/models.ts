import { createDeepSeek } from "@ai-sdk/deepseek";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import {
  AI_PROVIDER_IDS,
  AUTO_AI_PROVIDER_PRIORITY,
  DEFAULT_AI_BASE_URLS,
  DEFAULT_AI_MODEL_IDS,
  LOCAL_AI_PROVIDER_PRIORITY,
  PROVIDER_DISABLED_CODE,
  aiProviderLabel,
  normalizeModelIds,
  providerDisabledMessage,
  type AiProviderId,
  type ProviderSettingsResponse,
  type QuantModelCatalog,
  type QuantModelCatalogProvider,
  type QuantModelOption,
  type QuantModelSelection,
  type QuantSelectionMode,
} from "@chartheart/shared";

export interface QuantModelFactoryInput {
  readonly provider: AiProviderId;
  readonly providerLabel: string;
  readonly model: string;
  readonly apiKey: string | null;
  readonly baseUrl: string | null;
  readonly sessionId: string;
}

export interface QuantModelFactory {
  createModel(input: QuantModelFactoryInput): LanguageModel | Promise<LanguageModel>;
}

export class QuantModelSetupError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "QuantModelSetupError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function cleanBaseUrl(baseUrl: string | null | undefined): string | null {
  if (baseUrl === null || baseUrl === undefined) {
    return null;
  }
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Production AI SDK 7 model factory. Every provider instance is explicit:
 * DeepSeek direct via @ai-sdk/deepseek, and OpenCode Go, OpenAI-compatible
 * endpoints, Ollama and vLLM via @ai-sdk/openai-compatible. The Vercel AI
 * Gateway is never used.
 */
export function createAiSdkModelFactory(): QuantModelFactory {
  return {
    createModel(input) {
      const baseUrl = cleanBaseUrl(input.baseUrl);
      switch (input.provider) {
        case "deepseek": {
          if (input.apiKey === null || input.apiKey.length === 0) {
            throw new QuantModelSetupError(
              409,
              "missing_credentials",
              "DeepSeek API key is missing. Add it in Settings.",
            );
          }
          const deepseek = createDeepSeek({
            apiKey: input.apiKey,
            ...(baseUrl === null
              ? {}
              : { baseURL: baseUrl }),
          });
          return deepseek.chat(input.model);
        }
        case "opencode_go": {
          if (input.apiKey === null || input.apiKey.length === 0) {
            throw new QuantModelSetupError(
              409,
              "missing_credentials",
              "OpenCode Go API key is missing. Add it in Settings.",
            );
          }
          const resolvedBaseUrl =
            baseUrl ?? DEFAULT_AI_BASE_URLS.opencode_go ?? "";
          if (resolvedBaseUrl.length === 0) {
            throw new QuantModelSetupError(
              409,
              "missing_configuration",
              "OpenCode Go Base URL is not configured.",
            );
          }
          const provider = createOpenAICompatible({
            name: "opencode-go",
            apiKey: input.apiKey,
            baseURL: resolvedBaseUrl,
            headers: {
              "x-opencode-session": input.sessionId,
              "user-agent": "chartheart-quant/0.4.0",
            },
          });
          return provider.chatModel(input.model);
        }
        case "openai_compatible": {
          if (input.apiKey === null || input.apiKey.length === 0) {
            throw new QuantModelSetupError(
              409,
              "missing_credentials",
              "OpenAI-compatible API key is missing. Add it in Settings.",
            );
          }
          if (baseUrl === null) {
            throw new QuantModelSetupError(
              409,
              "missing_configuration",
              "OpenAI-compatible Base URL is not configured. Add it in Settings.",
            );
          }
          const provider = createOpenAICompatible({
            name: "openai-compatible",
            apiKey: input.apiKey,
            baseURL: baseUrl,
          });
          return provider.chatModel(input.model);
        }
        case "ollama": {
          if (baseUrl === null) {
            throw new QuantModelSetupError(
              409,
              "missing_configuration",
              "Ollama Base URL is not configured. Add it in Settings.",
            );
          }
          const provider = createOpenAICompatible({
            name: "ollama",
            apiKey: "ollama",
            baseURL: baseUrl,
          });
          return provider.chatModel(input.model);
        }
        case "vllm": {
          if (baseUrl === null) {
            throw new QuantModelSetupError(
              409,
              "missing_configuration",
              "vLLM Base URL is not configured. Add it in Settings.",
            );
          }
          const provider = createOpenAICompatible({
            name: "vllm",
            baseURL: baseUrl,
            ...(input.apiKey === null || input.apiKey.length === 0
              ? {}
              : { apiKey: input.apiKey }),
          });
          return provider.chatModel(input.model);
        }
        default: {
          const exhaustive: never = input.provider;
          throw new QuantModelSetupError(
            400,
            "unknown_provider",
            `Unsupported AI provider: ${String(exhaustive)}`,
          );
        }
      }
    },
  };
}

function providerAvailable(configured: boolean, lastTest: string | null | undefined, modelCount: number): boolean {
  return configured && lastTest !== "failed" && modelCount > 0;
}

export function buildQuantModelCatalog(
  settings: ProviderSettingsResponse,
): QuantModelCatalog {
  const byId = new Map(settings.providers.map((provider) => [provider.id, provider]));
  const providers: QuantModelCatalogProvider[] = [];
  const options: QuantModelOption[] = [];

  for (const providerId of AI_PROVIDER_IDS) {
    const status = byId.get(providerId);
    if (status === undefined) {
      continue;
    }
    const local = providerId === "ollama" || providerId === "vllm";
    const discovered = normalizeModelIds(status.models);
    const discoveredSet = new Set(discovered);
    const curated = normalizeModelIds(DEFAULT_AI_MODEL_IDS[providerId]).filter(
      (model) => !discoveredSet.has(model),
    );
    const models = [...discovered, ...curated];
    const configured = status.configured;
    const disabled = status.disabled;
    const available =
      providerAvailable(
        configured,
        status.lastTest?.outcome ?? null,
        models.length,
      ) && !disabled;
    const providerName = status.name || aiProviderLabel(providerId);
    const gaps = [...status.gaps];
    if (disabled && !gaps.includes(providerDisabledMessage(providerName))) {
      gaps.push(providerDisabledMessage(providerName));
    }
    providers.push({
      id: providerId,
      name: providerName,
      local,
      state: status.state,
      configured,
      disabled,
      available,
      models,
      gaps,
    });
    if (!configured || disabled) {
      continue;
    }
    for (const model of models) {
      options.push({
        key: `${providerId}:${model}`,
        provider: providerId,
        providerLabel: status.name || aiProviderLabel(providerId),
        model,
        local,
        configured,
        available,
        source: discoveredSet.has(model) ? "discovered" : "curated",
      });
    }
  }

  const resolveFirst = (
    priority: readonly AiProviderId[],
  ): QuantModelOption | null => {
    for (const providerId of priority) {
      const provider = providers.find((entry) => entry.id === providerId);
      if (provider === undefined || !provider.available) {
        continue;
      }
      const option = options.find(
        (entry) => entry.provider === providerId && entry.available,
      );
      if (option !== undefined) {
        return option;
      }
    }
    return null;
  };

  return {
    providers,
    models: options,
    auto: resolveFirst(AUTO_AI_PROVIDER_PRIORITY),
    localOnly: resolveFirst(LOCAL_AI_PROVIDER_PRIORITY),
  };
}

export type ResolvedQuantModelSelection =
  | {
      readonly ok: true;
      readonly option: QuantModelOption;
      readonly mode: QuantSelectionMode;
    }
  | {
      readonly ok: false;
      readonly statusCode: number;
      readonly code: string;
      readonly message: string;
    };

export function resolveQuantModelSelection(
  selection: QuantModelSelection,
  catalog: QuantModelCatalog,
): ResolvedQuantModelSelection {
  if (selection.mode === "auto") {
    if (catalog.auto === null) {
      const anyConfigured = catalog.providers.some((entry) => entry.configured);
      const anyDisabled = catalog.providers.some(
        (entry) => entry.disabled && entry.configured,
      );
      return {
        ok: false,
        statusCode: 409,
        code: "ai_provider_unavailable",
        message:
          anyConfigured && anyDisabled
            ? "All configured AI providers are disabled or not ready. Re-enable a provider in Settings or run Test connection."
            : "No AI provider is configured. Configure a provider in Settings and run Test connection to discover models.",
      };
    }
    return { ok: true, option: catalog.auto, mode: "auto" };
  }
  if (selection.mode === "local_only") {
    if (catalog.localOnly === null) {
      const localDisabled = catalog.providers.some(
        (entry) => entry.local && entry.disabled,
      );
      return {
        ok: false,
        statusCode: 409,
        code: "local_provider_unavailable",
        message: localDisabled
          ? "Local-only mode requires an enabled Ollama or vLLM provider with discovered models. It never falls back to a cloud provider."
          : "Local-only mode requires a configured Ollama or vLLM provider with discovered models. It never falls back to a cloud provider.",
      };
    }
    return { ok: true, option: catalog.localOnly, mode: "local_only" };
  }

  const provider = catalog.providers.find(
    (entry) => entry.id === selection.provider,
  );
  const label =
    provider?.name ?? aiProviderLabel(selection.provider);
  if (provider === undefined) {
    return {
      ok: false,
      statusCode: 400,
      code: "invalid_model_selection",
      message: `Unknown AI provider: ${selection.provider}.`,
    };
  }
  if (provider.disabled) {
    return {
      ok: false,
      statusCode: 409,
      code: PROVIDER_DISABLED_CODE,
      message: providerDisabledMessage(label),
    };
  }
  if (provider.state === "locked") {
    return {
      ok: false,
      statusCode: 423,
      code: "vault_locked",
      message:
        provider.gaps[0] ??
        "Secret Vault is locked; provider calls are blocked.",
    };
  }
  if (!provider.configured) {
    return {
      ok: false,
      statusCode: 409,
      code: "provider_not_configured",
      message: `${label} is not configured. Configure it in Settings.`,
    };
  }
  const option = catalog.models.find(
    (entry) =>
      entry.provider === selection.provider && entry.model === selection.model,
  );
  if (option === undefined) {
    return {
      ok: false,
      statusCode: 400,
      code: "invalid_model_selection",
      message: `Model ${selection.model} is not available for ${label}. Run Test connection in Settings to refresh models.`,
    };
  }
  return { ok: true, option, mode: "explicit" };
}
