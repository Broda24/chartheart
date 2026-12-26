import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresAuditStore,
  createPostgresQuantDailyBriefStore,
  runMigrations,
  type DatabaseClient,
  type DatabasePool,
} from "@chartheart/db";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;
const SNAPSHOT_HASH = "c".repeat(64);
const NOW = "2026-12-25T10:00:00.000Z";
const REPLACED_AT = "2026-12-25T10:05:00.000Z";

function saveInput(overrides: Record<string, unknown> = {}) {
  return {
    snapshotHash: SNAPSHOT_HASH,
    runId: randomUUID(),
    snapshot: {
      snapshotHash: SNAPSHOT_HASH,
      snapshotId: `sha256:${SNAPSHOT_HASH}`,
    },
    provider: "openai_compatible",
    providerLabel: "OpenAI-compatible",
    model: "chartheart-cloud-model",
    mode: "auto",
    local: false,
    status: "ready" as const,
    title: "Market Pulse Daily Brief",
    markdown: "# AI Daily Brief\n\nScore 60 [C1].",
    citations: [
      {
        id: "C1",
        sourceId: "treasury",
        sourceLabel: "US Treasury",
        url: null,
        asOf: "2026-12-24T00:00:00.000Z",
        freshness: "stale",
        gap: null,
      },
    ],
    gaps: [
      {
        code: "source_unavailable",
        sourceId: "us_equity_market_data",
        message: "Realized volatility unavailable.",
      },
    ],
    toolCalls: [
      {
        toolName: "macro_regime",
        status: "success",
        durationMs: 5,
        citationCount: 1,
        gapCount: 1,
      },
      {
        toolName: "market_snapshot",
        status: "success",
        durationMs: 6,
        citationCount: 1,
        gapCount: 1,
      },
    ],
    durationMs: 42,
    inputTokens: 12,
    outputTokens: 8,
    now: NOW,
    updatedBy: "admin:operator@example.test",
    ...overrides,
  };
}

describe.skipIf(databaseUrl === undefined)(
  "Postgres AI Daily Brief store integration",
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
      await lockClient.query("SELECT pg_advisory_lock(20261225, 42)");
      pool = createDatabasePool(databaseUrl, { max: 4 });
      await runMigrations(pool);
    });

    afterAll(async () => {
      await pool?.end();
      if (lockClient !== undefined) {
        await lockClient.query("SELECT pg_advisory_unlock(20261225, 42)");
        lockClient.release();
      }
      await lockPool?.end();
    });

    beforeEach(async () => {
      if (databaseUrl === undefined) {
        return;
      }
      await pool.query("DELETE FROM quant_daily_briefs");
    });

    it("persists one active brief per snapshot hash and replaces it deterministically with revision history", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const store = createPostgresQuantDailyBriefStore(pool);
      expect(await store.getBySnapshotHash(SNAPSHOT_HASH)).toBeNull();

      const firstInput = saveInput();
      const first = await store.save(firstInput);
      expect(first.outcome).toBe("created");
      expect(first.record).toMatchObject({
        snapshotHash: SNAPSHOT_HASH,
        runId: firstInput.runId,
        revision: 1,
        provider: "openai_compatible",
        providerLabel: "OpenAI-compatible",
        model: "chartheart-cloud-model",
        mode: "auto",
        local: false,
        status: "ready",
        createdAt: NOW,
        updatedAt: NOW,
        replacedAt: null,
        updatedBy: "admin:operator@example.test",
      });
      expect(await store.getBySnapshotHash(SNAPSHOT_HASH)).toEqual(
        first.record,
      );
      expect(await store.getBySnapshotHash("d".repeat(64))).toBeNull();

      const secondInput = saveInput({
        now: REPLACED_AT,
        title: "Replaced Daily Brief",
        markdown: "# AI Daily Brief\n\nReplaced 60 [C1].",
      });
      const second = await store.save(secondInput);
      expect(second.outcome).toBe("replaced");
      expect(second.record).toMatchObject({
        snapshotHash: SNAPSHOT_HASH,
        runId: secondInput.runId,
        revision: 2,
        title: "Replaced Daily Brief",
        createdAt: NOW,
        updatedAt: REPLACED_AT,
        replacedAt: REPLACED_AT,
      });
      expect(second.record.runId).not.toBe(first.record.runId);

      const rows = await pool.query<{ count: string; revision: number }>(
        "SELECT count(*)::text AS count, min(revision) AS revision FROM quant_daily_briefs",
      );
      expect(rows.rows[0]).toEqual({ count: "1", revision: 2 });

      const stored = await store.getBySnapshotHash(SNAPSHOT_HASH);
      expect(stored).toEqual(second.record);
      expect(stored?.citations).toEqual(saveInput().citations);
      expect(stored?.gaps).toEqual(saveInput().gaps);
      expect(stored?.toolCalls).toEqual(saveInput().toolCalls);

      const auditStore = createPostgresAuditStore(pool);
      await auditStore.append({
        actor: "admin:operator@example.test",
        action: "quant.daily_brief.completed",
        provider: "openai_compatible",
        outcome: "replaced",
        occurredAt: REPLACED_AT,
        metadata: {
          runId: secondInput.runId,
          snapshotHash: SNAPSHOT_HASH,
          revision: 2,
          model: "chartheart-cloud-model",
          mode: "auto",
          status: "completed",
          durationMs: 42,
          citationCount: 1,
          gapCount: 1,
          markdownChars: secondInput.markdown.length,
        },
      });
      const auditRows = await pool.query<{ action: string; outcome: string }>(
        "SELECT action, outcome FROM audit_events WHERE action = 'quant.daily_brief.completed' ORDER BY occurred_at DESC LIMIT 1",
      );
      expect(auditRows.rows[0]).toEqual({
        action: "quant.daily_brief.completed",
        outcome: "replaced",
      });
    });

    it("enforces snapshot hash and content constraints in Postgres", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const store = createPostgresQuantDailyBriefStore(pool);
      await expect(
        store.save(saveInput({ snapshotHash: "not-a-sha256" })),
      ).rejects.toThrow();
      await expect(
        store.save(saveInput({ markdown: "x".repeat(16_001) })),
      ).rejects.toThrow();
      await expect(
        store.save(saveInput({ mode: "fallback" })),
      ).rejects.toThrow();
    });
  },
);
