import type { Pool } from "pg";

export type MigrationPhase = "expand" | "contract";

export interface Migration {
  readonly id: string;
  readonly phase: MigrationPhase;
  readonly sql: string;
}

/**
 * Expand/contract baseline.
 *
 * Expand adds new structures while old app versions can still run; contract
 * tightens constraints once all writers use the expanded schema. Every
 * statement is idempotent so applying the SQL directly is also safe, in
 * addition to the schema_migrations ledger used by runMigrations.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    id: "0001_expand_baseline",
    phase: "expand",
    sql: `
CREATE TABLE IF NOT EXISTS jobs (
  id uuid PRIMARY KEY,
  type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued',
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  locked_by text,
  last_error text,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS jobs_claim_idx
  ON jobs (available_at, created_at)
  WHERE status = 'queued';

CREATE TABLE IF NOT EXISTS worker_heartbeats (
  worker_id text PRIMARY KEY,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
`,
  },
  {
    id: "0002_contract_baseline",
    phase: "contract",
    sql: `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'jobs_status_check'
      AND conrelid = 'jobs'::regclass
  ) THEN
    ALTER TABLE jobs
      ADD CONSTRAINT jobs_status_check
      CHECK (status IN ('queued', 'running', 'succeeded', 'failed'));
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'jobs_attempts_check'
      AND conrelid = 'jobs'::regclass
  ) THEN
    ALTER TABLE jobs
      ADD CONSTRAINT jobs_attempts_check
      CHECK (attempts >= 0 AND max_attempts > 0);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'jobs_type_check'
      AND conrelid = 'jobs'::regclass
  ) THEN
    ALTER TABLE jobs
      ADD CONSTRAINT jobs_type_check
      CHECK (length(type) > 0);
  END IF;
END
$$;
`,
  },
  {
    id: "0003_expand_auth",
    phase: "expand",
    sql: `
CREATE TABLE IF NOT EXISTS admin_users (
  id smallint PRIMARY KEY DEFAULT 1,
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  password_updated_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  csrf_token text NOT NULL,
  user_id smallint NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS sessions_active_user_idx
  ON sessions (user_id)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS login_throttles (
  throttle_key text PRIMARY KEY,
  failed_attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  updated_at timestamptz NOT NULL
);
`,
  },
  {
    id: "0004_contract_auth",
    phase: "contract",
    sql: `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_users_singleton_check'
      AND conrelid = 'admin_users'::regclass
  ) THEN
    ALTER TABLE admin_users
      ADD CONSTRAINT admin_users_singleton_check
      CHECK (id = 1);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_users_email_check'
      AND conrelid = 'admin_users'::regclass
  ) THEN
    ALTER TABLE admin_users
      ADD CONSTRAINT admin_users_email_check
      CHECK (length(email) > 0);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'admin_users_password_check'
      AND conrelid = 'admin_users'::regclass
  ) THEN
    ALTER TABLE admin_users
      ADD CONSTRAINT admin_users_password_check
      CHECK (length(password_hash) > 0);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'sessions_expiry_check'
      AND conrelid = 'sessions'::regclass
  ) THEN
    ALTER TABLE sessions
      ADD CONSTRAINT sessions_expiry_check
      CHECK (expires_at > created_at);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'sessions_token_check'
      AND conrelid = 'sessions'::regclass
  ) THEN
    ALTER TABLE sessions
      ADD CONSTRAINT sessions_token_check
      CHECK (length(token_hash) > 0 AND length(csrf_token) > 0);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'login_throttles_attempts_check'
      AND conrelid = 'login_throttles'::regclass
  ) THEN
    ALTER TABLE login_throttles
      ADD CONSTRAINT login_throttles_attempts_check
      CHECK (failed_attempts >= 0);
  END IF;
END
$$;
`,
  },
  {
    id: "0005_expand_vault_and_audit",
    phase: "expand",
    sql: `
CREATE TABLE IF NOT EXISTS vault_secrets (
  provider text NOT NULL,
  secret_type text NOT NULL,
  key_version integer NOT NULL,
  nonce bytea NOT NULL,
  ciphertext bytea NOT NULL,
  auth_tag bytea NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (provider, secret_type)
);

CREATE TABLE IF NOT EXISTS provider_configs (
  provider text PRIMARY KEY,
  base_url text,
  last_test_outcome text,
  last_test_reason text,
  last_tested_at timestamptz,
  updated_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
  id uuid PRIMARY KEY,
  occurred_at timestamptz NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  provider text,
  outcome text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS audit_events_occurred_at_idx
  ON audit_events (occurred_at DESC);
`,
  },
  {
    id: "0006_contract_vault_and_audit",
    phase: "contract",
    sql: `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'vault_secrets_identity_check'
      AND conrelid = 'vault_secrets'::regclass
  ) THEN
    ALTER TABLE vault_secrets
      ADD CONSTRAINT vault_secrets_identity_check
      CHECK (length(provider) > 0 AND length(secret_type) > 0);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'vault_secrets_crypto_check'
      AND conrelid = 'vault_secrets'::regclass
  ) THEN
    ALTER TABLE vault_secrets
      ADD CONSTRAINT vault_secrets_crypto_check
      CHECK (
        key_version > 0
        AND octet_length(nonce) = 12
        AND octet_length(ciphertext) > 0
        AND octet_length(auth_tag) = 16
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'provider_configs_identity_check'
      AND conrelid = 'provider_configs'::regclass
  ) THEN
    ALTER TABLE provider_configs
      ADD CONSTRAINT provider_configs_identity_check
      CHECK (length(provider) > 0);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'provider_configs_test_outcome_check'
      AND conrelid = 'provider_configs'::regclass
  ) THEN
    ALTER TABLE provider_configs
      ADD CONSTRAINT provider_configs_test_outcome_check
      CHECK (
        last_test_outcome IS NULL
        OR last_test_outcome IN ('success', 'failed')
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'provider_configs_base_url_check'
      AND conrelid = 'provider_configs'::regclass
  ) THEN
    ALTER TABLE provider_configs
      ADD CONSTRAINT provider_configs_base_url_check
      CHECK (base_url IS NULL OR length(base_url) > 0);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'audit_events_identity_check'
      AND conrelid = 'audit_events'::regclass
  ) THEN
    ALTER TABLE audit_events
      ADD CONSTRAINT audit_events_identity_check
      CHECK (
        length(actor) > 0
        AND length(action) > 0
        AND length(outcome) > 0
        AND jsonb_typeof(metadata) = 'object'
      );
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION chartheart_prevent_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only';
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_events_append_only'
      AND tgrelid = 'audit_events'::regclass
  ) THEN
    CREATE TRIGGER audit_events_append_only
      BEFORE UPDATE OR DELETE ON audit_events
      FOR EACH ROW EXECUTE FUNCTION chartheart_prevent_audit_mutation();
  END IF;
END
$$;
`,
  },
  {
    id: "0007_expand_macro_cache",
    phase: "expand",
    sql: `
CREATE TABLE IF NOT EXISTS macro_cache (
  key text PRIMARY KEY,
  payload jsonb NOT NULL,
  fetched_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS macro_cache_fetched_at_idx
  ON macro_cache (fetched_at);
`,
  },
  {
    id: "0008_expand_watchlist",
    phase: "expand",
    sql: `
CREATE TABLE IF NOT EXISTS watchlist_symbols (
  symbol text PRIMARY KEY,
  added_at timestamptz NOT NULL,
  added_by text NOT NULL
);

CREATE INDEX IF NOT EXISTS watchlist_symbols_added_at_idx
  ON watchlist_symbols (added_at ASC, symbol ASC);
`,
  },
  {
    id: "0009_contract_watchlist",
    phase: "contract",
    sql: `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'watchlist_symbols_symbol_check'
      AND conrelid = 'watchlist_symbols'::regclass
  ) THEN
    ALTER TABLE watchlist_symbols
      ADD CONSTRAINT watchlist_symbols_symbol_check
      CHECK (symbol ~ '^[A-Z0-9][A-Z0-9._/-]{0,31}$');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'watchlist_symbols_added_by_check'
      AND conrelid = 'watchlist_symbols'::regclass
  ) THEN
    ALTER TABLE watchlist_symbols
      ADD CONSTRAINT watchlist_symbols_added_by_check
      CHECK (length(added_by) > 0);
  END IF;
END
$$;
`,
  },
  {
    id: "0010_expand_chart_workspace",
    phase: "expand",
    sql: `
CREATE TABLE IF NOT EXISTS chart_workspaces (
  operator_email text PRIMARY KEY REFERENCES admin_users(email) ON DELETE CASCADE,
  schema_version integer NOT NULL,
  state jsonb NOT NULL,
  updated_at timestamptz NOT NULL,
  updated_by text NOT NULL
);

CREATE INDEX IF NOT EXISTS chart_workspaces_updated_at_idx
  ON chart_workspaces (updated_at DESC);
`,
  },
  {
    id: "0011_contract_chart_workspace",
    phase: "contract",
    sql: `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chart_workspaces_operator_email_check'
      AND conrelid = 'chart_workspaces'::regclass
  ) THEN
    ALTER TABLE chart_workspaces
      ADD CONSTRAINT chart_workspaces_operator_email_check
      CHECK (
        length(operator_email) > 0
        AND position('@' in operator_email) > 1
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chart_workspaces_schema_version_check'
      AND conrelid = 'chart_workspaces'::regclass
  ) THEN
    ALTER TABLE chart_workspaces
      ADD CONSTRAINT chart_workspaces_schema_version_check
      CHECK (schema_version >= 1);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chart_workspaces_state_check'
      AND conrelid = 'chart_workspaces'::regclass
  ) THEN
    ALTER TABLE chart_workspaces
      ADD CONSTRAINT chart_workspaces_state_check
      CHECK (jsonb_typeof(state) = 'object');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chart_workspaces_updated_by_check'
      AND conrelid = 'chart_workspaces'::regclass
  ) THEN
    ALTER TABLE chart_workspaces
      ADD CONSTRAINT chart_workspaces_updated_by_check
      CHECK (length(updated_by) > 0);
  END IF;
END
$$;
`,
  },
  {
    id: "0012_expand_chart_layouts",
    phase: "expand",
    sql: `
CREATE TABLE IF NOT EXISTS chart_layouts (
  operator_email text NOT NULL REFERENCES admin_users(email) ON DELETE CASCADE,
  layout_id text NOT NULL,
  schema_version integer NOT NULL,
  state jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  updated_by text NOT NULL,
  PRIMARY KEY (operator_email, layout_id)
);

CREATE INDEX IF NOT EXISTS chart_layouts_operator_updated_idx
  ON chart_layouts (operator_email, updated_at DESC);
`,
  },
  {
    id: "0013_contract_chart_layouts",
    phase: "contract",
    sql: `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chart_layouts_operator_email_check'
      AND conrelid = 'chart_layouts'::regclass
  ) THEN
    ALTER TABLE chart_layouts
      ADD CONSTRAINT chart_layouts_operator_email_check
      CHECK (
        length(operator_email) > 0
        AND position('@' in operator_email) > 1
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chart_layouts_layout_id_check'
      AND conrelid = 'chart_layouts'::regclass
  ) THEN
    ALTER TABLE chart_layouts
      ADD CONSTRAINT chart_layouts_layout_id_check
      CHECK (layout_id ~ '^[A-Za-z0-9_-]{1,64}$');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chart_layouts_schema_version_check'
      AND conrelid = 'chart_layouts'::regclass
  ) THEN
    ALTER TABLE chart_layouts
      ADD CONSTRAINT chart_layouts_schema_version_check
      CHECK (schema_version >= 1);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chart_layouts_state_check'
      AND conrelid = 'chart_layouts'::regclass
  ) THEN
    ALTER TABLE chart_layouts
      ADD CONSTRAINT chart_layouts_state_check
      CHECK (jsonb_typeof(state) = 'object');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chart_layouts_timestamps_check'
      AND conrelid = 'chart_layouts'::regclass
  ) THEN
    ALTER TABLE chart_layouts
      ADD CONSTRAINT chart_layouts_timestamps_check
      CHECK (updated_at >= created_at);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chart_layouts_updated_by_check'
      AND conrelid = 'chart_layouts'::regclass
  ) THEN
    ALTER TABLE chart_layouts
      ADD CONSTRAINT chart_layouts_updated_by_check
      CHECK (length(updated_by) > 0);
  END IF;
END
$$;
`,
  },
  {
    id: "0014_expand_quant_chat",
    phase: "expand",
    sql: `
CREATE TABLE IF NOT EXISTS quant_threads (
  id uuid PRIMARY KEY,
  operator_email text NOT NULL REFERENCES admin_users(email) ON DELETE CASCADE,
  title text NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  updated_by text NOT NULL
);

CREATE INDEX IF NOT EXISTS quant_threads_operator_updated_idx
  ON quant_threads (operator_email, updated_at DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS quant_messages (
  id uuid PRIMARY KEY,
  thread_id uuid NOT NULL REFERENCES quant_threads(id) ON DELETE CASCADE,
  message_index integer NOT NULL,
  role text NOT NULL,
  document json NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (thread_id, message_index)
);

CREATE INDEX IF NOT EXISTS quant_messages_thread_index_idx
  ON quant_messages (thread_id, message_index ASC);

ALTER TABLE provider_configs
  ADD COLUMN IF NOT EXISTS models jsonb NOT NULL DEFAULT '[]'::jsonb;
`,
  },
  {
    id: "0015_contract_quant_chat",
    phase: "contract",
    sql: `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_threads_operator_email_check'
      AND conrelid = 'quant_threads'::regclass
  ) THEN
    ALTER TABLE quant_threads
      ADD CONSTRAINT quant_threads_operator_email_check
      CHECK (
        length(operator_email) > 0
        AND position('@' in operator_email) > 1
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_threads_title_check'
      AND conrelid = 'quant_threads'::regclass
  ) THEN
    ALTER TABLE quant_threads
      ADD CONSTRAINT quant_threads_title_check
      CHECK (length(title) > 0 AND length(title) <= 120);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_threads_timestamps_check'
      AND conrelid = 'quant_threads'::regclass
  ) THEN
    ALTER TABLE quant_threads
      ADD CONSTRAINT quant_threads_timestamps_check
      CHECK (updated_at >= created_at);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_threads_updated_by_check'
      AND conrelid = 'quant_threads'::regclass
  ) THEN
    ALTER TABLE quant_threads
      ADD CONSTRAINT quant_threads_updated_by_check
      CHECK (length(updated_by) > 0);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_messages_index_check'
      AND conrelid = 'quant_messages'::regclass
  ) THEN
    ALTER TABLE quant_messages
      ADD CONSTRAINT quant_messages_index_check
      CHECK (message_index >= 0);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_messages_role_check'
      AND conrelid = 'quant_messages'::regclass
  ) THEN
    ALTER TABLE quant_messages
      ADD CONSTRAINT quant_messages_role_check
      CHECK (role IN ('user', 'assistant'));
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_messages_document_check'
      AND conrelid = 'quant_messages'::regclass
  ) THEN
    ALTER TABLE quant_messages
      ADD CONSTRAINT quant_messages_document_check
      CHECK (
        jsonb_typeof(document::jsonb) = 'object'
        AND (document::jsonb ->> 'id') = id::text
        AND (document::jsonb ->> 'role') = role
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_messages_timestamps_check'
      AND conrelid = 'quant_messages'::regclass
  ) THEN
    ALTER TABLE quant_messages
      ADD CONSTRAINT quant_messages_timestamps_check
      CHECK (updated_at >= created_at);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'provider_configs_models_check'
      AND conrelid = 'provider_configs'::regclass
  ) THEN
    ALTER TABLE provider_configs
      ADD CONSTRAINT provider_configs_models_check
      CHECK (
        jsonb_typeof(models) = 'array'
        AND jsonb_array_length(models) <= 256
      );
  END IF;
END
$$;
`,
  },
  {
    id: "0016_expand_quant_daily_briefs",
    phase: "expand",
    sql: `
CREATE TABLE IF NOT EXISTS quant_daily_briefs (
  snapshot_hash text PRIMARY KEY,
  run_id uuid NOT NULL UNIQUE,
  snapshot jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  provider text NOT NULL,
  provider_label text NOT NULL,
  model text NOT NULL,
  mode text NOT NULL,
  local boolean NOT NULL,
  status text NOT NULL DEFAULT 'ready',
  title text NOT NULL,
  markdown text NOT NULL,
  citations jsonb NOT NULL,
  gaps jsonb NOT NULL,
  tool_calls jsonb NOT NULL DEFAULT '[]'::jsonb,
  duration_ms integer NOT NULL DEFAULT 0,
  input_tokens integer,
  output_tokens integer,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  replaced_at timestamptz,
  updated_by text NOT NULL
);

CREATE INDEX IF NOT EXISTS quant_daily_briefs_updated_at_idx
  ON quant_daily_briefs (updated_at DESC);
`,
  },
  {
    id: "0017_contract_quant_daily_briefs",
    phase: "contract",
    sql: `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_daily_briefs_snapshot_hash_check'
      AND conrelid = 'quant_daily_briefs'::regclass
  ) THEN
    ALTER TABLE quant_daily_briefs
      ADD CONSTRAINT quant_daily_briefs_snapshot_hash_check
      CHECK (snapshot_hash ~ '^[0-9a-f]{64}$');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_daily_briefs_revision_check'
      AND conrelid = 'quant_daily_briefs'::regclass
  ) THEN
    ALTER TABLE quant_daily_briefs
      ADD CONSTRAINT quant_daily_briefs_revision_check
      CHECK (revision >= 1 AND revision <= 1000000);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_daily_briefs_identity_check'
      AND conrelid = 'quant_daily_briefs'::regclass
  ) THEN
    ALTER TABLE quant_daily_briefs
      ADD CONSTRAINT quant_daily_briefs_identity_check
      CHECK (
        length(provider) > 0
        AND length(provider_label) > 0
        AND length(model) > 0
        AND mode IN ('auto', 'local_only', 'explicit')
        AND status = 'ready'
        AND length(title) > 0
        AND length(title) <= 140
        AND length(updated_by) > 0
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_daily_briefs_content_check'
      AND conrelid = 'quant_daily_briefs'::regclass
  ) THEN
    ALTER TABLE quant_daily_briefs
      ADD CONSTRAINT quant_daily_briefs_content_check
      CHECK (
        length(markdown) > 0
        AND length(markdown) <= 16000
        AND jsonb_typeof(snapshot) = 'object'
        AND jsonb_typeof(citations) = 'array'
        AND jsonb_array_length(citations) <= 24
        AND jsonb_typeof(gaps) = 'array'
        AND jsonb_array_length(gaps) <= 24
        AND jsonb_typeof(tool_calls) = 'array'
        AND jsonb_array_length(tool_calls) <= 4
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_daily_briefs_metrics_check'
      AND conrelid = 'quant_daily_briefs'::regclass
  ) THEN
    ALTER TABLE quant_daily_briefs
      ADD CONSTRAINT quant_daily_briefs_metrics_check
      CHECK (
        duration_ms >= 0
        AND (input_tokens IS NULL OR input_tokens >= 0)
        AND (output_tokens IS NULL OR output_tokens >= 0)
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_daily_briefs_timestamps_check'
      AND conrelid = 'quant_daily_briefs'::regclass
  ) THEN
    ALTER TABLE quant_daily_briefs
      ADD CONSTRAINT quant_daily_briefs_timestamps_check
      CHECK (
        updated_at >= created_at
        AND (replaced_at IS NULL OR replaced_at >= created_at)
      );
  END IF;
END
$$;
`,
  },
  {
    id: "0018_expand_quant_strategy",
    phase: "expand",
    sql: `
CREATE TABLE IF NOT EXISTS quant_strategy_plans (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL,
  thread_id uuid REFERENCES quant_threads(id) ON DELETE CASCADE,
  operator_email text NOT NULL,
  session_hash text NOT NULL,
  tool_call_id text NOT NULL,
  tool_name text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  code text NOT NULL,
  symbol text NOT NULL,
  timeframe text NOT NULL,
  range_preset text NOT NULL,
  plan_hash text NOT NULL,
  args_hash text NOT NULL,
  parameters jsonb NOT NULL,
  cost_model jsonb NOT NULL,
  initial_capital text NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  created_by text NOT NULL
);

CREATE INDEX IF NOT EXISTS quant_strategy_plans_operator_created_idx
  ON quant_strategy_plans (operator_email, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS quant_strategy_plans_run_tool_uidx
  ON quant_strategy_plans (run_id, tool_call_id);

CREATE TABLE IF NOT EXISTS quant_approvals (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL UNIQUE REFERENCES quant_strategy_plans(id) ON DELETE CASCADE,
  operator_email text NOT NULL,
  session_hash text NOT NULL,
  thread_id uuid REFERENCES quant_threads(id) ON DELETE CASCADE,
  run_id uuid NOT NULL,
  tool_call_id text NOT NULL,
  tool_name text NOT NULL,
  plan_hash text NOT NULL,
  args_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  decided_by text,
  consumed_at timestamptz,
  failure_code text,
  updated_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS quant_approvals_thread_created_idx
  ON quant_approvals (thread_id, created_at DESC);

CREATE INDEX IF NOT EXISTS quant_approvals_pending_expiry_idx
  ON quant_approvals (expires_at)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS quant_backtests (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES quant_strategy_plans(id) ON DELETE CASCADE,
  approval_id uuid NOT NULL UNIQUE REFERENCES quant_approvals(id) ON DELETE CASCADE,
  run_id uuid NOT NULL,
  thread_id uuid REFERENCES quant_threads(id) ON DELETE CASCADE,
  operator_email text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  request_hash text NOT NULL,
  request jsonb NOT NULL,
  result jsonb,
  error_code text,
  error_message text,
  created_at timestamptz NOT NULL,
  started_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS quant_backtests_thread_created_idx
  ON quant_backtests (thread_id, created_at DESC);
`,
  },
  {
    id: "0019_contract_quant_strategy",
    phase: "contract",
    sql: `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_strategy_plans_hashes_check'
      AND conrelid = 'quant_strategy_plans'::regclass
  ) THEN
    ALTER TABLE quant_strategy_plans
      ADD CONSTRAINT quant_strategy_plans_hashes_check
      CHECK (
        plan_hash ~ '^[0-9a-f]{64}$'
        AND args_hash ~ '^[0-9a-f]{64}$'
        AND length(session_hash) > 0
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_strategy_plans_content_check'
      AND conrelid = 'quant_strategy_plans'::regclass
  ) THEN
    ALTER TABLE quant_strategy_plans
      ADD CONSTRAINT quant_strategy_plans_content_check
      CHECK (
        length(title) > 0
        AND length(title) <= 120
        AND length(summary) > 0
        AND length(summary) <= 600
        AND length(code) > 0
        AND length(code) <= 12000
        AND length(symbol) > 0
        AND length(symbol) <= 32
        AND timeframe IN ('5m', '15m', '1h', '2h', '4h', '6h', '12h', '1d')
        AND range_preset IN ('1D', '1W', '1M', '3M')
        AND jsonb_typeof(parameters) = 'object'
        AND jsonb_typeof(cost_model) = 'object'
        AND length(initial_capital) > 0
        AND length(initial_capital) <= 40
        AND jsonb_typeof(snapshot) = 'object'
        AND jsonb_typeof(snapshot->'bars') = 'array'
        AND jsonb_array_length(snapshot->'bars') BETWEEN 1 AND 5000
        AND length(created_by) > 0
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_approvals_status_check'
      AND conrelid = 'quant_approvals'::regclass
  ) THEN
    ALTER TABLE quant_approvals
      ADD CONSTRAINT quant_approvals_status_check
      CHECK (
        status IN ('pending', 'approved', 'denied', 'expired', 'consumed', 'failed')
        AND plan_hash ~ '^[0-9a-f]{64}$'
        AND args_hash ~ '^[0-9a-f]{64}$'
        AND expires_at > created_at
        AND updated_at >= created_at
        AND (
          status IN ('pending', 'expired')
          OR decided_at IS NOT NULL
        )
        AND (
          status <> 'denied'
          OR consumed_at IS NULL
        )
        AND (
          consumed_at IS NULL
          OR consumed_at >= created_at
        )
        AND (
          failure_code IS NULL
          OR failure_code ~ '^[a-z][a-z0-9_]*$'
        )
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'quant_backtests_state_check'
      AND conrelid = 'quant_backtests'::regclass
  ) THEN
    ALTER TABLE quant_backtests
      ADD CONSTRAINT quant_backtests_state_check
      CHECK (
        status IN ('queued', 'running', 'succeeded', 'failed')
        AND request_hash ~ '^[0-9a-f]{64}$'
        AND jsonb_typeof(request) = 'object'
        AND (result IS NULL OR jsonb_typeof(result) = 'object')
        AND ((status = 'succeeded') = (result IS NOT NULL))
        AND (status = 'failed' OR (error_code IS NULL AND error_message IS NULL))
        AND (error_code IS NULL OR error_code ~ '^[a-z][a-z0-9_]*$')
        AND updated_at >= created_at
        AND (started_at IS NULL OR started_at >= created_at)
        AND (completed_at IS NULL OR completed_at >= created_at)
      );
  END IF;
END
$$;
`,
  },
  {
    id: "0020_expand_control_state",
    phase: "expand",
    sql: `
CREATE TABLE IF NOT EXISTS kill_switch_state (
  id smallint PRIMARY KEY DEFAULT 1,
  paused boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT 'system'
);

INSERT INTO kill_switch_state (id, paused, updated_at, updated_by)
VALUES (1, false, now(), 'system')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS provider_controls (
  provider text PRIMARY KEY,
  disabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT 'system'
);
`,
  },
  {
    id: "0021_contract_control_state",
    phase: "contract",
    sql: `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'kill_switch_state_singleton_check'
      AND conrelid = 'kill_switch_state'::regclass
  ) THEN
    ALTER TABLE kill_switch_state
      ADD CONSTRAINT kill_switch_state_singleton_check
      CHECK (id = 1);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'kill_switch_state_updated_by_check'
      AND conrelid = 'kill_switch_state'::regclass
  ) THEN
    ALTER TABLE kill_switch_state
      ADD CONSTRAINT kill_switch_state_updated_by_check
      CHECK (length(updated_by) > 0 AND length(updated_by) <= 320);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'provider_controls_provider_check'
      AND conrelid = 'provider_controls'::regclass
  ) THEN
    ALTER TABLE provider_controls
      ADD CONSTRAINT provider_controls_provider_check
      CHECK (length(provider) > 0 AND length(provider) <= 64);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'provider_controls_updated_by_check'
      AND conrelid = 'provider_controls'::regclass
  ) THEN
    ALTER TABLE provider_controls
      ADD CONSTRAINT provider_controls_updated_by_check
      CHECK (length(updated_by) > 0 AND length(updated_by) <= 320);
  END IF;
END
$$;
`,
  },
  {
    id: "0022_expand_audit_retention",
    phase: "expand",
    sql: `
CREATE OR REPLACE FUNCTION chartheart_prevent_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('chartheart.audit_retention', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_events is append-only';
END;
$$;

CREATE OR REPLACE FUNCTION chartheart_prune_audit_events(cutoff timestamptz)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted_count integer;
BEGIN
  IF cutoff IS NULL THEN
    RAISE EXCEPTION 'audit retention cutoff is required';
  END IF;
  PERFORM set_config('chartheart.audit_retention', 'on', true);
  DELETE FROM audit_events WHERE occurred_at < cutoff;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  PERFORM set_config('chartheart.audit_retention', 'off', true);
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION chartheart_prune_audit_events(timestamptz) FROM PUBLIC;
DO $$
BEGIN
  EXECUTE format(
    'GRANT EXECUTE ON FUNCTION chartheart_prune_audit_events(timestamptz) TO %I',
    current_user
  );
END
$$;

CREATE INDEX IF NOT EXISTS audit_events_action_occurred_idx
  ON audit_events (action, occurred_at DESC);

CREATE INDEX IF NOT EXISTS audit_events_provider_occurred_idx
  ON audit_events (provider, occurred_at DESC)
  WHERE provider IS NOT NULL;

CREATE INDEX IF NOT EXISTS audit_events_outcome_occurred_idx
  ON audit_events (outcome, occurred_at DESC);
`,
  },
  {
    id: "0023_contract_audit_retention",
    phase: "contract",
    sql: `
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'audit_events_provider_check'
      AND conrelid = 'audit_events'::regclass
  ) THEN
    ALTER TABLE audit_events
      ADD CONSTRAINT audit_events_provider_check
      CHECK (provider IS NULL OR (length(provider) > 0 AND length(provider) <= 64));
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'audit_events_actor_check'
      AND conrelid = 'audit_events'::regclass
  ) THEN
    ALTER TABLE audit_events
      ADD CONSTRAINT audit_events_actor_check
      CHECK (length(actor) <= 320);
  END IF;
END
$$;
`,
  },
];

export function planMigrations(appliedIds: ReadonlySet<string>): readonly Migration[] {
  return [...MIGRATIONS]
    .sort((left, right) => left.id.localeCompare(right.id))
    .filter((migration) => !appliedIds.has(migration.id));
}

export interface MigrationResult {
  readonly applied: readonly string[];
}

export async function runMigrations(pool: Pool): Promise<MigrationResult> {
  const client = await pool.connect();
  const applied: string[] = [];

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(20261225, 1)");
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const existing = await client.query<{ id: string }>(
      "SELECT id FROM schema_migrations ORDER BY id",
    );
    const pending = planMigrations(new Set(existing.rows.map((row) => row.id)));

    for (const migration of pending) {
      await client.query(migration.sql);
      await client.query(
        "INSERT INTO schema_migrations (id) VALUES ($1) ON CONFLICT (id) DO NOTHING",
        [migration.id],
      );
      applied.push(migration.id);
    }

    await client.query("COMMIT");
    return { applied };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
