import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Pool } from "pg";
import { z } from "zod";
import {
  jobIdSchema,
  jobRecordSchema,
  jobTypeSchema,
  parseJobPayload,
  parseJobResult,
  type JobRecord,
  type JobResult,
  type JobType,
} from "@chartheart/shared";

export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_RETRY_DELAY_MS = 1_000;

const JOB_COLUMNS = `
  id,
  type,
  payload,
  status,
  attempts,
  max_attempts,
  available_at,
  locked_at,
  locked_by,
  last_error,
  result,
  created_at,
  updated_at,
  completed_at
`;

interface JobRow {
  id: string;
  type: string;
  payload: unknown;
  status: string;
  attempts: number;
  max_attempts: number;
  available_at: Date | string;
  locked_at: Date | string | null;
  locked_by: string | null;
  last_error: string | null;
  result: unknown;
  created_at: Date | string;
  updated_at: Date | string;
  completed_at: Date | string | null;
}

const maxAttemptsSchema = z.number().int().min(1).max(10);
const retryDelaySchema = z.number().int().min(0).max(600_000);

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toIsoOrNull(value: Date | string | null): string | null {
  return value === null ? null : toIso(value);
}

export function mapJobRow(row: JobRow): JobRecord {
  const record = jobRecordSchema.parse({
    id: row.id,
    type: row.type,
    payload: row.payload,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    availableAt: toIso(row.available_at),
    lockedAt: toIsoOrNull(row.locked_at),
    lockedBy: row.locked_by,
    lastError: row.last_error,
    result: row.result,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    completedAt: toIsoOrNull(row.completed_at),
  });

  parseJobPayload(record.type, record.payload);
  if (record.result !== null) {
    parseJobResult(record.type, record.result);
  }

  return record;
}

export interface EnqueueJobInput {
  readonly type: string;
  readonly payload: unknown;
  readonly maxAttempts?: number;
}

export interface EnqueueJobOptions {
  readonly id?: string;
}

export async function enqueueJob(
  pool: Pool,
  input: EnqueueJobInput,
  options: EnqueueJobOptions = {},
): Promise<JobRecord> {
  const type = jobTypeSchema.parse(input.type);
  const payload = parseJobPayload(type, input.payload);
  const maxAttempts = maxAttemptsSchema.parse(input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const id = jobIdSchema.parse(options.id ?? randomUUID());

  const result = await pool.query<JobRow>(
    `INSERT INTO jobs (id, type, payload, max_attempts)
     VALUES ($1, $2, $3::jsonb, $4)
     RETURNING ${JOB_COLUMNS}`,
    [id, type, JSON.stringify(payload), maxAttempts],
  );

  const row = result.rows[0];
  if (row === undefined) {
    throw new Error("Postgres did not return the enqueued job");
  }
  return mapJobRow(row);
}

export async function claimNextJob(pool: Pool, workerId: string): Promise<JobRecord | null> {
  const result = await pool.query<JobRow>(
    `WITH next_job AS (
       SELECT id
       FROM jobs
       WHERE status = 'queued' AND available_at <= now()
       ORDER BY available_at ASC, created_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     UPDATE jobs AS job
     SET status = 'running',
         attempts = job.attempts + 1,
         locked_at = now(),
         locked_by = $1,
         updated_at = now()
     FROM next_job
     WHERE job.id = next_job.id
     RETURNING
       job.id,
       job.type,
       job.payload,
       job.status,
       job.attempts,
       job.max_attempts,
       job.available_at,
       job.locked_at,
       job.locked_by,
       job.last_error,
       job.result,
       job.created_at,
       job.updated_at,
       job.completed_at`,
    [workerId],
  );

  const row = result.rows[0];
  return row === undefined ? null : mapJobRow(row);
}

export async function completeJob(
  pool: Pool,
  job: Pick<JobRecord, "id" | "type">,
  workerId: string,
  result: JobResult,
): Promise<JobRecord> {
  const validatedResult = parseJobResult(job.type, result);
  const updated = await pool.query<JobRow>(
    `UPDATE jobs
     SET status = 'succeeded',
         result = $3::jsonb,
         locked_at = NULL,
         locked_by = NULL,
         updated_at = now(),
         completed_at = now()
     WHERE id = $1 AND status = 'running' AND locked_by = $2
     RETURNING ${JOB_COLUMNS}`,
    [jobIdSchema.parse(job.id), workerId, JSON.stringify(validatedResult)],
  );

  const row = updated.rows[0];
  if (row === undefined) {
    throw new Error("Job is not running under this worker");
  }
  return mapJobRow(row);
}

export async function failJob(
  pool: Pool,
  job: Pick<JobRecord, "id" | "maxAttempts">,
  workerId: string,
  errorMessage: string,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
): Promise<JobRecord | null> {
  const delayMs = retryDelaySchema.parse(retryDelayMs);
  const safeMessage = errorMessage.replace(/\s+/g, " ").trim().slice(0, 1_000) || "Job failed";

  const updated = await pool.query<JobRow>(
    `UPDATE jobs
     SET status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
         available_at = CASE
           WHEN attempts < max_attempts
             THEN now() + ($3::integer * interval '1 millisecond')
           ELSE available_at
         END,
         locked_at = NULL,
         locked_by = NULL,
         last_error = $4,
         completed_at = CASE WHEN attempts < max_attempts THEN NULL ELSE now() END,
         updated_at = now()
     WHERE id = $1 AND status = 'running' AND locked_by = $2
     RETURNING ${JOB_COLUMNS}`,
    [jobIdSchema.parse(job.id), workerId, delayMs, safeMessage],
  );

  const row = updated.rows[0];
  return row === undefined ? null : mapJobRow(row);
}

export async function cancelJob(
  pool: Pool,
  job: Pick<JobRecord, "id">,
  workerId: string,
  errorMessage: string,
): Promise<JobRecord | null> {
  const safeMessage = errorMessage.replace(/\s+/g, " ").trim().slice(0, 1_000) || "Job cancelled";

  const updated = await pool.query<JobRow>(
    `UPDATE jobs
     SET status = 'failed',
         locked_at = NULL,
         locked_by = NULL,
         last_error = $3,
         completed_at = now(),
         updated_at = now()
     WHERE id = $1 AND status = 'running' AND locked_by = $2
     RETURNING ${JOB_COLUMNS}`,
    [jobIdSchema.parse(job.id), workerId, safeMessage],
  );

  const row = updated.rows[0];
  return row === undefined ? null : mapJobRow(row);
}

export async function getJob(pool: Pool, id: string): Promise<JobRecord | null> {
  const jobId = jobIdSchema.parse(id);
  const result = await pool.query<JobRow>(
    `SELECT ${JOB_COLUMNS} FROM jobs WHERE id = $1`,
    [jobId],
  );
  const row = result.rows[0];
  return row === undefined ? null : mapJobRow(row);
}

export interface WaitForJobOptions {
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
}

export async function waitForJob(
  pool: Pool,
  id: string,
  options: WaitForJobOptions = {},
): Promise<JobRecord> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const intervalMs = options.intervalMs ?? 100;
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const job = await getJob(pool, id);
    if (job === null) {
      throw new Error(`Job ${id} was not found`);
    }
    if (job.status === "succeeded" || job.status === "failed") {
      return job;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for job ${id}`);
    }
    await delay(intervalMs);
  }
}

export type { JobType };
