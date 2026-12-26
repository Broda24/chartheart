import {
  parseMarketQuoteSnapshot,
  type MarketQuoteSnapshot,
} from "./market";
import { parseMacroRegimeSnapshot, type MacroRegimeSnapshot } from "./macro";
import {
  parseNewsCalendarSnapshot,
  type NewsCalendarSnapshot,
} from "./news-calendar";

export interface AdminIdentity {
  readonly email: string;
}

export interface AnonymousSession {
  readonly authenticated: false;
  readonly setupRequired: boolean;
}

export interface AuthenticatedSession {
  readonly authenticated: true;
  readonly setupRequired: false;
  readonly admin: AdminIdentity;
  readonly csrfToken: string;
  readonly expiresAt: string;
  readonly idleExpiresAt: string;
}

export type SessionState = AnonymousSession | AuthenticatedSession;

export interface VaultStatus {
  readonly state: "ready" | "locked";
  readonly activeKeyVersion: number | null;
  readonly keyVersions: readonly number[];
  readonly reason: string | null;
  readonly message: string | null;
}

export interface ProviderCredentialField {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly required: boolean;
}

export interface ProviderConfigField {
  readonly name: string;
  readonly label: string;
  readonly required: boolean;
  readonly placeholder: string;
}

export interface ProviderCapability {
  readonly id: string;
  readonly label: string;
  readonly state: "available" | "gap";
  readonly note: string | null;
  readonly assetClasses: readonly string[];
  readonly delayTier: "real-time" | "delayed" | "eod" | null;
  readonly historyDepth: string | null;
}

export interface ProviderLastTest {
  readonly outcome: "success" | "failed";
  readonly reason: string | null;
  readonly testedAt: string;
  readonly retryable: boolean;
  readonly retryGuidance: string | null;
}

export interface ProviderStatus {
  readonly id: string;
  readonly name: string;
  readonly category: "market_data" | "macro" | "sentiment" | "news" | "ai";
  readonly authMode: "public" | "byok" | "optional_key";
  readonly description: string;
  readonly credentialFields: readonly ProviderCredentialField[];
  readonly configFields: readonly ProviderConfigField[];
  readonly testable: boolean;
  readonly state:
    | "available"
    | "configured"
    | "missing_credentials"
    | "missing_configuration"
    | "locked";
  readonly configured: boolean;
  readonly stored: {
    readonly fields: readonly string[];
    readonly keyVersions: readonly number[];
    readonly updatedAt: string | null;
  };
  readonly config: { readonly baseUrl: string | null };
  readonly models: readonly string[];
  readonly lastTest: ProviderLastTest | null;
  readonly capabilities: readonly ProviderCapability[];
  readonly gaps: readonly string[];
}

export interface ProviderSettingsResponse {
  readonly vault: VaultStatus;
  readonly providers: readonly ProviderStatus[];
}

export interface ProviderSaveResponse {
  readonly vault: VaultStatus;
  readonly provider: ProviderStatus;
  readonly result: {
    readonly outcome: "created" | "replaced";
    readonly fields: readonly string[];
    readonly savedAt: string;
  };
}

export interface ProviderDeleteResponse {
  readonly vault: VaultStatus;
  readonly provider: ProviderStatus;
  readonly result: {
    readonly outcome: "deleted";
    readonly fields: readonly string[];
    readonly deletedAt: string;
  };
}

