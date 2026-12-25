import type { Pool } from "pg";

export interface WatchlistRecord {
  readonly symbol: string;
  readonly addedAt: string;
  readonly addedBy: string;
}

export interface AddWatchlistSymbolInput {
  readonly symbol: string;
  readonly addedAt: string;
  readonly addedBy: string;
}

export interface WatchlistStore {
  listSymbols(): Promise<readonly WatchlistRecord[]>;
  addSymbol(input: AddWatchlistSymbolInput): Promise<"created" | "existing">;
  removeSymbol(symbol: string): Promise<boolean>;
}

interface WatchlistRow {
  symbol: string;
  added_at: Date | string;
  added_by: string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRow(row: WatchlistRow): WatchlistRecord {
  return {
    symbol: row.symbol,
    addedAt: toIso(row.added_at),
    addedBy: row.added_by,
  };
}

export function createPostgresWatchlistStore(pool: Pool): WatchlistStore {
  return {
    async listSymbols(): Promise<readonly WatchlistRecord[]> {
      const result = await pool.query<WatchlistRow>(
        `SELECT symbol, added_at, added_by
         FROM watchlist_symbols
         ORDER BY added_at ASC, symbol ASC`,
      );
      return result.rows.map(mapRow);
    },

    async addSymbol(input: AddWatchlistSymbolInput): Promise<"created" | "existing"> {
      const result = await pool.query<{ symbol: string }>(
        `INSERT INTO watchlist_symbols (symbol, added_at, added_by)
         VALUES ($1, $2, $3)
         ON CONFLICT (symbol) DO NOTHING
         RETURNING symbol`,
        [input.symbol, input.addedAt, input.addedBy],
      );
      return result.rowCount === 1 ? "created" : "existing";
    },

    async removeSymbol(symbol: string): Promise<boolean> {
      const result = await pool.query(
        "DELETE FROM watchlist_symbols WHERE symbol = $1",
        [symbol],
      );
      return (result.rowCount ?? 0) > 0;
    },
  };
}
