import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresMacroCacheStore,
  runMigrations,
  type DatabasePool,
} from "@chartheart/db";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;

describe.skipIf(databaseUrl === undefined)("Postgres macro cache store", () => {
  let pool: DatabasePool;

  beforeAll(async () => {
    if (databaseUrl === undefined) {
      return;
    }
    pool = createDatabasePool(databaseUrl, { max: 2 });
    await runMigrations(pool);
  });

  afterAll(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    if (databaseUrl === undefined) {
      return;
    }
    await pool.query("DELETE FROM macro_cache");
  });

  it("stores and retrieves validated JSON macro payloads idempotently", async () => {
    if (databaseUrl === undefined) {
      return;
    }
    const store = createPostgresMacroCacheStore(pool);
    await store.set({
      key: "treasury",
      payload: { values: { yield_curve_2s10s: { rawValue: "0.42" } }, releases: [] },
      fetchedAt: "2026-12-24T10:00:00.000Z",
    });
    const first = await store.get("treasury");
    expect(first).toEqual({
      key: "treasury",
      payload: { values: { yield_curve_2s10s: { rawValue: "0.42" } }, releases: [] },
      fetchedAt: "2026-12-24T10:00:00.000Z",
    });
    await store.set({
      key: "treasury",
      payload: { values: { yield_curve_2s10s: { rawValue: "0.5" } }, releases: [] },
      fetchedAt: "2026-12-24T11:00:00.000Z",
    });
    const updated = await store.get("treasury");
    expect(updated?.fetchedAt).toBe("2026-12-24T11:00:00.000Z");
    expect(updated?.payload).toEqual({
      values: { yield_curve_2s10s: { rawValue: "0.5" } },
      releases: [],
    });
    expect(await store.get("missing")).toBeNull();
  });
});
