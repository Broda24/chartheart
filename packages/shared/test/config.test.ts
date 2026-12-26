import { describe, expect, it } from "vitest";
import {
  DEFAULT_AUTH_RATE_LIMIT,
  DEFAULT_LOGIN_THROTTLE,
  DEFAULT_SESSION_ABSOLUTE_TIMEOUT_MS,
  DEFAULT_SESSION_IDLE_TIMEOUT_MS,
  databaseUrlSchema,
  parseDatabaseUrl,
  parseServerConfig,
  parseWorkerConfig,
} from "@chartheart/shared";

const validDatabaseUrl = "postgres://chartheart:placeholder@postgres:5432/chartheart";

const defaultAuth = {
  trustProxy: false,
  sessionIdleTimeoutMs: DEFAULT_SESSION_IDLE_TIMEOUT_MS,
  sessionAbsoluteTimeoutMs: DEFAULT_SESSION_ABSOLUTE_TIMEOUT_MS,
  loginThrottle: DEFAULT_LOGIN_THROTTLE,
  rateLimit: DEFAULT_AUTH_RATE_LIMIT,
};

const defaultCoinbase = {
  baseUrl: "https://api.coinbase.com",
  timeoutMs: 5_000,
  pollIntervalMs: 5_000,
  staleAfterMs: 30_000,
};

const defaultChartStream = {
  chartStreamPollIntervalMs: 3_000,
  chartStreamLookaheadMs: 0,
};

