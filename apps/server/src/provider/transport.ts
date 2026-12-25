export interface ProviderHttpRequest {
  readonly url: string;
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly responseFormat?: "json" | "text";
  readonly maxResponseChars?: number;
}

export interface ProviderHttpResponse {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface ProviderTransport {
  request(input: ProviderHttpRequest): Promise<ProviderHttpResponse>;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_CHARS = 64 * 1024;
const MAX_CONFIGURED_RESPONSE_CHARS = 2_000_000;

function retryAfterHeader(response: Response): string | null {
  const getter = response.headers?.get;
  if (typeof getter !== "function") {
    return null;
  }
  return response.headers.get("retry-after");
}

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
        ...(input.body === undefined ? {} : { body: input.body }),
      });
      const text = await response.text();
      const maxResponseChars =
        typeof input.maxResponseChars === "number" &&
        Number.isFinite(input.maxResponseChars) &&
        input.maxResponseChars > 0
          ? Math.min(
              Math.floor(input.maxResponseChars),
              MAX_CONFIGURED_RESPONSE_CHARS,
            )
          : MAX_RESPONSE_CHARS;
      let body: unknown = null;
      if (input.responseFormat === "text") {
        body = text.length <= maxResponseChars ? text : null;
      } else if (text.length > 0 && text.length <= maxResponseChars) {
        try {
          body = JSON.parse(text) as unknown;
        } catch {
          body = null;
        }
      }
      const retryAfter = retryAfterHeader(response);
      const base = { status: response.status, body };
      return retryAfter === null
        ? base
        : { ...base, headers: { "retry-after": retryAfter } };
    },
  };
}
