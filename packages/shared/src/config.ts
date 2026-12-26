import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  DEFAULT_AUTH_RATE_LIMIT,
  DEFAULT_LOGIN_THROTTLE,
  DEFAULT_SESSION_ABSOLUTE_TIMEOUT_MS,
  DEFAULT_SESSION_IDLE_TIMEOUT_MS,
  SETUP_TOKEN_MIN_LENGTH,
  normalizeSetupToken,
  parsePublicOrigin,
  type AuthRateLimitConfig,
  type LoginThrottleConfig,
} from "./auth.js";
import { trimTrailingSlashes } from "./url.js";
import { LOG_LEVELS, type LogLevel } from "./constants.js";
import {
  DEFAULT_COINBASE_BASE_URL,
  DEFAULT_COINBASE_POLL_INTERVAL_MS,
  DEFAULT_COINBASE_STALE_AFTER_MS,
  DEFAULT_COINBASE_TIMEOUT_MS,
} from "./market.js";
import { BACKTEST_TIMEOUT_MS } from "./backtest.js";
import {
  AUDIT_RETENTION_DEFAULT_DAYS,
  AUDIT_RETENTION_MAX_DAYS,
  AUDIT_RETENTION_MIN_DAYS,
} from "./audit.js";

export const DEFAULT_AUDIT_RETENTION_DAYS = AUDIT_RETENTION_DEFAULT_DAYS;
export const MIN_AUDIT_RETENTION_DAYS = AUDIT_RETENTION_MIN_DAYS;
export const MAX_AUDIT_RETENTION_DAYS = AUDIT_RETENTION_MAX_DAYS;
export const DEFAULT_WORKER_AUDIT_RETENTION_INTERVAL_MS = 21_600_000;

export const databaseUrlSchema = z
  .string()
  .min(1)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "postgres:" || url.protocol === "postgresql:";
    } catch {
      return false;
    }
  }, "DATABASE_URL must be a postgres:// or postgresql:// URL");

const databaseEnvSchema = z.object({
  DATABASE_URL: databaseUrlSchema,
});

const emptyToUndefined = (value: unknown): unknown => {
  if (typeof value === "string" && value.trim() === "") {
    return undefined;
  }
  return value;
};

const optionalTrimmedString = z.preprocess(emptyToUndefined, z.string().trim().min(1).optional());

const optionalSeconds = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(31_536_000).optional(),
);

const rateLimitMaxSchema = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(100_000).optional(),
);

const rateLimitWindowSecondsSchema = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(86_400).optional(),
);

const optionalBoolean = z.preprocess((value) => {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "") {
      return undefined;
    }
    if (["true", "1", "yes", "on"].includes(normalized)) {
      return true;
    }
    if (["false", "0", "no", "off"].includes(normalized)) {
      return false;
    }
  }
  return value;
}, z.boolean().optional());

const portSchema = z.coerce.number().int().min(1).max(65535);
const intervalSchema = z.coerce.number().int().min(10).max(600_000);
const marketDurationSchema = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(100).max(3_600_000).optional(),
);
const logLevelSchema = z.enum(LOG_LEVELS);
const auditRetentionDaysSchema = z.preprocess(
  emptyToUndefined,
  z.coerce
    .number()
    .int()
    .min(AUDIT_RETENTION_MIN_DAYS)
    .max(AUDIT_RETENTION_MAX_DAYS)
    .optional(),
);
const auditRetentionIntervalSchema = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(10_000).max(86_400_000).optional(),
);

const serverEnvSchema = z.object({
  DATABASE_URL: databaseUrlSchema,
  CHARTHEART_PORT: portSchema.default(3000),
  CHARTHEART_HOST: z.string().min(1).default("0.0.0.0"),
  CHARTHEART_WEB_DIST: optionalTrimmedString,
  LOG_LEVEL: logLevelSchema.default("info"),
  CHARTHEART_SETUP_TOKEN: optionalTrimmedString,
  CHARTHEART_SETUP_TOKEN_FILE: optionalTrimmedString,
  CHARTHEART_VAULT_KEY_FILE: optionalTrimmedString,
  CHARTHEART_PUBLIC_ORIGIN: optionalTrimmedString,
  CHARTHEART_TRUST_PROXY: optionalBoolean,
  CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS: optionalSeconds,
  CHARTHEART_SESSION_ABSOLUTE_TIMEOUT_SECONDS: optionalSeconds,
  CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS: optionalSeconds,
  CHARTHEART_LOGIN_BACKOFF_MAX_SECONDS: optionalSeconds,
  CHARTHEART_SETUP_RATE_LIMIT_MAX: rateLimitMaxSchema,
  CHARTHEART_SETUP_RATE_LIMIT_WINDOW_SECONDS: rateLimitWindowSecondsSchema,
  CHARTHEART_LOGIN_RATE_LIMIT_MAX: rateLimitMaxSchema,
  CHARTHEART_LOGIN_RATE_LIMIT_WINDOW_SECONDS: rateLimitWindowSecondsSchema,
  CHARTHEART_COINBASE_BASE_URL: optionalTrimmedString,
  CHARTHEART_COINBASE_TIMEOUT_MS: marketDurationSchema,
  CHARTHEART_COINBASE_POLL_INTERVAL_MS: marketDurationSchema,
  CHARTHEART_COINBASE_STALE_AFTER_MS: marketDurationSchema,
  CHARTHEART_CHART_STREAM_POLL_INTERVAL_MS: marketDurationSchema,
  CHARTHEART_CHART_STREAM_LOOKAHEAD_MS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).max(86_400_000).optional(),
  ),
  CHARTHEART_PINETS_ADDON_URL: optionalTrimmedString,
  CHARTHEART_AUDIT_RETENTION_DAYS: auditRetentionDaysSchema,
});

