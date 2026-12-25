import {
  PROVIDER_TEST_REASONS,
  type ProviderId,
  type ProviderTestReason,
} from "@chartheart/shared";
import { providerAdapterFor } from "./provider/index.js";
import {
  createFetchProviderTransport,
  type ProviderHttpRequest,
  type ProviderHttpResponse,
  type ProviderTransport,
} from "./provider/transport.js";
import {
  failureResult,
  isRecord,
  runAdapterConnectionTest,
  successResult,
  type ProviderAdapterConnectionInput,
  type ProviderConnectionTestResult,
} from "./provider/types.js";

export { createFetchProviderTransport, isRecord };
export type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
  ProviderConnectionTestResult,
};

export interface ProviderConnectionTestInput {
  readonly provider: ProviderId;
  readonly secrets: Readonly<Partial<Record<"api_key" | "api_secret", string>>>;
  readonly baseUrl: string | null;
}

export function buildProviderConnectionTestRequest(
  input: ProviderConnectionTestInput,
):
  | { readonly request: ProviderHttpRequest }
  | { readonly failure: ProviderConnectionTestResult } {
  const adapter = providerAdapterFor(input.provider);
  if (adapter === null) {
    return { failure: failureResult("missing_credentials") };
  }
  const connectionInput: ProviderAdapterConnectionInput = {
    secrets: input.secrets,
    baseUrl: input.baseUrl,
  };
  return adapter.buildConnectionTestRequest(connectionInput);
}

export function evaluateProviderResponse(
  provider: ProviderId,
  response: ProviderHttpResponse,
): ProviderConnectionTestResult {
  const adapter = providerAdapterFor(provider);
  if (adapter === null) {
    return failureResult("invalid_response");
  }
  const parsed = adapter.parseConnectionTestResponse(response);
  return parsed.ok ? successResult() : parsed.result;
}

export async function runProviderConnectionTest(
  input: ProviderConnectionTestInput,
  transport: ProviderTransport,
): Promise<ProviderConnectionTestResult> {
  const adapter = providerAdapterFor(input.provider);
  if (adapter === null) {
    return failureResult("missing_credentials");
  }
  return runAdapterConnectionTest(
    adapter,
    { secrets: input.secrets, baseUrl: input.baseUrl },
    transport,
  );
}

export function isProviderTestReason(value: string): value is ProviderTestReason {
  return (PROVIDER_TEST_REASONS as readonly string[]).includes(value);
}
