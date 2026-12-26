import process from "node:process";
import {
  cancelBacktestsForKillSwitch,
  createDatabasePool,
  createPostgresAuditQueryStore,
  createPostgresAuditStore,
  createPostgresAuthStore,
  createPostgresControlStore,
  createPostgresChartLayoutStore,
  createPostgresChartWorkspaceStore,
  createPostgresMacroCacheStore,
  createPostgresQuantChatStore,
  createPostgresQuantDailyBriefStore,
  createPostgresQuantStrategyStore,
  createPostgresSecretVaultStore,
  createPostgresWatchlistStore,
  enqueueJob,
  runMigrations,
  waitForDatabase,
} from "@chartheart/db";
import { createLogger, parseServerConfig } from "@chartheart/shared";
import type { Logger } from "@chartheart/shared";
import { logAuthConfigState } from "./auth.js";
import { buildServer, MacroRegimeService } from "./index.js";
import { createCoinbaseQuoteAdapter } from "./market/coinbase.js";
import { MarketQuoteFeed } from "./market/feed.js";
import { parseMacroConfig } from "./macro/config.js";
import { createVaultMacroSecretLoader } from "./macro/secrets.js";
import {
  parseAlpacaFeed,
  parseMarketDataEndpointOverrides,
  resolveMarketDataEndpoints,
} from "./marketdata/config.js";
import { MarketDataService } from "./marketdata/service.js";
import { createFetchProviderTransport } from "./providers.js";
import { createAiSdkModelFactory } from "./quant/models.js";

function formatConfigError(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "issues" in error &&
    Array.isArray((error as { issues?: unknown }).issues)
  ) {
    const issues = (error as { issues: Array<{ path?: Array<string | number>; message?: string }> }).issues;
    return issues
      .map((issue) => `${issue.path?.join(".") ?? "config"}: ${issue.message ?? "invalid"}`)
      .join("; ");
  }
  return error instanceof Error ? error.message : String(error);
}

function errorCodeOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") {
      return code;
    }
  }
  return "unknown";
}

