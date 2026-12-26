import { z } from "zod";
import {
  PROVIDER_IDS,
  PROVIDER_SECRET_FIELDS,
  PROVIDER_TEST_REASONS,
} from "./providers.js";
import { VAULT_LOCK_REASONS } from "./vault.js";

export const AUDIT_ACTIONS = [
  "provider.credentials.saved",
  "provider.configuration.saved",
  "provider.credentials.deleted",
  "provider.connection.tested",
  "vault.rotated",
  "vault.locked_denied",
  "watchlist.symbol.added",
  "watchlist.symbol.removed",
  "chart.workspace.saved",
  "chart.layout.saved",
  "chart.layout.deleted",
  "quant.chat.completed",
  "quant.chat.failed",
  "quant.run.started",
  "quant.run.completed",
  "quant.run.failed",
  "quant.step.completed",
  "quant.tool.completed",
  "quant.tool.failed",
  "quant.tool.blocked",
  "quant.daily_brief.completed",
  "quant.daily_brief.failed",
  "quant.daily_brief.unavailable",
  "quant.approval.requested",
  "quant.approval.approved",
  "quant.approval.denied",
  "quant.approval.expired",
  "quant.approval.rejected",
  "quant.backtest.queued",
  "quant.backtest.started",
  "quant.backtest.completed",
  "quant.backtest.failed",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_OUTCOMES = [
  "created",
  "replaced",
  "deleted",
  "success",
  "failed",
  "denied",
] as const;

export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export const AUDIT_REASONS = [
  ...VAULT_LOCK_REASONS,
  ...PROVIDER_TEST_REASONS,
] as const;

export type AuditReason = (typeof AUDIT_REASONS)[number];

/**
 * Only fixed-shape metadata is allowed. There is intentionally no field for
 * secret values, raw provider payloads, request bodies or free-form strings.
 */
export const auditMetadataSchema = z
  .object({
    fields: z.array(z.enum(PROVIDER_SECRET_FIELDS)).max(8).optional(),
    reason: z.enum(AUDIT_REASONS).optional(),
    keyVersion: z.number().int().positive().max(2_147_483_647).optional(),
    previousKeyVersions: z
      .array(z.number().int().positive().max(2_147_483_647))
      .max(64)
      .optional(),
    rowsReencrypted: z.number().int().nonnegative().max(1_000_000).optional(),
    symbol: z
      .string()
      .min(1)
      .max(32)
      .regex(/^[A-Z0-9][A-Z0-9._/-]*$/)
      .optional(),
    layoutId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    layout: z.enum(["single", "grid"]).optional(),
    cellCount: z.number().int().min(1).max(4).optional(),
    model: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/)
      .optional(),
    mode: z.enum(["auto", "local_only", "explicit"]).optional(),
    runId: z.uuid().optional(),
    stepIndex: z.number().int().min(0).max(128).optional(),
    toolCallId: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/)
      .optional(),
    toolName: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
      .optional(),
    toolClass: z.enum(["auto", "approval", "forbidden", "unknown"]).optional(),
    argsHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    argsSummary: z.string().max(200).optional(),
    status: z
      .enum(["started", "completed", "failed", "denied", "aborted"])
      .optional(),
    durationMs: z.number().int().min(0).max(86_400_000).optional(),
    inputTokens: z.number().int().min(0).max(100_000_000).optional(),
    outputTokens: z.number().int().min(0).max(100_000_000).optional(),
    stepCount: z.number().int().min(0).max(128).optional(),
    toolCallCount: z.number().int().min(0).max(256).optional(),
    costUsd: z.number().finite().min(0).max(1_000_000).optional(),
    snapshotHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    revision: z.number().int().min(1).max(1_000_000).optional(),
    failureCode: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z][a-z0-9_]*$/)
      .optional(),
    citationCount: z.number().int().min(0).max(64).optional(),
    gapCount: z.number().int().min(0).max(64).optional(),
    markdownChars: z.number().int().min(0).max(20_000).optional(),
    planId: z.uuid().optional(),
    approvalId: z.uuid().optional(),
    backtestId: z.uuid().optional(),
    planHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    engineVersion: z
      .string()
      .min(1)
      .max(32)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/)
      .optional(),
    decision: z.enum(["approve", "deny"]).optional(),
    timeframe: z.string().min(1).max(8).optional(),
    barCount: z.number().int().min(0).max(5_000).optional(),
    tradeCount: z.number().int().min(0).max(1_000_000).optional(),
    codeChars: z.number().int().min(0).max(20_000).optional(),
  })
  .strict();

export type AuditMetadata = z.infer<typeof auditMetadataSchema>;

export const auditEventInputSchema = z
  .object({
    actor: z.string().min(1).max(320),
    action: z.enum(AUDIT_ACTIONS),
    provider: z.enum(PROVIDER_IDS).nullable(),
    outcome: z.enum(AUDIT_OUTCOMES),
    occurredAt: z.iso.datetime(),
    metadata: auditMetadataSchema.optional(),
  })
  .strict();

export type AuditEventInput = z.infer<typeof auditEventInputSchema>;

export interface AuditEventRecord {
  readonly id: string;
  readonly actor: string;
  readonly action: AuditAction;
  readonly provider: string | null;
  readonly outcome: AuditOutcome;
  readonly occurredAt: string;
  readonly metadata: AuditMetadata;
}

export interface AuditStore {
  append(input: AuditEventInput): Promise<void>;
}
