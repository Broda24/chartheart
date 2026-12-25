/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test double for the async WatchlistStore interface */
import type {
  AddWatchlistSymbolInput,
  WatchlistRecord,
  WatchlistStore,
} from "@chartheart/db";

export interface MemoryWatchlistStore extends WatchlistStore {
  snapshot(): readonly WatchlistRecord[];
  seed(symbols: readonly string[]): void;
}

export function createMemoryWatchlistStore(
  initialSymbols: readonly string[] = [],
): MemoryWatchlistStore {
  let records: WatchlistRecord[] = [];
  const seed = (symbols: readonly string[]): void => {
    records = symbols.map((symbol, index) => ({
      symbol,
      addedAt: new Date(Date.UTC(2026, 11, 25, 9, 0, index)).toISOString(),
      addedBy: "admin:operator@example.test",
    }));
  };
  seed(initialSymbols);
  return {
    async listSymbols(): Promise<readonly WatchlistRecord[]> {
      return records.map((record) => ({ ...record }));
    },
    async addSymbol(
      input: AddWatchlistSymbolInput,
    ): Promise<"created" | "existing"> {
      if (records.some((record) => record.symbol === input.symbol)) {
        return "existing";
      }
      records = [
        ...records,
        {
          symbol: input.symbol,
          addedAt: input.addedAt,
          addedBy: input.addedBy,
        },
      ];
      return "created";
    },
    async removeSymbol(symbol: string): Promise<boolean> {
      const next = records.filter((record) => record.symbol !== symbol);
      if (next.length === records.length) {
        return false;
      }
      records = next;
      return true;
    },
    snapshot(): readonly WatchlistRecord[] {
      return records.map((record) => ({ ...record }));
    },
    seed,
  };
}