export interface ProviderTestResponse {
  readonly vault: VaultStatus;
  readonly provider: ProviderStatus;
  readonly result: {
    readonly outcome: "success" | "failed";
    readonly reason: string | null;
    readonly message: string;
    readonly retryable: boolean;
    readonly retryAfterSeconds: number | null;
    readonly retryGuidance: string | null;
    readonly testedAt: string;
  };
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds: number | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSession(value: unknown): SessionState | null {
  if (
    !isRecord(value) ||
    typeof value.authenticated !== "boolean" ||
    typeof value.setupRequired !== "boolean"
  ) {
    return null;
  }
  if (!value.authenticated) {
    return { authenticated: false, setupRequired: value.setupRequired };
  }
  if (
    value.setupRequired ||
    !isRecord(value.admin) ||
    typeof value.admin.email !== "string" ||
    typeof value.csrfToken !== "string" ||
    typeof value.expiresAt !== "string" ||
    typeof value.idleExpiresAt !== "string"
  ) {
    return null;
  }
  return {
    authenticated: true,
    setupRequired: false,
    admin: { email: value.admin.email },
    csrfToken: value.csrfToken,
    expiresAt: value.expiresAt,
    idleExpiresAt: value.idleExpiresAt,
  };
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && isRecord(body.error)) {
      const code = typeof body.error.code === "string" ? body.error.code : "request_failed";
      const message =
        typeof body.error.message === "string"
          ? body.error.message
          : `Request failed with status ${response.status}`;
      const retryAfterSeconds =
        typeof body.error.retryAfterSeconds === "number"
          ? body.error.retryAfterSeconds
          : undefined;
      return new ApiError(response.status, code, message, retryAfterSeconds);
    }
  } catch {
    // Fall through to the generic status error below.
  }
  return new ApiError(
    response.status,
    "request_failed",
    `Request failed with status ${response.status}`,
  );
}

export async function parseApiErrorResponse(response: Response): Promise<ApiError> {
  return parseErrorResponse(response);
}

export async function requestJson(path: string, init: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        accept: "application/json",
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError(
      0,
      "network_error",
      "Cannot reach the Chartheart API. Check that the app service is running, then try again.",
    );
  }
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  if (response.status === 204) {
    return null;
  }
  try {
    return await response.json();
  } catch {
    throw new ApiError(
      response.status,
      "invalid_response",
      "The Chartheart API returned an unreadable response.",
    );
  }
}

export async function fetchSessionState(): Promise<SessionState> {
  let body: unknown;
  try {
    body = await requestJson("/api/auth/session", { method: "GET" });
  } catch (error) {
    if (error instanceof ApiError && error.code === "network_error") {
      throw new ApiError(
        0,
        "network_error",
        "Cannot reach the Chartheart API at /api/auth/session. Check that the app service and Postgres are running, then retry.",
      );
    }
    throw error;
  }
  const session = parseSession(body);
  if (session === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected session response.",
    );
  }
  return session;
}

export async function setupAdmin(input: {
  readonly setupToken: string;
  readonly email: string;
  readonly password: string;
}): Promise<void> {
  await requestJson("/api/auth/setup", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function loginAdmin(input: {
  readonly email: string;
  readonly password: string;
}): Promise<AuthenticatedSession> {
  const body = await requestJson("/api/auth/login", {
    method: "POST",
    body: JSON.stringify(input),
  });
  const session = parseSession(body);
  if (session === null || !session.authenticated) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected login response.",
    );
  }
  return session;
}

export async function logoutSession(csrfToken: string): Promise<void> {
  await requestJson("/api/auth/logout", {
    method: "POST",
    headers: { "x-csrf-token": csrfToken },
    body: JSON.stringify({}),
  });
}

function invalidSettingsResponse(): ApiError {
  return new ApiError(
    0,
    "invalid_response",
    "The Chartheart API returned an unexpected provider settings response.",
  );
}

function parseVaultStatus(value: unknown): VaultStatus | null {
  if (!isRecord(value)) {
    return null;
  }
  if (
    (value.state !== "ready" && value.state !== "locked") ||
    (value.activeKeyVersion !== null && typeof value.activeKeyVersion !== "number") ||
    !Array.isArray(value.keyVersions) ||
    !value.keyVersions.every((entry) => typeof entry === "number") ||
    (value.reason !== null && typeof value.reason !== "string") ||
    (value.message !== null && typeof value.message !== "string")
  ) {
    return null;
  }
  return {
    state: value.state,
    activeKeyVersion: value.activeKeyVersion,
    keyVersions: [...value.keyVersions] as number[],
    reason: value.reason,
    message: value.message,
  };
}

function parseStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    return null;
  }
  return [...value] as string[];
}

function parseNumberArray(value: unknown): number[] | null {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "number")) {
    return null;
  }
  return [...value] as number[];
}

function parseProviderStatus(value: unknown): ProviderStatus | null {
  if (!isRecord(value)) {
    return null;
  }
  const credentialFields = Array.isArray(value.credentialFields)
    ? value.credentialFields.flatMap((field): ProviderCredentialField[] => {
        if (
          !isRecord(field) ||
          typeof field.name !== "string" ||
          typeof field.label !== "string" ||
          typeof field.description !== "string" ||
          typeof field.required !== "boolean"
        ) {
          return [];
        }
        return [
          {
            name: field.name,
            label: field.label,
            description: field.description,
            required: field.required,
          },
        ];
      })
    : null;
  const configFields = Array.isArray(value.configFields)
    ? value.configFields.flatMap((field): ProviderConfigField[] => {
        if (
          !isRecord(field) ||
          typeof field.name !== "string" ||
          typeof field.label !== "string" ||
          typeof field.required !== "boolean" ||
          typeof field.placeholder !== "string"
        ) {
          return [];
        }
        return [
          {
            name: field.name,
            label: field.label,
            required: field.required,
            placeholder: field.placeholder,
          },
        ];
      })
    : null;
  const capabilities = Array.isArray(value.capabilities)
    ? value.capabilities.flatMap((capability): ProviderCapability[] => {
        if (
          !isRecord(capability) ||
          typeof capability.id !== "string" ||
          typeof capability.label !== "string" ||
          (capability.state !== "available" && capability.state !== "gap") ||
          (capability.note !== null && typeof capability.note !== "string") ||
          parseStringArray(capability.assetClasses) === null ||
          (capability.delayTier !== null &&
            capability.delayTier !== "real-time" &&
            capability.delayTier !== "delayed" &&
            capability.delayTier !== "eod") ||
          (capability.historyDepth !== null &&
            typeof capability.historyDepth !== "string")
        ) {
          return [];
        }
        return [
          {
            id: capability.id,
            label: capability.label,
            state: capability.state,
            note: capability.note,
            assetClasses: parseStringArray(capability.assetClasses) ?? [],
            delayTier: capability.delayTier,
            historyDepth: capability.historyDepth,
          },
        ];
      })
    : null;
  const gaps = parseStringArray(value.gaps);
  const models = parseStringArray(value.models);
  if (
    typeof value.id !== "string" ||
    typeof value.name !== "string" ||
    !["market_data", "macro", "sentiment", "news", "ai"].includes(
      typeof value.category === "string" ? value.category : "",
    ) ||
    (value.authMode !== "public" &&
      value.authMode !== "byok" &&
      value.authMode !== "optional_key") ||
    typeof value.description !== "string" ||
    credentialFields === null ||
    credentialFields.length !== (Array.isArray(value.credentialFields) ? value.credentialFields.length : -1) ||
    configFields === null ||
    configFields.length !== (Array.isArray(value.configFields) ? value.configFields.length : -1) ||
    typeof value.testable !== "boolean" ||
    !["available", "configured", "missing_credentials", "missing_configuration", "locked"].includes(
      String(value.state),
    ) ||
    typeof value.configured !== "boolean" ||
    !isRecord(value.stored) ||
    parseStringArray(value.stored.fields) === null ||
    parseNumberArray(value.stored.keyVersions) === null ||
    (value.stored.updatedAt !== null && typeof value.stored.updatedAt !== "string") ||
    !isRecord(value.config) ||
    (value.config.baseUrl !== null && typeof value.config.baseUrl !== "string") ||
    models === null ||
    (value.lastTest !== null &&
      (!isRecord(value.lastTest) ||
        (value.lastTest.outcome !== "success" && value.lastTest.outcome !== "failed") ||
        (value.lastTest.reason !== null && typeof value.lastTest.reason !== "string") ||
        typeof value.lastTest.testedAt !== "string" ||
        typeof value.lastTest.retryable !== "boolean" ||
        (value.lastTest.retryGuidance !== null &&
          typeof value.lastTest.retryGuidance !== "string"))) ||
    capabilities === null ||
    capabilities.length !== (Array.isArray(value.capabilities) ? value.capabilities.length : -1) ||
    gaps === null
  ) {
    return null;
  }
  const stored = value.stored;
  const config = value.config;
  const lastTest = value.lastTest;
  return {
    id: value.id,
    name: value.name,
    category: value.category as ProviderStatus["category"],
    authMode: value.authMode,
    description: value.description,
    credentialFields,
    configFields,
    testable: value.testable,
    state: value.state as ProviderStatus["state"],
    configured: value.configured,
    stored: {
      fields: parseStringArray(stored.fields) ?? [],
      keyVersions: parseNumberArray(stored.keyVersions) ?? [],
      updatedAt: stored.updatedAt as string | null,
    },
    config: { baseUrl: config.baseUrl as string | null },
    models,
    lastTest:
      lastTest === null
        ? null
        : {
            outcome: lastTest.outcome as "success" | "failed",
            reason: lastTest.reason as string | null,
            testedAt: lastTest.testedAt as string,
            retryable: lastTest.retryable as boolean,
            retryGuidance: lastTest.retryGuidance as string | null,
          },
    capabilities,
    gaps,
  };
}

