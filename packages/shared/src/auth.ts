import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { hash, verify, type Options } from "@node-rs/argon2";
import { z } from "zod";

export const ADMIN_PASSWORD_MIN_LENGTH = 12;
export const ADMIN_PASSWORD_MAX_LENGTH = 256;
export const SETUP_TOKEN_MIN_LENGTH = 16;

export const SESSION_COOKIE_NAME = "chartheart_session";

export const DEFAULT_SESSION_IDLE_TIMEOUT_MS = 12 * 60 * 60 * 1_000;
export const DEFAULT_SESSION_ABSOLUTE_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1_000;

export interface LoginThrottleConfig {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly freeAttempts: number;
}

export const DEFAULT_LOGIN_THROTTLE: LoginThrottleConfig = {
  baseDelayMs: 2_000,
  maxDelayMs: 300_000,
  freeAttempts: 2,
};

export interface AuthRateLimitRule {
  readonly max: number;
  readonly windowMs: number;
}

export interface AuthRateLimitConfig {
  readonly setup: AuthRateLimitRule;
  readonly login: AuthRateLimitRule;
}

export const DEFAULT_AUTH_RATE_LIMIT: AuthRateLimitConfig = {
  setup: { max: 5, windowMs: 10 * 60 * 1_000 },
  login: { max: 30, windowMs: 5 * 60 * 1_000 },
};

const ARGON2_OPTIONS: Options = {
  // @node-rs/argon2's generated types expose Algorithm as an ambient const enum.
  // The runtime value 2 is Argon2id in the Argon2 specification.
  algorithm: 2,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(encodedHash: string, password: string): Promise<boolean> {
  try {
    return await verify(encodedHash, password);
  } catch {
    return false;
  }
}

export function passwordValidationError(password: string): string | null {
  if (password.length < ADMIN_PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${ADMIN_PASSWORD_MIN_LENGTH} characters`;
  }
  if (password.length > ADMIN_PASSWORD_MAX_LENGTH) {
    return `Password must be at most ${ADMIN_PASSWORD_MAX_LENGTH} characters`;
  }
  return null;
}

export function constantTimeEqual(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left, "utf8").digest();
  const rightDigest = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

export function verifySetupToken(
  configuredToken: string | undefined,
  providedToken: string,
): boolean {
  if (configuredToken === undefined || configuredToken.length === 0) {
    return false;
  }
  return constantTimeEqual(configuredToken, providedToken);
}

export function normalizeSetupToken(token: string): string {
  return token.trim();
}

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function generateCsrfToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function loginBackoffDelayMs(
  failedAttempts: number,
  config: LoginThrottleConfig,
): number {
  if (!Number.isFinite(failedAttempts) || failedAttempts <= config.freeAttempts) {
    return 0;
  }
  const exponent = Math.min(failedAttempts - config.freeAttempts - 1, 30);
  const raw = config.baseDelayMs * 2 ** exponent;
  return Math.min(config.maxDelayMs, Math.round(raw));
}

export function parsePublicOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("CHARTHEART_PUBLIC_ORIGIN must be a valid http(s) public origin");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("CHARTHEART_PUBLIC_ORIGIN public origin must use http or https");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("CHARTHEART_PUBLIC_ORIGIN public origin must not contain credentials");
  }
  if (url.hostname.length === 0 || url.hostname.includes("*")) {
    throw new Error("CHARTHEART_PUBLIC_ORIGIN public origin must be concrete without wildcards");
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new Error("CHARTHEART_PUBLIC_ORIGIN public origin must not include a path, query or fragment");
  }
  return url.origin;
}

export const adminEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email());

export const adminSetupRequestSchema = z
  .object({
    setupToken: z.string().min(1).max(4_096),
    email: adminEmailSchema,
    password: z.string().min(1).max(1_024),
  })
  .strict();

export const adminLoginRequestSchema = z
  .object({
    email: z.string().trim().toLowerCase().min(1).max(254),
    password: z.string().min(1).max(1_024),
  })
  .strict();

export type AdminSetupRequest = z.infer<typeof adminSetupRequestSchema>;
export type AdminLoginRequest = z.infer<typeof adminLoginRequestSchema>;

export const adminIdentitySchema = z.object({ email: z.string().min(1) }).strict();

export const authSessionResponseSchema = z
  .object({
    authenticated: z.boolean(),
    setupRequired: z.boolean(),
    admin: adminIdentitySchema.optional(),
    csrfToken: z.string().min(1).optional(),
    expiresAt: z.iso.datetime().optional(),
    idleExpiresAt: z.iso.datetime().optional(),
  })
  .strict();

export const authLoginResponseSchema = z
  .object({
    authenticated: z.literal(true),
    setupRequired: z.literal(false),
    admin: adminIdentitySchema,
    csrfToken: z.string().min(1),
    expiresAt: z.iso.datetime(),
    idleExpiresAt: z.iso.datetime(),
  })
  .strict();

export const authSetupResponseSchema = z
  .object({
    created: z.literal(true),
    admin: adminIdentitySchema,
  })
  .strict();

export const authLogoutResponseSchema = z
  .object({
    authenticated: z.literal(false),
  })
  .strict();

export const authLogoutAllResponseSchema = z
  .object({
    authenticated: z.literal(false),
    sessionsRevoked: z.number().int().nonnegative(),
  })
  .strict();

export const authMeResponseSchema = z
  .object({
    authenticated: z.literal(true),
    admin: adminIdentitySchema,
    expiresAt: z.iso.datetime(),
    idleExpiresAt: z.iso.datetime(),
  })
  .strict();

export type AuthSessionResponse = z.infer<typeof authSessionResponseSchema>;
export type AuthLoginResponse = z.infer<typeof authLoginResponseSchema>;
export type AuthSetupResponse = z.infer<typeof authSetupResponseSchema>;
export type AuthMeResponse = z.infer<typeof authMeResponseSchema>;
