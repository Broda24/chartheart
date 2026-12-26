import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresQuantStrategyStore,
  runMigrations,
  type DatabaseClient,
  type DatabasePool,
} from "@chartheart/db";
import {
  backtestRequestSchema,
  computeBacktestRequestHash,
  computeBacktestSnapshotIdentity,
  computeQuantPlanHash,
  type BacktestRequest,
} from "@chartheart/shared";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;
const NOW = "2026-12-26T10:00:00.000Z";
const OPERATOR = "operator-strategy@example.test";
const THREAD_FIXED = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const CODE = `//@version=6
strategy("Integration", overlay=true)
plot(close)`;

function sampleRequest(ids: {
  planId: string;
  approvalId: string;
  backtestId: string;
  runId: string;
  threadId: string;
}): BacktestRequest {
  const bars = [
    {
      timestampMs: 1_798_000_000_000,
      open: "100.00",
      high: "102.00",
      low: "99.00",
      close: "101.00",
      volume: "10",
    },
    {
      timestampMs: 1_798_003_600_000,
      open: "101.00",
      high: "103.00",
      low: "100.00",
      close: "102.50",
      volume: "12",
    },
  ];
  const meta = {
    symbol: "BTC-USD",
    timeframe: "1h",
    rangePreset: "1M",
    source: "coinbase",
    sourceLabel: "Coinbase",
    venue: "Coinbase",
    precision: 2,
    currency: "USD",
    tickSize: "0.01",
    delayTier: "real-time",
    asOf: "2026-12-26T10:00:00.000Z",
    fetchedAt: "2026-12-26T10:00:01.000Z",
    dataOrigin: "provider",
    demoLabel: null,
    bars,
  };
  const identity = computeBacktestSnapshotIdentity(meta);
  const snapshot = {
    snapshotId: identity.snapshotId,
    snapshotHash: identity.snapshotHash,
    ...meta,
    barCount: bars.length,
    earliestTimestampMs: bars[0]!.timestampMs,
    latestTimestampMs: bars[1]!.timestampMs,
  };
  const parameters = { fast: 9 };
  const costModel = {
    commissionType: "percent" as const,
    commissionPercent: 0.1,
    slippageTicks: 1,
  };
  const initialCapital = "10000";
  const planHash = computeQuantPlanHash({
    code: CODE,
    symbol: "BTC-USD",
    timeframe: "1h",
    rangePreset: "1M",
    snapshotId: snapshot.snapshotId,
    snapshotHash: snapshot.snapshotHash,
    parameters,
    costModel,
    initialCapital,
  });
  return backtestRequestSchema.parse({
    schemaVersion: 1,
    backtestId: ids.backtestId,
    approvalId: ids.approvalId,
    planId: ids.planId,
    runId: ids.runId,
    threadId: ids.threadId,
    planHash,
    code: CODE,
    parameters,
    symbol: "BTC-USD",
    timeframe: "1h",
    rangePreset: "1M",
    initialCapital,
    costModel,
    snapshot,
  });
}

