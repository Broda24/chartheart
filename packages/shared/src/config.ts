import { z } from "zod";
import { LOG_LEVELS, type LogLevel } from "./constants.js";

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

const portSchema = z.coerce.number().int().min(1).max(65535);
const intervalSchema = z.coerce.number().int().min(10).max(600_000);
const logLevelSchema = z.enum(LOG_LEVELS);

const serverEnvSchema = z.object({
  DATABASE_URL: databaseUrlSchema,
  CHARTHEART_PORT: portSchema.default(3000),
  CHARTHEART_HOST: z.string().min(1).default("0.0.0.0"),
  CHARTHEART_WEB_DIST: z.string().min(1).optional(),
  LOG_LEVEL: logLevelSchema.default("info"),
});

export interface ServerConfig {
  readonly databaseUrl: string;
  readonly port: number;
  readonly host: string;
  readonly logLevel: LogLevel;
  readonly webDistDir?: string;
}

export interface WorkerConfig {
  readonly databaseUrl: string;
  readonly workerId: string;
  readonly pollIntervalMs: number;
  readonly heartbeatIntervalMs: number;
  readonly heartbeatTtlMs: number;
  readonly logLevel: LogLevel;
}

const workerEnvSchema = z.object({
  DATABASE_URL: databaseUrlSchema,
  WORKER_ID: z.string().min(1).optional(),
  WORKER_POLL_INTERVAL_MS: intervalSchema.default(500),
  WORKER_HEARTBEAT_INTERVAL_MS: intervalSchema.default(5_000),
  WORKER_HEARTBEAT_TTL_MS: intervalSchema.default(15_000),
  LOG_LEVEL: logLevelSchema.default("info"),
});

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export function parseDatabaseUrl(env: EnvRecord): string {
  return databaseEnvSchema.parse(env).DATABASE_URL;
}

export function parseServerConfig(env: EnvRecord): ServerConfig {
  const parsed = serverEnvSchema.parse(env);
  const config: {
    databaseUrl: string;
    port: number;
    host: string;
    logLevel: LogLevel;
    webDistDir?: string;
  } = {
    databaseUrl: parsed.DATABASE_URL,
    port: parsed.CHARTHEART_PORT,
    host: parsed.CHARTHEART_HOST,
    logLevel: parsed.LOG_LEVEL,
  };
  if (parsed.CHARTHEART_WEB_DIST !== undefined) {
    config.webDistDir = parsed.CHARTHEART_WEB_DIST;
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
  };
}