export const DEFAULT_CHART_STREAM_POLL_INTERVAL_MS = 3_000;
export const DEFAULT_CHART_STREAM_LOOKAHEAD_MS = 0;

export interface CoinbaseQuoteConfig {
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly pollIntervalMs: number;
  readonly staleAfterMs: number;
}

export interface AuthRuntimeConfig {
  readonly setupToken?: string;
  readonly publicOrigin?: string;
  readonly trustProxy: boolean;
  readonly sessionIdleTimeoutMs: number;
  readonly sessionAbsoluteTimeoutMs: number;
  readonly loginThrottle: LoginThrottleConfig;
  readonly rateLimit: AuthRateLimitConfig;
}

export interface ServerConfig {
  readonly databaseUrl: string;
  readonly port: number;
  readonly host: string;
  readonly logLevel: LogLevel;
  readonly webDistDir?: string;
  readonly vaultKeyFile?: string;
  readonly auth: AuthRuntimeConfig;
  readonly coinbase: CoinbaseQuoteConfig;
  readonly chartStreamPollIntervalMs: number;
  readonly chartStreamLookaheadMs: number;
  readonly pinetsAddonUrl?: string;
  readonly auditRetentionDays: number;
}

export interface WorkerConfig {
  readonly databaseUrl: string;
  readonly workerId: string;
  readonly pollIntervalMs: number;
  readonly heartbeatIntervalMs: number;
  readonly heartbeatTtlMs: number;
  readonly logLevel: LogLevel;
  readonly backtestSpoolDir: string;
  readonly backtestTimeoutMs: number;
  readonly auditRetentionDays: number;
  readonly auditRetentionIntervalMs: number;
}

export const DEFAULT_WORKER_BACKTEST_SPOOL_DIR =
  "/var/lib/chartheart/backtest-spool";

const workerEnvSchema = z.object({
  DATABASE_URL: databaseUrlSchema,
  WORKER_ID: z.string().min(1).optional(),
  WORKER_POLL_INTERVAL_MS: intervalSchema.default(500),
  WORKER_HEARTBEAT_INTERVAL_MS: intervalSchema.default(5_000),
  WORKER_HEARTBEAT_TTL_MS: intervalSchema.default(15_000),
  WORKER_BACKTEST_SPOOL_DIR: z
    .string()
    .trim()
    .min(1)
    .max(512)
    .default(DEFAULT_WORKER_BACKTEST_SPOOL_DIR),
  WORKER_BACKTEST_TIMEOUT_MS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(100).max(120_000).default(BACKTEST_TIMEOUT_MS),
  ),
  WORKER_AUDIT_RETENTION_INTERVAL_MS: auditRetentionIntervalSchema,
  CHARTHEART_AUDIT_RETENTION_DAYS: auditRetentionDaysSchema,
  LOG_LEVEL: logLevelSchema.default("info"),
});

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export interface ParseServerConfigOptions {
  readonly readFile?: (path: string) => string;
}

export function parseDatabaseUrl(env: EnvRecord): string {
  return databaseEnvSchema.parse(env).DATABASE_URL;
}

