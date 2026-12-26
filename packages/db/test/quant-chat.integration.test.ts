import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createDatabasePool,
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
      const assistantDocument = {
        id: assistantId,
        role: "assistant",
        metadata: {
          createdAt: "2026-12-26T10:00:01.000Z",
          completedAt: "2026-12-26T10:00:02.000Z",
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
  },
);
