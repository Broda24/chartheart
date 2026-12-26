import {
  constantTimeEqual,
  generateCsrfToken,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  passwordValidationError,
  verifyPassword,
  verifySetupToken,
  trimTrailingSlashes,
  ADMIN_PASSWORD_MAX_LENGTH,
  SESSION_COOKIE_NAME,
  adminEmailSchema,
  adminLoginRequestSchema,
  type AuditStore,
  type AuthRuntimeConfig,
  type Logger,
} from "@chartheart/shared";
import type { AuthStore, SessionRecord } from "@chartheart/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { pinetsCspForPath } from "./pinets/constants.js";

export const LOGIN_THROTTLE_KEY = "admin-login";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const PUBLIC_API_ROUTES = new Set([
  "GET /api/auth/session",
  "POST /api/auth/setup",
  "POST /api/auth/login",
]);

export interface AuthServiceOptions {
  readonly store: AuthStore;
  readonly config: AuthRuntimeConfig;
  readonly clock: () => Date;
  readonly auditStore?: AuditStore;
}

async function appendAuthAudit(
  options: AuthServiceOptions,
  request: FastifyRequest,
  input: Parameters<AuditStore["append"]>[0],
): Promise<void> {
  if (options.auditStore === undefined) {
    return;
  }
  try {
    await options.auditStore.append(input);
  } catch (error) {
    request.log.error(
      {
        service: "app",
        event: "auth.audit_failed",
        action: input.action,
        errorName: error instanceof Error ? error.name : "Error",
      },
      "could not append auth audit event",
    );
  }
}

export interface AuthContext {
  readonly sessionId: string;
  readonly adminEmail: string;
  readonly csrfToken: string;
  readonly expiresAt: string;
  readonly idleExpiresAt: string;
}

const requestContexts = new WeakMap<object, AuthContext>();

export function getRequestContext(request: FastifyRequest): AuthContext {
  const context = requestContexts.get(request);
  if (context === undefined) {
    throw new Error("Authenticated request is missing its session context");
  }
  return context;
}

export function getRequestAdminEmail(request: FastifyRequest): string {
  return getRequestContext(request).adminEmail;
}

function sendError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): FastifyReply {
  for (const [name, value] of Object.entries(extraHeaders)) {
    reply.header(name, value);
  }
  return reply.code(statusCode).send({
    error: {
      code,
      message,
    },
  });
}

export function parseCookieHeader(header: string | undefined): Readonly<Record<string, string>> {
  if (header === undefined || header.length === 0) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name.length === 0) {
      continue;
    }
    result[name] = value;
  }
  return result;
}

function readSessionToken(header: string | undefined): string | null {
  if (header === undefined || header.length === 0) {
    return null;
  }
  const values: string[] = [];
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    if (name !== SESSION_COOKIE_NAME) {
      continue;
    }
    values.push(part.slice(separator + 1).trim());
  }
  if (values.length !== 1) {
    return null;
  }
  const token = values[0];
  if (token === undefined || !/^[A-Za-z0-9_-]{20,256}$/.test(token)) {
    return null;
  }
  return token;
}