function parseSetupToken(
  parsed: z.infer<typeof serverEnvSchema>,
  options: ParseServerConfigOptions,
): string | undefined {
  let rawToken: string | undefined;
  if (parsed.CHARTHEART_SETUP_TOKEN_FILE !== undefined) {
    const readFile = options.readFile ?? ((path: string) => readFileSync(path, "utf8"));
    try {
      rawToken = readFile(parsed.CHARTHEART_SETUP_TOKEN_FILE);
    } catch {
      throw new Error("CHARTHEART_SETUP_TOKEN_FILE could not be read");
    }
  } else if (parsed.CHARTHEART_SETUP_TOKEN !== undefined) {
    rawToken = parsed.CHARTHEART_SETUP_TOKEN;
  }

  if (rawToken === undefined) {
    return undefined;
  }
  const token = normalizeSetupToken(rawToken);
  if (token.length < SETUP_TOKEN_MIN_LENGTH) {
    throw new Error(
      `CHARTHEART setup token must be at least ${SETUP_TOKEN_MIN_LENGTH} characters`,
    );
  }
  return token;
}

function parseAuthConfig(
  parsed: z.infer<typeof serverEnvSchema>,
  options: ParseServerConfigOptions,
): AuthRuntimeConfig {
  const sessionIdleTimeoutMs =
    parsed.CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS !== undefined
      ? parsed.CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS * 1_000
      : DEFAULT_SESSION_IDLE_TIMEOUT_MS;
  const sessionAbsoluteTimeoutMs =
    parsed.CHARTHEART_SESSION_ABSOLUTE_TIMEOUT_SECONDS !== undefined
      ? parsed.CHARTHEART_SESSION_ABSOLUTE_TIMEOUT_SECONDS * 1_000
      : DEFAULT_SESSION_ABSOLUTE_TIMEOUT_MS;
  if (sessionIdleTimeoutMs > sessionAbsoluteTimeoutMs) {
    throw new Error("Session idle timeout must not exceed the absolute timeout");
  }

  const baseDelayMs = (parsed.CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS ?? 2) * 1_000;
  const maxDelayMs = (parsed.CHARTHEART_LOGIN_BACKOFF_MAX_SECONDS ?? 300) * 1_000;
  if (baseDelayMs > maxDelayMs) {
    throw new Error("Login backoff base must not exceed the maximum backoff");
  }

  const publicOrigin =
    parsed.CHARTHEART_PUBLIC_ORIGIN === undefined
      ? undefined
      : parsePublicOrigin(parsed.CHARTHEART_PUBLIC_ORIGIN);
  const setupToken = parseSetupToken(parsed, options);
  const rateLimit: AuthRateLimitConfig = {
    setup: {
      max: parsed.CHARTHEART_SETUP_RATE_LIMIT_MAX ?? DEFAULT_AUTH_RATE_LIMIT.setup.max,
      windowMs:
        (parsed.CHARTHEART_SETUP_RATE_LIMIT_WINDOW_SECONDS ??
          DEFAULT_AUTH_RATE_LIMIT.setup.windowMs / 1_000) * 1_000,
    },
    login: {
      max: parsed.CHARTHEART_LOGIN_RATE_LIMIT_MAX ?? DEFAULT_AUTH_RATE_LIMIT.login.max,
      windowMs:
        (parsed.CHARTHEART_LOGIN_RATE_LIMIT_WINDOW_SECONDS ??
          DEFAULT_AUTH_RATE_LIMIT.login.windowMs / 1_000) * 1_000,
    },
  };

  const auth: {
    setupToken?: string;
    publicOrigin?: string;
    trustProxy: boolean;
    sessionIdleTimeoutMs: number;
    sessionAbsoluteTimeoutMs: number;
    loginThrottle: LoginThrottleConfig;
    rateLimit: AuthRateLimitConfig;
  } = {
    trustProxy: parsed.CHARTHEART_TRUST_PROXY ?? false,
    sessionIdleTimeoutMs,
    sessionAbsoluteTimeoutMs,
    loginThrottle: {
      baseDelayMs,
      maxDelayMs,
      freeAttempts: DEFAULT_LOGIN_THROTTLE.freeAttempts,
    },
    rateLimit,
  };
  if (setupToken !== undefined) {
    auth.setupToken = setupToken;
  }
  if (publicOrigin !== undefined) {
    auth.publicOrigin = publicOrigin;
  }
  return auth;
}

function normalizeCoinbaseBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error("CHARTHEART_COINBASE_BASE_URL must be a valid http:// or https:// URL");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.hostname.length === 0 ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error(
      "CHARTHEART_COINBASE_BASE_URL must be a valid http:// or https:// URL without credentials, query or fragment",
    );
  }
  const pathname = trimTrailingSlashes(url.pathname);
  return `${url.origin}${pathname}`;
}

function normalizePinetsAddonUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(
      "CHARTHEART_PINETS_ADDON_URL must be a valid http:// or https:// URL",
    );
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.hostname.length === 0 ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error(
      "CHARTHEART_PINETS_ADDON_URL must be a valid http:// or https:// URL without credentials, query or fragment",
    );
  }
  const pathname = trimTrailingSlashes(url.pathname);
  return `${url.origin}${pathname}`;
}

