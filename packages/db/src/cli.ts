#!/usr/bin/env node
import process from "node:process";
import { parseDatabaseUrl } from "@chartheart/shared";
import {
  createDatabasePool,
  enqueueJob,
  getJob,
  getWorkerHealth,
  runMigrations,
  waitForJob,
} from "./index.js";

const DEFAULT_TTL_MS = 15_000;

const USAGE = `Usage: node packages/db/dist/cli.js <command> [args]

Commands:
  migrate                               Apply pending expand/contract migrations
  enqueue <type> [jsonPayload]          Enqueue a validated job
  job <id>                              Print a job record as JSON
  wait <id> [--timeout-ms N]            Wait for a job to reach succeeded/failed
  worker-health [--ttl-ms N]            Exit 0 when the latest worker heartbeat is fresh
`;

function sanitizeMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/postgres(?:ql)?:\/\/[^@\s]+@/gi, "postgres://[redacted]@");
}

function parseFlagValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function parsePositiveInteger(raw: string | undefined, label: string): number | undefined {
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return parsed;
}

function parseIntegerFlag(args: readonly string[], flag: string, fallback: number): number {
  const raw = parseFlagValue(args, flag);
  return parsePositiveInteger(raw, flag) ?? fallback;
}

function parsePayload(raw: string | undefined): unknown {
  if (raw === undefined) {
    return {};
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new Error("Job payload must be valid JSON");
  }
}

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);

  if (command === undefined || command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return command === undefined ? 2 : 0;
  }

  let exitCode = 0;
  let pool: ReturnType<typeof createDatabasePool> | undefined;

  try {
    pool = createDatabasePool(parseDatabaseUrl(process.env));

    switch (command) {
      case "migrate": {
        const result = await runMigrations(pool);
        process.stdout.write(`${JSON.stringify(result)}\n`);
        break;
      }
      case "enqueue": {
        const type = args[0];
        if (type === undefined) {
          throw new Error("enqueue requires a job type");
        }
        const payload = parsePayload(args[1]);
        const job = await enqueueJob(pool, { type, payload });
        process.stdout.write(`${JSON.stringify(job)}\n`);
        break;
      }
      case "job": {
        const id = args[0];
        if (id === undefined) {
          throw new Error("job requires a job id");
        }
        const job = await getJob(pool, id);
        if (job === null) {
          process.stderr.write("Job not found\n");
          exitCode = 1;
        } else {
          process.stdout.write(`${JSON.stringify(job)}\n`);
        }
        break;
      }
      case "wait": {
        const id = args[0];
        if (id === undefined) {
          throw new Error("wait requires a job id");
        }
        const timeoutMs = parseIntegerFlag(args.slice(1), "--timeout-ms", 15_000);
        const job = await waitForJob(pool, id, { timeoutMs });
        process.stdout.write(`${JSON.stringify(job)}\n`);
        if (job.status !== "succeeded") {
          exitCode = 1;
        }
        break;
      }
      case "worker-health": {
        const fallbackTtl =
          parsePositiveInteger(process.env.WORKER_HEARTBEAT_TTL_MS, "WORKER_HEARTBEAT_TTL_MS") ??
          DEFAULT_TTL_MS;
        const ttlMs = parseIntegerFlag(args, "--ttl-ms", fallbackTtl);
        const health = await getWorkerHealth(pool, ttlMs);
        process.stdout.write(`${JSON.stringify(health)}\n`);
        if (!health.healthy) {
          exitCode = 1;
        }
        break;
      }
      default:
        throw new Error(`Unknown command: ${command}`);
    }
  } catch (error) {
    process.stderr.write(`${sanitizeMessage(error)}\n`);
    exitCode = 1;
  } finally {
    await pool?.end();
  }

  return exitCode;
}

process.exitCode = await main();
