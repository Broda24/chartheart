import type { AuditRetentionResult } from "@chartheart/db";
import type { Logger } from "@chartheart/shared";

export interface AuditRetentionSchedulerOptions {
  readonly run: () => Promise<AuditRetentionResult>;
  readonly intervalMs: number;
  readonly logger: Logger;
  readonly now?: () => Date;
}

export interface AuditRetentionScheduler {
  runOnce(): Promise<AuditRetentionResult | null>;
  start(): void;
  stop(): void;
}

/**
 * Periodic Audit Log retention job. Runs once immediately and then on the
 * configured interval; the clock and run function are injected so tests can
 * verify the schedule deterministically.
 */
export function createAuditRetentionScheduler(
  options: AuditRetentionSchedulerOptions,
): AuditRetentionScheduler {
  const intervalMs = Math.max(1, Math.trunc(options.intervalMs));
  let timer: NodeJS.Timeout | null = null;
  let started = false;
  let running = false;

  const runOnce = async (): Promise<AuditRetentionResult | null> => {
    if (running) {
      return null;
    }
    running = true;
    try {
      const result = await options.run();
      options.logger.info(
        {
          service: "worker",
          event: "audit.retention.pruned",
          retentionDays: result.retentionDays,
          cutoff: result.cutoff,
          prunedCount: result.prunedCount,
        },
        "audit retention run completed",
      );
      return result;
    } catch (error) {
      options.logger.error(
        {
          service: "worker",
          event: "audit.retention.failed",
          errorName: error instanceof Error ? error.name : "Error",
        },
        "audit retention run failed",
      );
      return null;
    } finally {
      running = false;
    }
  };

  return {
    runOnce,
    start(): void {
      if (started) {
        return;
      }
      started = true;
      void runOnce();
      timer = setInterval(() => {
        void runOnce();
      }, intervalMs);
      timer.unref?.();
    },
    stop(): void {
      started = false;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
