import type { Pool } from "pg";

export interface WorkerHealth {
  readonly healthy: boolean;
  readonly lastSeenAt: string | null;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export async function recordWorkerHeartbeat(
  pool: Pool,
  workerId: string,
  metadata: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  await pool.query(
    `INSERT INTO worker_heartbeats (worker_id, last_seen_at, metadata)
     VALUES ($1, now(), $2::jsonb)
     ON CONFLICT (worker_id)
     DO UPDATE SET last_seen_at = now(), metadata = EXCLUDED.metadata`,
    [workerId, JSON.stringify(metadata)],
  );
}

export async function clearWorkerHeartbeat(pool: Pool, workerId: string): Promise<void> {
  await pool.query("DELETE FROM worker_heartbeats WHERE worker_id = $1", [workerId]);
}

export async function getWorkerHealth(pool: Pool, ttlMs: number): Promise<WorkerHealth> {
  const result = await pool.query<{
    last_seen_at: Date | string;
    age_ms: string | number;
  }>(
    `SELECT last_seen_at,
            EXTRACT(EPOCH FROM (now() - last_seen_at)) * 1000 AS age_ms
     FROM worker_heartbeats
     ORDER BY last_seen_at DESC
     LIMIT 1`,
  );

  const row = result.rows[0];
  if (row === undefined) {
    return { healthy: false, lastSeenAt: null };
  }

  const ageMs = Number(row.age_ms);
  return {
    healthy: Number.isFinite(ageMs) && ageMs >= -5_000 && ageMs <= ttlMs,
    lastSeenAt: toIso(row.last_seen_at),
  };
}
