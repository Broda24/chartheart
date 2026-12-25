import { pino, type DestinationStream, type Logger } from "pino";
import type { LogLevel } from "./constants.js";

export const REDACT_CENSOR = "[Redacted]";

export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-api-key"]',
  'req.headers["x-auth-token"]',
  'res.headers["set-cookie"]',
  "headers.authorization",
  "headers.cookie",
  'headers["x-api-key"]',
  'headers["x-auth-token"]',
  "authorization",
  "cookie",
  "set-cookie",
  "password",
  "secret",
  "token",
  "apiKey",
  "api_key",
  "credentials",
  "databaseUrl",
  "DATABASE_URL",
  "connectionString",
  "*.authorization",
  "*.cookie",
  "*.password",
  "*.secret",
  "*.token",
  "*.apiKey",
  "*.api_key",
  "*.credentials",
  "*.databaseUrl",
  "*.DATABASE_URL",
  "*.connectionString",
] as const;

export interface CreateLoggerOptions {
  readonly level?: LogLevel;
  readonly destination?: DestinationStream;
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const config = {
    level: options.level ?? "info",
    redact: {
      paths: [...REDACT_PATHS],
      censor: REDACT_CENSOR,
    },
  };

  return options.destination === undefined
    ? pino(config)
    : pino(config, options.destination);
}
