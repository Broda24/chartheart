import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  applyKillSwitch,
  cancelBacktestsForKillSwitch,
  claimNextJob,
  createDatabasePool,
  createPostgresAuditQueryStore,
  createPostgresAuditStore,
  createPostgresControlStore,
  createPostgresQuantStrategyStore,
  enqueueJob,
  runAuditRetention,
  runMigrations,
  type DatabaseClient,
  type DatabasePool,
} from "@chartheart/db";
import {
  backtestJobPayloadSchema,
  backtestRequestSchema,
  computeBacktestRequestHash,
} from "@chartheart/shared";

const databaseUrl = process.env.CHARTHEART_TEST_DATABASE_URL;
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const golden = JSON.parse(
  readFileSync(
    `${repoRoot}/addons/pinets/test/fixtures/golden-request.json`,
    "utf8",
  ),
) as { readonly request: unknown };

describe.skipIf(databaseUrl === undefined)(
  "Postgres Audit Log queries, retention and control state integration",
  () => {
    let pool: DatabasePool;
    let lockPool: DatabasePool;
    let lockClient: DatabaseClient;

    beforeAll(async () => {
      if (databaseUrl === undefined) {
        return;
      }
      lockPool = createDatabasePool(databaseUrl, { max: 1 });
      lockClient = await lockPool.connect();
      await lockClient.query("SELECT pg_advisory_lock(20261225, 25)");
      pool = createDatabasePool(databaseUrl, { max: 4 });
    });

    afterAll(async () => {
      await pool?.end();
      if (lockClient !== undefined) {
        await lockClient.query("SELECT pg_advisory_unlock(20261225, 25)");
        lockClient.release();
      }
      await lockPool?.end();
    });

    beforeEach(async () => {
      if (databaseUrl === undefined) {
        return;
      }
      await runMigrations(pool);
      await pool.query(
        "TRUNCATE audit_events, quant_backtests, quant_approvals, quant_strategy_plans, jobs CASCADE",
      );
      await pool.query("DELETE FROM provider_controls");
      await pool.query(
        "UPDATE kill_switch_state SET paused = false, updated_by = 'system', updated_at = now() WHERE id = 1",
      );
    });

    it("applies migrations idempotently and keeps the audit trigger protecting ordinary mutations", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const second = await runMigrations(pool);
      expect(second.applied).toEqual([]);
      const audit = createPostgresAuditStore(pool);
      await audit.append({
        actor: "admin:retention-test@example.test",
        action: "auth.login.succeeded",
        provider: null,
        outcome: "success",
        occurredAt: "2026-12-26T10:00:00.000Z",
      });
      await expect(
        pool.query("UPDATE audit_events SET outcome = 'denied'"),
      ).rejects.toThrow(/append-only/i);
      await expect(
        pool.query("DELETE FROM audit_events"),
      ).rejects.toThrow(/append-only/i);
    });

    it("lists, filters, paginates and exports audit events without mutation methods", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const audit = createPostgresAuditStore(pool);
      const events = [
        {
          actor: "anonymous",
          action: "auth.login.failed" as const,
          provider: null,
          outcome: "failed" as const,
          occurredAt: "2026-12-26T09:00:00.000Z",
          metadata: { failureCode: "invalid_credentials" },
        },
        {
          actor: "admin:operator@example.test",
          action: "kill_switch.enabled" as const,
          provider: null,
          outcome: "enabled" as const,
          occurredAt: "2026-12-26T10:00:00.000Z",
          metadata: { state: "enabled" as const, reason: "manual" as const },
        },
        {
          actor: "cli",
          action: "provider.disabled" as const,
          provider: "coinbase" as const,
          outcome: "disabled" as const,
          occurredAt: "2026-12-26T10:05:00.000Z",
          metadata: { state: "disabled" as const, reason: "manual" as const },
        },
        {
          actor: "admin:operator@example.test",
          action: "provider.credentials.saved" as const,
          provider: "alpaca" as const,
          outcome: "created" as const,
          occurredAt: "2026-12-26T10:10:00.000Z",
          metadata: { fields: ["api_key" as const, "api_secret" as const] },
        },
      ];
      for (const event of events) {
        await audit.append(event);
      }
      const query = createPostgresAuditQueryStore(pool);
      const all = await query.list({}, 50, 0);
      expect(all.total).toBe(4);
      expect(all.events.map((event) => event.action)).toEqual([
        "provider.credentials.saved",
        "provider.disabled",
        "kill_switch.enabled",
        "auth.login.failed",
      ]);
      expect(typeof (query as unknown as Record<string, unknown>).update).toBe(
        "undefined",
      );
      expect(typeof (query as unknown as Record<string, unknown>).delete).toBe(
        "undefined",
      );

      const authOnly = await query.list({ category: "auth" }, 50, 0);
      expect(authOnly.total).toBe(1);
      expect(authOnly.events[0]?.action).toBe("auth.login.failed");

      const providerOnly = await query.list({ provider: "coinbase" }, 50, 0);
      expect(providerOnly.events.map((event) => event.action)).toEqual([
        "provider.disabled",
      ]);
      const killSwitchOnly = await query.list(
        { category: "kill_switch" },
        50,
        0,
      );
      expect(killSwitchOnly.events.map((event) => event.action)).toEqual([
        "kill_switch.enabled",
      ]);
      const range = await query.list(
        {
          from: "2026-12-26T10:00:00.000Z",
          to: "2026-12-26T10:05:00.000Z",
        },
        50,
        0,
      );
      expect(range.events.map((event) => event.action)).toEqual([
        "provider.disabled",
        "kill_switch.enabled",
      ]);
      const paged = await query.list({}, 2, 1);
      expect(paged.total).toBe(4);
      expect(paged.events.map((event) => event.action)).toEqual([
        "provider.disabled",
        "kill_switch.enabled",
      ]);
      const exported = await query.exportEvents({ category: "auth" }, 1);
      expect(exported.truncated).toBe(false);
      expect(exported.events).toHaveLength(1);
      const truncated = await query.exportEvents({}, 2);
      expect(truncated.truncated).toBe(true);
      expect(truncated.events).toHaveLength(2);
    });

    it("prunes only events older than the retention cutoff, records the run and enforces the minimum window", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const audit = createPostgresAuditStore(pool);
      await audit.append({
        actor: "admin:retention-test@example.test",
        action: "auth.login.succeeded",
        provider: null,
        outcome: "success",
        occurredAt: "2026-01-01T00:00:00.000Z",
      });
      await audit.append({
        actor: "admin:retention-test@example.test",
        action: "auth.login.succeeded",
        provider: null,
        outcome: "success",
        occurredAt: "2026-12-20T00:00:00.000Z",
      });
      await expect(
        runAuditRetention(pool, {
          days: 29,
          now: "2026-12-26T00:00:00.000Z",
          actor: "worker:test",
        }),
      ).rejects.toThrow(/between 30 and 3650/);
      const result = await runAuditRetention(pool, {
        days: 30,
        now: "2026-12-26T00:00:00.000Z",
        actor: "worker:test",
      });
      expect(result).toEqual({
        retentionDays: 30,
        cutoff: "2026-11-26T00:00:00.000Z",
        prunedCount: 1,
      });
      const query = createPostgresAuditQueryStore(pool);
      const remaining = await query.list({}, 50, 0);
      expect(remaining.total).toBe(2);
      expect(remaining.events.some((event) => event.occurredAt === "2026-01-01T00:00:00.000Z")).toBe(false);
      expect(remaining.events.some((event) => event.occurredAt === "2026-12-20T00:00:00.000Z")).toBe(true);
      const retentionEvent = remaining.events.find(
        (event) => event.action === "audit.retention.pruned",
      );
      expect(retentionEvent).toMatchObject({
        actor: "worker:test",
        action: "audit.retention.pruned",
        outcome: "pruned",
        occurredAt: "2026-12-26T00:00:00.000Z",
        metadata: {
          retentionDays: 30,
          cutoff: "2026-11-26T00:00:00.000Z",
          prunedCount: 1,
          reason: "retention_window",
        },
      });
      await expect(
        pool.query("DELETE FROM audit_events WHERE occurred_at < now()"),
      ).rejects.toThrow(/append-only/i);
    });

    it("persists global and per-provider control state across store instances", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const store = createPostgresControlStore(pool);
      expect(await store.getKillSwitch()).toMatchObject({ paused: false });
      expect(await store.isKillSwitchPaused()).toBe(false);
      expect(await store.listProviderControls()).toEqual([]);

      await store.setKillSwitch({
        paused: true,
        updatedBy: "admin:operator@example.test",
        now: "2026-12-26T10:00:00.000Z",
      });
      await store.setProviderDisabled({
        provider: "coinbase",
        disabled: true,
        updatedBy: "cli",
        now: "2026-12-26T10:01:00.000Z",
      });
      const restarted = createPostgresControlStore(pool);
      expect(await restarted.getKillSwitch()).toEqual({
        paused: true,
        updatedAt: "2026-12-26T10:00:00.000Z",
        updatedBy: "admin:operator@example.test",
      });
      expect(await restarted.isProviderDisabled("coinbase")).toBe(true);
      expect(await restarted.isProviderDisabled("alpaca")).toBe(false);
      expect(await restarted.listProviderControls()).toEqual([
        {
          provider: "coinbase",
          disabled: true,
          updatedAt: "2026-12-26T10:01:00.000Z",
          updatedBy: "cli",
        },
      ]);
      await restarted.setProviderDisabled({
        provider: "coinbase",
        disabled: false,
        updatedBy: "cli",
        now: "2026-12-26T10:02:00.000Z",
      });
      expect(await restarted.isProviderDisabled("coinbase")).toBe(false);
    });

    it("cancels queued and running backtests, approvals and jobs terminally on Kill Switch enable", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const request = backtestRequestSchema.parse(golden.request);
      const requestHash = computeBacktestRequestHash(request);
      const strategyStore = createPostgresQuantStrategyStore(pool);
      await strategyStore.createPlanWithApproval({
        plan: {
          id: request.planId,
          runId: request.runId,
          threadId: null,
          operatorEmail: "operator-retention@example.test",
          sessionHash: "a".repeat(64),
          toolCallId: "call_retention_1",
          toolName: "pine_draft",
          title: "Retention test plan",
          summary: "Kill switch cancellation test.",
          code: request.code,
          symbol: request.symbol,
          timeframe: request.timeframe,
          rangePreset: request.rangePreset,
          planHash: request.planHash,
          argsHash: "b".repeat(64),
          parameters: request.parameters,
          costModel: request.costModel,
          initialCapital: request.initialCapital,
          snapshot: request.snapshot,
          createdAt: "2026-12-26T09:00:00.000Z",
          createdBy: "admin:operator-retention@example.test",
        },
        approval: {
          id: request.approvalId,
          planId: request.planId,
          operatorEmail: "operator-retention@example.test",
          sessionHash: "a".repeat(64),
          threadId: null,
          runId: request.runId,
          toolCallId: "call_retention_1",
          toolName: "pine_draft",
          planHash: request.planHash,
          argsHash: "b".repeat(64),
          createdAt: "2026-12-26T09:00:00.000Z",
          expiresAt: "2026-12-26T09:10:00.000Z",
        },
      });
      await strategyStore.approveWithBacktest({
        id: request.approvalId,
        operatorEmail: "operator-retention@example.test",
        sessionHash: "a".repeat(64),
        planHash: request.planHash,
        argsHash: "b".repeat(64),
        runId: request.runId,
        toolCallId: "call_retention_1",
        now: "2026-12-26T09:00:00.000Z",
        decidedBy: "admin:operator-retention@example.test",
        backtest: {
          id: request.backtestId,
          planId: request.planId,
          approvalId: request.approvalId,
          runId: request.runId,
          threadId: null,
          operatorEmail: "operator-retention@example.test",
          requestHash,
          request,
          createdAt: "2026-12-26T09:00:00.000Z",
        },
      });
      await strategyStore.markBacktestRunning({
        backtestId: request.backtestId,
        approvalId: request.approvalId,
        now: "2026-12-26T09:00:30.000Z",
      });
      const jobPayload = backtestJobPayloadSchema.parse({
        schemaVersion: 1,
        backtestId: request.backtestId,
        approvalId: request.approvalId,
        planId: request.planId,
        planHash: request.planHash,
        requestHash,
      });
      const job = await enqueueJob(pool, {
        type: "backtest_run",
        payload: jobPayload,
        maxAttempts: 1,
      });
      const claimed = await claimNextJob(pool, "worker-retention");
      expect(claimed?.id).toBe(job.id);

      const cancelled = await cancelBacktestsForKillSwitch(
        pool,
        "2026-12-26T10:00:00.000Z",
      );
      expect(cancelled).toEqual([
        {
          backtestId: request.backtestId,
          approvalId: request.approvalId,
          planId: request.planId,
          runId: request.runId,
          planHash: request.planHash,
          snapshotHash: request.snapshot.snapshotHash,
          symbol: request.symbol,
          timeframe: request.timeframe,
          barCount: request.snapshot.barCount,
        },
      ]);
      const failedBacktest = await strategyStore.getBacktest(request.backtestId);
      expect(failedBacktest).toMatchObject({
        status: "failed",
        errorCode: "kill_switch_active",
        completedAt: "2026-12-26T10:00:00.000Z",
      });
      expect(failedBacktest?.errorMessage).toContain("Kill Switch");
      expect(await strategyStore.getApproval(request.approvalId)).toMatchObject({
        status: "failed",
        failureCode: "kill_switch_active",
      });
      const cancelledJob = await pool.query<{
        status: string;
        last_error: string;
        locked_by: string | null;
      }>("SELECT status, last_error, locked_by FROM jobs WHERE id = $1", [
        job.id,
      ]);
      expect(cancelledJob.rows[0]).toEqual({
        status: "failed",
        last_error: "kill_switch_active",
        locked_by: null,
      });
    });

    it("applies a transactional Kill Switch transition with audit events", async () => {
      if (databaseUrl === undefined) {
        return;
      }
      const result = await applyKillSwitch(pool, {
        paused: true,
        actor: "cli",
        now: "2026-12-26T11:00:00.000Z",
      });
      expect(result.state).toMatchObject({
        paused: true,
        updatedBy: "cli",
        updatedAt: "2026-12-26T11:00:00.000Z",
      });
      const query = createPostgresAuditQueryStore(pool);
      const events = await query.list({ category: "kill_switch" }, 50, 0);
      expect(events.events).toHaveLength(1);
      expect(events.events[0]).toMatchObject({
        actor: "cli",
        action: "kill_switch.enabled",
        outcome: "enabled",
        metadata: {
          state: "enabled",
          reason: "manual",
          cancelledBacktests: 0,
        },
      });
      const disabled = await applyKillSwitch(pool, {
        paused: false,
        actor: "cli",
        now: "2026-12-26T11:05:00.000Z",
      });
      expect(disabled.state.paused).toBe(false);
      const all = await query.list({}, 50, 0);
      expect(all.events.map((event) => event.action).sort()).toEqual([
        "kill_switch.disabled",
        "kill_switch.enabled",
      ]);

      // The cancellation path is audited when a running backtest exists.
      const request = backtestRequestSchema.parse(golden.request);
      const strategyStore = createPostgresQuantStrategyStore(pool);
      await strategyStore.createPlanWithApproval({
        plan: {
          id: request.planId,
          runId: request.runId,
          threadId: null,
          operatorEmail: "operator-audit@example.test",
          sessionHash: "c".repeat(64),
          toolCallId: "call_audit_cancel",
          toolName: "pine_draft",
          title: "Audited cancellation plan",
          summary: "Audited cancellation.",
          code: request.code,
          symbol: request.symbol,
          timeframe: request.timeframe,
          rangePreset: request.rangePreset,
          planHash: request.planHash,
          argsHash: "d".repeat(64),
          parameters: request.parameters,
          costModel: request.costModel,
          initialCapital: request.initialCapital,
          snapshot: request.snapshot,
          createdAt: "2026-12-26T11:10:00.000Z",
          createdBy: "admin:operator-audit@example.test",
        },
        approval: {
          id: request.approvalId,
          planId: request.planId,
          operatorEmail: "operator-audit@example.test",
          sessionHash: "c".repeat(64),
          threadId: null,
          runId: request.runId,
          toolCallId: "call_audit_cancel",
          toolName: "pine_draft",
          planHash: request.planHash,
          argsHash: "d".repeat(64),
          createdAt: "2026-12-26T11:10:00.000Z",
          expiresAt: "2026-12-26T11:20:00.000Z",
        },
      });
      await strategyStore.approveWithBacktest({
        id: request.approvalId,
        operatorEmail: "operator-audit@example.test",
        sessionHash: "c".repeat(64),
        planHash: request.planHash,
        argsHash: "d".repeat(64),
        runId: request.runId,
        toolCallId: "call_audit_cancel",
        now: "2026-12-26T11:10:00.000Z",
        decidedBy: "admin:operator-audit@example.test",
        backtest: {
          id: request.backtestId,
          planId: request.planId,
          approvalId: request.approvalId,
          runId: request.runId,
          threadId: null,
          operatorEmail: "operator-audit@example.test",
          requestHash: computeBacktestRequestHash(request),
          request,
          createdAt: "2026-12-26T11:10:00.000Z",
        },
      });
      const applied = await applyKillSwitch(pool, {
        paused: true,
        actor: "cli",
        now: "2026-12-26T11:15:00.000Z",
      });
      expect(applied.cancelledBacktests).toHaveLength(1);
      const backtestEvents = await query.list({ category: "backtest" }, 50, 0);
      expect(backtestEvents.events).toHaveLength(1);
      expect(backtestEvents.events[0]).toMatchObject({
        actor: "cli",
        action: "quant.backtest.cancelled",
        outcome: "cancelled",
        metadata: {
          backtestId: request.backtestId,
          approvalId: request.approvalId,
          failureCode: "kill_switch_active",
          status: "aborted",
        },
      });
    });
  },
);