function serializeSessionCookie(rawToken: string, maxAgeSeconds: number, secure: boolean): string {
  const attributes = [
    `${SESSION_COOKIE_NAME}=${rawToken}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) {
    attributes.push("Secure");
  }
  return attributes.join("; ");
}

function clearSessionCookie(secure: boolean): string {
  const attributes = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  ];
  if (secure) {
    attributes.push("Secure");
  }
  return attributes.join("; ");
}

function isSecureCookie(request: FastifyRequest, config: AuthRuntimeConfig): boolean {
  if (config.publicOrigin !== undefined) {
    return config.publicOrigin.startsWith("https://");
  }
  return request.protocol === "https";
}

function expectedOrigin(request: FastifyRequest, config: AuthRuntimeConfig): string | null {
  if (config.publicOrigin !== undefined) {
    return config.publicOrigin;
  }
  const host = request.headers.host;
  if (typeof host !== "string" || host.length === 0) {
    return null;
  }
  try {
    const url = new URL(`${request.protocol}://${host}`);
    if (url.username !== "" || url.password !== "") {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function hasValidMutationOrigin(request: FastifyRequest, config: AuthRuntimeConfig): boolean {
  const allowedOrigin = expectedOrigin(request, config);
  const origin = request.headers.origin;
  if (
    allowedOrigin === null ||
    typeof origin !== "string" ||
    origin !== allowedOrigin
  ) {
    return false;
  }
  return request.headers["sec-fetch-site"] === "same-origin";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function computeIdleExpiresAt(
  nowMs: number,
  expiresAt: string,
  idleTimeoutMs: number,
): string {
  const absolute = Date.parse(expiresAt);
  const idle = nowMs + idleTimeoutMs;
  const deadline = Number.isFinite(absolute) ? Math.min(idle, absolute) : idle;
  return new Date(deadline).toISOString();
}

async function createSessionContext(
  request: FastifyRequest,
  options: AuthServiceOptions,
): Promise<AuthContext | null> {
  return resolveSessionFromCookie(request.headers.cookie, options);
}

export async function resolveSessionFromCookie(
  cookieHeader: string | undefined,
  options: AuthServiceOptions,
): Promise<AuthContext | null> {
  const rawToken = readSessionToken(cookieHeader);
  if (rawToken === null) {
    return null;
  }
  const session = await options.store.getSessionByTokenHash(hashSessionToken(rawToken));
  if (session === null) {
    return null;
  }
  return validateSession(session, options);
}

export function expectedUpgradeOrigin(
  headers: {
    readonly host?: string | undefined;
    readonly "x-forwarded-proto"?: string | string[] | undefined;
  },
  config: AuthRuntimeConfig,
  encrypted: boolean,
): string | null {
  if (config.publicOrigin !== undefined) {
    return config.publicOrigin;
  }
  const host = headers.host;
  if (typeof host !== "string" || host.length === 0) {
    return null;
  }
  let protocol = encrypted ? "https" : "http";
  if (config.trustProxy) {
    const forwarded = headers["x-forwarded-proto"];
    const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    const first = raw?.split(",")[0]?.trim();
    if (first === "http" || first === "https") {
      protocol = first;
    }
  }
  try {
    const url = new URL(`${protocol}://${host}`);
    if (url.username !== "" || url.password !== "") {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

async function validateSession(
  session: SessionRecord,
  options: AuthServiceOptions,
): Promise<AuthContext | null> {
  if (session.revokedAt !== null) {
    return null;
  }
  const nowMs = options.clock().getTime();
  const expiresMs = Date.parse(session.expiresAt);
  const lastSeenMs = Date.parse(session.lastSeenAt);
  if (!Number.isFinite(expiresMs) || nowMs >= expiresMs) {
    return null;
  }
  if (
    !Number.isFinite(lastSeenMs) ||
    nowMs >= lastSeenMs + options.config.sessionIdleTimeoutMs
  ) {
    return null;
  }
  const nowIso = new Date(nowMs).toISOString();
  await options.store.touchSession(session.id, nowIso);
  return {
    sessionId: session.id,
    adminEmail: session.adminEmail,
    csrfToken: session.csrfToken,
    expiresAt: session.expiresAt,
    idleExpiresAt: computeIdleExpiresAt(
      nowMs,
      session.expiresAt,
      options.config.sessionIdleTimeoutMs,
    ),
  };
}

let dummyPasswordHash: Promise<string> | undefined;

function getDummyPasswordHash(): Promise<string> {
  dummyPasswordHash ??= hashPassword("chartheart-dummy-password-for-timing");
  return dummyPasswordHash;
}

function routeKey(request: FastifyRequest): string {
  const path = trimTrailingSlashes(request.url.split("?")[0] ?? "/") || "/";
  return `${request.method.toUpperCase()} ${path}`;
}

export function registerAuth(
  app: FastifyInstance,
  options: AuthServiceOptions,
): void {
  const { config } = options;

  app.addHook("onRequest", async (request, reply) => {
    if (request.is404) {
      return;
    }
    const path = request.url.split("?")[0] ?? "/";
    const matchedRoute = request.routeOptions.url;
    if (
      !path.startsWith("/api/") ||
      matchedRoute === undefined ||
      !matchedRoute.startsWith("/api/")
    ) {
      return;
    }

    const isMutation = MUTATING_METHODS.has(request.method.toUpperCase());
    if (isMutation && !hasValidMutationOrigin(request, config)) {
      return sendError(reply, 403, "forbidden_origin", "Request origin is not allowed");
    }

    if (PUBLIC_API_ROUTES.has(routeKey(request))) {
      return;
    }

    const context = await createSessionContext(request, options);
    if (context === null) {
      return sendError(reply, 401, "unauthenticated", "Authentication required");
    }

    if (isMutation) {
      const csrfToken = request.headers["x-csrf-token"];
      if (
        typeof csrfToken !== "string" ||
        !constantTimeEqual(csrfToken, context.csrfToken)
      ) {
        return sendError(reply, 403, "invalid_csrf_token", "CSRF token is missing or invalid");
      }
    }

    requestContexts.set(request, context);
  });

  app.addHook("onSend", async (request, reply, payload) => {
    const path = request.url.split("?")[0] ?? "/";
    const pinetsCsp = pinetsCspForPath(request.url);
    if (pinetsCsp !== null) {
      reply.header("x-content-type-options", "nosniff");
      reply.header("x-frame-options", "SAMEORIGIN");
      reply.header("referrer-policy", "no-referrer");
      reply.header("cache-control", "no-store");
      reply.header("content-security-policy", pinetsCsp);
      return payload;
    }
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    if (path.startsWith("/api/") || path === "/health" || path.startsWith("/health/")) {
      reply.header("cache-control", "no-store");
    }
    return payload;
  });

  app.register((authApp, _pluginOptions, done) => {
    registerAuthRoutes(authApp, options);
    done();
  });
}

function registerAuthRoutes(
  app: FastifyInstance,
  options: AuthServiceOptions,
): void {
  const { store, config } = options;

  app.get("/api/auth/session", async (request, reply) => {
    const hasAdmin = await store.hasAdmin();
    if (!hasAdmin) {
      return reply.code(200).send({
        authenticated: false,
        setupRequired: true,
      });
    }
    const context = await createSessionContext(request, options);
    if (context === null) {
      return reply.code(200).send({
        authenticated: false,
        setupRequired: false,
      });
    }
    return reply.code(200).send({
      authenticated: true,
      setupRequired: false,
      admin: { email: context.adminEmail },
      csrfToken: context.csrfToken,
      expiresAt: context.expiresAt,
      idleExpiresAt: context.idleExpiresAt,
    });
  });

  app.post(
    "/api/auth/setup",
    {
      config: {
        rateLimit: {
          max: config.rateLimit.setup.max,
          timeWindow: config.rateLimit.setup.windowMs,
        },
      },
    },
    async (request, reply) => {
      const nowIso = options.clock().toISOString();
      const failSetup = async (
        statusCode: number,
        code: string,
        message: string,
        outcome: "failed" | "denied" = "failed",
      ): Promise<FastifyReply> => {
        await appendAuthAudit(options, request, {
          actor: "anonymous",
          action: "auth.setup.failed",
          provider: null,
          outcome,
          occurredAt: nowIso,
          metadata: {
            failureCode:
              code === "invalid_setup_token"
                ? "invalid_setup_token"
                : code === "setup_closed"
                  ? "setup_closed"
                  : code === "setup_unavailable"
                    ? "setup_unavailable"
                    : code === "invalid_request"
                      ? "invalid_request"
                      : "validation_error",
          },
        });
        return sendError(reply, statusCode, code, message);
      };
      const hasAdmin = await store.hasAdmin();
      if (hasAdmin) {
        return failSetup(
          409,
          "setup_closed",
          "Initial setup is already complete",
          "denied",
        );
      }
      if (config.setupToken === undefined) {
        return failSetup(
          503,
          "setup_unavailable",
          "Setup token is not configured. Set CHARTHEART_SETUP_TOKEN or CHARTHEART_SETUP_TOKEN_FILE and restart.",
          "denied",
        );
      }
      if (!isPlainObject(request.body)) {
        return failSetup(
          400,
          "invalid_request",
          "Request body must be a JSON object",
        );
      }
      const setupToken = request.body.setupToken;
      if (
        typeof setupToken !== "string" ||
        setupToken.length === 0 ||
        setupToken.length > 4_096 ||
        !verifySetupToken(config.setupToken, setupToken)
      ) {
        request.log.info({ service: "app", event: "auth.setup.invalid_token" }, "setup token rejected");
        return failSetup(403, "invalid_setup_token", "Invalid setup token", "denied");
      }

      const emailResult = adminEmailSchema.safeParse(request.body.email);
      if (!emailResult.success) {
        return failSetup(400, "validation_error", "Enter a valid email address");
      }
      const password = request.body.password;
      if (typeof password !== "string" || password.length === 0) {
        return failSetup(400, "validation_error", "Password is required");
      }
      if (password.length > ADMIN_PASSWORD_MAX_LENGTH) {
        return failSetup(
          400,
          "validation_error",
          `Password must be at most ${ADMIN_PASSWORD_MAX_LENGTH} characters`,
        );
      }
      const passwordError = passwordValidationError(password);
      if (passwordError !== null) {
        return failSetup(400, "validation_error", passwordError);
      }

      const passwordHash = await hashPassword(password);
      const result = await store.createAdmin({
        email: emailResult.data,
        passwordHash,
        now: nowIso,
      });
      if (result === "already_exists") {
        return failSetup(
          409,
          "setup_closed",
          "Initial setup is already complete",
          "denied",
        );
      }
      await appendAuthAudit(options, request, {
        actor: `admin:${emailResult.data}`,
        action: "auth.setup.completed",
        provider: null,
        outcome: "created",
        occurredAt: nowIso,
        metadata: { status: "completed" },
      });
      request.log.info({ service: "app", event: "auth.setup.completed" }, "initial admin created");
      return reply.code(201).send({
        created: true,
        admin: { email: emailResult.data },
      });
    },
  );

  app.post(
    "/api/auth/login",
    {
      config: {
        rateLimit: {
          max: config.rateLimit.login.max,
          timeWindow: config.rateLimit.login.windowMs,
        },
      },
    },
    async (request, reply) => {
      const now = options.clock();
      const nowMs = now.getTime();
      const nowIso = now.toISOString();
      const failLogin = async (
        statusCode: number,
        code: string,
        message: string,
        failureCode: string,
        outcome: "failed" | "denied" = "failed",
      ): Promise<FastifyReply> => {
        await appendAuthAudit(options, request, {
          actor: "anonymous",
          action: "auth.login.failed",
          provider: null,
          outcome,
          occurredAt: nowIso,
          metadata: { failureCode },
        });
        return sendError(reply, statusCode, code, message);
      };
      const hasAdmin = await store.hasAdmin();
      if (!hasAdmin) {
        return failLogin(
          409,
          "setup_required",
          "Initial setup is required",
          "setup_required",
          "denied",
        );
      }

      const throttle = await store.getLoginThrottle(LOGIN_THROTTLE_KEY);
      if (throttle?.nextAttemptAt != null) {
        const nextAttemptMs = Date.parse(throttle.nextAttemptAt);
        if (Number.isFinite(nextAttemptMs) && nowMs < nextAttemptMs) {
          const retryAfterSeconds = Math.max(1, Math.ceil((nextAttemptMs - nowMs) / 1_000));
          await appendAuthAudit(options, request, {
            actor: "anonymous",
            action: "auth.login.throttled",
            provider: null,
            outcome: "denied",
            occurredAt: nowIso,
            metadata: { failureCode: "too_many_attempts" },
          });
          request.log.info({ service: "app", event: "auth.login.throttled" }, "login throttled");
          return reply
            .header("retry-after", String(retryAfterSeconds))
            .code(429)
            .send({
              error: {
                code: "too_many_attempts",
                message: "Too many failed login attempts. Try again later.",
                retryAfterSeconds,
              },
            });
        }
      }

      const parsed = adminLoginRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        return failLogin(
          400,
          "validation_error",
          "Email and password are required",
          "validation_error",
        );
      }
      const admin = await store.getAdmin();
      if (admin === null) {
        return failLogin(
          409,
          "setup_required",
          "Initial setup is required",
          "setup_required",
          "denied",
        );
      }

      const emailMatches = constantTimeEqual(admin.email.toLowerCase(), parsed.data.email);
      let passwordMatches = false;
      if (emailMatches) {
        passwordMatches = await verifyPassword(admin.passwordHash, parsed.data.password);
      } else {
        await verifyPassword(await getDummyPasswordHash(), parsed.data.password);
      }

      if (!emailMatches || !passwordMatches) {
        await store.recordLoginFailure({
          key: LOGIN_THROTTLE_KEY,
          now: nowIso,
          throttle: config.loginThrottle,
        });
        await appendAuthAudit(options, request, {
          actor: "anonymous",
          action: "auth.login.failed",
          provider: null,
          outcome: "failed",
          occurredAt: nowIso,
          metadata: { failureCode: "invalid_credentials" },
        });
        request.log.info({ service: "app", event: "auth.login.failed" }, "login failed");
        return sendError(reply, 401, "invalid_credentials", "Invalid email or password");
      }

      await store.resetLoginThrottle(LOGIN_THROTTLE_KEY);

      const existingToken = readSessionToken(request.headers.cookie);
      if (existingToken !== null) {
        await store.revokeSessionByTokenHash(hashSessionToken(existingToken), nowIso);
      }

      const sessionToken = generateSessionToken();
      const csrfToken = generateCsrfToken();
      const expiresAt = new Date(nowMs + config.sessionAbsoluteTimeoutMs).toISOString();
      const session = await store.createSession({
        tokenHash: hashSessionToken(sessionToken),
        csrfToken,
        createdAt: nowIso,
        lastSeenAt: nowIso,
        expiresAt,
      });

      reply.header(
        "set-cookie",
        serializeSessionCookie(
          sessionToken,
          Math.floor(config.sessionAbsoluteTimeoutMs / 1_000),
          isSecureCookie(request, config),
        ),
      );
      await appendAuthAudit(options, request, {
        actor: `admin:${admin.email}`,
        action: "auth.login.succeeded",
        provider: null,
        outcome: "success",
        occurredAt: nowIso,
        metadata: { status: "completed" },
      });
      request.log.info({ service: "app", event: "auth.login.succeeded" }, "login succeeded");
      return reply.code(200).send({
        authenticated: true,
        setupRequired: false,
        admin: { email: admin.email },
        csrfToken,
        expiresAt: session.expiresAt,
        idleExpiresAt: computeIdleExpiresAt(
          nowMs,
          session.expiresAt,
          config.sessionIdleTimeoutMs,
        ),
      });
    },
  );

  app.get("/api/auth/me", async (request, reply) => {
    const context = getRequestContext(request);
    return reply.code(200).send({
      authenticated: true,
      admin: { email: context.adminEmail },
      expiresAt: context.expiresAt,
      idleExpiresAt: context.idleExpiresAt,
    });
  });

  app.post("/api/auth/logout", async (request, reply) => {
    const context = getRequestContext(request);
    const nowIso = options.clock().toISOString();
    await store.revokeSession(context.sessionId, nowIso);
    await appendAuthAudit(options, request, {
      actor: `admin:${context.adminEmail}`,
      action: "auth.logout",
      provider: null,
      outcome: "success",
      occurredAt: nowIso,
      metadata: { status: "completed" },
    });
    reply.header("set-cookie", clearSessionCookie(isSecureCookie(request, config)));
    request.log.info({ service: "app", event: "auth.logout" }, "logged out");
    return reply.code(200).send({ authenticated: false });
  });

  app.post("/api/auth/logout-all", async (request, reply) => {
    const context = getRequestContext(request);
    const nowIso = options.clock().toISOString();
    const sessionsRevoked = await store.revokeAllSessions(nowIso);
    await appendAuthAudit(options, request, {
      actor: `admin:${context.adminEmail}`,
      action: "auth.logout_all",
      provider: null,
      outcome: "success",
      occurredAt: nowIso,
      metadata: { status: "completed" },
    });
    reply.header("set-cookie", clearSessionCookie(isSecureCookie(request, config)));
    request.log.info({ service: "app", event: "auth.logout_all" }, "logged out all sessions");
    return reply.code(200).send({ authenticated: false, sessionsRevoked });
  });
}

export function logAuthConfigState(logger: Logger, config: AuthRuntimeConfig): void {
  if (config.setupToken === undefined) {
    logger.warn(
      { service: "app", event: "auth.setup.unconfigured" },
      "setup token is not configured; first-run setup is disabled until it is supplied",
    );
  }
}
