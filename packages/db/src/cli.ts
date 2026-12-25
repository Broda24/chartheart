#!/usr/bin/env node
import process from "node:process";
import { pathToFileURL } from "node:url";
import type { Pool } from "pg";
import { loadVaultKeyring, parseDatabaseUrl, VaultLockedError } from "@chartheart/shared";
import {
  createDatabasePool,
  createPostgresAuditStore,
  enqueueJob,
  getJob,
  getWorkerHealth,
  resetAdminPassword,
  rotateVaultSecrets,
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
  reset-password                        Reset the Admin password (stdin or CHARTHEART_NEW_ADMIN_PASSWORD)
  rotate-secrets                        Re-encrypt all vault rows with the active key version (CHARTHEART_VAULT_KEY_FILE)
`;

export interface CliWriter {
  write(chunk: string): unknown;
}

export interface CliIo {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdin: AsyncIterable<string | Uint8Array>;
  readonly stdout: CliWriter;
  readonly stderr: CliWriter;
  readonly isStdinTty: boolean;
}

function defaultIo(): CliIo {
  return {
    env: process.env,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    isStdinTty: process.stdin.isTTY === true,
  };
}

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

async function readStdinText(stdin: AsyncIterable<string | Uint8Array>): Promise<string> {
  let text = "";
  for await (const chunk of stdin) {
    text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
  }
  return text;
}

async function resolveNewPassword(args: readonly string[], io: CliIo): Promise<string> {
  if (args.length > 0) {
    throw new Error(
      "reset-password does not accept arguments; provide the password via stdin or CHARTHEART_NEW_ADMIN_PASSWORD",
    );
  }
  const fromEnv = io.env.CHARTHEART_NEW_ADMIN_PASSWORD;
  if (fromEnv !== undefined) {
    if (fromEnv.length === 0) {
      throw new Error("CHARTHEART_NEW_ADMIN_PASSWORD must not be empty");
    }
    return fromEnv;
  }
  if (io.isStdinTty) {
    throw new Error(
      "Provide the new password via stdin (pipe) or CHARTHEART_NEW_ADMIN_PASSWORD",
    );
  }
  const input = await readStdinText(io.stdin);
  const password = input.replace(/\r?\n$/, "");
  if (password.length === 0) {
    throw new Error(
      "New password must be provided via stdin or CHARTHEART_NEW_ADMIN_PASSWORD",
    );
  }
  return password;
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = defaultIo(),
): Promise<number> {
  const [command, ...args] = argv;

  if (command === undefined || command === "--help" || command === "-h") {
    io.stdout.write(USAGE);
    return command === undefined ? 2 : 0;
  }

  let exitCode = 0;
  let pool: Pool | undefined;

  try {
    pool = createDatabasePool(parseDatabaseUrl(io.env));

    switch (command) {
      case "migrate": {
        const result = await runMigrations(pool);
        io.stdout.write(`${JSON.stringify(result)}\n`);
        break;
      }
      case "enqueue": {
        const type = args[0];
        if (type === undefined) {
          throw new Error("enqueue requires a job type");
        }
        const payload = parsePayload(args[1]);
        const job = await enqueueJob(pool, { type, payload });
        io.stdout.write(`${JSON.stringify(job)}\n`);
        break;
      }
      case "job": {
        const id = args[0];
        if (id === undefined) {
          throw new Error("job requires a job id");
        }
        const job = await getJob(pool, id);
        if (job === null) {
          io.stderr.write("Job not found\n");
          exitCode = 1;
        } else {
          io.stdout.write(`${JSON.stringify(job)}\n`);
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
        io.stdout.write(`${JSON.stringify(job)}\n`);
        if (job.status !== "succeeded") {
          exitCode = 1;
        }
        break;
      }
      case "worker-health": {
        const fallbackTtl =
          parsePositiveInteger(io.env.WORKER_HEARTBEAT_TTL_MS, "WORKER_HEARTBEAT_TTL_MS") ??
          DEFAULT_TTL_MS;
        const ttlMs = parseIntegerFlag(args, "--ttl-ms", fallbackTtl);
        const health = await getWorkerHealth(pool, ttlMs);
        io.stdout.write(`${JSON.stringify(health)}\n`);
        if (!health.healthy) {
          exitCode = 1;
        }
        break;
      }
      case "reset-password": {
        const newPassword = await resolveNewPassword(args, io);
        const result = await resetAdminPassword(pool, newPassword);
        io.stdout.write(`${JSON.stringify(result)}\n`);
        break;
      }
      case "rotate-secrets": {
        if (args.length > 0) {
          throw new Error("rotate-secrets does not accept arguments");
        }
        let keyring;
        try {
          keyring = loadVaultKeyring(io.env.CHARTHEART_VAULT_KEY_FILE);
        } catch (error) {
          if (error instanceof VaultLockedError) {
            try {
              const audit = createPostgresAuditStore(pool);
              await audit.append({
                actor: "cli",
                action: "vault.locked_denied",
                provider: null,
                outcome: "denied",
                occurredAt: new Date().toISOString(),
                metadata: { reason: error.reason },
              });
            } catch {
              // The database may be unreachable; never echo key material.
            }
          }
          throw error;
        }
        const result = await rotateVaultSecrets(pool, keyring, {
          now: new Date().toISOString(),
          actor: "cli",
        });
        io.stdout.write(`${JSON.stringify(result)}\n`);
        break;
      }
      default:
        throw new Error(`Unknown command: ${command}`);
    }
  } catch (error) {
    io.stderr.write(`${sanitizeMessage(error)}\n`);
    exitCode = 1;
  } finally {
    await pool?.end();
  }

  return exitCode;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  process.exitCode = await runCli(process.argv.slice(2));
}
