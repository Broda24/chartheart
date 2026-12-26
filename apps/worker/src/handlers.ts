import {
  smokeJobPayloadSchema,
  smokeJobResultSchema,
  type JobType,
} from "@chartheart/shared";

export interface JobHandlerContext {
  readonly workerId: string;
  readonly paused?: boolean;
}

export type JobHandler = (payload: unknown, context: JobHandlerContext) => Promise<unknown>;

export type JobHandlers = Readonly<Partial<Record<JobType, JobHandler>>>;

export const JOB_HANDLERS: JobHandlers = {
  smoke: (payload, context) =>
    Promise.resolve().then(() => {
      const parsed = smokeJobPayloadSchema.parse(payload);
      return smokeJobResultSchema.parse({
        echoedMessage: parsed.message,
        processedBy: context.workerId,
      });
    }),
};

export function createJobHandlers(
  overrides: Partial<Record<JobType, JobHandler>> = {},
): JobHandlers {
  return {
    ...JOB_HANDLERS,
    ...overrides,
  };
}
