import { z } from "zod";
import {
  PROVIDER_IDS,
  PROVIDER_SECRET_FIELDS,
  PROVIDER_TEST_REASONS,
} from "./providers.js";
import { VAULT_LOCK_REASONS } from "./vault.js";

export const AUDIT_ACTIONS = [
  "auth.setup.completed",
  "auth.setup.failed",
  "auth.login.succeeded",
  "auth.login.failed",
  "auth.login.throttled",
  "auth.logout",
  "auth.logout_all",
  "provider.credentials.saved",
  "provider.configuration.saved",
  "provider.credentials.deleted",
  "provider.connection.tested",
  "provider.disabled",
  "provider.enabled",
  "vault.rotated",
  "vault.locked_denied",
  "watchlist.symbol.added",
  "watchlist.symbol.removed",
  "chart.workspace.saved",
  "chart.layout.saved",
  "chart.layout.deleted",
  "kill_switch.enabled",
  "kill_switch.disabled",
  "audit.retention.pruned",
  "quant.chat.completed",
  "quant.chat.failed",
  "quant.run.started",
  "quant.run.completed",
  "quant.run.failed",
  "quant.run.blocked",
  "quant.step.completed",
  "quant.tool.completed",
  "quant.tool.failed",
  "quant.tool.blocked",
  "quant.daily_brief.completed",
  "quant.daily_brief.failed",
  "quant.daily_brief.unavailable",
  "quant.daily_brief.blocked",
  "quant.approval.requested",
  "quant.approval.approved",
  "quant.approval.denied",
  "quant.approval.expired",
  "quant.approval.rejected",
  "quant.backtest.queued",
  "quant.backtest.started",
  "quant.backtest.completed",
  "quant.backtest.failed",
  "quant.backtest.cancelled",
  "quant.backtest.blocked",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_OUTCOMES = [
  "created",
  "replaced",
  "deleted",
  "success",
  "failed",
  "denied",
  "enabled",
  "disabled",
  "pruned",
  "cancelled",
  "blocked",
] as const;

export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export const AUDIT_CONTROL_REASONS = [
  "kill_switch_active",
  "provider_disabled",
  "manual",
  "retention_window",
] as const;

export const AUDIT_REASONS = [
  ...VAULT_LOCK_REASONS,
  ...PROVIDER_TEST_REASONS,
  ...AUDIT_CONTROL_REASONS,
] as const;

export type AuditReason = (typeof AUDIT_REASONS)[number];

export const AUDIT_CATEGORIES = [
  "auth",
  "admin",
  "provider",
  "agent",
  "approval",
  "backtest",
  "kill_switch",
  "retention",
] as const;

export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_RETENTION_DEFAULT_DAYS = 90;
export const AUDIT_RETENTION_MIN_DAYS = 30;
export const AUDIT_RETENTION_MAX_DAYS = 3_650;
export const AUDIT_QUERY_DEFAULT_LIMIT = 50;
export const AUDIT_QUERY_MAX_LIMIT = 200;
export const AUDIT_EXPORT_MAX_EVENTS = 5_000;

export function auditCategoryForAction(action: AuditAction): AuditCategory {
  if (action.startsWith("auth.")) {
    return "auth";
  }
  if (action.startsWith("provider.") || action.startsWith("vault.")) {
    return "provider";
  }
  if (action.startsWith("kill_switch.")) {
    return "kill_switch";
  }
  if (action.startsWith("audit.retention.")) {
    return "retention";
  }
  if (action.startsWith("quant.approval.")) {
    return "approval";
  }
  if (action.startsWith("quant.backtest.")) {
    return "backtest";
  }
  if (
    action.startsWith("quant.chat.") ||
    action.startsWith("quant.run.") ||
    action.startsWith("quant.step.") ||
    action.startsWith("quant.tool.") ||
    action.startsWith("quant.daily_brief.")
  ) {
    return "agent";
  }
  return "admin";
}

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
    state: z.enum(["enabled", "disabled"]).optional(),
    retentionDays: z
      .number()
      .int()
      .min(AUDIT_RETENTION_MIN_DAYS)
      .max(AUDIT_RETENTION_MAX_DAYS)
      .optional(),
    prunedCount: z.number().int().min(0).max(10_000_000).optional(),
    cutoff: z.iso.datetime().optional(),
    cancelledBacktests: z.number().int().min(0).max(1_000_000).optional(),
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

export const auditEventRecordSchema = z
  .object({
    id: z.uuid(),
    actor: z.string().min(1).max(320),
    action: z.enum(AUDIT_ACTIONS),
    provider: z.enum(PROVIDER_IDS).nullable(),
    outcome: z.enum(AUDIT_OUTCOMES),
    occurredAt: z.iso.datetime(),
    metadata: auditMetadataSchema,
  })
  .strict();

export interface AuditEventRecord {
  readonly id: string;
  readonly actor: string;
  readonly action: AuditAction;
  readonly provider: string | null;
  readonly outcome: AuditOutcome;
  readonly occurredAt: string;
  readonly metadata: AuditMetadata;
}

export const auditQuerySchema = z
  .object({
    category: z.enum(AUDIT_CATEGORIES).optional(),
    action: z.enum(AUDIT_ACTIONS).optional(),
    provider: z.enum(PROVIDER_IDS).optional(),
    outcome: z.enum(AUDIT_OUTCOMES).optional(),
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(AUDIT_QUERY_MAX_LIMIT)
      .optional(),
    offset: z.coerce.number().int().min(0).max(10_000_000).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.from !== undefined &&
      value.to !== undefined &&
      Date.parse(value.from) > Date.parse(value.to)
    ) {
      context.addIssue({
        code: "custom",
        path: ["from"],
        message: "The from timestamp must not be after the to timestamp",
      });
    }
  });

