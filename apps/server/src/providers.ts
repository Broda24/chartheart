import {
  PROVIDER_TEST_REASONS,
  providerTestReasonMessage,
  trimTrailingSlashes,
  type ProviderId,
  type ProviderTestOutcome,
  type ProviderTestReason,
} from "@chartheart/shared";

export interface ProviderHttpRequest {
  readonly url: string;
  readonly method: "GET";
  readonly headers: Readonly<Record<string, string>>;
}

export interface ProviderHttpResponse {
  readonly status: number;
  readonly body: unknown;
}

export interface ProviderTransport {
  request(input: ProviderHttpRequest): Promise<ProviderHttpResponse>;
}

export interface ProviderConnectionTestResult {
  readonly outcome: ProviderTestOutcome;
  readonly reason: ProviderTestReason | null;
  readonly message: string;
}

export interface ProviderConnectionTestInput {
  readonly provider: ProviderId;
  readonly secrets: Readonly<Partial<Record<"api_key" | "api_secret", string>>>;
  readonly baseUrl: string | null;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_CHARS = 64 * 1024;

export function createFetchProviderTransport(
  options: {
    readonly fetchImpl?: typeof fetch;
    readonly timeoutMs?: number;
  } = {},
): ProviderTransport {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    async request(input: ProviderHttpRequest): Promise<ProviderHttpResponse> {
      const response = await fetchImpl(input.url, {
        method: input.method,
        headers: input.headers,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      let body: unknown = null;
      if (text.length > 0 && text.length <= MAX_RESPONSE_CHARS) {
        try {
          body = JSON.parse(text) as unknown;
        } catch {
          body = null;
        }
      }
      return { status: response.status, body };
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function joinBaseUrl(baseUrl: string, path: string): string {
  return `${trimTrailingSlashes(baseUrl)}${path}`;
}

function failure(
  reason: ProviderTestReason,
): ProviderConnectionTestResult {
  return {
    outcome: "failed",
    reason,
    message: providerTestReasonMessage(reason),
  };
}

function success(): ProviderConnectionTestResult {
  return {
    outcome: "success",
    reason: null,
    message: providerTestReasonMessage(null),
  };
}

function isValidProviderBody(provider: ProviderId, body: unknown): boolean {
  if (!isRecord(body)) {
    return false;
  }
  switch (provider) {
    case "alpaca":
      return (
        Array.isArray(body.bars) &&
        typeof body.symbol === "string" &&
        body.symbol.length > 0
      );
    case "deepseek":
    case "openai_compatible": {
      if (!Array.isArray(body.data)) {
        return false;
      }
      return body.data.some(
        (item) => isRecord(item) && typeof item.id === "string" && item.id.length > 0,
      );
    }
    default:
      return false;
  }
}

export function evaluateProviderResponse(
  provider: ProviderId,
  response: ProviderHttpResponse,
): ProviderConnectionTestResult {
  if (response.status >= 200 && response.status < 300) {
    return isValidProviderBody(provider, response.body)
      ? success()
      : failure("invalid_response");
  }
  if (response.status === 401 || response.status === 403) {
    return failure("invalid_credentials");
  }
  if (response.status === 429) {
    return failure("rate_limited");
  }
  return failure("provider_unavailable");
}

export function buildProviderConnectionTestRequest(
  input: ProviderConnectionTestInput,
): { readonly request: ProviderHttpRequest } | { readonly failure: ProviderConnectionTestResult } {
  switch (input.provider) {
    case "alpaca": {
      const apiKey = input.secrets.api_key;
      const apiSecret = input.secrets.api_secret;
      if (
        apiKey === undefined ||
        apiKey.length === 0 ||
        apiSecret === undefined ||
        apiSecret.length === 0
      ) {
        return { failure: failure("missing_credentials") };
      }
      return {
        request: {
          url: "https://data.alpaca.markets/v2/stocks/AAPL/bars?timeframe=1Day&limit=1&feed=iex",
          method: "GET",
          headers: {
            accept: "application/json",
            "APCA-API-KEY-ID": apiKey,
            "APCA-API-SECRET-KEY": apiSecret,
          },
        },
      };
    }
    case "deepseek": {
      const apiKey = input.secrets.api_key;
      if (apiKey === undefined || apiKey.length === 0) {
        return { failure: failure("missing_credentials") };
      }
      return {
        request: {
          url: "https://api.deepseek.com/models",
          method: "GET",
          headers: {
            accept: "application/json",
            authorization: `Bearer ${apiKey}`,
          },
        },
      };
    }
    case "openai_compatible": {
      const apiKey = input.secrets.api_key;
      if (apiKey === undefined || apiKey.length === 0) {
        return { failure: failure("missing_credentials") };
      }
      if (input.baseUrl === null || input.baseUrl.length === 0) {
        return { failure: failure("missing_configuration") };
      }
      return {
        request: {
          url: joinBaseUrl(input.baseUrl, "/models"),
          method: "GET",
          headers: {
            accept: "application/json",
            authorization: `Bearer ${apiKey}`,
          },
        },
      };
    }
    default:
      return { failure: failure("missing_credentials") };
  }
}

export async function runProviderConnectionTest(
  input: ProviderConnectionTestInput,
  transport: ProviderTransport,
): Promise<ProviderConnectionTestResult> {
  const built = buildProviderConnectionTestRequest(input);
  if ("failure" in built) {
    return built.failure;
  }
  let response: ProviderHttpResponse;
  try {
    response = await transport.request(built.request);
  } catch {
    return failure("network_error");
  }
  return evaluateProviderResponse(input.provider, response);
}

export function isProviderTestReason(value: string): value is ProviderTestReason {
  return (PROVIDER_TEST_REASONS as readonly string[]).includes(value);
}

export { isRecord };
