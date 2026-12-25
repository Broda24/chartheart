import { describe, expect, it } from "vitest";
import { MIGRATIONS } from "@chartheart/db";

describe("watchlist expand/contract migrations", () => {
  it("defines ordered idempotent expand and contract migrations for watchlist persistence", () => {
    const expand = MIGRATIONS.find(
      (migration) => migration.id === "0008_expand_watchlist",
    );
    const contract = MIGRATIONS.find(
      (migration) => migration.id === "0009_contract_watchlist",
    );
    expect(expand?.phase).toBe("expand");
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS watchlist_symbols/);
    expect(expand?.sql).toMatch(/symbol text PRIMARY KEY/);
    expect(expand?.sql).toMatch(/added_at timestamptz NOT NULL/);
    expect(expand?.sql).toMatch(/added_by text NOT NULL/);
    expect(expand?.sql).toMatch(/CREATE INDEX IF NOT EXISTS watchlist_symbols_added_at_idx/);
    expect(contract?.phase).toBe("contract");
    expect(contract?.sql).toMatch(/watchlist_symbols_symbol_check/);
    expect(contract?.sql).toMatch(/watchlist_symbols_added_by_check/);
    expect(contract?.sql).toMatch(/IF NOT EXISTS/);
  });
});