function parseProviderSettingsResponse(value: unknown): ProviderSettingsResponse {
  if (!isRecord(value)) {
    throw invalidSettingsResponse();
  }
  const vault = parseVaultStatus(value.vault);
  if (vault === null || !Array.isArray(value.providers)) {
    throw invalidSettingsResponse();
  }
  const providers = value.providers.map(parseProviderStatus);
  if (providers.some((provider) => provider === null)) {
    throw invalidSettingsResponse();
  }
  return {
    vault,
    providers: providers as ProviderStatus[],
  };
}

function parseProviderMutationResponse(value: unknown): {
  readonly vault: VaultStatus;
  readonly provider: ProviderStatus;
  readonly result: Record<string, unknown>;
} {
  if (!isRecord(value)) {
    throw invalidSettingsResponse();
  }
  const vault = parseVaultStatus(value.vault);
  const provider = parseProviderStatus(value.provider);
  if (vault === null || provider === null || !isRecord(value.result)) {
    throw invalidSettingsResponse();
  }
  return { vault, provider, result: value.result };
}

export async function fetchProviderSettings(): Promise<ProviderSettingsResponse> {
  const body = await requestJson("/api/settings/providers", { method: "GET" });
  return parseProviderSettingsResponse(body);
}

export async function saveProviderCredentials(
  providerId: string,
  csrfToken: string,
  input: {
    readonly credentials?: Readonly<Record<string, string>>;
    readonly config?: Readonly<Record<string, string>>;
  },
): Promise<ProviderSaveResponse> {
  const body = await requestJson(
    `/api/settings/providers/${encodeURIComponent(providerId)}/credentials`,
    {
      method: "PUT",
      headers: { "x-csrf-token": csrfToken },
      body: JSON.stringify(input),
    },
  );
  const parsed = parseProviderMutationResponse(body);
  const outcome = parsed.result.outcome;
  const fields = parseStringArray(parsed.result.fields);
  const savedAt = parsed.result.savedAt;
  if (
    (outcome !== "created" && outcome !== "replaced") ||
    fields === null ||
    typeof savedAt !== "string"
  ) {
    throw invalidSettingsResponse();
  }
  return {
    vault: parsed.vault,
    provider: parsed.provider,
    result: { outcome, fields, savedAt },
  };
}

