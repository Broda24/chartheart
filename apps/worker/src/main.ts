import { hostname } from "node:os";
import process from "node:process";
import {
  clearWorkerHeartbeat,
  createDatabasePool,
  createPostgresAuditStore,
  createPostgresControlStore,
  createPostgresQuantStrategyStore,
  recordWorkerHeartbeat,
  runAuditRetention,
  runMigrations,
  waitForDatabase,
} from "@chartheart/db";
import { createLogger, parseWorkerConfig } from "@chartheart/shared";
import type { Logger } from "@chartheart/shared";
import {
  SpoolBacktestClient,
  createBacktestJobHandler,
} from "./backtest.js";
import { createJobHandlers } from "./handlers.js";
import { createPgWorkerQueue } from "./queue.js";
import { createAuditRetentionScheduler } from "./retention.js";
import { createWorkerRuntime } from "./runtime.js";

function formatConfigError(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "issues" in error &&
    Array.isArray((error as { issues?: unknown }).issues)
  ) {
    const issues = (
      error as { issues: Array<{ path?: Array<string | number>; message?: string }> }
    ).issues;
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
  try {
    config = parseWorkerConfig(process.env, { workerId: hostname() || "worker" });
  } catch (error) {
    process.stderr.write(`Invalid worker configuration: ${formatConfigError(error)}\n`);
    process.exitCode = 1;
    return;
  }

  const logger: Logger = createLogger({ level: config.logLevel });
  const pool = createDatabasePool(config.databaseUrl);
  pool.on("error", (error) => {
    logger.error(
      {
        service: "worker",
        errorName: error.name,
        errorCode: errorCodeOf(error),
      },
      "database pool error",
    );
  });
  const queue = createPgWorkerQueue(pool);
  const auditStore = createPostgresAuditStore(pool);
  const controlStore = createPostgresControlStore(pool);
  const quantStrategyStore = createPostgresQuantStrategyStore(pool);
  const clock = () => new Date();
  const spool = new SpoolBacktestClient({
    spoolDir: config.backtestSpoolDir,
    timeoutMs: config.backtestTimeoutMs,
  });
  const handlers = createJobHandlers({
    backtest_run: createBacktestJobHandler({
      store: quantStrategyStore,
      spool,
      auditStore,
      logger,
      clock,
      isKillSwitchPaused: () => controlStore.isKillSwitchPaused(),
    }),
  });
  const retention = createAuditRetentionScheduler({
    run: () =>
      runAuditRetention(pool, {
        days: config.auditRetentionDays,
        now: clock(),
        actor: `worker:${config.workerId}`,
        auditStore,
      }),
    intervalMs: config.auditRetentionIntervalMs,
    logger,
  });
  const runtime = createWorkerRuntime({
    queue,
    workerId: config.workerId,
    pollIntervalMs: config.pollIntervalMs,
    heartbeatIntervalMs: config.heartbeatIntervalMs,
    logger,
    handlers,
    isPaused: () => controlStore.isKillSwitchPaused(),
    heartbeat: async () => {
      await recordWorkerHeartbeat(pool, config.workerId, {
        pid: process.pid,
        pollIntervalMs: config.pollIntervalMs,
        heartbeatIntervalMs: config.heartbeatIntervalMs,
      });
    },
    clearHeartbeat: async () => {
      await clearWorkerHeartbeat(pool, config.workerId);
    },
  });

  let shuttingDown = false;
  let started = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ service: "worker", workerId: config.workerId, signal }, "stopping worker");
    const forceExit = setTimeout(() => {
      logger.error({ service: "worker" }, "graceful shutdown timed out");
      process.exit(1);
    }, 10_000);
    forceExit.unref();
    try {
      retention.stop();
      if (started) {
        await runtime.stop();
      }
      await pool.end();
      logger.info({ service: "worker", workerId: config.workerId }, "worker stopped");
    } catch (error) {
      logger.error(
        {
          service: "worker",
          errorName: error instanceof Error ? error.name : "Error",
          errorCode: errorCodeOf(error),
        },
        "worker shutdown failed",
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
    await runtime.start();
    started = true;
    retention.start();
    logger.info(
      {
        service: "worker",
        workerId: config.workerId,
        pollIntervalMs: config.pollIntervalMs,
        backtestSpoolDir: config.backtestSpoolDir,
        backtestTimeoutMs: config.backtestTimeoutMs,
        auditRetentionDays: config.auditRetentionDays,
        auditRetentionIntervalMs: config.auditRetentionIntervalMs,
      },
      "worker started",
    );
  } catch (error) {
    logger.error(
      {
        service: "worker",
        errorName: error instanceof Error ? error.name : "Error",
        errorCode: errorCodeOf(error),
      },
      "worker failed to start",
    );
    if (started) {
      await runtime.stop().catch(() => undefined);
    }
    await pool.end().catch(() => undefined);
    process.exitCode = 1;
  }
}

await main();
