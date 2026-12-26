/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles */
import { describe, expect, it } from "vitest";
import { createLogger, type DestinationStream } from "@chartheart/shared";
import { createAuditRetentionScheduler } from "@chartheart/worker";

function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() >= deadline) {
        clearInterval(timer);
        reject(new Error("Timed out waiting for retention scheduler"));
      }
    }, 5);
  });
}

function captureLogger(): { readonly logger: ReturnType<typeof createLogger>; readonly lines: string[] } {
  const lines: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      lines.push(line);
    },
  };
  return { logger: createLogger({ level: "info", destination }), lines };
}

describe("periodic audit retention scheduler", () => {
  it("runs once at startup and periodically with deterministic runs", async () => {
    let runs = 0;
    const { logger, lines } = captureLogger();
    const scheduler = createAuditRetentionScheduler({
      run: async () => {
        runs += 1;
        return {
          retentionDays: 90,
          cutoff: "2026-09-27T00:00:00.000Z",
          prunedCount: 2,
        };
      },
      intervalMs: 5,
      logger,
    });
    scheduler.start();
    scheduler.start();
    await waitFor(() => runs >= 3);
    scheduler.stop();
    const runsAtStop = runs;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(runs).toBe(runsAtStop);
    expect(lines.join("\n")).toContain("audit.retention.pruned");
    expect(lines.join("\n")).toContain("prunedCount");
  });

  it("survives a failed retention run and keeps the periodic schedule", async () => {
    let runs = 0;
    const { logger, lines } = captureLogger();
    const scheduler = createAuditRetentionScheduler({
      run: async () => {
        runs += 1;
        if (runs === 1) {
          throw new Error("database unavailable");
        }
        return {
          retentionDays: 30,
          cutoff: "2026-11-26T00:00:00.000Z",
          prunedCount: 0,
        };
      },
      intervalMs: 10,
      logger,
    });
    expect(await scheduler.runOnce()).toBeNull();
    scheduler.start();
    await waitFor(() => lines.join("\n").includes("audit.retention.pruned"));
    scheduler.stop();
    expect(runs).toBeGreaterThanOrEqual(2);
    expect(lines.join("\n")).toContain("audit.retention.failed");
  });
});
