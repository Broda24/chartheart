import { describe, expect, it } from "vitest";
import { createLogger, type JobRecord } from "@chartheart/shared";
import {
  JOB_HANDLERS,
  createWorkerRuntime,
  processNextJob,
  type WorkerQueuePort,
} from "@chartheart/worker";

function makeJob(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    id: "7f1f9c3e-5d1c-4f5e-9d3a-0b6f4f1a2c3d",
    type: "smoke",
    payload: { message: "hello worker" },
    status: "running",
    attempts: 1,
    maxAttempts: 3,
    availableAt: "2026-12-25T10:00:00.000Z",
    lockedAt: "2026-12-25T10:00:00.000Z",
    lockedBy: "test-worker",
    lastError: null,
    result: null,
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:00:00.000Z",
    completedAt: null,
    ...overrides,
  };
}

class FakeQueue implements WorkerQueuePort {
  readonly jobs: JobRecord[];
  readonly completed: Array<{ job: JobRecord; workerId: string; result: unknown }> = [];
  readonly failed: Array<{ job: JobRecord; workerId: string; errorMessage: string }> = [];
  readonly cancelled: Array<{ job: JobRecord; workerId: string; errorMessage: string }> = [];

  constructor(jobs: JobRecord[]) {
    this.jobs = [...jobs];
  }

  claimNext(): Promise<JobRecord | null> {
    return Promise.resolve(this.jobs.shift() ?? null);
  }

  complete(job: JobRecord, workerId: string, result: unknown): Promise<void> {
    this.completed.push({ job, workerId, result });
    return Promise.resolve();
  }

  fail(job: JobRecord, workerId: string, errorMessage: string): Promise<void> {
    this.failed.push({ job, workerId, errorMessage });
    return Promise.resolve();
  }

  cancel(job: JobRecord, workerId: string, errorMessage: string): Promise<void> {
    this.cancelled.push({ job, workerId, errorMessage });
    return Promise.resolve();
  }
}

function silentLogger() {
  return createLogger({ level: "silent" });
}

describe("worker job processing", () => {
  it("handles the smoke job type and validates its payload", async () => {
    const handler = JOB_HANDLERS.smoke;
    expect(handler).toBeDefined();

    const result = await handler!({ message: "  trim me  " }, { workerId: "worker-7" });
    expect(result).toEqual({ echoedMessage: "trim me", processedBy: "worker-7" });
    await expect(handler!({ message: "" }, { workerId: "worker-7" })).rejects.toThrow();
  });

  it("returns idle when the queue has no claimable job", async () => {
    const queue = new FakeQueue([]);
    await expect(processNextJob(queue, "worker-1")).resolves.toEqual({ kind: "idle" });
  });

  it("claims a queued job, runs the handler and completes it with the validated result", async () => {
    const job = makeJob();
    const queue = new FakeQueue([job]);

    const outcome = await processNextJob(queue, "worker-1");

    expect(outcome).toEqual({
      kind: "succeeded",
      job,
      result: { echoedMessage: "hello worker", processedBy: "worker-1" },
    });
    expect(queue.completed).toEqual([
      { job, workerId: "worker-1", result: { echoedMessage: "hello worker", processedBy: "worker-1" } },
    ]);
    expect(queue.failed).toEqual([]);
  });

  it("records a failure through the queue when the handler rejects", async () => {
    const job = makeJob({ payload: { message: "" } });
    const queue = new FakeQueue([job]);

    const outcome = await processNextJob(queue, "worker-1");

    expect(outcome.kind).toBe("failed");
    expect(queue.completed).toEqual([]);
    expect(queue.failed).toHaveLength(1);
    expect(queue.failed[0]?.job.id).toBe(job.id);
    expect(queue.failed[0]?.workerId).toBe("worker-1");
    expect(queue.failed[0]?.errorMessage.length).toBeGreaterThan(0);
  });
});

function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() >= deadline) {
        clearInterval(timer);
        reject(new Error("Timed out waiting for worker condition"));
      }
    }, 5);
  });
}

