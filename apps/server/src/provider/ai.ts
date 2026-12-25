import { trimTrailingSlashes } from "@chartheart/shared";
import {
  failureResult,
  httpFailureForResponse,
  invalidResponseResult,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const DEEPSEEK_CONNECTION_TEST_URL = "https://api.deepseek.com/models";

export interface AiProbeData {
  readonly source: "deepseek" | "openai_compatible";
  readonly modelIds: readonly string[];
}

function parseModelList(body: unknown): readonly string[] | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const data = (body as Record<string, unknown>).data;
  if (!Array.isArray(data)) {
    return null;
  }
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
  }
  return ids.length > 0 ? ids : null;
}

export const deepseekAdapter: ProviderAdapter<AiProbeData> = {
  provider: "deepseek",
  buildConnectionTestRequest(input) {
    const apiKey = input.secrets.api_key;
    if (apiKey === undefined || apiKey.length === 0) {
      return { failure: failureResult("missing_credentials") };
    }
    return {
      request: {
        url: DEEPSEEK_CONNECTION_TEST_URL,
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${apiKey}`,
        },
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<AiProbeData> {
    const httpFailure = httpFailureForResponse(response);
    if (httpFailure !== null) {
      return { ok: false, result: httpFailure };
    }
    const modelIds = parseModelList(response.body);
    if (modelIds === null) {
      return { ok: false, result: invalidResponseResult() };
    }
    return { ok: true, data: { source: "deepseek", modelIds } };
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
    const httpFailure = httpFailureForResponse(response);
    if (httpFailure !== null) {
      return { ok: false, result: httpFailure };
    }
    const modelIds = parseModelList(response.body);
    if (modelIds === null) {
      return { ok: false, result: invalidResponseResult() };
    }
    return { ok: true, data: { source: "openai_compatible", modelIds } };
  },
};
