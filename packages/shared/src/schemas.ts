import { z } from "zod";
import { APP_NAME } from "./constants.js";

export const healthCheckSchema = z
  .object({
    api: z.literal("ok"),
    database: z.enum(["ok", "unavailable"]),
  })
  .strict();

export const healthResponseSchema = z
  .object({
    status: z.enum(["ok", "degraded"]),
    service: z.literal("app"),
    app: z.literal(APP_NAME),
    checks: healthCheckSchema,
    timestamp: z.iso.datetime(),
  })
  .strict();

export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const JOB_TYPES = ["smoke"] as const;

export type JobType = (typeof JOB_TYPES)[number];

export const jobTypeSchema = z.enum(JOB_TYPES);

export const JOB_STATUSES = ["queued", "running", "succeeded", "failed"] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export const jobStatusSchema = z.enum(JOB_STATUSES);

export const smokeJobPayloadSchema = z
  .object({
    message: z.string().trim().min(1).max(200),
  })
  .strict();

export type SmokeJobPayload = z.infer<typeof smokeJobPayloadSchema>;

export const smokeJobResultSchema = z
  .object({
    echoedMessage: z.string().min(1).max(200),
    processedBy: z.string().min(1),
  })
  .strict();

export type SmokeJobResult = z.infer<typeof smokeJobResultSchema>;

export const jobPayloadSchemas: Record<JobType, z.ZodType> = {
  smoke: smokeJobPayloadSchema,
};

export const jobResultSchemas: Record<JobType, z.ZodType> = {
  smoke: smokeJobResultSchema,
};

export type JobPayload = z.infer<typeof smokeJobPayloadSchema>;
export type JobResult = z.infer<typeof smokeJobResultSchema>;

export function parseJobPayload(type: JobType, payload: unknown): JobPayload {
  return jobPayloadSchemas[type].parse(payload) as JobPayload;
}

export function parseJobResult(type: JobType, result: unknown): JobResult {
  return jobResultSchemas[type].parse(result) as JobResult;
}

export const jobIdSchema = z.string().uuid();

export const jobRecordSchema = z
  .object({
    id: jobIdSchema,
    type: jobTypeSchema,
    payload: z.unknown(),
    status: jobStatusSchema,
    attempts: z.number().int().nonnegative(),
    maxAttempts: z.number().int().positive(),
    availableAt: z.iso.datetime(),
    lockedAt: z.iso.datetime().nullable(),
    lockedBy: z.string().nullable(),
    lastError: z.string().nullable(),
    result: z.unknown().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    completedAt: z.iso.datetime().nullable(),
  })
  .strict();

export type JobRecord = z.infer<typeof jobRecordSchema>;
