import { describe, expect, it } from "vitest";
import {
  databaseUrlSchema,
  parseDatabaseUrl,
  parseServerConfig,
  parseWorkerConfig,
} from "@chartheart/shared";

const validDatabaseUrl = "postgres://chartheart:placeholder@postgres:5432/chartheart";

describe("environment config parsing", () => {
  it("parses server defaults and explicit values", () => {
    const defaults = parseServerConfig({ DATABASE_URL: validDatabaseUrl });

    expect(defaults).toEqual({
      databaseUrl: validDatabaseUrl,
      port: 3000,
      host: "0.0.0.0",
      logLevel: "info",
    });

    const explicit = parseServerConfig({
      DATABASE_URL: validDatabaseUrl,
      CHARTHEART_PORT: "8080",
      CHARTHEART_HOST: "127.0.0.1",
      CHARTHEART_WEB_DIST: "/srv/chartheart/web",
      LOG_LEVEL: "debug",
    });

    expect(explicit).toEqual({
      databaseUrl: validDatabaseUrl,
      port: 8080,
      host: "127.0.0.1",
      logLevel: "debug",
      webDistDir: "/srv/chartheart/web",
    });
  });

  it("parses worker timing defaults and worker id override", () => {
    expect(parseWorkerConfig({ DATABASE_URL: validDatabaseUrl })).toEqual({
      databaseUrl: validDatabaseUrl,
      workerId: "worker",
      pollIntervalMs: 500,
      heartbeatIntervalMs: 5_000,
      heartbeatTtlMs: 15_000,
      logLevel: "info",
    });

    expect(
      parseWorkerConfig(
        {
          DATABASE_URL: validDatabaseUrl,
          WORKER_ID: "worker-a",
          WORKER_POLL_INTERVAL_MS: "250",
          WORKER_HEARTBEAT_INTERVAL_MS: "1000",
          WORKER_HEARTBEAT_TTL_MS: "4000",
          LOG_LEVEL: "warn",
        },
        { workerId: "fallback" },
      ),
    ).toEqual({
      databaseUrl: validDatabaseUrl,
      workerId: "worker-a",
      pollIntervalMs: 250,
      heartbeatIntervalMs: 1000,
      heartbeatTtlMs: 4000,
      logLevel: "warn",
    });

    expect(
      parseWorkerConfig({ DATABASE_URL: validDatabaseUrl }, { workerId: "host-worker" }).workerId,
    ).toBe("host-worker");
  });

  it("rejects missing or non-postgres database URLs and invalid limits", () => {
    expect(() => parseDatabaseUrl({})).toThrow(/DATABASE_URL/);
    expect(() => parseDatabaseUrl({ DATABASE_URL: "mysql://user:pw@db/app" })).toThrow(
      /DATABASE_URL/,
    );
    expect(() => parseDatabaseUrl({ DATABASE_URL: "not a url" })).toThrow(/DATABASE_URL/);
    expect(databaseUrlSchema.safeParse("postgresql://user:pw@db/app").success).toBe(true);

    expect(() =>
      parseServerConfig({ DATABASE_URL: validDatabaseUrl, CHARTHEART_PORT: "70000" }),
    ).toThrow();
    expect(() =>
      parseServerConfig({ DATABASE_URL: validDatabaseUrl, LOG_LEVEL: "verbose" }),
    ).toThrow();
    expect(() =>
      parseWorkerConfig({
        DATABASE_URL: validDatabaseUrl,
        WORKER_POLL_INTERVAL_MS: "1",
      }),
    ).toThrow();
  });
});
