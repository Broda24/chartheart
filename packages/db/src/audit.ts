import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  auditEventInputSchema,
  type AuditEventInput,
  type AuditStore,
} from "@chartheart/shared";

function queryWith(
  executor: Pool | PoolClient,
  text: string,
  values: readonly unknown[],
): Promise<unknown> {
  return (executor as Pool).query(text, [...values]);
}

export async function insertAuditEvent(
  executor: Pool | PoolClient,
  input: AuditEventInput,
): Promise<void> {
  const parsed = auditEventInputSchema.parse(input);
  await queryWith(
    executor,
    `INSERT INTO audit_events (
       id, occurred_at, actor, action, provider, outcome, metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      randomUUID(),
      parsed.occurredAt,
      parsed.actor,
      parsed.action,
      parsed.provider,
      parsed.outcome,
      JSON.stringify(parsed.metadata ?? {}),
    ],
  );
}

/**
 * Insert-only Postgres Audit Log repository. The returned store intentionally
 * exposes no update or delete methods; the database trigger additionally blocks
 * UPDATE/DELETE on audit_events.
 */
export function createPostgresAuditStore(pool: Pool): AuditStore {
  return Object.freeze({
    async append(input: AuditEventInput): Promise<void> {
      await insertAuditEvent(pool, input);
    },
  });
}
