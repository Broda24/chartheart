import { describe, expect, it } from "vitest";
import { MIGRATIONS, planMigrations } from "@chartheart/db";

describe("expand/contract migration plan", () => {
  it("publishes ordered, unique expand and contract migrations", () => {
    const ids = MIGRATIONS.map((migration) => migration.id);
    expect(ids).toEqual([...ids].sort((left, right) => left.localeCompare(right)));
    expect(new Set(ids).size).toBe(ids.length);
    expect(MIGRATIONS.some((migration) => migration.phase === "expand")).toBe(true);
    expect(MIGRATIONS.some((migration) => migration.phase === "contract")).toBe(true);
    for (const migration of MIGRATIONS) {
      expect(migration.sql.trim().length).toBeGreaterThan(0);
    }
  });

  it("keeps each migration idempotent when its SQL is applied directly", () => {
    const expand = MIGRATIONS.find((migration) => migration.id === "0001_expand_baseline");
    const contract = MIGRATIONS.find((migration) => migration.id === "0002_contract_baseline");

    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS jobs/);
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS worker_heartbeats/);
    expect(expand?.sql).toMatch(/CREATE INDEX IF NOT EXISTS/);
    expect(contract?.sql).toMatch(/pg_constraint/);
    expect(contract?.sql).toMatch(/ADD CONSTRAINT jobs_status_check/);
  });

  it("creates the single-admin, hashed-session and login-throttle tables", () => {
    const authExpand = MIGRATIONS.find((migration) => migration.id === "0003_expand_auth");
    const authContract = MIGRATIONS.find((migration) => migration.id === "0004_contract_auth");

    expect(authExpand?.phase).toBe("expand");
    expect(authExpand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS admin_users/);
    expect(authExpand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS sessions/);
    expect(authExpand?.sql).toMatch(/token_hash text NOT NULL UNIQUE/);
    expect(authExpand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS login_throttles/);
    expect(authContract?.phase).toBe("contract");
    expect(authContract?.sql).toMatch(/admin_users_singleton_check/);
    expect(authContract?.sql).toMatch(/sessions_expiry_check/);
    expect(authContract?.sql).toMatch(/login_throttles_attempts_check/);
  });

  it("creates the vault, provider settings and append-only audit tables via expand/contract", () => {
    const expand = MIGRATIONS.find(
      (migration) => migration.id === "0005_expand_vault_and_audit",
    );
    const contract = MIGRATIONS.find(
      (migration) => migration.id === "0006_contract_vault_and_audit",
    );

    expect(expand?.phase).toBe("expand");
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS vault_secrets/);
    expect(expand?.sql).toMatch(/key_version integer NOT NULL/);
    expect(expand?.sql).toMatch(/nonce bytea NOT NULL/);
    expect(expand?.sql).toMatch(/ciphertext bytea NOT NULL/);
    expect(expand?.sql).toMatch(/auth_tag bytea NOT NULL/);
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS provider_configs/);
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS audit_events/);
    expect(expand?.sql).toMatch(/CREATE INDEX IF NOT EXISTS audit_events_occurred_at_idx/);

    expect(contract?.phase).toBe("contract");
    expect(contract?.sql).toMatch(/vault_secrets_crypto_check/);
    expect(contract?.sql).toMatch(/octet_length\(nonce\) = 12/);
    expect(contract?.sql).toMatch(/octet_length\(auth_tag\) = 16/);
    expect(contract?.sql).toMatch(/provider_configs_test_outcome_check/);
    expect(contract?.sql).toMatch(/audit_events_identity_check/);
    expect(contract?.sql).toMatch(/chartheart_prevent_audit_mutation/);
    expect(contract?.sql).toMatch(/BEFORE UPDATE OR DELETE ON audit_events/);
  });

  it("describes the versioned 0007 expand macro cache migration", () => {
    const expand = MIGRATIONS.find(
      (migration) => migration.id === "0007_expand_macro_cache",
    );
    expect(expand?.phase).toBe("expand");
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS macro_cache/);
    expect(expand?.sql).toMatch(/payload jsonb NOT NULL/);
    expect(expand?.sql).toMatch(/fetched_at timestamptz NOT NULL/);
    expect(expand?.sql).toMatch(/CREATE INDEX IF NOT EXISTS macro_cache_fetched_at_idx/);
  });

  it("describes the versioned 0012/0013 chart layout migrations", () => {
    const expand = MIGRATIONS.find(
      (migration) => migration.id === "0012_expand_chart_layouts",
    );
    const contract = MIGRATIONS.find(
      (migration) => migration.id === "0013_contract_chart_layouts",
    );
    expect(expand?.phase).toBe("expand");
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS chart_layouts/);
    expect(expand?.sql).toMatch(/layout_id text NOT NULL/);
    expect(expand?.sql).toMatch(/PRIMARY KEY \(operator_email, layout_id\)/);
    expect(contract?.phase).toBe("contract");
    expect(contract?.sql).toMatch(/chart_layouts_layout_id_check/);
    expect(contract?.sql).toMatch(/chart_layouts_timestamps_check/);
  });

  it("describes the versioned 0014/0015 Quant chat and provider model migrations", () => {
    const expand = MIGRATIONS.find(
      (migration) => migration.id === "0014_expand_quant_chat",
    );
    const contract = MIGRATIONS.find(
      (migration) => migration.id === "0015_contract_quant_chat",
    );
    expect(expand?.phase).toBe("expand");
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS quant_threads/);
    expect(expand?.sql).toMatch(/operator_email text NOT NULL REFERENCES admin_users/);
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS quant_messages/);
    expect(expand?.sql).toMatch(/message_index integer NOT NULL/);
    expect(expand?.sql).toMatch(/document json NOT NULL/);
    expect(expand?.sql).toMatch(/UNIQUE \(thread_id, message_index\)/);
    expect(expand?.sql).toMatch(
      /ALTER TABLE provider_configs\s+ADD COLUMN IF NOT EXISTS models jsonb NOT NULL DEFAULT '\[\]'::jsonb/,
    );
    expect(expand?.sql).toMatch(/quant_threads_operator_updated_idx/);
    expect(expand?.sql).toMatch(/quant_messages_thread_index_idx/);
    expect(contract?.phase).toBe("contract");
    expect(contract?.sql).toMatch(/quant_threads_operator_email_check/);
    expect(contract?.sql).toMatch(/quant_threads_title_check/);
    expect(contract?.sql).toMatch(/quant_messages_document_check/);
    expect(contract?.sql).toMatch(/quant_messages_role_check/);
    expect(contract?.sql).toMatch(/provider_configs_models_check/);
    expect(contract?.sql).toMatch(/quant_messages_timestamps_check/);
  });

  it("describes the versioned 0016/0017 AI Daily Brief persistence migrations", () => {
    const expand = MIGRATIONS.find(
      (migration) => migration.id === "0016_expand_quant_daily_briefs",
    );
    const contract = MIGRATIONS.find(
      (migration) => migration.id === "0017_contract_quant_daily_briefs",
    );
    expect(expand?.phase).toBe("expand");
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS quant_daily_briefs/);
    expect(expand?.sql).toMatch(/snapshot_hash text PRIMARY KEY/);
    expect(expand?.sql).toMatch(/run_id uuid NOT NULL UNIQUE/);
    expect(expand?.sql).toMatch(/revision integer NOT NULL DEFAULT 1/);
    expect(expand?.sql).toMatch(/markdown text NOT NULL/);
    expect(expand?.sql).toMatch(/citations jsonb NOT NULL/);
    expect(expand?.sql).toMatch(/gaps jsonb NOT NULL/);
    expect(expand?.sql).toMatch(/created_at timestamptz NOT NULL/);
    expect(expand?.sql).toMatch(/replaced_at timestamptz/);
    expect(expand?.sql).toMatch(/quant_daily_briefs_updated_at_idx/);
    expect(contract?.phase).toBe("contract");
    expect(contract?.sql).toMatch(/quant_daily_briefs_snapshot_hash_check/);
    expect(contract?.sql).toMatch(/quant_daily_briefs_revision_check/);
    expect(contract?.sql).toMatch(/quant_daily_briefs_identity_check/);
    expect(contract?.sql).toMatch(/quant_daily_briefs_content_check/);
    expect(contract?.sql).toMatch(/quant_daily_briefs_timestamps_check/);
  });

  it("describes the versioned 0018/0019 Quant strategy, approval and backtest migrations", () => {
    const expand = MIGRATIONS.find(
      (migration) => migration.id === "0018_expand_quant_strategy",
    );
    const contract = MIGRATIONS.find(
      (migration) => migration.id === "0019_contract_quant_strategy",
    );
    expect(expand?.phase).toBe("expand");
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS quant_strategy_plans/);
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS quant_approvals/);
    expect(expand?.sql).toMatch(/CREATE TABLE IF NOT EXISTS quant_backtests/);
    expect(expand?.sql).toMatch(/plan_hash text NOT NULL/);
    expect(expand?.sql).toMatch(/session_hash text NOT NULL/);
    expect(expand?.sql).toMatch(/expires_at timestamptz NOT NULL/);
    expect(expand?.sql).toMatch(/status text NOT NULL DEFAULT 'pending'/);
    expect(expand?.sql).toMatch(/approval_id uuid NOT NULL UNIQUE REFERENCES quant_approvals/);
    expect(expand?.sql).toMatch(/quant_approvals_pending_expiry_idx/);
    expect(expand?.sql).toMatch(/quant_backtests_thread_created_idx/);
    expect(contract?.phase).toBe("contract");
    expect(contract?.sql).toMatch(/quant_strategy_plans_hashes_check/);
    expect(contract?.sql).toMatch(/quant_strategy_plans_content_check/);
    expect(contract?.sql).toMatch(/quant_approvals_status_check/);
    expect(contract?.sql).toMatch(/quant_backtests_state_check/);
    expect(contract?.sql).toMatch(/status IN \('pending', 'approved', 'denied', 'expired', 'consumed', 'failed'\)/);
    expect(contract?.sql).toMatch(/status IN \('queued', 'running', 'succeeded', 'failed'\)/);
  });

  it("describes the versioned 0020–0023 Kill Switch, provider control and audit retention migrations", () => {
    const expandControl = MIGRATIONS.find(
      (migration) => migration.id === "0020_expand_control_state",
    );
    const contractControl = MIGRATIONS.find(
      (migration) => migration.id === "0021_contract_control_state",
    );
    const expandRetention = MIGRATIONS.find(
      (migration) => migration.id === "0022_expand_audit_retention",
    );
    const contractRetention = MIGRATIONS.find(
      (migration) => migration.id === "0023_contract_audit_retention",
    );
    expect(expandControl?.phase).toBe("expand");
    expect(expandControl?.sql).toMatch(/CREATE TABLE IF NOT EXISTS kill_switch_state/);
    expect(expandControl?.sql).toMatch(/paused boolean NOT NULL DEFAULT false/);
    expect(expandControl?.sql).toMatch(/CREATE TABLE IF NOT EXISTS provider_controls/);
    expect(expandControl?.sql).toMatch(/disabled boolean NOT NULL DEFAULT false/);
    expect(expandControl?.sql).toMatch(/ON CONFLICT \(id\) DO NOTHING/);
    expect(contractControl?.phase).toBe("contract");
    expect(contractControl?.sql).toMatch(/kill_switch_state_singleton_check/);
    expect(contractControl?.sql).toMatch(/provider_controls_provider_check/);
    expect(expandRetention?.phase).toBe("expand");
    expect(expandRetention?.sql).toMatch(/chartheart_prune_audit_events/);
    expect(expandRetention?.sql).toMatch(/chartheart\.audit_retention/);
    expect(expandRetention?.sql).toMatch(/TG_OP = 'DELETE'/);
    expect(expandRetention?.sql).toMatch(/CREATE INDEX IF NOT EXISTS audit_events_action_occurred_idx/);
    expect(contractRetention?.phase).toBe("contract");
    expect(contractRetention?.sql).toMatch(/audit_events_provider_check/);
    expect(contractRetention?.sql).toMatch(/audit_events_actor_check/);
  });

  it("plans only migrations that are not yet recorded", () => {
    const allIds = MIGRATIONS.map((migration) => migration.id);
    expect(planMigrations(new Set()).map((migration) => migration.id)).toEqual(allIds);
    expect(
      planMigrations(new Set(allIds.filter((id) => id !== "0002_contract_baseline"))).map(
        (migration) => migration.id,
      ),
    ).toEqual(["0002_contract_baseline"]);
    expect(planMigrations(new Set(allIds))).toEqual([]);
  });
});
