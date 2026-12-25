import { describe, expect, it } from "vitest";
import { MIGRATIONS, planMigrations } from "@chartheart/db";

describe("expand/contract migration plan", () => {
  it("publishes ordered, unique expand and contract migrations", () => {
    const ids = MIGRATIONS.map((migration) => migration.id);
    expect(ids).toEqual([...ids].sort((left, right) => left.localeCompare(right)));
    expect(new Set(ids).size).toBe(ids.length);
    expect(MIGRATIONS.some((migration) => migration.phase === "expand")).toBe(true);
    expect(MIGRATIONS.some((migration) => migration.phase === "contract")).toBe(true);
    for (const migration of MIGRATIONS) {
      expect(migration.sql.trim().length).toBeGreaterThan(0);
    }
  });

  it("keeps each migration idempotent when its SQL is applied directly", () => {
    const expand = MIGRATIONS.find((migration) => migration.id === "0001_expand_baseline");
    const contract = MIGRATIONS.find((migration) => migration.id === "0002_contract_baseline");

    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS jobs/);
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS worker_heartbeats/);
    expect(expand?.sql).toMatch(/CREATE INDEX IF NOT EXISTS/);
    expect(contract?.sql).toMatch(/pg_constraint/);
    expect(contract?.sql).toMatch(/ADD CONSTRAINT jobs_status_check/);
  });

  it("creates the single-admin, hashed-session and login-throttle tables", () => {
    const authExpand = MIGRATIONS.find((migration) => migration.id === "0003_expand_auth");
    const authContract = MIGRATIONS.find((migration) => migration.id === "0004_contract_auth");

    expect(authExpand?.phase).toBe("expand");
    expect(authExpand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS admin_users/);
    expect(authExpand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS sessions/);
    expect(authExpand?.sql).toMatch(/token_hash text NOT NULL UNIQUE/);
    expect(authExpand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS login_throttles/);
    expect(authContract?.phase).toBe("contract");
    expect(authContract?.sql).toMatch(/admin_users_singleton_check/);
    expect(authContract?.sql).toMatch(/sessions_expiry_check/);
    expect(authContract?.sql).toMatch(/login_throttles_attempts_check/);
  });

  it("plans only migrations that are not yet recorded", () => {
    const allIds = MIGRATIONS.map((migration) => migration.id);
    expect(planMigrations(new Set()).map((migration) => migration.id)).toEqual(allIds);
    expect(
      planMigrations(new Set(allIds.filter((id) => id !== "0002_contract_baseline"))).map(
        (migration) => migration.id,
      ),
    ).toEqual(["0002_contract_baseline"]);
    expect(planMigrations(new Set(allIds))).toEqual([]);
  });
});
