import {
  isRetryableProviderTestReason,
  providerRetryGuidance,
  providerTestReasonMessage,
  type ProviderId,
  type ProviderSecretField,
  type ProviderTestOutcome,
  type ProviderTestReason,
} from "@chartheart/shared";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "./transport.js";

export interface ProviderConnectionTestResult {
  readonly outcome: ProviderTestOutcome;
  readonly reason: ProviderTestReason | null;
  readonly message: string;
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | null;
  readonly retryGuidance: string | null;
  readonly models?: readonly string[];
}

export interface ProviderAdapterConnectionInput {
  readonly secrets: Readonly<Partial<Record<ProviderSecretField, string>>>;
  readonly baseUrl: string | null;
}

export interface ProviderAdapterRequest {
  readonly request: ProviderHttpRequest;
}

export interface ProviderAdapterFailure {
  readonly failure: ProviderConnectionTestResult;
}

export type ProviderAdapterParseResult<TData> =
  | { readonly ok: true; readonly data: TData }
  | { readonly ok: false; readonly result: ProviderConnectionTestResult };

export interface ProviderAdapter<TData = unknown> {
  readonly provider: ProviderId;
  buildConnectionTestRequest(
    input: ProviderAdapterConnectionInput,
  ): ProviderAdapterRequest | ProviderAdapterFailure;
  parseConnectionTestResponse(
    response: ProviderHttpResponse,
  ): ProviderAdapterParseResult<TData>;
}

const MAX_RETRY_AFTER_SECONDS = 86_400;

export function successResult(
  models?: readonly string[],
): ProviderConnectionTestResult {
  return {
    outcome: "success",
    reason: null,
    message: providerTestReasonMessage(null),
    retryable: false,
    retryAfterSeconds: null,
    retryGuidance: null,
    ...(models === undefined ? {} : { models }),
  };
}

export function failureResult(
  reason: ProviderTestReason,
  options: {
    readonly message?: string;
    readonly retryAfterSeconds?: number | null;
  } = {},
): ProviderConnectionTestResult {
  const retryAfterSeconds =
    reason === "rate_limited" ? (options.retryAfterSeconds ?? null) : null;
  return {
    outcome: "failed",
    reason,
    message: options.message ?? providerTestReasonMessage(reason),
    retryable:
      reason === "rate_limited"
        ? true
        : isRetryableProviderTestReason(reason),
    retryAfterSeconds,
    retryGuidance: providerRetryGuidance(reason, retryAfterSeconds),
  };
}

function headerValue(
  response: ProviderHttpResponse,
  name: string,
): string | null {
  if (response.headers === undefined) {
    return null;
  }
  for (const [key, value] of Object.entries(response.headers)) {
    if (key.toLowerCase() === name) {
      return value;
    }
  }
  return null;
}

export function retryAfterSecondsForResponse(
  response: ProviderHttpResponse,
): number | null {
  const header = headerValue(response, "retry-after");
  if (header === null) {
    return null;
  }
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isInteger(seconds) && seconds >= 0) {
      return Math.min(seconds, MAX_RETRY_AFTER_SECONDS);
    }
    return null;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const deltaSeconds = Math.max(0, Math.ceil((dateMs - Date.now()) / 1_000));
    return Math.min(deltaSeconds, MAX_RETRY_AFTER_SECONDS);
  }
  return null;
}

export function httpFailureForResponse(
  response: ProviderHttpResponse,
): ProviderConnectionTestResult | null {
  if (response.status >= 200 && response.status < 300) {
    return null;
  }
  if (response.status === 401 || response.status === 403) {
    return failureResult("invalid_credentials");
  }
  if (response.status === 429) {
    return failureResult("rate_limited", {
      retryAfterSeconds: retryAfterSecondsForResponse(response),
    });
  }
  return failureResult("provider_unavailable");
}

export function invalidResponseResult(
  message = providerTestReasonMessage("invalid_response"),
): ProviderConnectionTestResult {
  return failureResult("invalid_response", { message });
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function runAdapterConnectionTest<TData>(
  adapter: ProviderAdapter<TData>,
  input: ProviderAdapterConnectionInput,
  transport: ProviderTransport,
): Promise<ProviderConnectionTestResult> {
  return (async () => {
    const built = adapter.buildConnectionTestRequest(input);
    if ("failure" in built) {
      return built.failure;
    }
    let response: ProviderHttpResponse;
    try {
      response = await transport.request(built.request);
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        return failureResult("timeout");
      }
      return failureResult("network_error");
    }
    const parsed = adapter.parseConnectionTestResponse(response);
    if (!parsed.ok) {
      return parsed.result;
    }
    const data =
      typeof parsed.data === "object" && parsed.data !== null
        ? (parsed.data as { readonly modelIds?: unknown })
        : null;
    const models =
      data !== null && Array.isArray(data.modelIds)
        ? data.modelIds.filter(
            (entry): entry is string => typeof entry === "string",
          )
        : undefined;
    return successResult(models);
  })();
}
