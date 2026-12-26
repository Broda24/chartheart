import type { DatabasePool } from "@chartheart/db";
import {
  cancelJob,
  claimNextJob,
  completeJob,
  failJob,
} from "@chartheart/db";
import type { JobRecord, JobResult } from "@chartheart/shared";

export interface WorkerQueuePort {
  claimNext(workerId: string): Promise<JobRecord | null>;
  complete(job: JobRecord, workerId: string, result: JobResult): Promise<void>;
  fail(job: JobRecord, workerId: string, errorMessage: string): Promise<void>;
  cancel(job: JobRecord, workerId: string, errorMessage: string): Promise<void>;
}

export function createPgWorkerQueue(pool: DatabasePool): WorkerQueuePort {
  return {
    claimNext: async (workerId) => claimNextJob(pool, workerId),
    complete: async (job, workerId, result) => {
      await completeJob(pool, job, workerId, result);
    },
    fail: async (job, workerId, errorMessage) => {
      await failJob(pool, job, workerId, errorMessage);
    },
    cancel: async (job, workerId, errorMessage) => {
      await cancelJob(pool, job, workerId, errorMessage);
    },
  };
}