describe("environment config parsing", () => {
  it("parses server defaults and explicit values", () => {
    const defaults = parseServerConfig({ DATABASE_URL: validDatabaseUrl });

    expect(defaults).toEqual({
      databaseUrl: validDatabaseUrl,
      port: 3000,
      host: "0.0.0.0",
      logLevel: "info",
      auth: defaultAuth,
      coinbase: defaultCoinbase,
      ...defaultChartStream,
      auditRetentionDays: 90,
    });

    const explicit = parseServerConfig({
      DATABASE_URL: validDatabaseUrl,
      CHARTHEART_PORT: "8080",
      CHARTHEART_HOST: "127.0.0.1",
      CHARTHEART_WEB_DIST: "/srv/chartheart/web",
      LOG_LEVEL: "debug",
      CHARTHEART_CHART_STREAM_POLL_INTERVAL_MS: "250",
      CHARTHEART_CHART_STREAM_LOOKAHEAD_MS: "3600000",
    });

    expect(explicit).toEqual({
      databaseUrl: validDatabaseUrl,
      port: 8080,
      host: "127.0.0.1",
      logLevel: "debug",
      webDistDir: "/srv/chartheart/web",
      auth: defaultAuth,
      coinbase: defaultCoinbase,
      chartStreamPollIntervalMs: 250,
      chartStreamLookaheadMs: 3_600_000,
      auditRetentionDays: 90,
    });

    const retention = parseServerConfig({
      DATABASE_URL: validDatabaseUrl,
      CHARTHEART_AUDIT_RETENTION_DAYS: "30",
    });
    expect(retention.auditRetentionDays).toBe(30);

    for (const env of [
      { CHARTHEART_CHART_STREAM_POLL_INTERVAL_MS: "10" },
      { CHARTHEART_CHART_STREAM_LOOKAHEAD_MS: "-1" },
      { CHARTHEART_AUDIT_RETENTION_DAYS: "29" },
      { CHARTHEART_AUDIT_RETENTION_DAYS: "not-a-number" },
    ]) {
      expect(() =>
        parseServerConfig({ DATABASE_URL: validDatabaseUrl, ...env }),
      ).toThrow();
    }
  });

  it("loads the one-time setup token from env or a secret file with no default", () => {
    const absent = parseServerConfig({ DATABASE_URL: validDatabaseUrl });
    expect(absent.auth.setupToken).toBeUndefined();
    expect(absent.auth).not.toHaveProperty("setupToken");

    const envToken = "setup-token-from-env-123456";
    const fromEnv = parseServerConfig({
      DATABASE_URL: validDatabaseUrl,
      CHARTHEART_SETUP_TOKEN: ` ${envToken} `,
    });
    expect(fromEnv.auth.setupToken).toBe(envToken);

    const fileToken = "setup-token-from-file-123456";
    const fromFile = parseServerConfig(
      {
        DATABASE_URL: validDatabaseUrl,
        CHARTHEART_SETUP_TOKEN: envToken,
        CHARTHEART_SETUP_TOKEN_FILE: "/run/secrets/chartheart_setup_token",
      },
      {
        readFile: (path) => {
          expect(path).toBe("/run/secrets/chartheart_setup_token");
          return `${fileToken}\n`;
        },
      },
    );
    expect(fromFile.auth.setupToken).toBe(fileToken);

    expect(() =>
      parseServerConfig({
        DATABASE_URL: validDatabaseUrl,
        CHARTHEART_SETUP_TOKEN: "too-short",
      }),
    ).toThrow(/at least 16/);
    expect(() =>
      parseServerConfig(
        {
          DATABASE_URL: validDatabaseUrl,
          CHARTHEART_SETUP_TOKEN_FILE: "/missing",
        },
        {
          readFile: () => {
            throw new Error("synthetic read failure");
          },
        },
      ),
    ).toThrow(/could not be read/);
  });

  it("parses the optional PineTS add-on URL as disabled by default and rejects unsafe URLs", () => {
    const defaults = parseServerConfig({ DATABASE_URL: validDatabaseUrl });
    expect(defaults.pinetsAddonUrl).toBeUndefined();
    expect(defaults).not.toHaveProperty("pinetsAddonUrl");

    const configured = parseServerConfig({
      DATABASE_URL: validDatabaseUrl,
      CHARTHEART_PINETS_ADDON_URL: " http://pinets-worker:8090/ ",
    });
    expect(configured.pinetsAddonUrl).toBe("http://pinets-worker:8090");

    for (const value of [
      "ftp://pinets-worker:8090",
      "http://user:pass@pinets-worker:8090",
      "http://pinets-worker:8090?x=1",
      "not-a-url",
    ]) {
      expect(() =>
        parseServerConfig({
          DATABASE_URL: validDatabaseUrl,
          CHARTHEART_PINETS_ADDON_URL: value,
        }),
      ).toThrow(/CHARTHEART_PINETS_ADDON_URL/);
    }
  });

  it("loads only the path of the vault keyring secret file, never key material from env", () => {
    const parsed = parseServerConfig({
      DATABASE_URL: validDatabaseUrl,
      CHARTHEART_VAULT_KEY_FILE: " /run/secrets/chartheart_vault_keyring ",
      CHARTHEART_VAULT_KEY: "synthetic-plaintext-key-must-be-ignored",
    });
    expect(parsed.vaultKeyFile).toBe("/run/secrets/chartheart_vault_keyring");
    expect(JSON.stringify(parsed)).not.toContain("synthetic-plaintext-key-must-be-ignored");

    const missing = parseServerConfig({ DATABASE_URL: validDatabaseUrl });
    expect(missing.vaultKeyFile).toBeUndefined();
    expect(missing).not.toHaveProperty("vaultKeyFile");
  });

  it("parses origin, proxy, session and login backoff settings with bounds", () => {
    const parsed = parseServerConfig({
      DATABASE_URL: validDatabaseUrl,
      CHARTHEART_PUBLIC_ORIGIN: "https://charts.example.test/",
      CHARTHEART_TRUST_PROXY: "true",
      CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS: "60",
      CHARTHEART_SESSION_ABSOLUTE_TIMEOUT_SECONDS: "120",
      CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS: "3",
      CHARTHEART_LOGIN_BACKOFF_MAX_SECONDS: "9",
    });

    expect(parsed.auth).toEqual({
      publicOrigin: "https://charts.example.test",
      trustProxy: true,
      sessionIdleTimeoutMs: 60_000,
      sessionAbsoluteTimeoutMs: 120_000,
      loginThrottle: { baseDelayMs: 3_000, maxDelayMs: 9_000, freeAttempts: 2 },
      rateLimit: DEFAULT_AUTH_RATE_LIMIT,
    });

    expect(() =>
      parseServerConfig({
        DATABASE_URL: validDatabaseUrl,
        CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS: "120",
        CHARTHEART_SESSION_ABSOLUTE_TIMEOUT_SECONDS: "60",
      }),
    ).toThrow(/idle timeout/i);
    expect(() =>
      parseServerConfig({
        DATABASE_URL: validDatabaseUrl,
        CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS: "10",
        CHARTHEART_LOGIN_BACKOFF_MAX_SECONDS: "5",
      }),
    ).toThrow(/backoff/i);
    expect(() =>
      parseServerConfig({
        DATABASE_URL: validDatabaseUrl,
        CHARTHEART_PUBLIC_ORIGIN: "https://*.example.test",
      }),
    ).toThrow();
  });

  it("parses auth rate limit settings with secure defaults and bounds", () => {
    const defaults = parseServerConfig({ DATABASE_URL: validDatabaseUrl });
    expect(defaults.auth.rateLimit).toEqual({
      setup: { max: 5, windowMs: 600_000 },
      login: { max: 30, windowMs: 300_000 },
    });

    const parsed = parseServerConfig({
      DATABASE_URL: validDatabaseUrl,
      CHARTHEART_SETUP_RATE_LIMIT_MAX: "2",
      CHARTHEART_SETUP_RATE_LIMIT_WINDOW_SECONDS: "60",
      CHARTHEART_LOGIN_RATE_LIMIT_MAX: "10",
      CHARTHEART_LOGIN_RATE_LIMIT_WINDOW_SECONDS: "120",
    });
    expect(parsed.auth.rateLimit).toEqual({
      setup: { max: 2, windowMs: 60_000 },
      login: { max: 10, windowMs: 120_000 },
    });

    for (const env of [
      { CHARTHEART_SETUP_RATE_LIMIT_MAX: "0" },
      { CHARTHEART_LOGIN_RATE_LIMIT_MAX: "101000" },
      { CHARTHEART_SETUP_RATE_LIMIT_WINDOW_SECONDS: "0" },
      { CHARTHEART_LOGIN_RATE_LIMIT_WINDOW_SECONDS: "86401" },
      { CHARTHEART_LOGIN_RATE_LIMIT_MAX: "1.5" },
    ]) {
      expect(() =>
        parseServerConfig({ DATABASE_URL: validDatabaseUrl, ...env }),
      ).toThrow();
    }
  });

  it("parses Coinbase quote feed settings with bounds and safe URLs", () => {
    const parsed = parseServerConfig({
      DATABASE_URL: validDatabaseUrl,
      CHARTHEART_COINBASE_BASE_URL: " http://coinbase-fixture:8080/ ",
      CHARTHEART_COINBASE_TIMEOUT_MS: "1000",
      CHARTHEART_COINBASE_POLL_INTERVAL_MS: "250",
      CHARTHEART_COINBASE_STALE_AFTER_MS: "2000",
    });
    expect(parsed.coinbase).toEqual({
      baseUrl: "http://coinbase-fixture:8080",
      timeoutMs: 1000,
      pollIntervalMs: 250,
      staleAfterMs: 2000,
    });

    const emptyOverrides = parseServerConfig({
      DATABASE_URL: validDatabaseUrl,
      CHARTHEART_COINBASE_BASE_URL: " ",
      CHARTHEART_COINBASE_TIMEOUT_MS: "",
      CHARTHEART_COINBASE_POLL_INTERVAL_MS: "",
      CHARTHEART_COINBASE_STALE_AFTER_MS: "",
    });
    expect(emptyOverrides.coinbase).toEqual(defaultCoinbase);

    const longTrailingSlashes = parseServerConfig({
      DATABASE_URL: validDatabaseUrl,
      CHARTHEART_COINBASE_BASE_URL: `http://coinbase-fixture:8080${"/".repeat(100_000)}`,
    });
    expect(longTrailingSlashes.coinbase.baseUrl).toBe(
      "http://coinbase-fixture:8080",
    );

    for (const baseUrl of [
      "ftp://api.coinbase.com",
      "https://user:pass@api.coinbase.com",
      "https://api.coinbase.com/?x=1",
      "https://api.coinbase.com/#frag",
      "not a url",
      "not a url////",
    ]) {
      expect(() =>
        parseServerConfig({
          DATABASE_URL: validDatabaseUrl,
          CHARTHEART_COINBASE_BASE_URL: baseUrl,
        }),
      ).toThrow(/CHARTHEART_COINBASE_BASE_URL/);
    }

    expect(() =>
      parseServerConfig({
        DATABASE_URL: validDatabaseUrl,
        CHARTHEART_COINBASE_POLL_INTERVAL_MS: "30000",
        CHARTHEART_COINBASE_STALE_AFTER_MS: "30000",
      }),
    ).toThrow(/stale threshold/);
    expect(() =>
      parseServerConfig({
        DATABASE_URL: validDatabaseUrl,
        CHARTHEART_COINBASE_TIMEOUT_MS: "40000",
        CHARTHEART_COINBASE_STALE_AFTER_MS: "30000",
      }),
    ).toThrow(/stale threshold/);
    expect(() =>
      parseServerConfig({
        DATABASE_URL: validDatabaseUrl,
        CHARTHEART_COINBASE_POLL_INTERVAL_MS: "10",
      }),
    ).toThrow();
  });

  it("parses worker timing defaults and worker id override", () => {
    expect(parseWorkerConfig({ DATABASE_URL: validDatabaseUrl })).toEqual({
      databaseUrl: validDatabaseUrl,
      workerId: "worker",
      pollIntervalMs: 500,
      heartbeatIntervalMs: 5_000,
      heartbeatTtlMs: 15_000,
      logLevel: "info",
      backtestSpoolDir: "/var/lib/chartheart/backtest-spool",
      backtestTimeoutMs: 60_000,
      auditRetentionDays: 90,
      auditRetentionIntervalMs: 21_600_000,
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
      backtestSpoolDir: "/var/lib/chartheart/backtest-spool",
      backtestTimeoutMs: 60_000,
      auditRetentionDays: 90,
      auditRetentionIntervalMs: 21_600_000,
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