describe.skipIf(databaseUrl === undefined)(
  "Postgres Quant strategy, approval and backtest store integration",
  () => {
    let pool: DatabasePool;
    let lockPool: DatabasePool;
    let lockClient: DatabaseClient;

    beforeAll(async () => {
      if (databaseUrl === undefined) {
        return;
      }
      lockPool = createDatabasePool(databaseUrl, { max: 1 });
      lockClient = await lockPool.connect();
      await lockClient.query("SELECT pg_advisory_lock(20261225, 25)");
      pool = createDatabasePool(databaseUrl, { max: 4 });
      await runMigrations(pool);
    });

    afterAll(async () => {
      await pool?.end();
      if (lockClient !== undefined) {
        await lockClient.query("SELECT pg_advisory_unlock(20261225, 25)");
        lockClient.release();
      }
      await lockPool?.end();
    });

    beforeEach(async () => {
      if (databaseUrl === undefined) {
        return;
      }
      await pool.query(
        "TRUNCATE quant_messages, quant_threads, admin_users CASCADE",
      );
      await pool.query(
        `INSERT INTO admin_users (id, email, password_hash, password_updated_at, created_at)
         VALUES (1, $1, 'synthetic-hash', $2, $2)`,
        [OPERATOR, NOW],
      );
      await pool.query(
        `INSERT INTO quant_threads (id, operator_email, title, created_at, updated_at, updated_by)
         VALUES ($1, $2, 'Thread', $3, $3, 'test')`,
        [THREAD_FIXED, OPERATOR, NOW],
      );
    });

    it("persists plans, enforces one-time bound approvals and transitions backtests", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const store = createPostgresQuantStrategyStore(pool);
      const ids = {
        planId: randomUUID(),
        approvalId: randomUUID(),
        backtestId: randomUUID(),
        runId: randomUUID(),
        threadId: THREAD_FIXED,
      };
      const request = sampleRequest(ids);
      const sessionHash = "e".repeat(64);
      const argsHash = "b".repeat(64);
      await store.createPlanWithApproval({
        plan: {
          id: ids.planId,
          runId: ids.runId,
          threadId: ids.threadId,
          operatorEmail: "operator-strategy@example.test",
          sessionHash,
          toolCallId: "call_1",
          toolName: "pine_draft",
          title: "Integration strategy",
          summary: "Integration summary.",
          code: CODE,
          symbol: "BTC-USD",
          timeframe: "1h",
          rangePreset: "1M",
          planHash: request.planHash,
          argsHash,
          parameters: request.parameters,
          costModel: request.costModel,
          initialCapital: request.initialCapital,
          snapshot: request.snapshot,
          createdAt: NOW,
          createdBy: "admin:operator-strategy@example.test",
        },
        approval: {
          id: ids.approvalId,
          planId: ids.planId,
          operatorEmail: "operator-strategy@example.test",
          sessionHash,
          threadId: ids.threadId,
          runId: ids.runId,
          toolCallId: "call_1",
          toolName: "pine_draft",
          planHash: request.planHash,
          argsHash,
          createdAt: NOW,
          expiresAt: "2026-12-26T10:10:00.000Z",
        },
      });
      expect((await store.getPlan(ids.planId))?.snapshot.bars).toHaveLength(2);
      expect((await store.getApproval(ids.approvalId))?.status).toBe("pending");
      expect(
        await store.listApprovalsForThread(
          "operator-strategy@example.test",
          ids.threadId,
        ),
      ).toHaveLength(1);
      expect(
        await store.listBacktestsForThread(
          "operator-strategy@example.test",
          ids.threadId,
        ),
      ).toEqual([]);

      const binding = {
        id: ids.approvalId,
        operatorEmail: "operator-strategy@example.test",
        sessionHash,
        planHash: request.planHash,
        argsHash,
        runId: ids.runId,
        toolCallId: "call_1",
        decidedBy: "admin:operator-strategy@example.test",
      };
      expect(
        await store.decideApproval({
          ...binding,
          now: "2026-12-26T10:00:01.000Z",
          decision: "approved",
          sessionHash: "f".repeat(64),
        }),
      ).toBeNull();
      expect(
        await store.decideApproval({
          ...binding,
          now: "2026-12-26T10:11:00.000Z",
          decision: "approved",
        }),
      ).toBeNull();
      expect(
        await store.expireApproval(ids.approvalId, "2026-12-26T10:11:00.000Z"),
      ).toMatchObject({ status: "expired" });

      const idsTwo = {
        planId: randomUUID(),
        approvalId: randomUUID(),
        backtestId: randomUUID(),
        runId: randomUUID(),
        threadId: THREAD_FIXED,
      };
      const requestTwo = sampleRequest(idsTwo);
      await store.createPlanWithApproval({
        plan: {
          id: idsTwo.planId,
          runId: idsTwo.runId,
          threadId: idsTwo.threadId,
          operatorEmail: "operator-strategy@example.test",
          sessionHash,
          toolCallId: "call_2",
          toolName: "pine_draft",
          title: "Integration strategy 2",
          summary: "Integration summary.",
          code: CODE,
          symbol: "BTC-USD",
          timeframe: "1h",
          rangePreset: "1M",
          planHash: requestTwo.planHash,
          argsHash,
          parameters: requestTwo.parameters,
          costModel: requestTwo.costModel,
          initialCapital: requestTwo.initialCapital,
          snapshot: requestTwo.snapshot,
          createdAt: NOW,
          createdBy: "admin:operator-strategy@example.test",
        },
        approval: {
          id: idsTwo.approvalId,
          planId: idsTwo.planId,
          operatorEmail: "operator-strategy@example.test",
          sessionHash,
          threadId: idsTwo.threadId,
          runId: idsTwo.runId,
          toolCallId: "call_2",
          toolName: "pine_draft",
          planHash: requestTwo.planHash,
          argsHash,
          createdAt: NOW,
          expiresAt: "2026-12-26T10:10:00.000Z",
        },
      });
      const approved = await store.approveWithBacktest({
        id: idsTwo.approvalId,
        operatorEmail: "operator-strategy@example.test",
        sessionHash,
        planHash: requestTwo.planHash,
        argsHash,
        runId: idsTwo.runId,
        toolCallId: "call_2",
        now: "2026-12-26T10:00:02.000Z",
        decidedBy: "admin:operator-strategy@example.test",
        backtest: {
          id: idsTwo.backtestId,
          planId: idsTwo.planId,
          approvalId: idsTwo.approvalId,
          runId: idsTwo.runId,
          threadId: idsTwo.threadId,
          operatorEmail: "operator-strategy@example.test",
          requestHash: computeBacktestRequestHash(requestTwo),
          request: requestTwo,
          createdAt: "2026-12-26T10:00:02.000Z",
        },
      });
      expect(approved?.approval.status).toBe("approved");
      expect(approved?.approval.backtestId).toBe(idsTwo.backtestId);
      expect(approved?.backtest.status).toBe("queued");
      expect(approved?.backtest.snapshot).toEqual(
        expect.objectContaining({
          snapshotHash: requestTwo.snapshot.snapshotHash,
          barCount: 2,
        }),
      );
      expect(
        await store.approveWithBacktest({
          id: idsTwo.approvalId,
          operatorEmail: "operator-strategy@example.test",
          sessionHash,
          planHash: requestTwo.planHash,
          argsHash,
          runId: idsTwo.runId,
          toolCallId: "call_2",
          now: "2026-12-26T10:00:03.000Z",
          decidedBy: "admin:operator-strategy@example.test",
          backtest: {
            id: randomUUID(),
            planId: idsTwo.planId,
            approvalId: idsTwo.approvalId,
            runId: idsTwo.runId,
            threadId: idsTwo.threadId,
            operatorEmail: "operator-strategy@example.test",
            requestHash: computeBacktestRequestHash(requestTwo),
            request: requestTwo,
            createdAt: "2026-12-26T10:00:03.000Z",
          },
        }),
      ).toBeNull();
      const running = await store.markBacktestRunning({
        backtestId: idsTwo.backtestId,
        approvalId: idsTwo.approvalId,
        now: "2026-12-26T10:00:04.000Z",
      });
      expect(running?.approval.status).toBe("consumed");
      expect(running?.approval.consumedAt).toBe("2026-12-26T10:00:04.000Z");
      expect(running?.backtest.status).toBe("running");
      const failed = await store.markBacktestFailed({
        backtestId: idsTwo.backtestId,
        approvalId: idsTwo.approvalId,
        errorCode: "script_error",
        errorMessage: "Pine failed.",
        now: "2026-12-26T10:00:05.000Z",
      });
      expect(failed?.status).toBe("failed");
      expect(failed?.errorCode).toBe("script_error");
      const approvalAfterFailure = await store.getApproval(idsTwo.approvalId);
      expect(approvalAfterFailure?.status).toBe("failed");
      expect(approvalAfterFailure?.failureCode).toBe("script_error");
      const listed = await store.listBacktestsForThread(
        "operator-strategy@example.test",
        idsTwo.threadId,
      );
      expect(listed[0]?.status).toBe("failed");
      expect(listed[0]?.errorCode).toBe("script_error");
      expect(listed[0]?.errorMessage).toBe("Pine failed.");
    });
  },
);