export type AuditQuery = z.infer<typeof auditQuerySchema>;

export interface AuditQueryFilters {
  readonly category?: AuditCategory;
  readonly action?: AuditAction;
  readonly provider?: (typeof PROVIDER_IDS)[number];
  readonly outcome?: AuditOutcome;
  readonly from?: string;
  readonly to?: string;
}

export const auditListResponseSchema = z
  .object({
    schemaVersion: z.literal(1),
    events: z.array(auditEventRecordSchema).max(AUDIT_QUERY_MAX_LIMIT),
    total: z.number().int().min(0),
    limit: z.number().int().min(1).max(AUDIT_QUERY_MAX_LIMIT),
    offset: z.number().int().min(0),
  })
  .strict();

export type AuditListResponse = z.infer<typeof auditListResponseSchema>;

export const auditExportResponseSchema = z
  .object({
    schemaVersion: z.literal(1),
    exportedAt: z.iso.datetime(),
    filters: z
      .object({
        category: z.enum(AUDIT_CATEGORIES).optional(),
        action: z.enum(AUDIT_ACTIONS).optional(),
        provider: z.enum(PROVIDER_IDS).optional(),
        outcome: z.enum(AUDIT_OUTCOMES).optional(),
        from: z.iso.datetime().optional(),
        to: z.iso.datetime().optional(),
      })
      .strict(),
    count: z.number().int().min(0).max(AUDIT_EXPORT_MAX_EVENTS),
    truncated: z.boolean(),
    events: z.array(auditEventRecordSchema).max(AUDIT_EXPORT_MAX_EVENTS),
  })
  .strict();

export type AuditExportResponse = z.infer<typeof auditExportResponseSchema>;

export interface AuditStore {
  append(input: AuditEventInput): Promise<void>;
}

/**
 * Read-only query/export port for the append-only Audit Log. It intentionally
 * exposes no update or delete methods.
 */
export interface AuditQueryStore {
  list(
    filters: AuditQueryFilters,
    limit: number,
    offset: number,
  ): Promise<{
    readonly events: readonly AuditEventRecord[];
    readonly total: number;
  }>;
  exportEvents(
    filters: AuditQueryFilters,
    limit: number,
  ): Promise<{
    readonly events: readonly AuditEventRecord[];
    readonly truncated: boolean;
  }>;
}