function parseCoinbaseConfig(parsed: z.infer<typeof serverEnvSchema>): CoinbaseQuoteConfig {
  const baseUrl = normalizeCoinbaseBaseUrl(
    parsed.CHARTHEART_COINBASE_BASE_URL ?? DEFAULT_COINBASE_BASE_URL,
  );
  const timeoutMs = parsed.CHARTHEART_COINBASE_TIMEOUT_MS ?? DEFAULT_COINBASE_TIMEOUT_MS;
  const pollIntervalMs =
    parsed.CHARTHEART_COINBASE_POLL_INTERVAL_MS ?? DEFAULT_COINBASE_POLL_INTERVAL_MS;
  const staleAfterMs =
    parsed.CHARTHEART_COINBASE_STALE_AFTER_MS ?? DEFAULT_COINBASE_STALE_AFTER_MS;
  if (pollIntervalMs >= staleAfterMs) {
    throw new Error("Coinbase poll interval must be shorter than the stale threshold");
  }
  if (timeoutMs > staleAfterMs) {
    throw new Error("Coinbase request timeout must not exceed the stale threshold");
  }
  return { baseUrl, timeoutMs, pollIntervalMs, staleAfterMs };
}

export function parseServerConfig(
  env: EnvRecord,
  options: ParseServerConfigOptions = {},
): ServerConfig {
  const parsed = serverEnvSchema.parse(env);
  const config: {
    databaseUrl: string;
    port: number;
    host: string;
    logLevel: LogLevel;
    webDistDir?: string;
    vaultKeyFile?: string;
    auth: AuthRuntimeConfig;
    coinbase: CoinbaseQuoteConfig;
    chartStreamPollIntervalMs: number;
    chartStreamLookaheadMs: number;
    pinetsAddonUrl?: string;
    auditRetentionDays: number;
  } = {
    databaseUrl: parsed.DATABASE_URL,
    port: parsed.CHARTHEART_PORT,
    host: parsed.CHARTHEART_HOST,
    logLevel: parsed.LOG_LEVEL,
    auth: parseAuthConfig(parsed, options),
    coinbase: parseCoinbaseConfig(parsed),
    chartStreamPollIntervalMs:
      parsed.CHARTHEART_CHART_STREAM_POLL_INTERVAL_MS ??
      DEFAULT_CHART_STREAM_POLL_INTERVAL_MS,
    chartStreamLookaheadMs:
      parsed.CHARTHEART_CHART_STREAM_LOOKAHEAD_MS ??
      DEFAULT_CHART_STREAM_LOOKAHEAD_MS,
    auditRetentionDays:
      parsed.CHARTHEART_AUDIT_RETENTION_DAYS ?? DEFAULT_AUDIT_RETENTION_DAYS,
  };
  if (parsed.CHARTHEART_WEB_DIST !== undefined) {
    config.webDistDir = parsed.CHARTHEART_WEB_DIST;
  }
  if (parsed.CHARTHEART_VAULT_KEY_FILE !== undefined) {
    config.vaultKeyFile = parsed.CHARTHEART_VAULT_KEY_FILE;
  }
  if (parsed.CHARTHEART_PINETS_ADDON_URL !== undefined) {
    config.pinetsAddonUrl = normalizePinetsAddonUrl(parsed.CHARTHEART_PINETS_ADDON_URL);
  }
  return config;
}

export function parseWorkerConfig(
  env: EnvRecord,
  defaults: { readonly workerId?: string } = {},
): WorkerConfig {
  const parsed = workerEnvSchema.parse(env);
  const workerId = parsed.WORKER_ID ?? defaults.workerId ?? "worker";
  if (workerId.length === 0) {
    throw new Error("WORKER_ID must not be empty");
  }
  return {
    databaseUrl: parsed.DATABASE_URL,
    workerId,
    pollIntervalMs: parsed.WORKER_POLL_INTERVAL_MS,
    heartbeatIntervalMs: parsed.WORKER_HEARTBEAT_INTERVAL_MS,
    heartbeatTtlMs: parsed.WORKER_HEARTBEAT_TTL_MS,
    logLevel: parsed.LOG_LEVEL,
    backtestSpoolDir: parsed.WORKER_BACKTEST_SPOOL_DIR,
    backtestTimeoutMs: parsed.WORKER_BACKTEST_TIMEOUT_MS,
    auditRetentionDays:
      parsed.CHARTHEART_AUDIT_RETENTION_DAYS ?? DEFAULT_AUDIT_RETENTION_DAYS,
    auditRetentionIntervalMs:
      parsed.WORKER_AUDIT_RETENTION_INTERVAL_MS ??
      DEFAULT_WORKER_AUDIT_RETENTION_INTERVAL_MS,
  };
}