export async function deleteProviderCredentials(
  providerId: string,
  csrfToken: string,
): Promise<ProviderDeleteResponse> {
  const body = await requestJson(
    `/api/settings/providers/${encodeURIComponent(providerId)}/credentials`,
    {
      method: "DELETE",
      headers: { "x-csrf-token": csrfToken },
    },
  );
  const parsed = parseProviderMutationResponse(body);
  const fields = parseStringArray(parsed.result.fields);
  const deletedAt = parsed.result.deletedAt;
  if (parsed.result.outcome !== "deleted" || fields === null || typeof deletedAt !== "string") {
    throw invalidSettingsResponse();
  }
  return {
    vault: parsed.vault,
    provider: parsed.provider,
    result: { outcome: "deleted", fields, deletedAt },
  };
}

export async function testProviderConnection(
  providerId: string,
  csrfToken: string,
): Promise<ProviderTestResponse> {
  const body = await requestJson(
    `/api/settings/providers/${encodeURIComponent(providerId)}/test`,
    {
      method: "POST",
      headers: { "x-csrf-token": csrfToken },
      body: JSON.stringify({}),
    },
  );
  const parsed = parseProviderMutationResponse(body);
  const outcome = parsed.result.outcome;
  const reason = parsed.result.reason;
  const message = parsed.result.message;
  const retryable = parsed.result.retryable;
  const retryAfterSeconds = parsed.result.retryAfterSeconds;
  const retryGuidance = parsed.result.retryGuidance;
  const testedAt = parsed.result.testedAt;
  if (
    (outcome !== "success" && outcome !== "failed") ||
    (reason !== null && typeof reason !== "string") ||
    typeof message !== "string" ||
    typeof retryable !== "boolean" ||
    (retryAfterSeconds !== null &&
      (typeof retryAfterSeconds !== "number" ||
        !Number.isInteger(retryAfterSeconds))) ||
    (retryGuidance !== null && typeof retryGuidance !== "string") ||
    typeof testedAt !== "string"
  ) {
    throw invalidSettingsResponse();
  }
  return {
    vault: parsed.vault,
    provider: parsed.provider,
    result: {
      outcome,
      reason,
      message,
      retryable,
      retryAfterSeconds,
      retryGuidance,
      testedAt,
    },
  };
}

export async function fetchMarketQuote(): Promise<MarketQuoteSnapshot> {
  const body = await requestJson("/api/market/quote", { method: "GET" });
  const snapshot = parseMarketQuoteSnapshot(body);
  if (snapshot === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected market quote snapshot.",
    );
  }
  return snapshot;
}

export async function fetchMacroRegime(): Promise<MacroRegimeSnapshot> {
  const body = await requestJson("/api/macro/regime", { method: "GET" });
  const snapshot = parseMacroRegimeSnapshot(body);
  if (snapshot === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected macro regime snapshot.",
    );
  }
  return snapshot;
}

export async function fetchNewsCalendar(): Promise<NewsCalendarSnapshot> {
  const body = await requestJson("/api/news/calendar", { method: "GET" });
  const snapshot = parseNewsCalendarSnapshot(body);
  if (snapshot === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected news and release calendar response.",
    );
  }
  return snapshot;
}

export async function logoutAllSessions(
  csrfToken: string,
): Promise<{ readonly sessionsRevoked: number }> {
  const body = await requestJson("/api/auth/logout-all", {
    method: "POST",
    headers: { "x-csrf-token": csrfToken },
    body: JSON.stringify({}),
  });
  if (
    !isRecord(body) ||
    typeof body.authenticated !== "boolean" ||
    typeof body.sessionsRevoked !== "number"
  ) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected logout response.",
    );
  }
  return { sessionsRevoked: body.sessionsRevoked };
}
