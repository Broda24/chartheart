import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
  createPostgresAuditStore,
  createPostgresQuantChatStore,
  runMigrations,
  type DatabaseClient,
  type DatabasePool,
} from "@chartheart/db";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;
const OPERATOR = "operator-quant@example.test";

describe.skipIf(databaseUrl === undefined)(
  "Postgres Quant chat store integration",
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
         VALUES (1, $1, 'synthetic-hash', now(), now())`,
        [OPERATOR],
      );
    });

    it("persists threads and validated message documents in stable order with per-operator isolation", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const store = createPostgresQuantChatStore(pool);
      expect(await store.getLatestThread(OPERATOR)).toBeNull();
      const threadId = randomUUID();
      const thread = await store.createThread({
        id: threadId,
        operatorEmail: OPERATOR,
        title: "Quant persistence check",
        now: "2026-12-26T10:00:00.000Z",
        updatedBy: `admin:${OPERATOR}`,
      });
      expect(thread).toMatchObject({
        id: threadId,
        operatorEmail: OPERATOR,
        title: "Quant persistence check",
        updatedAt: "2026-12-26T10:00:00.000Z",
      });
      expect(await store.getLatestThread("other-operator@example.test")).toBeNull();
      expect(
        await store.getThread("other-operator@example.test", threadId),
      ).toBeNull();
      expect(
        await store.listMessages("other-operator@example.test", threadId),
      ).toEqual([]);

      const userId = randomUUID();
      const userDocument = {
        id: userId,
        role: "user",
        metadata: {
          createdAt: "2026-12-26T10:00:00.000Z",
          status: "complete",
        },
        parts: [{ type: "text", text: "Persist me in key order." }],
      };
      const userMessage = await store.appendMessage({
        id: userId,
        threadId,
        operatorEmail: OPERATOR,
        role: "user",
        document: userDocument,
        now: "2026-12-26T10:00:00.000Z",
        updatedBy: `admin:${OPERATOR}`,
      });
      expect(userMessage).toMatchObject({
        id: userId,
        threadId,
        messageIndex: 0,
        role: "user",
        document: userDocument,
      });
      expect(Object.keys(userMessage.document as object)).toEqual([
        "id",
        "role",
        "metadata",
        "parts",
      ]);

      const assistantId = randomUUID();
      const runId = randomUUID();
      const citation = {
        sourceId: "coinbase",
        sourceLabel: "Coinbase",
        url: null,
        asOf: "2026-12-26T10:00:01.000Z",
        freshness: "live" as const,
        gap: null,
      };
      const receipt = {
        schemaVersion: 1 as const,
        runId,
        step: 0,
        toolCallId: "call_db_1",
        toolName: "chart_context",
        toolClass: "auto" as const,
        status: "success" as const,
        argsHash: "a".repeat(64),
        argsSummary: "symbol=BTC-USD",
        durationMs: 12,
        sources: [citation],
        gaps: [],
        error: null,
      };
      const planCard = {
        schemaVersion: 1 as const,
        runId,
        planId: `plan-${runId}`,
        title: "Read-only research plan",
        summary: "1 tool call: 1 succeeded, 0 blocked, 0 failed.",
        status: "completed" as const,
        steps: [
          {
            id: "step-1",
            title: "chart_context (auto)",
            toolName: "chart_context",
            status: "completed" as const,
            detail: "1 source, 12 ms",
          },
        ],
        sources: [citation],
        createdAt: "2026-12-26T10:00:02.000Z",
      };
      const assistantDocument = {
        id: assistantId,
        role: "assistant",
        metadata: {
          createdAt: "2026-12-26T10:00:01.000Z",
          completedAt: "2026-12-26T10:00:02.000Z",
          runId,
          status: "complete",
          provider: "deepseek",
          providerLabel: "DeepSeek",
          model: "deepseek-flash",
          mode: "auto",
          local: false,
          error: null,
          finishReason: "stop",
          usage: { inputTokens: 5, outputTokens: 7 },
        },
        parts: [
          {
            type: "data-quant-provider",
            id: `quant-provider-${assistantId}`,
            data: {
              provider: "deepseek",
              providerLabel: "DeepSeek",
              model: "deepseek-flash",
              mode: "auto",
              local: false,
            },
          },
          {
            type: "data-quant-tool-receipt",
            id: "quant-receipt-1-call_db_1",
            data: receipt,
          },
          {
            type: "data-quant-plan-card",
            id: `quant-plan-${runId}`,
            data: planCard,
          },
          { type: "text", text: "Persisted answer." },
        ],
      };
      await store.appendMessage({
        id: assistantId,
        threadId,
        operatorEmail: OPERATOR,
        role: "assistant",
        document: assistantDocument,
        now: "2026-12-26T10:00:02.000Z",
        updatedBy: `admin:${OPERATOR}`,
      });

      const messages = await store.listMessages(OPERATOR, threadId);
      expect(messages.map((message) => message.id)).toEqual([
        userId,
        assistantId,
      ]);
      expect(messages.map((message) => message.messageIndex)).toEqual([0, 1]);
      expect(messages[0]?.document).toEqual(userDocument);
      expect(messages[1]?.document).toEqual(assistantDocument);
      const persistedParts = (
        messages[1]?.document as {
          readonly parts: readonly { readonly type: string }[];
        }
      ).parts;
      expect(persistedParts.map((part) => part.type)).toEqual([
        "data-quant-provider",
        "data-quant-tool-receipt",
        "data-quant-plan-card",
        "text",
      ]);
      expect(persistedParts[1]).toMatchObject({
        type: "data-quant-tool-receipt",
        data: {
          toolName: "chart_context",
          status: "success",
          sources: [{ sourceId: "coinbase" }],
        },
      });
      expect(persistedParts[2]).toMatchObject({
        type: "data-quant-plan-card",
        data: { status: "completed", steps: [{ toolName: "chart_context" }] },
      });

      const latest = await store.getLatestThread(OPERATOR);
      expect(latest?.id).toBe(threadId);
      expect(latest?.updatedAt).toBe("2026-12-26T10:00:02.000Z");

      await expect(
        store.appendMessage({
          id: userId,
          threadId,
          operatorEmail: OPERATOR,
          role: "user",
          document: userDocument,
          now: "2026-12-26T10:00:03.000Z",
          updatedBy: `admin:${OPERATOR}`,
        }),
      ).rejects.toThrow();
    });

    it("rejects documents whose ID or role does not match the message row at the database boundary", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const store = createPostgresQuantChatStore(pool);
      const threadId = randomUUID();
      await store.createThread({
        id: threadId,
        operatorEmail: OPERATOR,
        title: "Constraint check",
        now: "2026-12-26T10:00:00.000Z",
        updatedBy: `admin:${OPERATOR}`,
      });
      const rowId = randomUUID();
      await expect(
        store.appendMessage({
          id: rowId,
          threadId,
          operatorEmail: OPERATOR,
          role: "user",
          document: {
            id: randomUUID(),
            role: "user",
            parts: [{ type: "text", text: "Mismatched ID" }],
          },
          now: "2026-12-26T10:00:00.000Z",
          updatedBy: `admin:${OPERATOR}`,
        }),
      ).rejects.toThrow();
      await expect(
        store.appendMessage({
          id: rowId,
          threadId,
          operatorEmail: OPERATOR,
          role: "user",
          document: {
            id: rowId,
            role: "assistant",
            parts: [{ type: "text", text: "Mismatched role" }],
          },
          now: "2026-12-26T10:00:00.000Z",
          updatedBy: `admin:${OPERATOR}`,
        }),
      ).rejects.toThrow();
      await expect(
        pool.query(
          `INSERT INTO quant_messages (
             id, thread_id, message_index, role, document, created_at, updated_at
           ) VALUES ($1, $2, 0, 'system', $3::json, now(), now())`,
          [randomUUID(), threadId, JSON.stringify({ id: rowId, role: "system" })],
        ),
      ).rejects.toThrow();
    });

    it("appends Quant run, step and tool audit metadata without raw chat and enforces append-only", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const auditStore = createPostgresAuditStore(pool);
      expect(Object.keys(auditStore)).toEqual(["append"]);
      const runId = randomUUID();
      const toolCallId = `call_audit_${randomUUID().slice(0, 8)}`;
      const occurredAt = "2026-12-26T11:00:00.000Z";
      await auditStore.append({
        actor: `admin:${OPERATOR}`,
        action: "quant.run.started",
        provider: "openai_compatible",
        outcome: "success",
        occurredAt,
        metadata: {
          runId,
          model: "cloud-model",
          mode: "explicit",
          status: "started",
        },
      });
      await auditStore.append({
        actor: `admin:${OPERATOR}`,
        action: "quant.tool.completed",
        provider: "openai_compatible",
        outcome: "success",
        occurredAt: "2026-12-26T11:00:00.100Z",
        metadata: {
          runId,
          model: "cloud-model",
          mode: "explicit",
          stepIndex: 0,
          toolCallId,
          toolName: "chart_context",
          toolClass: "auto",
          argsHash: "b".repeat(64),
          argsSummary: "symbol=BTC-USD, timeframe=1h",
          status: "completed",
          durationMs: 15,
        },
      });
      await auditStore.append({
        actor: `admin:${OPERATOR}`,
        action: "quant.tool.blocked",
        provider: "openai_compatible",
        outcome: "denied",
        occurredAt: "2026-12-26T11:00:00.200Z",
        metadata: {
          runId,
          model: "cloud-model",
          mode: "explicit",
          stepIndex: 1,
          toolCallId: "call_audit_blocked",
          toolName: "settings_update",
          toolClass: "forbidden",
          argsHash: "c".repeat(64),
          argsSummary: "arguments redacted (1 key)",
          status: "denied",
          durationMs: 0,
        },
      });
      await auditStore.append({
        actor: `admin:${OPERATOR}`,
        action: "quant.run.completed",
        provider: "openai_compatible",
        outcome: "success",
        occurredAt: "2026-12-26T11:00:00.300Z",
        metadata: {
          runId,
          model: "cloud-model",
          mode: "explicit",
          status: "completed",
          durationMs: 300,
          stepCount: 2,
          toolCallCount: 2,
          inputTokens: 11,
          outputTokens: 7,
        },
      });

      const rows = await pool.query<{
        action: string;
        outcome: string;
        metadata: Record<string, unknown>;
      }>(
        `SELECT action, outcome, metadata
         FROM audit_events
         WHERE metadata->>'runId' = $1
         ORDER BY occurred_at ASC, action ASC`,
        [runId],
      );
      expect(rows.rows.map((row) => [row.action, row.outcome])).toEqual([
        ["quant.run.started", "success"],
        ["quant.tool.completed", "success"],
        ["quant.tool.blocked", "denied"],
        ["quant.run.completed", "success"],
      ]);
      expect(rows.rows[1]?.metadata).toEqual({
        runId,
        model: "cloud-model",
        mode: "explicit",
        stepIndex: 0,
        toolCallId,
        toolName: "chart_context",
        toolClass: "auto",
        argsHash: "b".repeat(64),
        argsSummary: "symbol=BTC-USD, timeframe=1h",
        status: "completed",
        durationMs: 15,
      });
      expect(rows.rows[2]?.metadata).toMatchObject({
        toolName: "settings_update",
        toolClass: "forbidden",
        status: "denied",
      });
      expect(rows.rows[3]?.metadata).toMatchObject({
        stepCount: 2,
        toolCallCount: 2,
        inputTokens: 11,
        outputTokens: 7,
      });
      const auditText = JSON.stringify(rows.rows);
      expect(auditText).not.toContain("RAW_CHAT_SENTINEL");
      expect(auditText).not.toContain("SYNTHETIC_SECRET_SENTINEL");

      await expect(
        pool.query(
          "UPDATE audit_events SET outcome = 'failed' WHERE metadata->>'runId' = $1",
          [runId],
        ),
      ).rejects.toThrow(/append-only/i);
      await expect(
        pool.query(
          "DELETE FROM audit_events WHERE metadata->>'runId' = $1",
          [runId],
        ),
      ).rejects.toThrow(/append-only/i);
    });
  },
);