describe("worker Kill Switch behaviour", () => {
  it("refuses to claim jobs while paused", async () => {
    const job = makeJob();
    const queue = new FakeQueue([job]);

    const outcome = await processNextJob(
      queue,
      "worker-1",
      undefined,
      { isPaused: () => Promise.resolve(true) },
    );

    expect(outcome).toEqual({ kind: "idle" });
    expect(queue.jobs).toHaveLength(1);
    expect(queue.completed).toEqual([]);
    expect(queue.failed).toEqual([]);
    expect(queue.cancelled).toEqual([]);
  });

  it("terminates a claimed job when the Kill Switch becomes active", async () => {
    const job = makeJob();
    const queue = new FakeQueue([job]);
    let pausedChecks = 0;
    const outcome = await processNextJob(
      queue,
      "worker-1",
      undefined,
      {
        isPaused: () => {
          pausedChecks += 1;
          return Promise.resolve(pausedChecks >= 2);
        },
      },
    );

    expect(outcome).toEqual({
      kind: "failed",
      job,
      errorMessage: "kill_switch_active",
    });
    expect(queue.cancelled).toEqual([
      { job, workerId: "worker-1", errorMessage: "kill_switch_active" },
    ]);
    expect(queue.completed).toEqual([]);
    expect(queue.failed).toEqual([]);
  });

  it("hands a claimed backtest job to its handler with paused context so the backtest row is cancelled", async () => {
    const job = makeJob({ type: "backtest_run", payload: {} });
    const queue = new FakeQueue([job]);
    const handlerCalls: Array<{ readonly workerId: string; readonly paused?: boolean }> = [];
    let pausedChecks = 0;
    const outcome = await processNextJob(
      queue,
      "worker-1",
      {
        backtest_run: (payload, context) => {
          void payload;
          handlerCalls.push(context);
          return Promise.reject(new Error("kill_switch_active: cancelled"));
        },
      },
      {
        isPaused: () => {
          pausedChecks += 1;
          return Promise.resolve(pausedChecks >= 2);
        },
      },
    );

    expect(outcome.kind).toBe("failed");
    expect(handlerCalls).toEqual([{ workerId: "worker-1", paused: true }]);
    expect(queue.failed).toHaveLength(1);
    expect(queue.failed[0]?.errorMessage).toContain("kill_switch_active");
  });
});

describe("worker runtime heartbeat and shutdown", () => {
  it("drains a job, sends heartbeats and stops cleanly", async () => {
    const job = makeJob();
    const queue = new FakeQueue([job]);
    let heartbeats = 0;
    let cleared = 0;
    const runtime = createWorkerRuntime({
      queue,
      workerId: "worker-1",
      pollIntervalMs: 5,
      heartbeatIntervalMs: 1_000,
      logger: silentLogger(),
      heartbeat: () => {
        heartbeats += 1;
        return Promise.resolve();
      },
      clearHeartbeat: () => {
        cleared += 1;
        return Promise.resolve();
      },
    });

    await runtime.start();
    await waitFor(() => queue.completed.length === 1);
    await runtime.stop();
    await runtime.stop();

    expect(heartbeats).toBeGreaterThanOrEqual(1);
    expect(cleared).toBe(1);
    expect(queue.completed).toHaveLength(1);
    expect(queue.completed[0]?.result).toEqual({
      echoedMessage: "hello worker",
      processedBy: "worker-1",
    });
  });

  it("interrupts the poll wait promptly during shutdown", async () => {
    const queue = new FakeQueue([]);
    const runtime = createWorkerRuntime({
      queue,
      workerId: "worker-1",
      pollIntervalMs: 30_000,
      heartbeatIntervalMs: 30_000,
      logger: silentLogger(),
      heartbeat: () => Promise.resolve(),
    });

    const startedAt = Date.now();
    await runtime.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    await runtime.stop();
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("logs and survives an unexpected queue error while polling", async () => {
    const lines: string[] = [];
    const queue: WorkerQueuePort = {
      claimNext() {
        return Promise.reject(
          Object.assign(new Error("synthetic queue outage"), { code: "57P01" }),
        );
      },
      complete() {
        return Promise.reject(new Error("not used"));
      },
      fail() {
        return Promise.reject(new Error("not used"));
      },
      cancel() {
        return Promise.reject(new Error("not used"));
      },
    };
    const runtime = createWorkerRuntime({
      queue,
      workerId: "worker-1",
      pollIntervalMs: 5,
      heartbeatIntervalMs: 1_000,
      logger: createLogger({
        level: "error",
        destination: {
          write(line: string): void {
            lines.push(line);
          },
        },
      }),
      heartbeat: () => Promise.resolve(),
    });

    await runtime.start();
    await waitFor(() => lines.length >= 1);
    await runtime.stop();

    const logged = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(logged).toMatchObject({
      service: "worker",
      workerId: "worker-1",
      errorCode: "57P01",
      msg: "worker loop error",
    });
    expect(lines.join("\n")).not.toContain("synthetic queue outage");
  });
});
