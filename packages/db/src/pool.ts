import { setTimeout as delay } from "node:timers/promises";
import { Pool, type PoolClient } from "pg";

export interface DatabasePoolOptions {
  readonly max?: number;
  readonly connectionTimeoutMillis?: number;
  readonly idleTimeoutMillis?: number;
}

export type DatabasePool = ReturnType<typeof createDatabasePool>;
export type DatabaseClient = PoolClient;

export function createDatabasePool(
  connectionString: string,
  options: DatabasePoolOptions = {},
): Pool {
  return new Pool({
    connectionString,
    max: options.max ?? 5,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 5_000,
    idleTimeoutMillis: options.idleTimeoutMillis ?? 10_000,
    application_name: "chartheart",
  });
}

export async function pingDatabase(pool: Pool): Promise<void> {
  await pool.query("SELECT 1");
}

export interface WaitForDatabaseOptions {
  readonly attempts?: number;
  readonly delayMs?: number;
}

export async function waitForDatabase(
  pool: Pool,
  options: WaitForDatabaseOptions = {},
): Promise<void> {
  const attempts = options.attempts ?? 30;
  const delayMs = options.delayMs ?? 1_000;
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await pingDatabase(pool);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        await delay(delayMs);
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Database did not become reachable");
}
