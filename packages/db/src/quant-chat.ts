import type { Pool, PoolClient } from "pg";

export interface QuantThreadRecord {
  readonly id: string;
  readonly operatorEmail: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface QuantMessageRecord {
  readonly id: string;
  readonly threadId: string;
  readonly messageIndex: number;
  readonly role: "user" | "assistant";
  readonly document: unknown;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateQuantThreadInput {
  readonly id: string;
  readonly operatorEmail: string;
  readonly title: string;
  readonly now: string;
  readonly updatedBy: string;
}

export interface AppendQuantMessageInput {
  readonly id: string;
  readonly threadId: string;
  readonly operatorEmail: string;
  readonly role: "user" | "assistant";
  readonly document: unknown;
  readonly now: string;
  readonly updatedBy: string;
}

export interface QuantChatStore {
  getLatestThread(operatorEmail: string): Promise<QuantThreadRecord | null>;
  getThread(
    operatorEmail: string,
    threadId: string,
  ): Promise<QuantThreadRecord | null>;
  createThread(input: CreateQuantThreadInput): Promise<QuantThreadRecord>;
  listMessages(
    operatorEmail: string,
    threadId: string,
  ): Promise<readonly QuantMessageRecord[]>;
  appendMessage(input: AppendQuantMessageInput): Promise<QuantMessageRecord>;
}

interface ThreadRow {
  id: string;
  operator_email: string;
  title: string;
  created_at: Date | string;
  updated_at: Date | string;
  updated_by: string;
}

interface MessageRow {
  id: string;
  thread_id: string;
  message_index: number;
  role: string;
  document: unknown;
  created_at: Date | string;
  updated_at: Date | string;
}

const THREAD_COLUMNS = `
  id,
  operator_email,
  title,
  created_at,
  updated_at,
  updated_by
`;

const MESSAGE_COLUMNS = `
  id,
  thread_id,
  message_index,
  role,
  document,
  created_at,
  updated_at
`;

function toIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function mapThreadRow(row: ThreadRow): QuantThreadRecord {
  return {
    id: row.id,
    operatorEmail: row.operator_email,
    title: row.title,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    updatedBy: row.updated_by,
  };
}

function mapMessageRow(row: MessageRow): QuantMessageRecord {
  if (row.role !== "user" && row.role !== "assistant") {
    throw new Error("Quant message row has an unsupported role");
  }
  return {
    id: row.id,
    threadId: row.thread_id,
    messageIndex: row.message_index,
    role: row.role,
    document: row.document,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

async function withTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function createPostgresQuantChatStore(pool: Pool): QuantChatStore {
  return {
    async getLatestThread(
      operatorEmail: string,
    ): Promise<QuantThreadRecord | null> {
      const result = await pool.query<ThreadRow>(
        `SELECT ${THREAD_COLUMNS}
         FROM quant_threads
         WHERE operator_email = $1
         ORDER BY updated_at DESC, created_at DESC, id DESC
         LIMIT 1`,
        [operatorEmail],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapThreadRow(row);
    },

    async getThread(
      operatorEmail: string,
      threadId: string,
    ): Promise<QuantThreadRecord | null> {
      const result = await pool.query<ThreadRow>(
        `SELECT ${THREAD_COLUMNS}
         FROM quant_threads
         WHERE operator_email = $1 AND id = $2`,
        [operatorEmail, threadId],
      );
      const row = result.rows[0];
      return row === undefined ? null : mapThreadRow(row);
    },

    async createThread(
      input: CreateQuantThreadInput,
    ): Promise<QuantThreadRecord> {
      const result = await pool.query<ThreadRow>(
        `INSERT INTO quant_threads (
           id, operator_email, title, created_at, updated_at, updated_by
         )
         VALUES ($1, $2, $3, $4, $4, $5)
         RETURNING ${THREAD_COLUMNS}`,
        [
          input.id,
          input.operatorEmail,
          input.title,
          input.now,
          input.updatedBy,
        ],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("Quant thread create did not return a row");
      }
      return mapThreadRow(row);
    },

    async listMessages(
      operatorEmail: string,
      threadId: string,
    ): Promise<readonly QuantMessageRecord[]> {
      const result = await pool.query<MessageRow>(
        `SELECT m.id, m.thread_id, m.message_index, m.role, m.document,
                m.created_at, m.updated_at
         FROM quant_messages m
         JOIN quant_threads t ON t.id = m.thread_id
         WHERE t.operator_email = $1 AND m.thread_id = $2
         ORDER BY m.message_index ASC, m.created_at ASC`,
        [operatorEmail, threadId],
      );
      return result.rows.map(mapMessageRow);
    },

    async appendMessage(
      input: AppendQuantMessageInput,
    ): Promise<QuantMessageRecord> {
      return withTransaction(pool, async (client) => {
        const thread = await client.query<{ id: string }>(
          `SELECT id
           FROM quant_threads
           WHERE id = $1 AND operator_email = $2
           FOR UPDATE`,
          [input.threadId, input.operatorEmail],
        );
        if (thread.rowCount === 0) {
          throw new Error("quant_thread_not_found");
        }
        const indexResult = await client.query<{ next_index: number }>(
          `SELECT COALESCE(MAX(message_index) + 1, 0)::integer AS next_index
           FROM quant_messages
           WHERE thread_id = $1`,
          [input.threadId],
        );
        const messageIndex = indexResult.rows[0]?.next_index ?? 0;
        const inserted = await client.query<MessageRow>(
          `INSERT INTO quant_messages (
             id, thread_id, message_index, role, document, created_at, updated_at
           )
           VALUES ($1, $2, $3, $4, $5::json, $6, $6)
           RETURNING ${MESSAGE_COLUMNS}`,
          [
            input.id,
            input.threadId,
            messageIndex,
            input.role,
            JSON.stringify(input.document),
            input.now,
          ],
        );
        const row = inserted.rows[0];
        if (row === undefined) {
          throw new Error("Quant message append did not return a row");
        }
        await client.query(
          `UPDATE quant_threads
           SET updated_at = $2,
               updated_by = $3
           WHERE id = $1`,
          [input.threadId, input.now, input.updatedBy],
        );
        return mapMessageRow(row);
      });
    },
  };
}
