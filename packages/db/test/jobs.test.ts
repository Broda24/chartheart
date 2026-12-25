import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { enqueueJob } from "@chartheart/db";

function failIfQueried(): Pool {
  const query = () => {
    throw new Error("database must not be queried for invalid input");
  };
  return { query } as unknown as Pool;
}

describe("job enqueue boundary validation", () => {
  it("rejects unknown job types and invalid payloads before touching Postgres", async () => {
    await expect(
      enqueueJob(failIfQueried(), { type: "unknown", payload: {} }),
    ).rejects.toThrow();
    await expect(
      enqueueJob(failIfQueried(), { type: "smoke", payload: { message: "" } }),
    ).rejects.toThrow();
    await expect(
      enqueueJob(failIfQueried(), { type: "smoke", payload: { message: "ok", extra: true } }),
    ).rejects.toThrow();
    await expect(
      enqueueJob(failIfQueried(), {
        type: "smoke",
        payload: { message: "ok" },
        maxAttempts: 0,
      }),
    ).rejects.toThrow();
  });
});
