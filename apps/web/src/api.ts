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

async function requestJson(path: string, init: RequestInit): Promise<unknown> {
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