async function main(): Promise<void> {
  let config;
  let macroConfig;
  try {
    config = parseServerConfig(process.env);
    macroConfig = parseMacroConfig(process.env);
  } catch (error) {
    process.stderr.write(`Invalid app configuration: ${formatConfigError(error)}\n`);
    process.exitCode = 1;
    return;
  }
  let endpointOverrides;
  let alpacaFeed;
  try {
    endpointOverrides = parseMarketDataEndpointOverrides(process.env);
    alpacaFeed = parseAlpacaFeed(process.env);
  } catch (error) {
    process.stderr.write(
      `Invalid market data configuration: ${formatConfigError(error)}\n`,
    );
    process.exitCode = 1;
    return;
  }

  const logger: Logger = createLogger({ level: config.logLevel });
  logAuthConfigState(logger, config.auth);
  if (config.vaultKeyFile === undefined) {
    logger.warn(
      { service: "app", event: "vault.key_file_unconfigured", reason: "missing_key_file" },
      "Secret Vault is locked because CHARTHEART_VAULT_KEY_FILE is not configured; provider settings are read-only until a keyring is supplied",
    );
  }
  const pool = createDatabasePool(config.databaseUrl);
  pool.on("error", (error) => {
    logger.error(
      {
        service: "app",
        errorName: error.name,
        errorCode: errorCodeOf(error),
      },
      "database pool error",
    );
  });
  const clock = () => new Date();
  const controlStore = createPostgresControlStore(pool);
  const coinbaseAdapter = createCoinbaseQuoteAdapter({
    baseUrl: config.coinbase.baseUrl,
    timeoutMs: config.coinbase.timeoutMs,
  });
  const quoteFeed = new MarketQuoteFeed({
    adapter: coinbaseAdapter,
    clock,
    pollIntervalMs: config.coinbase.pollIntervalMs,
    staleAfterMs: config.coinbase.staleAfterMs,
    logger,
    controlStore,
  });
  const authStore = createPostgresAuthStore(pool);
  const vaultStore = createPostgresSecretVaultStore(pool);
  const auditStore = createPostgresAuditStore(pool);
  const auditQueryStore = createPostgresAuditQueryStore(pool);
  const watchlistStore = createPostgresWatchlistStore(pool);
  const chartWorkspaceStore = createPostgresChartWorkspaceStore(pool);
  const chartLayoutStore = createPostgresChartLayoutStore(pool);
  const quantChatStore = createPostgresQuantChatStore(pool);
  const quantDailyBriefStore = createPostgresQuantDailyBriefStore(pool);
  const quantStrategyStore = createPostgresQuantStrategyStore(pool);
  const providerTransport = createFetchProviderTransport();
  const macroService = new MacroRegimeService({
    endpoints: macroConfig.endpoints,
    clock,
    logger,
    cacheStore: createPostgresMacroCacheStore(pool),
    refreshMs: macroConfig.refreshMs,
    transport: createFetchProviderTransport({
      timeoutMs: macroConfig.timeoutMs,
    }),
    loadSecrets: createVaultMacroSecretLoader({
      vaultStore,
      ...(config.vaultKeyFile === undefined
        ? {}
        : { vaultKeyFile: config.vaultKeyFile }),
    }),
    controlStore,
  });
  const marketDataService = new MarketDataService({
    clock,
    logger,
    transport: providerTransport,
    vaultStore,
    controlStore,
    ...(config.vaultKeyFile === undefined
      ? {}
      : { vaultKeyFile: config.vaultKeyFile }),
    endpoints: resolveMarketDataEndpoints({
      coinbaseBaseUrl: config.coinbase.baseUrl,
      overrides: endpointOverrides,
    }),
    alpacaFeed,
  });
  const app = buildServer({
    authStore,
    authConfig: config.auth,
    vaultStore,
    auditStore,
    auditQueryStore,
    controlStore,
    cancelBacktests: async ({ now }) => cancelBacktestsForKillSwitch(pool, now),
    ...(config.vaultKeyFile === undefined
      ? {}
      : { vaultKeyFile: config.vaultKeyFile }),
    providerTransport,
    databaseCheck: async () => {
      await pool.query("SELECT 1");
      return true;
    },
    logger,
    clock,
    marketFeed: quoteFeed,
    macroRegimeService: macroService,
    watchlistStore,
    chartWorkspaceStore,
    chartLayoutStore,
    quantChatStore,
    quantDailyBriefStore,
    quantStrategyStore,
    enqueueBacktestJob: async ({ id, payload }) => {
      await enqueueJob(
        pool,
        {
          type: "backtest_run",
          payload,
          maxAttempts: 1,
        },
        { id },
      );
    },
    quantModelFactory: createAiSdkModelFactory(),
    marketDataService,
    chartStreamPollIntervalMs: config.chartStreamPollIntervalMs,
    chartStreamLookaheadMs: config.chartStreamLookaheadMs,
    ...(config.webDistDir === undefined ? {} : { webDistDir: config.webDistDir }),
    ...(config.pinetsAddonUrl === undefined
      ? {}
      : { pinetsAddonUrl: config.pinetsAddonUrl }),
  });

  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ service: "app", signal }, "shutting down app service");
    quoteFeed.stop();
    macroService.stop();
    const forceExit = setTimeout(() => {
      logger.error({ service: "app" }, "graceful shutdown timed out");
      process.exit(1);
    }, 10_000);
    forceExit.unref();
    try {
      await app.close();
      await pool.end();
      logger.info({ service: "app" }, "app service stopped");
    } catch (error) {
      logger.error(
        { service: "app", errorName: error instanceof Error ? error.name : "Error", errorCode: errorCodeOf(error) },
        "app shutdown failed",
      );
      process.exitCode = 1;
    }
  };

  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });

  try {
    await waitForDatabase(pool);
    await runMigrations(pool);
    await app.listen({ host: config.host, port: config.port });
    quoteFeed.start();
    macroService.start();
    logger.info(
      {
        service: "app",
        host: config.host,
        port: config.port,
        marketSource: "coinbase",
        marketPollIntervalMs: config.coinbase.pollIntervalMs,
        marketStaleAfterMs: config.coinbase.staleAfterMs,
        chartStreamPollIntervalMs: config.chartStreamPollIntervalMs,
        chartStreamLookaheadMs: config.chartStreamLookaheadMs,
        pinetsAddonEnabled: config.pinetsAddonUrl !== undefined,
        macroRefreshMs: macroConfig.refreshMs,
      },
      "app service listening",
    );
  } catch (error) {
    quoteFeed.stop();
    macroService.stop();
    logger.error(
      {
        service: "app",
        errorName: error instanceof Error ? error.name : "Error",
        errorCode: errorCodeOf(error),
      },
      "app service failed to start",
    );
    await app.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exitCode = 1;
  }
}

await main();
