import type { Pool } from "pg";

export interface MacroCacheEntry {
  readonly key: string;
  readonly payload: unknown;
  readonly fetchedAt: string;
}

export interface MacroCacheStore {
  get(key: string): Promise<MacroCacheEntry | null>;
  set(entry: MacroCacheEntry): Promise<void>;
}

interface MacroCacheRow {
  key: string;
  payload: unknown;
  fetched_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * Postgres-backed cache for validated macro source payloads. Payloads are
 * validated again by the server on read before they are ever displayed.
 */
export function createPostgresMacroCacheStore(pool: Pool): MacroCacheStore {
  return {
    async get(key: string): Promise<MacroCacheEntry | null> {
      const result = await pool.query<MacroCacheRow>(
        `SELECT key, payload, fetched_at
         FROM macro_cache
         WHERE key = $1`,
        [key],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return null;
      }
      return {
        key: row.key,
        payload: row.payload,
        fetchedAt: toIso(row.fetched_at),
      };
    },

    async set(entry: MacroCacheEntry): Promise<void> {
      await pool.query(
        `INSERT INTO macro_cache (key, payload, fetched_at, updated_at)
         VALUES ($1, $2::jsonb, $3, $4)
         ON CONFLICT (key)
         DO UPDATE SET
           payload = EXCLUDED.payload,
           fetched_at = EXCLUDED.fetched_at,
           updated_at = EXCLUDED.updated_at`,
        [entry.key, JSON.stringify(entry.payload), entry.fetchedAt, entry.fetchedAt],
      );
    },
  };
}
