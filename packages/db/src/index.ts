export {
  createDatabasePool,
  pingDatabase,
  waitForDatabase,
  type DatabaseClient,
  type DatabasePool,
  type DatabasePoolOptions,
  type WaitForDatabaseOptions,
} from "./pool.js";

export {
  MIGRATIONS,
  planMigrations,
  runMigrations,
  type Migration,
  type MigrationPhase,
  type MigrationResult,
} from "./migrations.js";

export {
  DEFAULT_MAX_ATTEMPTS,
  DEFAULT_RETRY_DELAY_MS,
  cancelJob,
  claimNextJob,
  completeJob,
  enqueueJob,
  failJob,
  getJob,
  mapJobRow,
  waitForJob,
  type EnqueueJobInput,
  type EnqueueJobOptions,
  type WaitForJobOptions,
} from "./jobs.js";

export {
  createPostgresAuthStore,
  resetAdminPassword,
  type AdminRecord,
  type AuthStore,
  type CreateAdminInput,
  type CreateAdminResult,
  type CreateSessionInput,
  type LoginThrottleRecord,
  type RecordLoginFailureInput,
  type ResetAdminPasswordResult,
  type SessionRecord,
} from "./auth.js";

export {
  clearWorkerHeartbeat,
  getWorkerHealth,
  recordWorkerHeartbeat,
  type WorkerHealth,
} from "./heartbeat.js";

export {
  createPostgresAuditQueryStore,
  createPostgresAuditStore,
  insertAuditEvent,
  pruneAuditEvents,
  runAuditRetention,
  type AuditRetentionResult,
  type RunAuditRetentionOptions,
} from "./audit.js";

export {
  applyKillSwitch,
  cancelBacktestsForKillSwitch,
  createPostgresControlStore,
  type ApplyKillSwitchInput,
  type ApplyKillSwitchResult,
} from "./control.js";

export {
  createPostgresWatchlistStore,
  type AddWatchlistSymbolInput,
  type WatchlistRecord,
  type WatchlistStore,
} from "./watchlist.js";

export {
  createPostgresSecretVaultStore,
  rotateVaultSecrets,
  type ProviderConfigRecord,
  type RecordProviderTestInput,
  type RotateVaultSecretsOptions,
  type RotateVaultSecretsResult,
  type SaveEncryptedSecretInput,
  type SaveProviderConfigInput,
  type SaveProviderSecretsInput,
  type SecretVaultStore,
  type StoredVaultSecret,
  type VaultSecretMetadata,
} from "./vault.js";

export {
  createPostgresQuantStrategyStore,
  type ApprovalBindingInput,
  type ApproveWithBacktestInput,
  type CreateBacktestInput,
  type CreateQuantApprovalInput,
  type CreateQuantStrategyPlanInput,
  type DecideApprovalInput,
  type MarkBacktestFailedInput,
  type MarkBacktestRunningInput,
  type MarkBacktestSucceededInput,
  type QuantApprovalRecord,
  type QuantBacktestRecord,
  type QuantBacktestSummaryRecord,
  type QuantStrategyPlanRecord,
  type QuantStrategyStore,
} from "./quant-strategy.js";

export {
  createPostgresQuantChatStore,
  type AppendQuantMessageInput,
  type CreateQuantThreadInput,
  type QuantChatStore,
  type QuantMessageRecord,
  type QuantThreadRecord,
} from "./quant-chat.js";

export {
  createPostgresQuantDailyBriefStore,
  type QuantDailyBriefRecord,
  type QuantDailyBriefSaveResult,
  type QuantDailyBriefStore,
  type SaveQuantDailyBriefInput,
} from "./daily-brief.js";

export {
  createPostgresMacroCacheStore,
  type MacroCacheEntry,
  type MacroCacheStore,
} from "./macro-cache.js";

export {
  createPostgresChartWorkspaceStore,
  type ChartWorkspaceRecord,
  type ChartWorkspaceStore,
  type SaveChartWorkspaceInput,
} from "./chart-workspace.js";

export {
  createPostgresChartLayoutStore,
  type ChartLayoutRecord,
  type ChartLayoutStore,
  type SaveChartLayoutInput,
} from "./chart-layouts.js";
