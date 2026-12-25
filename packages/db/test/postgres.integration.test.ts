import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import {
  claimNextJob,
  completeJob,
  createDatabasePool,
  enqueueJob,
  failJob,
  getJob,
  getWorkerHealth,
  recordWorkerHeartbeat,
  runMigrations,
  waitForJob,
} from "@chartheart/db";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;

describe.skipIf(databaseUrl === undefined)("Postgres migrations and job queue integration", () => {
  it("migrates idempotently and processes a job end to end with heartbeats", async () => {
    if (databaseUrl === undefined) {
      return;
    }
    const pool: Pool = createDatabasePool(databaseUrl, { max: 4 });

    try {
      const firstMigration = await runMigrations(pool);
      expect(Array.isArray(firstMigration.applied)).toBe(true);
      const secondMigration = await runMigrations(pool);
      expect(secondMigration.applied).toEqual([]);

      const enqueued = await enqueueJob(pool, {
        type: "smoke",
        payload: { message: "integration-smoke" },
      });
      expect(enqueued.status).toBe("queued");
      expect(enqueued.payload).toEqual({ message: "integration-smoke" });

      const claimed = await claimNextJob(pool, "integration-worker");
      expect(claimed?.id).toBe(enqueued.id);
      expect(claimed?.status).toBe("running");
      expect(claimed?.attempts).toBe(1);

      const completed = await completeJob(pool, claimed!, "integration-worker", {
        echoedMessage: "integration-smoke",
        processedBy: "integration-worker",
      });
      expect(completed.status).toBe("succeeded");
      expect(completed.result).toEqual({
        echoedMessage: "integration-smoke",
        processedBy: "integration-worker",
      });

      const waited = await waitForJob(pool, enqueued.id, { timeoutMs: 1_000 });
      expect(waited.status).toBe("succeeded");
      expect((await getJob(pool, enqueued.id))?.id).toBe(enqueued.id);

      const failing = await enqueueJob(pool, {
        type: "smoke",
        payload: { message: "will-fail" },
        maxAttempts: 1,
      });
      const claimedFailure = await claimNextJob(pool, "integration-worker");
      expect(claimedFailure?.id).toBe(failing.id);
      const failed = await failJob(pool, claimedFailure!, "integration-worker", "synthetic failure");
      expect(failed?.status).toBe("failed");
      expect(failed?.lastError).toBe("synthetic failure");

      await recordWorkerHeartbeat(pool, "integration-worker", { pid: 1 });
      const health = await getWorkerHealth(pool, 15_000);
      expect(health.healthy).toBe(true);
      expect(health.lastSeenAt).not.toBeNull();

      const stale = await getWorkerHealth(pool, -1);
      expect(stale.healthy).toBe(false);

      const jobA = await enqueueJob(pool, {
        type: "smoke",
        payload: { message: "skip-locked-a" },
      });
      const jobB = await enqueueJob(pool, {
        type: "smoke",
        payload: { message: "skip-locked-b" },
      });
      const secondPool = createDatabasePool(databaseUrl, { max: 1 });
      try {
        const claimedPair = await Promise.all([
          claimNextJob(pool, "concurrent-worker-a"),
          claimNextJob(secondPool, "concurrent-worker-b"),
        ]);
        const claimedIds = claimedPair
          .map((job) => job?.id)
          .filter((id): id is string => id !== undefined);
        expect(new Set(claimedIds).size).toBe(2);
        expect(new Set(claimedIds)).toEqual(new Set([jobA.id, jobB.id]));
      } finally {
        await secondPool.end();
      }
    } finally {
      await pool.end();
    }
  });
});
