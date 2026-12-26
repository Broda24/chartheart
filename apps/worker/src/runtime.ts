import type { JobRecord, JobResult, Logger } from "@chartheart/shared";
import { JOB_HANDLERS, type JobHandlers } from "./handlers.js";
import type { WorkerQueuePort } from "./queue.js";

export type JobOutcome =
  | { readonly kind: "idle" }
  | { readonly kind: "succeeded"; readonly job: JobRecord; readonly result: JobResult }
  | { readonly kind: "failed"; readonly job: JobRecord; readonly errorMessage: string };

export interface ProcessNextJobOptions {
  readonly isPaused?: () => Promise<boolean>;
}

async function pausedSafely(
  options: ProcessNextJobOptions | undefined,
): Promise<boolean> {
  if (options?.isPaused === undefined) {
    return false;
  }
  try {
    return await options.isPaused();
  } catch {
    return false;
  }
}

export async function processNextJob(
  queue: WorkerQueuePort,
  workerId: string,
  handlers: JobHandlers = JOB_HANDLERS,
  options?: ProcessNextJobOptions,
): Promise<JobOutcome> {
  if (await pausedSafely(options)) {
    return { kind: "idle" };
  }
  const job = await queue.claimNext(workerId);
  if (job === null) {
    return { kind: "idle" };
  }

  if (await pausedSafely(options)) {
    const handler = handlers[job.type];
    if (job.type === "backtest_run" && handler !== undefined) {
      try {
        await handler(job.payload, { workerId, paused: true });
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        await queue.fail(job, workerId, errorMessage);
        return { kind: "failed", job, errorMessage };
      }
    }
    await queue.cancel(job, workerId, "kill_switch_active");
    return { kind: "failed", job, errorMessage: "kill_switch_active" };
  }

  try {
    const handler = handlers[job.type];
    if (handler === undefined) {
      throw new Error(`No handler registered for job type ${job.type}`);
    }
    const result = (await handler(job.payload, { workerId })) as JobResult;
    await queue.complete(job, workerId, result);
    return { kind: "succeeded", job, result };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    await queue.fail(job, workerId, errorMessage);
    return { kind: "failed", job, errorMessage };
  }
}

function errorCodeOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") {
      return code;
    }
  }
  return "unknown";
}

export interface WorkerRuntimeOptions {
  readonly queue: WorkerQueuePort;
  readonly workerId: string;
  readonly pollIntervalMs: number;
  readonly heartbeatIntervalMs: number;
  readonly logger: Logger;
  readonly heartbeat: () => Promise<void>;
  readonly clearHeartbeat?: () => Promise<void>;
  readonly handlers?: JobHandlers;
  readonly isPaused?: () => Promise<boolean>;
}

export interface WorkerRuntime {
  start(): Promise<void>;
  tick(): Promise<JobOutcome>;
  stop(): Promise<void>;
}

function delay(ms: number, registerAbort: (abort: () => void) => void): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    registerAbort(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export function createWorkerRuntime(options: WorkerRuntimeOptions): WorkerRuntime {
  const handlers = options.handlers ?? JOB_HANDLERS;
  let stopping = false;
  let started = false;
  let loopPromise: Promise<void> | null = null;
  let heartbeatTimer: NodeJS.Timeout | undefined;
  let wakeSleep: (() => void) | undefined;

  const sendHeartbeat = async (): Promise<void> => {
    try {
      await options.heartbeat();
    } catch (error) {
      options.logger.error(
        {
          service: "worker",
          workerId: options.workerId,
          errorName: error instanceof Error ? error.name : "Error",
          errorCode: errorCodeOf(error),
        },
        "worker heartbeat failed",
      );
    }
  };

  const runLoop = async (): Promise<void> => {
    while (!stopping) {
      try {
        const outcome = await processNextJob(
          options.queue,
          options.workerId,
          handlers,
          options.isPaused === undefined ? undefined : { isPaused: options.isPaused },
        );
        if (outcome.kind === "succeeded") {
          options.logger.info(
            {
              service: "worker",
              workerId: options.workerId,
              jobId: outcome.job.id,
              jobType: outcome.job.type,
            },
            "job completed",
          );
        } else if (outcome.kind === "failed") {
          options.logger.warn(
            {
              service: "worker",
              workerId: options.workerId,
              jobId: outcome.job.id,
              jobType: outcome.job.type,
              errorName: "Error",
            },
            "job failed",
          );
        }
      } catch (error) {
        options.logger.error(
          {
            service: "worker",
            workerId: options.workerId,
            errorName: error instanceof Error ? error.name : "Error",
            errorCode: errorCodeOf(error),
          },
          "worker loop error",
        );
      }

      if (!stopping) {
        await delay(options.pollIntervalMs, (abort) => {
          wakeSleep = abort;
        });
        wakeSleep = undefined;
      }
    }
  };

  return {
    async start(): Promise<void> {
      if (started) {
        return;
      }
      started = true;
      await sendHeartbeat();
      heartbeatTimer = setInterval(() => {
        void sendHeartbeat();
      }, options.heartbeatIntervalMs);
      heartbeatTimer.unref();
      loopPromise = runLoop();
    },

    async tick(): Promise<JobOutcome> {
      return processNextJob(
        options.queue,
        options.workerId,
        handlers,
        options.isPaused === undefined ? undefined : { isPaused: options.isPaused },
      );
    },

    async stop(): Promise<void> {
      if (stopping) {
        await loopPromise;
        return;
      }
      stopping = true;
      if (heartbeatTimer !== undefined) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = undefined;
      }
      wakeSleep?.();
      await loopPromise;
      if (options.clearHeartbeat !== undefined) {
        try {
          await options.clearHeartbeat();
        } catch (error) {
          options.logger.error(
            {
              service: "worker",
              workerId: options.workerId,
              errorName: error instanceof Error ? error.name : "Error",
              errorCode: errorCodeOf(error),
            },
            "worker heartbeat cleanup failed",
          );
        }
      }
    },
  };
}
