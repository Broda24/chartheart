import {
  DEFAULT_AI_BASE_URLS,
  MAX_QUANT_DISCOVERED_MODELS,
  trimTrailingSlashes,
} from "@chartheart/shared";
import {
  failureResult,
  httpFailureForResponse,
  invalidResponseResult,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const DEEPSEEK_CONNECTION_TEST_URL =
  `${DEFAULT_AI_BASE_URLS.deepseek ?? "https://api.deepseek.com"}/models`;
export const OPENCODE_GO_CONNECTION_TEST_URL =
  `${DEFAULT_AI_BASE_URLS.opencode_go ?? "https://opencode.ai/inference/go/openai/v1"}/models`;
export const OPENCODE_GO_SESSION_HEADER = "x-opencode-session";

export interface AiProbeData {
  readonly source:
    | "deepseek"
    | "opencode_go"
    | "openai_compatible"
    | "ollama"
    | "vllm";
  readonly modelIds: readonly string[];
}

function parseModelList(body: unknown): readonly string[] | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const record = body as Record<string, unknown>;
  const data = record.data;
  if (Array.isArray(data)) {
    const ids: string[] = [];
    for (const item of data) {
      if (
        typeof item !== "object" ||
        item === null ||
        Array.isArray(item) ||
        typeof (item as Record<string, unknown>).id !== "string" ||
        (item as Record<string, unknown>).id === ""
      ) {
        return null;
      }
      ids.push((item as Record<string, unknown>).id as string);
      if (ids.length >= MAX_QUANT_DISCOVERED_MODELS) {
        break;
      }
    }
    return ids.length > 0 ? ids : null;
  }
  // Native Ollama tags responses are accepted as a convenience when an
  // operator points Base URL at the Ollama root instead of /v1.
  if (Array.isArray(record.models)) {
    const ids: string[] = [];
    for (const item of record.models) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        return null;
      }
      const value =
        typeof (item as Record<string, unknown>).model === "string"
          ? ((item as Record<string, unknown>).model as string)
          : typeof (item as Record<string, unknown>).name === "string"
            ? ((item as Record<string, unknown>).name as string)
            : null;
      if (value === null || value.length === 0) {
        return null;
      }
      ids.push(value);
      if (ids.length >= MAX_QUANT_DISCOVERED_MODELS) {
        break;
      }
    }
    return ids.length > 0 ? ids : null;
  }
  return null;
}

function baseUrlOrDefault(
  baseUrl: string | null,
  fallback: string | undefined,
): string | null {
  if (baseUrl !== null && baseUrl.length > 0) {
    return trimTrailingSlashes(baseUrl);
  }
  return fallback === undefined ? null : trimTrailingSlashes(fallback);
}

function parseAiResponse(
  source: AiProbeData["source"],
  response: Parameters<ProviderAdapter<AiProbeData>["parseConnectionTestResponse"]>[0],
): ProviderAdapterParseResult<AiProbeData> {
  const httpFailure = httpFailureForResponse(response);
  if (httpFailure !== null) {
    return { ok: false, result: httpFailure };
  }
  const modelIds = parseModelList(response.body);
  if (modelIds === null) {
    return { ok: false, result: invalidResponseResult() };
  }
  return { ok: true, data: { source, modelIds } };
}

export const deepseekAdapter: ProviderAdapter<AiProbeData> = {
  provider: "deepseek",
  buildConnectionTestRequest(input) {
    const apiKey = input.secrets.api_key;
    if (apiKey === undefined || apiKey.length === 0) {
      return { failure: failureResult("missing_credentials") };
    }
    const baseUrl = baseUrlOrDefault(
      input.baseUrl,
      DEFAULT_AI_BASE_URLS.deepseek,
    );
    if (baseUrl === null) {
      return { failure: failureResult("missing_configuration") };
    }
    return {
      request: {
        url: `${baseUrl}/models`,
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${apiKey}`,
        },
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<AiProbeData> {
    return parseAiResponse("deepseek", response);
  },
};

export const opencodeGoAdapter: ProviderAdapter<AiProbeData> = {
  provider: "opencode_go",
  buildConnectionTestRequest(input) {
    const apiKey = input.secrets.api_key;
    if (apiKey === undefined || apiKey.length === 0) {
      return { failure: failureResult("missing_credentials") };
    }
    const baseUrl = baseUrlOrDefault(
      input.baseUrl,
      DEFAULT_AI_BASE_URLS.opencode_go,
    );
    if (baseUrl === null) {
      return { failure: failureResult("missing_configuration") };
    }
    return {
      request: {
        url: `${baseUrl}/models`,
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${apiKey}`,
          [OPENCODE_GO_SESSION_HEADER]: "ses_chartheart_connection_test",
        },
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<AiProbeData> {
    return parseAiResponse("opencode_go", response);
  },
};

export const openAiCompatibleAdapter: ProviderAdapter<AiProbeData> = {
  provider: "openai_compatible",
  buildConnectionTestRequest(input) {
    const apiKey = input.secrets.api_key;
    if (apiKey === undefined || apiKey.length === 0) {
      return { failure: failureResult("missing_credentials") };
    }
    if (input.baseUrl === null || input.baseUrl.length === 0) {
      return { failure: failureResult("missing_configuration") };
    }
    return {
      request: {
        url: `${trimTrailingSlashes(input.baseUrl)}/models`,
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${apiKey}`,
        },
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<AiProbeData> {
    return parseAiResponse("openai_compatible", response);
  },
};

export const ollamaAdapter: ProviderAdapter<AiProbeData> = {
  provider: "ollama",
  buildConnectionTestRequest(input) {
    if (input.baseUrl === null || input.baseUrl.length === 0) {
      return { failure: failureResult("missing_configuration") };
    }
    const baseUrl = trimTrailingSlashes(input.baseUrl);
    const apiKey = input.secrets.api_key;
    return {
      request: {
        url: `${baseUrl}/models`,
        method: "GET",
        headers: {
          accept: "application/json",
          ...(apiKey === undefined || apiKey.length === 0
            ? {}
            : { authorization: `Bearer ${apiKey}` }),
        },
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<AiProbeData> {
    return parseAiResponse("ollama", response);
  },
};

export const vllmAdapter: ProviderAdapter<AiProbeData> = {
  provider: "vllm",
  buildConnectionTestRequest(input) {
    if (input.baseUrl === null || input.baseUrl.length === 0) {
      return { failure: failureResult("missing_configuration") };
    }
    const baseUrl = trimTrailingSlashes(input.baseUrl);
    const apiKey = input.secrets.api_key;
    return {
      request: {
        url: `${baseUrl}/models`,
        method: "GET",
        headers: {
          accept: "application/json",
          ...(apiKey === undefined || apiKey.length === 0
            ? {}
            : { authorization: `Bearer ${apiKey}` }),
        },
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<AiProbeData> {
    return parseAiResponse("vllm", response);
  },
};
