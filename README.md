# Chartheart

Chartheart is a self-hosted, AI-native market workstation for power users: a
chart-native workspace, a deterministic macro-regime home (Market Pulse) and an
auditable AI Quant without order execution. This repository holds the pnpm
TypeScript monorepo that will deliver the Docker Compose stack milestone by
milestone.

> **Status:** **v0.4.0 M3 Quant Workspace release gate prepared (ticket 45);
> v0.3.0 M2 Chart Workspace released.** M3 adds the AI SDK 7 BYOK provider
> registry, validated persistent Quant chat, SSE streaming and Quant panel UI
> (ticket 40); the server-enforced read-only tool registry, typed tool
> receipts/plan cards and append-only run/step/tool audit records (ticket 41);
> the source-cited AI Daily Brief on Market Pulse with validated snapshot
> identity, safe Markdown, Postgres persistence and explicit no-provider
> unavailable state (ticket 42); validated ephemeral Quant chart annotations
> with clear/undo and safe chart-change reset (ticket 43); the Pine strategy
> draft plan card, one-time server-side Approval Gate, server-authoritative
> backtests in an isolated network-none AGPL `pinets-worker` sandbox with
> deterministic metrics/equity/trade ledger and chart trade markers (ticket
> 44); and ticket 45: Admin **Audit Log** viewer (`/audit`) with filters and
> filtered **JSON export**, configurable 90-day/minimum-30-day append-only
> **retention** (`CHARTHEART_AUDIT_RETENTION_DAYS`, worker periodic job and DB
> CLI `prune-audit`), auth audit events, persistent **global Kill Switch**
> (`kill_switch_state`) plus **per-provider disable switches**
> (`provider_controls`) with topbar control/paused banner, Settings per-provider
> controls and DB CLI commands, immediate blocking/abort/cancellation of new
> and running Quant/Daily Brief/backtest work (spool cancel marker + 60 s
> timeout contract preserved), and blocked provider calls with structured
> `provider_disabled` gaps/errors while Charts and Market Pulse, deterministic
> features stay available. See [`docs/releases/v0.4.0.md`](docs/releases/v0.4.0.md)
> for the v0.4.0 gate preparation record (CI/release digest evidence is
> recorded during release). M2 adds the lazy Vela™ chart workspace with
> validated Coinbase/Alpaca bridges, live SSE, cross-market search,
> indicators/drawings/object tree, Watchlist/Data Window/News panels,
> per-Operator Postgres workspace persistence, 2×2 multi-chart grid with shared
> feed and named saved layouts, and the optional **AGPL-3.0-only PineTS
> add-on** (`addons/pinets`, separate `pinets-worker` image/profile disabled
> by default, opt-in browser `PineWorkerEngine` preview with sample Pine v6
> EMA indicator/strategy markers, self-hosted worker under `worker-src 'self'`,
> strict license/SBOM separation and separate SPDX SBOM). See
> [`docs/releases/v0.3.0.md`](docs/releases/v0.3.0.md) for the M2 release
> record.
>
> **v0.2.0 M1 Market Pulse released** on 2026-12-25
> ([GitHub Release v0.2.0](https://github.com/Broda24/chartheart/releases/tag/v0.2.0),
> image digest
> `sha256:c9b5a377348f51aa3434c66614bd15cfba28185e51afba72f1fcb10450a3576d`;
> see [`docs/releases/v0.2.0.md`](docs/releases/v0.2.0.md)): deterministic
> Macro-Regime-Score home, BTC-USD live Coinbase quote, validated six-tile
> cross-asset snapshot, persisted Postgres Watchlist, Top Movers and an
> official news & macro-release calendar (`GET /api/news/calendar`). Market
> Pulse works without an LLM and is checked in both themes at 1366×768 and
> 1920×1080 with a ≤2.5 s warm-cache startpage budget. M0 (v0.1.0, 2026-12-25)
> remains the published foundation: pnpm workspace, React/Vite SPA shell
> served by Fastify with first-run setup, login and protected workspace
> routes, `/health` with Postgres status, expand/contract Postgres migrations,
> Postgres job queue and worker, three-container Compose stack (`app`,
> `worker`, `postgres`) with resource caps, Argon2id sessions with reset
> CLI/rate limiting, AES-256-GCM Secret Vault with keyring Docker
> secret/rotation CLI, provider settings, append-only Audit Log and keyless
> Coinbase quote feed. M0 live release details, digest and runbooks are
> preserved in [`docs/releases/v0.1.0.md`](docs/releases/v0.1.0.md).

## Repository layout

| Path | Purpose |
| --- | --- |
| `apps/web` | React 19 + Vite SPA shell (served by the app service) |
| `apps/server` | Fastify HTTP API (`GET /health`, static SPA shell) |
| `apps/worker` | Dedicated background worker draining the Postgres job queue |
| `packages/shared` | Shared contracts, Zod schemas, env config and pino logging |
| `packages/db` | Postgres pool, expand/contract migrations, job queue, heartbeat and CLI |
| `packages/widget-catalog` | Governed widget catalog placeholder (empty registry) |
| `services/pinets-worker` | Core-workspace placeholder for the optional PineTS add-on; contains no PineTS runtime dependency or execution logic |
| `addons/pinets` | **Separate AGPL-3.0-only optional PineTS add-on** (outside pnpm workspace): own npm lockfile, Vite preview app, self-hosted worker, static/health server, Dockerfile, LICENSE/NOTICE and build checks |
| `deploy/` | Shared core container Dockerfile (OCI labels) and Compose operations documentation |
| `compose.yaml` | Core stack (`app`, `worker`, `postgres`) for local builds plus optional AGPL `pinets-preview` (HTTP preview) and `pinets-worker` (network-none backtest sandbox) under disabled-by-default profile `pinets` |
| `compose.release.yaml` | Clean-host release stack using published GHCR images (no build); optional add-on image/profile disabled by default |
| `scripts/` | Compose smoke check, release checks (metadata, install, add-on image, bundle budget, license boundary, SBOM boundary), secret scan and GitHub hardening verifier |
| `docs/releases/` | Milestone release notes and gate evidence (`v0.1.0.md`, `v0.2.0.md`, `v0.3.0.md`, `v0.4.0.md`) |
| `docs/operations/` | Install, update, dependency, hardening and release gate runbooks |
| `.github/` | CI/release workflows and Dependabot configuration |

`GLOSSARY.md` defines the product vocabulary. The full specification and local
planning notes stay untracked in `.scratch/` and are not published.

## Requirements

- Node.js >= 22 (the repository pins Node 26 in `.nvmrc`)
- pnpm 12.30.1 (pinned through `packageManager`; if pnpm is not installed use
  `npx --yes pnpm@12.30.1 <command>` or enable corepack)
- Git
- GitHub CLI (`gh`) only for the optional live GitHub hardening verifier

## Commands

Run from the repository root:

```bash
pnpm install --frozen-lockfile
pnpm typecheck      # TypeScript strict typecheck across all workspaces
pnpm lint           # typed ESLint across the repository
pnpm test           # Vitest unit/integration tests
pnpm build          # build web app and TypeScript workspaces
pnpm bundle-budget  # shell + Market Pulse ≤300 kB and lazy Chart route ≤650 kB gzip
pnpm license-boundary # AGPL boundary plus Vela attribution/NOTICE/LICENSE shipment
pnpm secret-scan    # deterministic local secret scan of tracked/staged files
pnpm verify         # all checks in CI order incl. build, bundle and license gates
```

Optional AGPL PineTS add-on (separate npm project, outside the pnpm workspace):

```bash
cd addons/pinets
npm ci
npm run typecheck
npm test            # build, worker emission, budgets, AGPL license/notice/security checks
node server.mjs     # http://127.0.0.1:8090/health (standalone add-on preview)
```

The core `pnpm verify`/CI `license-boundary` check keeps `pinets`,
`@luxalgo/vela-pinets` and `@vela-pinets` out of core manifests,
`pnpm-lock.yaml`, Docker build context/image and core SBOM; the add-on has its
own `package-lock.json`, `LICENSE` (AGPL-3.0-only), `NOTICE`/Vela notices,
Dockerfile, image and SBOM.

Stack commands (Docker/Podman required; CI runs the smoke check on a
GitHub-hosted runner):

```bash
cp .env.example .env   # local placeholders only; never commit .env
mkdir -p secrets
printf '{"activeVersion":1,"keys":{"1":"%s"}}\n' "$(openssl rand -base64 32)" \
  > secrets/vault_keyring.json
chmod 600 secrets/vault_keyring.json   # keep readable by container user node (UID 1000)
export CHARTHEART_SETUP_TOKEN="$(openssl rand -hex 32)"
docker compose up -d --wait
curl --fail http://127.0.0.1:3000/health
```

Open `http://127.0.0.1:3000` and create the single Admin with the configured
setup token. The token is required only for first-run setup; once the Admin
exists setup is permanently closed (even if the token is removed). Remove the
token from the environment after setup (`docker compose down` first if you
exported it in your shell). Only the app port is published.

Provider API keys are entered in **Settings** after login and stored encrypted
in Postgres; they are never put in `.env` or returned to the browser. The vault
master keyring lives only in a Docker secret file mounted into `app`
(`secrets/vault_keyring.json`, gitignored via `secrets/`). Back up the database
and keyring separately; losing the keyring requires deleting and re-entering
provider credentials.

For file/secret delivery, mount a secret file and set
`CHARTHEART_SETUP_TOKEN_FILE=/run/secrets/chartheart_setup_token` instead of the
env variable; see [`deploy/README.md`](deploy/README.md) for the Compose override
snippet. Never commit tokens, passwords or real `.env` values.

## Release, install and update

Milestone releases are published from version tags `vX.Y.Z` by the tag-only
[`.github/workflows/release.yml`](.github/workflows/release.yml) workflow. It
validates `tag == v<package.json version>` and release notes, re-runs
verification (including the add-on `npm ci`/typecheck/`npm test`), pushes the
core image to `ghcr.io/broda24/chartheart` and the separate AGPL-3.0-only
add-on image to `ghcr.io/broda24/chartheart-pinets` (documented `linux/amd64`,
immutable SemVer tags + `sha-<short>` + stable-only `latest` pointer, OCI
labels incl. AGPL license), refuses to overwrite existing SemVer tags,
generates separate SPDX SBOMs (`chartheart-<version>.spdx.json` and
`chartheart-pinets-<version>.spdx.json`), validates that the core SBOM has no
PineTS packages and the add-on SBOM has PineTS/AGPL, signs and verifies both
image digests with keyless Cosign, verifies a fresh-runner core install
(core-only, add-on disabled by default) and the published add-on container, and
creates the GitHub Release with notes, both digests and both SBOM assets.

`compose.release.yaml` defaults to `ghcr.io/broda24/chartheart:0.4.0` and
`ghcr.io/broda24/chartheart-pinets:0.4.0` for the optional `pinets-worker`
profile (disabled by default; `CHARTHEART_PINETS_IMAGE` overrides the add-on
image, `CHARTHEART_PINETS_ADDON_URL` stays empty for core-only installs).

**Live v0.2.0 (2026-12-25):** PR #15 merged M1 (`integration`) into `main` at
`ebf0301` with CI and CodeQL green, and tag `v0.2.0` was created on that
commit. Release workflow run `51802854978` passed `validate-release`,
`publish-ghcr-image`, `verify-release-install` and `publish-github-release`:
it published the
[GitHub Release v0.2.0](https://github.com/Broda24/chartheart/releases/tag/v0.2.0)
with image tags `ghcr.io/broda24/chartheart:0.2.0`, `:sha-ebf0301` and
`:latest`, digest
`sha256:c9b5a377348f51aa3434c66614bd15cfba28185e51afba72f1fcb10450a3576d`,
SPDX-2.3 SBOM `chartheart-0.2.0.spdx.json` (287 packages, artifact
`release-sbom`, attached to the release) and a keyless Cosign signature
(signed and verified). Clean-host `verify-install` pulled the published digest
anonymously from public GHCR, ran `compose.release.yaml` with `--pull never`
and passed health/auth/vault/Market Pulse/news calendar/migrations/worker/caps
checks (`release-install: PASS`). The v0.2.0 release adds expand/contract
migrations `0007_expand_macro_cache`, `0008_expand_watchlist` and
`0009_contract_watchlist`, which apply automatically on startup.

**Live v0.1.0 (2026-12-25):** PR #7 (M0 tickets 24–28 plus the CodeQL fix) was
merged to `main` at `aa5d9fc` and tag `v0.1.0` was created on that commit. The
tagged release pipeline published
[GitHub Release v0.1.0](https://github.com/Broda24/chartheart/releases/tag/v0.1.0)
with image tags `ghcr.io/broda24/chartheart:0.1.0`, `:sha-aa5d9fc` and
`:latest`, digest
`sha256:954c325a54034e8bd7a97bfef147f0e1a7ae358fa6181a298f6e1a95c7f7e5a6`,
SPDX-2.3 SBOM `chartheart-0.1.0.spdx.json` (287 packages, artifact
`release-sbom`, attached to the release) and keyless Cosign signature
(signed and verified). Release workflow run `51783063318` passed
`validate-release` and `publish-ghcr-image`; its first `verify-install` failed
because `postgres:17-alpine` was not pre-pulled under `--pull never` (no
GitHub Release was published by that run). PR #13 (merged to `main` at
`29212dc`, integration `de04cb4`) fixed the release workflow to pre-pull
Postgres and added the read-only manual verifier. The clean-host verification
workflow run `51784929357` then verified the published digest on a fresh
GitHub-hosted runner with an anonymous pull, release Compose stack
(`--pull never`), health/auth/vault/Market Pulse/migrations/worker/caps: PASS.
Future tag releases run the corrected release workflow end-to-end.

- [Release notes v0.4.0 (M3)](docs/releases/v0.4.0.md) — M3 Quant Workspace
  release gate preparation (Audit Log viewer/export/retention, Kill Switch and
  provider disable; CI/release digest evidence recorded during release)
- [Release notes v0.3.0 (M2)](docs/releases/v0.3.0.md) — M2 Chart Workspace
  and optional AGPL PineTS add-on release gate (final tag/CI/digest evidence
  recorded by the orchestrator)
- [Release notes v0.2.0 (M1)](docs/releases/v0.2.0.md) — published release
  with run IDs, digest and clean-host verification evidence
- [Release notes v0.1.0 (M0)](docs/releases/v0.1.0.md) and
  [M0/M1 release gates](docs/operations/release-gates.md)
- [Clean-host install from GHCR](docs/operations/release-install.md)
- [Manual read-only verification of a published digest](docs/operations/release-install.md#manual-verification-of-a-published-digest-read-only-workflow)
  — `gh workflow run verify-release.yml -f image_ref=ghcr.io/broda24/chartheart@sha256:<digest>`
- [Arcane click-update and rollback runbook](docs/operations/arcane-updates.md)
  — no auto-deploy; pin tag/digest, back up DB and keyring separately, roll
  back via previous image tag or Proxmox snapshot.
- [Dependency update policy](docs/operations/dependency-updates.md) — newest
  stable via Dependabot, grouped Vela/Pine stack, green CI required, red blocks
  merge and alerts, reproducible lockfile + image digest.

The release workflow is the only workflow with write permissions; it is gated
by the protected GitHub environment `release` restricted to tags `v*` and
least-privilege job-level scopes. The CI workflow keeps read-only permissions
and the five required checks (`typecheck`, `lint`, `test`, `build`,
`secret-scan`) plus `compose-smoke` and `e2e`. The GHCR `chartheart` package
is public (confirmed by anonymous fresh-runner pulls in release verification
run `51784929357` and release run `51783063318`); for private mirrors or
alternative registries configure read-only registry credentials in Arcane /
host Docker login. The release verification prefers an anonymous pull and
falls back to `GITHUB_TOKEN` with a warning if a package is private.

### Admin authentication, sessions and password reset

Chartheart has exactly one Admin account and no signup, registration or
user-management routes. First-run setup requires the configured one-time setup
token (timing-safe comparison); passwords need at least 12 characters and are
stored as Argon2id hashes. `/api/auth/setup` and `/api/auth/login` are
additionally rate-limited per client IP with `@fastify/rate-limit` (defaults:
setup 5 requests / 10 minutes, login 30 requests / 5 minutes; configurable via
`CHARTHEART_SETUP_RATE_LIMIT_*` / `CHARTHEART_LOGIN_RATE_LIMIT_*` env vars;
429 responses use `rate_limited` plus `Retry-After`). Login failures keep the
existing exponential backoff persisted in Postgres; sessions rotate on login, are stored hashed in Postgres,
and enforce a 12-hour idle timeout plus a 7-day absolute expiry. The session
cookie is `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when
`CHARTHEART_PUBLIC_ORIGIN` uses `https://` (or behind a trusted TLS proxy).
Mutating API requests require matching `Origin` and `Sec-Fetch-Site: same-origin`
plus the session CSRF token (`X-CSRF-Token`) for authenticated actions; no
wildcard CORS is configured.

Reset the Admin password from the host through the container CLI. Provide the
new password on stdin (recommended; never as a process argument) or via
`CHARTHEART_NEW_ADMIN_PASSWORD`:

```bash
printf '%s\n' "$NEW_PASSWORD" | \
  docker compose exec -T app node packages/db/dist/cli.js reset-password
```

The CLI validates ≥12 characters, rehashes with Argon2id, revokes all sessions
and clears login throttling. Workspace routes redirect to `/setup` before first
run and to `/login` otherwise; `/health` stays public.

### Secret Vault, provider settings and Audit Log

- **Secret Vault**: provider credentials are encrypted in the `app` process with
  AES-256-GCM using a random 96-bit nonce per write and AAD binding provider,
  secret type and `keyVersion`. Ciphertext, nonce, auth tag and `keyVersion` are
  stored in Postgres (`vault_secrets`); plaintext is never cached, returned to
  the browser or written to logs, and exists only long enough to make an
  outgoing provider test call.
- **Master keyring**: only the `app` container receives the keyring file as the
  Docker secret `chartheart_vault_keyring` at
  `/run/secrets/chartheart_vault_keyring` via `CHARTHEART_VAULT_KEY_FILE`; the
  worker never receives it. There is no default or plaintext environment key.
  The keyring JSON supports an active version plus old versions for decrypt;
  generate it outside git as shown above. Missing, unreadable or invalid
  keyrings lock the vault fail-closed: the app still serves static/auth/health,
  settings show a clear Admin message, provider mutations return HTTP 423
  `vault_locked`, no provider call is made and existing ciphertext is untouched.
- **Settings UI/API**: `/settings` (protected by the Admin session and same
  Origin/`Sec-Fetch-Site`/CSRF protections) lists the M1 provider registry:
  keyless public Coinbase, US Treasury FiscalData, Fed H.10, official Federal
  Reserve RSS, Alternative.me Fear & Greed and Deribit (DVOL/funding); BYOK
  Alpaca; optional-key BLS and BEA (keyless access still works with lower
  public limits); and the AI providers DeepSeek, OpenCode Go, OpenAI-compatible
  (BYOK) plus local-only Ollama (public config) and vLLM (optional key) with
  explicit capability gaps. Every card shows its state/auth mode/category,
  capability metadata (asset classes, live/delayed/EOD delay tier, history
  depth), test-connection action and visible key-missing or capability gaps;
  configured providers also show models discovered from the provider's
  `/models` list. Responses/UI show only status, metadata (stored field names,
  key versions, timestamps, model IDs) and validation results — never stored
  secret values. Use **Save/Replace credentials** (or **Save configuration**
  for config-only local providers), **Test connection** (deterministic
  provider-contract fixtures in tests; no live external network in CI) and
  **Delete credentials**. Connection tests normalize `invalid_credentials`,
  `rate_limited`, `provider_unavailable`, `invalid_response`, `network_error`
  and `timeout` failures and return retry guidance (`Retry-After` seconds for
  rate limits); the UI displays the guidance separately from provider gaps.
- **Provider adapters and offline fixture contracts**: server adapters under
  `apps/server/src/provider/` build requests against the real official
  endpoints (Coinbase public spot, Alpaca data API, Treasury FiscalData, Fed
  H.10 Data Download Program, BLS public API v1/v2, BEA data API, Federal
  Reserve RSS feed, Alternative.me Fear & Greed and Deribit public ticker/DVOL
  APIs), validate payloads strictly and normalize errors without echoing
  payloads or secrets. Offline fixture contracts live only in
  `apps/server/test/support/provider-fixtures.ts` and are exercised by
  `apps/server/test/provider-adapters.test.ts`; BLS/BEA optional keys and
  E2E Settings state/capability-gap assertions are covered by server and
  Playwright tests.
- **Rotation CLI**: rotate all vault rows to the active keyring version in one
  transaction after adding a new active version to the keyring file while
  keeping old versions:

  ```bash
  docker compose exec -T app node packages/db/dist/cli.js rotate-secrets
  ```

  The CLI re-encrypts every row with a fresh nonce, preserves old key versions
  for decrypt and records `vault.rotated` metadata in the Audit Log. If any row
  cannot be decrypted with the supplied keyring, the transaction rolls back and
  ciphertext is unchanged.
- **Audit Log**: `audit_events` is append-only (insert-only repository plus a
  Postgres trigger that rejects ordinary UPDATE and DELETE). It records auth
  setup/login failed/throttled/success/logout/logout-all events (never
  passwords/tokens), provider credential saves/replacements/deletions,
  connection tests, provider disable/enable and Kill Switch transitions,
  vault rotation and locked-vault denials, admin watchlist/chart changes,
  Quant agent/tool/approval/backtest events, blocked Kill Switch denials and
  retention runs. Metadata only — fixed-shape actor/action/provider/outcome/
  reason/fields/hashes/counts — never secret values, raw provider payloads,
  raw chat or script code. The Admin-only **Audit Log** page at `/audit`
  filters by category (`auth`, `admin`, `provider`, `agent`, `approval`,
  `backtest`, `kill_switch`, `retention`), action, provider, outcome and ISO
  date range with pagination and bounded filtered **JSON export**
  (`GET /api/audit/events`, `GET /api/audit/export`; attachment,
  `application/json; charset=utf-8`, `Cache-Control: no-store`); no update or
  delete APIs exist. **Retention** defaults to 90 days and is configurable via
  `CHARTHEART_AUDIT_RETENTION_DAYS` (validated minimum 30); the worker
  periodically prunes events older than the cutoff through the controlled
  `chartheart_prune_audit_events(cutoff)` DB function (ordinary
  UPDATE/DELETE remains rejected), and the CLI supports
  `prune-audit [--days N]`. Each retention run records
  `audit.retention.pruned`.
- **Global Kill Switch and per-provider disable**: the persistent Postgres
  control state (`kill_switch_state` singleton, default off; `provider_controls`
  table, default empty; expand/contract migrations `0020`/`0021`) survives
  restarts and is only re-enabled manually. The topbar **Pause AI / Resume AI**
  control and paused banner stay visible across pages; Settings provider cards
  expose **Disable provider / Enable provider** while retaining encrypted
  credentials. Global pause blocks new Quant chat/model resolution/tool
  execution/AI Daily Brief/approval enqueue with explicit `kill_switch_active`
  errors, cancels queued/running backtests, approvals and `backtest_run` jobs
  terminally (fresh approval required after re-enable), aborts active chat/Daily
  Brief runs best-effort via `AbortController` and periodic checks, makes the
  worker refuse/terminate claimed jobs and write the spool cancel marker while
  polling (60 s timeout contract preserved), and audits every transition.
  Per-provider disable blocks AI runtime calls (`provider_disabled`), market
  quote/data, macro/background refresh and connection tests with explicit
  `provider_disabled` errors/gaps and no network call; disabled AI providers
  drop out of Auto/Local-only resolution (no cloud fallback) while charts,
  Market Pulse deterministic sections and native indicators keep working.
  Control APIs are Admin/Origin/`Sec-Fetch-Site`/CSRF protected at
  `GET /api/control/state`, `POST /api/control/kill-switch` and
  `POST /api/control/providers/:provider`. DB CLI commands:

  ```bash
  docker compose exec -T app node packages/db/dist/cli.js kill-switch status
  docker compose exec -T app node packages/db/dist/cli.js kill-switch enable
  docker compose exec -T app node packages/db/dist/cli.js kill-switch disable
  docker compose exec -T app node packages/db/dist/cli.js provider status
  docker compose exec -T app node packages/db/dist/cli.js provider disable coinbase
  docker compose exec -T app node packages/db/dist/cli.js provider enable coinbase
  docker compose exec -T app node packages/db/dist/cli.js prune-audit --days 90
  ```

### AI provider registry, BYOK Quant chat and Quant panel (M3 foundation)

Ticket 40 adds the Quant chat foundation on **Vercel AI SDK 7** (`ai@7.1.20`,
`@ai-sdk/deepseek@3.0.105`, `@ai-sdk/openai-compatible@3.0.112`, exact pins)
with explicit provider instances and no Vercel AI Gateway default:

- **AI providers & BYOK settings**: `deepseek` (direct `@ai-sdk/deepseek`,
  API key required, optional Base URL), `opencode_go` (optional OpenAI-compatible
  endpoint with API key and a stable `x-opencode-session` per chat thread),
  `openai_compatible` (Base URL + API key required), `ollama` (local-only
  public provider with required OpenAI-compatible Base URL) and `vllm`
  (local-only provider with required Base URL and optional API key). Keys are
  encrypted in the existing AES-256-GCM Secret Vault and decrypted only in the
  server process for the outgoing provider call; Settings shows only status,
  models and validation metadata. **Test connection** calls `/models` (or the
  provider Base URL override) and persists discovered model IDs in
  `provider_configs.models` (`0014_expand_quant_chat` /
  `0015_contract_quant_chat`); missing/invalid keys and missing configuration
  produce explicit provider gaps/errors. Config-only saves update Base URLs
  without touching stored vault secrets and emit
  `provider.configuration.saved`.
- **Model selection & routing**: the Quant panel model pill offers **Auto**
  (first usable configured provider in priority DeepSeek → OpenCode Go → Ollama
  → vLLM → OpenAI-compatible), **Local-only** (only Ollama/vLLM; never falls
  back to a cloud provider) and explicit provider/model choices. DeepSeek and
  OpenCode Go start with curated model defaults plus discovered models; custom
  OpenAI-compatible/local providers use models discovered by Test connection.
  A provider failure produces an explicit sanitized error and stops; there is
  no silent provider switch or fallback. Assistant messages render provider
  label, model, selection mode and local badge in their header.
- **Quant panel UI**: the Quant is a toolbar toggle inside Charts (no
  top-level nav tab) that opens/closes the Quant panel to the left of the
  chart. The panel renders loading, unavailable (naming Settings and the
  missing provider dependency), welcome/empty, thread, streaming, error and
  interrupted states with a model pill, composer (Enter send, Shift+Enter
  newline, Stop), New thread action and accessible labels; it uses the dark/
  light design tokens and fits 1366×768 and 1920×1080 without horizontal
  overflow. No settings, audit or other chats are sent as model context, and
  no order-execution tools exist.
- **Persistent validated chat & SSE**: `quant_threads` and `quant_messages`
  persist messages as AI SDK `UIMessage` documents (`json` column preserving
  key order) with stable UUID message IDs and a typed
  `data-quant-provider` data part plus strict metadata. Every incoming and
  persisted message is validated with shared Zod schemas and AI SDK
  `validateUIMessages`; invalid stored rows are skipped with an explicit
  count. `GET /api/quant/chat` returns the latest thread, validated messages
  and model catalog; `POST /api/quant/chat/threads` creates a new empty
  thread; `POST /api/quant/chat` (Admin session, Origin/`Sec-Fetch-Site`/CSRF,
  no-store) streams AI SDK UI message chunks over SSE
  (`text/event-stream`, `x-vercel-ai-ui-message-stream: v1`, keep-alive),
  persists the user and assistant messages with provider/model/status/usage
  metadata, aborts the provider call on client disconnect and persists the
  partial answer as `aborted`. Provider errors are mapped to fixed secret-free
  messages; logs/audit (`quant.chat.completed` / `quant.chat.failed`, metadata
  model/mode only) and API responses never contain API keys or raw chat text.
- **Stub seam & tests**: `QuantChatService` takes an injectable
  `QuantModelFactory` at the AI SDK model boundary. Server tests use
  deterministic `MockLanguageModelV4` stubs for streaming, persistence,
  routing, Auto/Local-only no-fallback, missing/invalid/vault-locked errors,
  disconnect persistence, validation and secret redaction, plus real AI SDK
  provider instances against a local OpenAI-compatible/DeepSeek HTTP fixture.
  `compose.e2e.yaml` adds the test-only `ai-fixture` service
  (`scripts/ai-fixture-server.mjs`) on the core network with localhost-only
  control port (`CHARTHEART_AI_FIXTURE_PORT`, default 18083); production
  `compose.yaml`/`compose.release.yaml` contain no AI fixture or test base
  URLs. `e2e/charts-quant.spec.ts` covers unavailable state, Settings provider
  configuration/config-only local providers, invalid-key errors, explicit SSE
  streaming, reload persistence/stable IDs, provider/model metadata,
  Local-only no-fallback, provider failure stop, both themes/viewports and no
  secret or external-network leaks. Live provider calls remain optional manual
  smoke tests.
- **Migrations**: `0014_expand_quant_chat` creates `quant_threads`,
  `quant_messages` and `provider_configs.models`; `0015_contract_quant_chat`
  adds idempotent document/role/index/timestamp/model constraints. Existing
  provider and chat data remain compatible (expand/contract).

### Tool registry, read-only tools and audit trail (M3 ticket 41)

Ticket 41 adds grounded, server-enforced read-only tools to Quant without
introducing any write or order-execution capability:

- **Server-enforced registry**: tool classes are `auto`, `approval` and
  `forbidden`; unknown names, approval placeholders and forbidden capabilities
  are rejected without invoking a handler. Only the five read-only auto tools
  (`market_snapshot`, `macro_regime`, `watchlist_get`, `news_calendar`,
  `chart_context`) are advertised to the model provider (the internal rejection
  guard is stripped before provider calls). Approval/forbidden definitions
  carry no executor; no `order_place` tool exists.
- **Validated inputs, outputs and untrusted data**: each tool validates strict
  Zod input/output schemas against existing server services (`MarketDataService`,
  `MacroRegimeService`, `WatchlistStore`), bounds result size, emits typed
  citations and explicit gaps/errors, and wraps output with
  `"trust":"untrusted_data"`. The optional validated `chartContext` (symbol,
  timeframe, rangePreset) is sent by the Charts workspace and included in the
  server prompt; model context excludes secrets, settings, audit logs, other
  chats and raw provider payloads.
- **Typed receipts and plan cards**: assistant streams and persisted
  `UIMessage` documents include validated `data-quant-tool-receipt` and
  `data-quant-plan-card` data parts (run/tool identity, class, status, argument
  hash/sanitized summary, duration, citations, gaps and per-tool plan steps).
  Stream, persistence and bootstrap validation reject/skips invalid parts
  safely. The Quant panel renders accessible receipts, citations, gaps,
  blocked/error states and plan cards while preserving theme/viewport fit and
  bundle budgets.
- **Append-only audit trail**: existing `audit_events` (no new migration)
  records `quant.run.started/completed/failed`, `quant.step.completed` and
  `quant.tool.completed/failed/blocked` with typed metadata (run/step/tool
  identifiers, name/class, args SHA-256 hash and sanitized summary, model, mode,
  status, duration, tool/step counts and tokens when available). Metadata never
  contains raw chat, tool payloads, injection text or secrets; rejected calls
  are audited as denied.
- **Prompt-injection and E2E coverage**: the test-only macro fixture RSS feed
  contains an injection headline that reaches `news_calendar` and model context
  as untrusted data. `scripts/ai-fixture-server.mjs` supports deterministic
  `grounded`, `forbidden` and `injection` streamed tool-call scenarios.
  `e2e/charts-quant.spec.ts` covers a grounded chart+macro query with receipts,
  citations, plan card and reload persistence, a rejected forbidden
  `settings_update` call and an untrusted-news injection attempt, checking
  audit metadata, unchanged settings/provider config, no secret/settings/
  injection leakage, themes/viewports and no external requests. Production
  `compose.yaml`/`compose.release.yaml` remain fixture-free; only test fixture
  scripts/`compose.e2e.yaml` changed.
- **Tests**: `packages/shared/test/quant.test.ts` covers the new schemas/data
  parts/chart context; `apps/server/test/quant-tools.test.ts` covers registry
  policy, all five tools, rejected/blocked calls, missing dependencies,
  injection containment and audit/secret checks; `quant-provider-http.test.ts`
  verifies real AI SDK provider requests advertise only auto tools and that
  forbidden tool calls are repaired/audited as blocked;
  `apps/web/test/quant.test.tsx` covers strict parsers, receipts/plan UI and
  chart-context requests; `packages/db/test/quant-chat.integration.test.ts`
  persists receipts/plan cards and verifies run/step/tool audit metadata and
  append-only behavior. Local bundle measurement: shell + Market Pulse
  **98,154 B** gzip and lazy Chart route **547,092 B** gzip (budgets 300,000 B /
  650,000 B).

### AI Daily Brief on Market Pulse (M3 ticket 42)

Ticket 42 adds an explanatory **AI Daily Brief** card to Market Pulse without
changing deterministic values or requiring an LLM for the core page:

- **Grounded read-only inputs**: the server reads the current validated
  `macro_regime` and `market_snapshot` read-only tools (same `QuantToolRegistry`
  and service data as Quant, with tool calls marked internal/non-auditing for
  read-only snapshot checks), derives a content-addressed snapshot identity
  (`snapshotHash`, macro snapshot identity, market content hash, score/label/
  rule-set metadata) and a bounded catalog of validated citations and explicit
  gaps. The model receives only that validated snapshot payload, citation IDs
  and gap list — never secrets, settings, audit records, other chats, provider
  payloads or fixture data in production.
- **Strict shared contracts**: `packages/shared/src/daily-brief.ts` defines
  strict Zod schemas for the snapshot identity, citation catalog, run metadata
  (`runId`, provider/model/mode/local, duration, usage, two read-only tool
  calls), Markdown content (bounded 16,000 chars, no control characters, no raw
  HTML, no `javascript:`/`data:` links), citations, gaps, model output,
  generate request/action, and current/generate responses. Structured model
  output is validated with AI SDK 7 `Output.object`, then deterministically
  checked server-side: every cited ID and `[C1]` marker must exist in the
  snapshot catalog and match; every numeric token in Markdown must match a
  validated snapshot value; the current macro score/label and every macro input
  and market tile label/value (or explicit gap) must be covered; forecasts,
  recommendations, invented values and missing gap descriptions are rejected.
  One repair attempt is made with the validation reason; rejected output is
  never persisted or shown and is audited as `quant.daily_brief.failed`.
- **Persistence and deterministic replacement**: expand/contract migrations
  `0016_expand_quant_daily_briefs` / `0017_contract_quant_daily_briefs` add
  `quant_daily_briefs` keyed by `snapshot_hash` (one active row per validated
  snapshot) with `run_id`, revision, provider/model/mode, status, title,
  Markdown, citations/gaps JSON, tool metadata, tokens/duration, created/
  updated/replaced timestamps and constraints. `GET /api/quant/daily-brief`
  returns `unavailable` with an explicit reason naming Settings/AI provider
  when no provider is ready (creating no row and calling no model), `empty`
  for the current snapshot, or the persisted `ready` brief. `POST
  /api/quant/daily-brief/generate` accepts `{ action: "generate" | "regenerate",
  selection? }`: `generate` returns an existing brief for the same snapshot
  idempotently without a model call; `regenerate` atomically replaces the row
  (incrementing `revision`, preserving `created_at`, setting `replaced_at`) and
  preserves one active row; concurrent generation for the same snapshot is
  guarded with `409 brief_generation_in_progress`. Both routes are Admin-only,
  `no-store`, Origin/`Sec-Fetch-Site`/CSRF protected and never expose secrets
  or raw provider payloads.
- **Audit**: append-only events `quant.daily_brief.completed` (outcome
  `created`/`replaced`), `quant.daily_brief.failed` and
  `quant.daily_brief.unavailable` record fixed-shape metadata (`runId`,
  `snapshotHash`, revision/model/mode/status/duration/token counts/citation &
  gap counts/Markdown length/failure code) and never raw Markdown, prompts,
  model output, secrets or settings.
- **UI and safe Markdown**: `DailyBriefCard.tsx` on Market Pulse renders
  loading, unavailable (explicit reason + Settings link), empty, generating,
  error, ready (headline, Markdown, citations, gaps, run/snapshot metadata,
  revision/replaced time) and regenerate/replace action states using dark/light
  tokens at 1366×768 and 1920×1080. `SafeMarkdown.tsx` is a dependency-free
  React renderer (no `dangerouslySetInnerHTML`) preserving headings, lists,
  tables, blockquotes, code and http(s)-only links with
  `rel="noopener noreferrer"`, sanitizing unsafe link schemes and rendering raw
  HTML as text defensively; citations render as reference rows with safe
  official links only.
- **Fixtures, tests and golden snapshot**: the test-only
  `scripts/ai-fixture-server.mjs` adds deterministic `daily_brief` and
  `daily_brief_invalid` scenarios that derive JSON only from the validated
  snapshot markers in the prompt; production Compose remains fixture-free.
  `apps/server/test/daily-brief-http.test.ts` drives the real AI SDK 7
  OpenAI-compatible provider against that fixture and asserts the committed
  `apps/server/test/fixtures/daily-brief-golden.json` snapshot (citations,
  gaps, values, zero fabricated output), idempotent/regenerate flow, audit
  metadata and rejection/no-overwrite; `daily-brief.test.ts` covers repair,
  gaps, validation guards, Local-only denial, unavailable/locked/vault/no-
  service states and concurrency; shared/db/web tests cover contracts, the
  Postgres store integration (`packages/db/test/daily-brief.integration.test.ts`)
  and safe Markdown/UI states; `e2e/daily-brief.spec.ts` (self-contained,
  runs after `auth.spec.ts`) covers unavailable Market Pulse without a
  provider, configured stub generation/render/citations/gaps/reload
  persistence/regenerate/rejected output, themes/viewports and no secret or
  external requests. `compose-smoke.mjs` and `verify-release-install.mjs`
  verify the protected unavailable state. Local bundle measurement: shell +
  Market Pulse **128,787 B** gzip (budget 300,000 B) and lazy Chart route
  **547,091 B** gzip (budget 650,000 B). Version/release notes remain unchanged
  until ticket 45.

### Quant chart annotations (M3 ticket 43)

Ticket 43 lets Quant explain chart structure and draw reversible ephemeral
overlays on the active chart without adding any write or order-execution
capability:

- **Policy reconciliation**: `chart_annotate` is an allowlisted read-only
  `auto` tool (six auto tools total). Ticket 41 had reserved that name as an
  approval-class placeholder; because overlays are ephemeral chart state and
  persisting them is an explicit user action, the tool now computes validated
  overlay specs from the active chart's real validated bars and never writes
  to the workspace. Persistent/write capabilities remain in the server-enforced
  `approval`/`forbidden` classes with no executors, and unknown tools are still
  rejected server-side.
- **Validated overlay specs**: strict shared Zod schemas cover the annotation
  document, stable `qann-*` IDs, kind, label, direction, price/timestamp anchor
  points at instrument precision, optional zone bounds, bounded style hints,
  derived bar facts, source metadata and limits (max 10 overlays, 4 points per
  overlay). Output remains a typed `untrusted_data` envelope with citations,
  gaps and errors; the tool streams and persists a typed
  `data-quant-chart-annotations` data part alongside receipts, plan cards and
  audit records. Deterministic pure computation derives trendline/higher-low
  line, range high/low, support shelf, demand/supply zones, unfilled FVG and
  liquidity sweep markers from validated bars; missing/empty/insufficient
  context returns a typed error/gap and no overlays.
- **Ephemeral chart overlays**: the Quant panel applies streamed annotation
  documents to the active chart cell (grid active cell only) as Vela drawings
  plus an accessible "Quant overlays · ephemeral" list showing labels, prices,
  source/freshness and per-overlay Remove, Clear annotations and Undo controls.
  Annotation drawings are excluded from persisted workspace drawings (the
  workspace state stays unchanged), and switching symbol/timeframe/range,
  active cell, layout, saved layout or reloading discards stale overlays safely.
- **Fixture & E2E**: test-only `scripts/ai-fixture-server.mjs` adds
  deterministic `annotations-explain`, `annotations-mark` and
  `annotations-invalid` scenarios (existing `grounded`/`forbidden`/`injection`
  unchanged; production `compose.yaml`/`compose.release.yaml` remain
  fixture-free). `e2e/charts-quant.spec.ts` adds stub-model E2E coverage for
  explain, mark-zones and invalid-context flows with DOM/screenshot verification
  of key labels and prices against validated chart API bars, clear/undo,
  timeframe and symbol switch resets and no console errors.
- **Tests**: `apps/server/test/quant-annotations.test.ts` covers deterministic
  synthetic-bar overlay computation (trendline, support touches, zones, FVG
  fill exclusion, sweeps, presets, precision, limits, empty/insufficient bars);
  `quant-tools.test.ts` covers auto-tool policy, receipts/citations/plan
  cards/audit/data-part persistence and missing-context/unsupported-symbol
  errors; `apps/web/test/chart-annotations.test.tsx` and `quant.test.tsx` cover
  strict client parsing, overlay state apply/remove/clear/undo/reset, Vela
  mapping and accessible overlay markup; `ai-fixture-server.test.ts` covers the
  new scenarios. Local `pnpm verify` PASS: shell + Market Pulse **98,156 B**
  gzip and lazy Chart route **550,619 B** gzip (budgets 300,000 B / 650,000 B).

### Strategy draft, Approval Gate and server backtest (M3 ticket 44)

Ticket 44 completes the Quant research-to-backtest slice without adding any
order-execution or write capability:

- **Pine strategy draft & plan card**: `pine_draft` is an approval-class tool
  advertised to Quant as a draft-only handler (the reserved `backtest_run` and
  `watchlist_add` tools stay blocked). It validates a single-symbol Pine v6
  `strategy()` script (bounded 12,000 chars; `import` and multi-symbol
  `request.*` rejected), bounded parameters/cost model/initial capital and
  single-symbol symbol/timeframe/range selection, loads a validated chart
  history snapshot (bounded 5,000 bars) with content identity
  (`createSnapshotIdentity`/SHA-256 over bars + metadata) and persists the plan
  plus a pending approval. It emits a typed `data-quant-strategy-plan` part
  alongside the existing receipts/plan card and never executes code.
- **Server-side one-time Approval Gate**: expand/contract migrations
  `0018_expand_quant_strategy` / `0019_contract_quant_strategy` add
  `quant_strategy_plans`, `quant_approvals` and `quant_backtests`.
  Approvals expire after 10 minutes (injected clock), are single-use and are
  bound to Admin operator + session hash + thread/run + toolCallId + args hash
  + plan hash (code + symbol + timeframe + snapshot + parameters + cost model +
  initial capital). `POST /api/quant/approvals/:id/approve|deny` (Admin session,
  Origin/`Sec-Fetch-Site`/CSRF, no-store, bounded body) requires the exact
  proof; mismatched user/session/run/toolCall/args/plan, denial, expiry,
  replay or failed approvals are rejected with structured errors and audited
  (`approval.requested/approved/denied/expired/rejected`, `backtest.queued/started/completed/failed`)
  without raw code, chat or secrets. Only an approved decision atomically
  creates a queued `backtest_run` Postgres job (attempts 1).
- **Isolated AGPL backtest sandbox**: the optional `pinets` profile now runs
  two services from the same separate AGPL-3.0-only image/SBOM:
  `pinets-preview` (existing opt-in browser preview on the internal `core`
  network, `http://pinets-preview:8090`) and `pinets-worker` (execution-only
  sandbox with `network_mode: none`, no secrets/DB env, non-root UID 1000,
  `read_only` rootfs + `/tmp` tmpfs, `cap_drop: ALL`, `no-new-privileges:true`,
  explicit `deploy/pinets-seccomp.json`, `pids_limit: 64`, 768 MB, 1.0 CPU,
  10 s stop grace). The core worker writes bounded request JSON atomically to
  the shared named `backtest_spool` volume; the sandbox claims one request at a
  time (concurrency 1), runs the pinned `pinets` 0.13.2 broker emulator in a
  killable child with a 60 s timeout, supports cancel markers, validates
  request/plan/snapshot hashes and writes atomic bounded result files. Core
  worker code never imports/evaluates PineTS or generated scripts.
- **Authoritative `BacktestRequest`/`BacktestResult` contract**:
  `packages/shared/src/backtest.ts` defines strict Zod contracts persisting
  code/parameters, symbol, timeframe, range, snapshot ID/hash + bars, cost
  model, initial capital and engine/assumptions metadata, and returning
  metrics (net/gross profit, max drawdown amount/percent, win rate, profit
  factor, Sharpe, Sortino, CAGR, final equity, trade counts), per-bar equity
  curve, bounded trade ledger (max 9,000 with explicit truncation flag/warning),
  warnings, assumptions, engine `pinets 0.13.2` metadata, snapshot/bar coverage
  and the parity/disclaimer note. The worker re-verifies request integrity,
  approval state, result identity/schema and persists result/failure state with
  audit events and sanitized errors.
- **UI & chart trade markers**: the Quant panel renders the Pine code safely in
  `<pre><code>`, parameters, plan/snapshot hashes, 10-minute expiry countdown
  and explicit Approve/Deny actions (no actions when expired/denied/used,
  clear errors and status refresh). Approved runs show queued/running/failed/
  succeeded server result cards with authoritative engine metadata, metrics,
  equity curve, warnings, assumptions/parity note and bounded trade table.
  Results persist in chat across reload (server bootstrap returns approvals and
  backtests) and succeeded trades render as distinct labelled Vela chart
  markers (`SrvBT …`, authoritative bar, trade list, Clear server markers) that
  reset on symbol/timeframe/range/cell/layout changes and are never mixed with
  the preview-only Pine iframe or persisted workspace drawings.
- **Fixtures, golden & E2E**: the test-only `scripts/ai-fixture-server.mjs`
  adds deterministic `strategy-draft` and `strategy-draft-invalid` scenarios;
  production Compose stays fixture-free. `e2e/charts-strategy-backtest.spec.ts`
  (runs after `auth.spec.ts`, CI starts `--profile pinets`) covers plan →
  tampered-approval rejection → approve → isolated sandbox result → chat +
  chart trade markers → reload persistence → timeframe reset, plus explicit
  deny, expired approval and failing-script error flows with DB/audit checks.
  Addon tests (`cd addons/pinets && npm test`) include a deterministic golden
  EMA cross backtest asserting exact metrics/trades/equity/snapshot hash, bar
  and 9,000-trade caps, script/request validation, timeout/cancel sandbox
  behavior; server/worker/shared/db tests cover schema/hash bindings, approval
  mismatch/expiry/single-use/denial, worker spool protocol and job failure
  handling; compose/release tests verify sandbox hardening and no secrets.
- **Verification status**: ticket 44 adds no version bump or v0.4.0 notes
  (ticket 45 owns Audit viewer, Kill Switch and the v0.4.0 release). Local
  verification details and measurements are recorded in
  [`docs/operations/release-gates.md`](docs/operations/release-gates.md).

### Coinbase live quote on minimal Market Pulse

The authenticated home route `/` is the minimal **Market Pulse** view. It shows
the validated BTC-USD spot quote from Coinbase with source, venue, UTC as-of and
fetch timestamps, freshness/delay labels, per-symbol precision/currency
(`2 decimals · USD`), and accessible loading, empty, stale and error states.
The quote updates live through the server stream without a page reload.

- **Keyless public adapter**: the server polls Coinbase's public spot price
  endpoint `GET https://api.coinbase.com/v2/prices/BTC-USD/spot` (no API key or
  secret). The official endpoint is the default; `CHARTHEART_COINBASE_BASE_URL`
  exists for operator/test overrides. `snapshot` payloads are strictly validated
  with Zod at the adapter boundary: symbol must be BTC-USD (`base=BTC`,
  `currency=USD`), price must be a positive finite decimal string (no floats,
  NaN/Infinity, scientific notation or negative/zero values), and malformed
  JSON/schema/HTTP/network/timeout/rate-limit failures are explicit. Invalid
  payloads are rejected, never repaired or displayed as valid. Coinbase's public
  spot endpoint has no provider timestamp, so Chartheart defines `asOf` as the
  server fetch time (`timestampSource: "server_fetch"`, `providerTimestamp:
  null`); this is displayed as "Server fetch time (provider supplies no
  timestamp)". Duplicate and backwards timestamps are rejected.
- **Feed, freshness and caching**: the app process polls on
  `CHARTHEART_COINBASE_POLL_INTERVAL_MS` (default 5 s), caches the last
  validated quote in memory, backs off on failures/HTTP 429 (honouring
  `Retry-After`) and marks the snapshot stale when the quote is older than
  `CHARTHEART_COINBASE_STALE_AFTER_MS` (default 30 s) or after any provider
  error. A provider error never leaves an old quote labelled live: the snapshot
  status becomes `stale` (or `error` before the first valid quote) with a safe
  error code/message and timestamp; a later valid response recovers to `live`.
  `CHARTHEART_COINBASE_TIMEOUT_MS` bounds each request (default 5 s).
- **REST snapshot**: `GET /api/market/quote` and
  `GET /api/market/quote/BTC-USD` return the validated snapshot (protected by
  the Admin session like other `/api` routes; `/health` remains public).
  Unsupported symbols return `404 unsupported_symbol`.
- **WebSocket stream**: `ws(s)://<host>/api/market/stream` uses the same
  session cookie plus an `Origin` same-origin check on upgrade (rejects with
  HTTP 401/403 before upgrading), accepts only read-only JSON `subscribe` /
  `unsubscribe` messages for the `quote` channel and `BTC-USD`, validates every
  message, sends the current snapshot (backfill/reconnect) and broadcasts
  validated updates. The server sends heartbeat pings and terminates dead
  sockets; the SPA reconnects with backoff and marks the displayed quote stale
  while disconnected.
- **No fixture data in production**: production Compose uses the official
  Coinbase endpoint. Deterministic adapter fixtures live only in tests, and the
  test-only `compose.e2e.yaml` override adds a `coinbase-fixture` service used
  by `scripts/compose-smoke.mjs` and Playwright E2E. Tests cover valid quotes,
  wrong symbols, non-numeric/NaN/Infinity/zero/negative amounts, malformed JSON,
  duplicates, out-of-order timestamps, HTTP errors/429/timeouts, stale/error
  recovery, REST auth and WebSocket auth/messages/broadcast/reconnect.
- **Logs**: pino logs provider failures with safe metadata (source, symbol,
  code, reason, HTTP status, retryability, duration) and redact cookies/tokens/
  credentials; raw provider payloads are never logged or returned in errors.

### Macro ingestion, Macro-Regime-Score and Market Pulse regime card

`GET /api/macro/regime` (Admin session required; `Cache-Control: no-store`)
returns a validated deterministic **Macro-Regime-Score** snapshot. The Market
Pulse home view renders it in a `RegimeCard` alongside the BTC-USD quote,
without any LLM or AI provider configured.

- **Official ingestion** (`apps/server/src/macro/` + provider normalizers):
  - US Treasury Daily Treasury Par Yield Curve CSV (2Y/10Y yields, EOD, daily)
    computes the 2s10s spread in percentage points and also exposes the 10Y
    yield reading.
  - Federal Reserve H.10 Data Download Program CSV reads the Nominal Broad
    U.S. Dollar Index (`DTWEXBGS`) and its 1-day percent change (EOD, daily
    observations with weekly release).
  - BLS public API fetches CPI-U (`CUUR0000SA0`) and the unemployment rate
    (`LNS14000000`), monthly; keyless v1 is used when no optional key is
    configured, and v2 with the decrypted optional key is used when stored in
    the Secret Vault. Unavailable BLS periods (e.g. `"-"`) are skipped, never
    interpolated.
  - BEA Data API fetches real GDP growth (`NIPA:T10101:1`) using the optional
    UserID decrypted in-process from the Secret Vault. Without a configured
    UserID no BEA request is made and the reading is an explicit gap.
  - Official Federal Reserve RSS (`press_all.xml`) provides attributed
    release items (title, link, published timestamp, source) rendered as
    untrusted data with external-link `rel="noreferrer noopener"`.
  - Alternative.me Fear & Greed supplies the crypto sentiment input (daily).
    Deribit public API supplies BTC DVOL (hourly) and BTC-PERPETUAL 8h funding
    as supporting readings (intraday). Payload validation rejects malformed or
    mismatched responses; failures become safe gaps, never invented values.
- **Versioned pure score** (`packages/shared/src/macro.ts`, rule set
  `macro-regime-score` v1.0.0): five documented weights — 2s10s yield curve
  25%, broad dollar 20%, realized volatility 20%, market breadth 20%, crypto
  sentiment 15% (total 100%). Per-input scores are 0–100 with documented
  thresholds accessible in the API (`ruleNote`) and UI:
  - Yield curve spread (10Y − 2Y, pp): ≤ -1.00 = 0; -1.00/0.00/+1.00 pp =
    0/40/80, ≥ +2.00 pp = 100 (linear segments).
  - Broad dollar 1-day change (%): inverse; ≤ -1.00% = 100, -1.00/0.00/+1.00%
    = 100/50/0, ≥ +1.00% = 0 (linear).
  - Realized volatility (annualised 20D %): ≤ 12% = 100, linear to 0 at 30%,
    ≥ 30% = 0. This input remains an explicit gap until a validated US
    equity/ETF price-history provider is wired; no proxy is invented.
  - Market breadth (% above 200DMA): score equals breadth clamped to 0–100.
    This input also remains an explicit gap until validated constituent price
    history is available.
  - Crypto sentiment: Fear & Greed 0–100 equals the input score, clamped.
  - Weighted score = half-up rounded weighted average over **available**
    inputs only; missing inputs are excluded and remaining weights are
    renormalised deterministically. The snapshot exposes per-input scores,
    weights, sources, series IDs, units, frequencies, as-of/release dates,
    freshness (`live`/`stale`/`delayed`/`cached`/`missing`), coverage
    (`availableWeight`, `availableInputs`, `complete`), top-level gaps and a
    content-addressed `snapshotId`/`snapshotHash`. With no available score
    input the status is `unavailable`, `score` is `null` and the UI shows an
    empty state instead of a placeholder score. The server snapshot schema
    recomputes and verifies score, labels and per-input scores from the
    serialized inputs on parse.
- **Gaps and caching**: snapshot status is `complete` (5/5 inputs), `partial`
  (some inputs) or `unavailable`. Missing data, unconfigured BLS/BEA keys,
  unrealized volatility/breadth sources, provider errors and RSS failures
  appear as explicit structured gaps; missing BLS/BEA keys never fall back to
  fabricated values. Normalized source payloads are validated and cached in
  Postgres (`macro_cache`, expand migration `0007_expand_macro_cache`); on a
  provider failure a validated cached payload may be reused but is labelled
  `stale` with a `cached_fallback` gap, and invalid cache payloads are ignored.
  Optional BLS/BEA keys are decrypted only in the server process for the
  outgoing call and never appear in snapshots, gaps or logs.
- **Regime card**: gauge + label (`Risk-off`/`Neutral`/`Risk-on`) + integer
  score, rule-set version, coverage badge, each input row with value, weight,
  per-input score bar, source, unit, frequency, as-of/freshness and rule
  thresholds, explicit gap list, official macro/sentiment readings, official
  release list and snapshot footer. Stable `data-*` attributes and `data-testid`
  hooks (`regime-card`, `regime-input-<id>`, `regime-reading-<id>`,
  `regime-gap`, etc.) exist for E2E assertions. Loading, HTTP/API error and
  unavailable/empty states name the missing dependency and never render a
  score or gauge.
- **Official endpoints and offline fixtures**: production defaults use the real
  official endpoints listed above (overridable with
  `CHARTHEART_{TREASURY,FED_H10,BLS,BEA,RSS,FEAR_GREED,DERIBIT}_BASE_URL`,
  plus `CHARTHEART_MACRO_REFRESH_MS` default 300000 and
  `CHARTHEART_MACRO_TIMEOUT_MS` default 5000; market snapshot metrics can use
  `CHARTHEART_MARKETDATA_FED_H10_BASE_URL` when their Fed H.10 fixture differs
  from macro ingestion). The test-only
  `compose.e2e.yaml` override adds `macro-fixture` running
  `scripts/macro-fixture-server.mjs` and points the app's macro base URLs at
  it; CI, Compose smoke and `e2e/macro-regime.spec.ts` compare displayed macro
  values/score/gaps against the validated API fixture, and browser route
  interception verifies loading/unavailable/error states.

### Official news, macro-release calendar and complete Market Pulse home

The authenticated `GET /api/news/calendar` endpoint (`Cache-Control: no-store`,
same Admin session and CSRF/Origin protections as the rest of `/api`) returns a
strict content-addressed **news/release calendar snapshot** (`snapshotId`
`sha256:…`, `snapshotHash`) assembled deterministically from the same validated
official macro source outcomes as the regime snapshot:

- **Official news**: validated Federal Reserve RSS items (`fed_rss`) with
  title, official `https://www.federalreserve.gov` link, `sourceId`,
  `sourceLabel`, `publishedAt` (nullable if the feed omits it) and `fetchedAt`.
- **Macro release calendar**: fixed validated entries for US 10-year Treasury
  yield (`treasury_10y`), Fed H.10 broad dollar index
  (`fed_h10_broad_dollar`), BLS CPI (`bls_cpi`), BLS unemployment
  (`bls_unemployment`) and BEA real GDP (`bea_gdp`). Available entries expose
  raw validated value, unit, series ID, frequency, delay tier, release date,
  as-of timestamp, fetched timestamp, details/note and freshness; gap entries
  expose an explicit gap with no value, date or timestamp.
- **Explicit key-missing placeholders**: BLS keyless v1 operation is labelled
  `keyState: "optional_key_missing"` with an explicit optional-key placeholder
  while still showing validated BLS values; BEA without a UserID is labelled
  `keyState: "key_missing"` with a source placeholder and a `bea_gdp` gap
  (`missing_credentials`) — never an invented value/date. Source statuses for
  `fed_rss`, `treasury`, `fed_h10`, `bls` and `bea` expose available/stale/
  key-missing/unavailable state plus placeholder/error messages and fetch
  times. Cached validated payloads after provider failure are labelled stale
  with a `cached_fallback` gap.
- **Safe links and validation**: links are restricted by an HTTPS official-host
  allowlist (`www.federalreserve.gov`, `home.treasury.gov`, `www.bls.gov`,
  `www.bea.gov`) in shared Zod schemas, server assembly and the browser parser;
  non-official RSS links are rejected and omitted. RSS content is rendered as
  plain Untrusted Content with source attribution, `target="_blank"` and
  `rel="noopener noreferrer"`; no HTML is injected.
- **Complete Market Pulse home** (`MarketPulse.tsx`): responsive desktop grid
  assembling the `RegimeCard` (regime gauge/inputs/readings/gaps), live
  BTC-USD quote panel, six snapshot tiles, persisted Watchlist, Top Movers and
  `NewsCalendar` section. All sections work with zero LLM configured; every
  section has accessible headings/landmarks, loading/error/empty states that
  name the missing dependency, keyboard-visible focus rings and WCAG-contrast
  tokens in dark and light themes. Symbol rows and header actions link cleanly
  to `/charts?symbol=...`, `/charts` and `/settings`. Dense layout is checked
  at 1366×768 and 1920×1080; responsive CSS stacks grids below desktop width.
- **Offline fixtures & E2E**: the test-only `compose.e2e.yaml` macro fixture
  covers all calendar sources deterministically. `e2e/news-calendar.spec.ts`
  compares displayed DOM values, sources, timestamps, release details,
  allowlist links, BLS/BEA key placeholders and gaps against the validated API
  response; it also checks loading/empty/error states naming dependencies and
  complete Market Pulse section/chart navigation without an LLM.
  `compose-smoke.mjs` and `scripts/verify-release-install.mjs` verify the
  calendar endpoint and auth boundary.
- **Performance**: `e2e/performance.spec.ts` measures warm-cache Market Pulse
  interactive readiness (all sections and values ready) against a **2,500 ms**
  budget on the fixture Compose stack (median of three warm reloads); CI sets
  `E2E_STARTPAGE_BUDGET_MS=2500`. `pnpm bundle-budget` keeps shell + Market
  Pulse JS within **300,000 B gzip** (this worktree build measured **95,897 B
  gzip** / 347,966 B raw, 32% of budget). `e2e/design-gate.spec.ts` adds
  contrast-token, keyboard-focus/accessibility checks and both-viewport/
  both-theme coverage of the complete home.

### Market-data validation, freshness and display foundation

`@chartheart/shared` provides the pure data-quality building blocks used by
providers, charts, widgets and the UI:

- **Strict boundary validation** (`market-validation.ts`): Zod schemas plus
  `normalizeProviderBars` / `normalizeProviderQuote` reject malformed payloads,
  wrong symbols/currencies/timeframes, duplicate or out-of-order timestamps,
  unaligned bars, impossible OHLC values (`high` below open/close, `low` above
  open/close, non-positive prices), negative volume and precision overflow.
  Every rejection throws an explicit `ProviderDataError` with safe
  code/reason/message metadata. `mergeCanonicalBarSnapshots` deduplicates
  identical merged bars and rejects conflicting duplicates.
- **Canonical records and snapshot identity**: normalized bars and quotes
  preserve source, venue, symbol, timeframe, currency, precision, tick size,
  UTC-millisecond timestamps, fetch time, delay tier and data origin. Each
  canonical bar and snapshot carries a deterministic SHA-256 `snapshotId` /
  `snapshotHash` (`snapshot-hash.ts`, content-addressed, fetch-time
  independent). `aggregateBarSnapshot` resamples only to higher exact-multiple
  timeframes with deterministic OHLCV aggregation; `findBarGaps` records
  missing-bar windows.
- **Freshness and labelling** (`freshness.ts`): provider-specific stale
  thresholds (`staleAfterMsForQuote`, `staleAfterMsForBar`) and
  `evaluateFreshness` label `live`, `stale`, `delayed`/end-of-day, `cached` and
  `missing` values. A provider error always forces old data to `stale`, never
  `live`. The Coinbase quote feed uses the shared timestamp-order and freshness
  helpers.
- **Pure display helpers** (`@chartheart/shared/display`): exact decimal-string
  half-up rounding, per-symbol precision/currency formatting
  (`formatQuotePrice`, `formatInstrumentPrice`), tabular-number classes,
  UTC/zoned timestamp formatting, percentages, stale thresholds and
  freshness/delay labels. The Vite web view imports this browser-safe subpath
  directly; there is no duplicate formatting logic in the SPA.
- **Fixture and demo policy** (`market-data-policy.ts`): canonical records carry
  `dataOrigin` (`provider`/`fixture`/`demo`). Production paths reject fixture
  and demo data by default, and unlabelled fixture/demo data is rejected even
  with explicit opt-in. Contract fixtures live only in `packages/shared/test`
  (`support/market-fixture-harness.ts`) and cover valid, corrupt, duplicate,
  out-of-order, stale and provenance cases; the Coinbase adapter also rejects
  payloads carrying fixture/demo marker fields through its strict schema.

### Market snapshot, persisted Watchlist and Top Movers

The authenticated Market Pulse route adds validated cross-asset snapshot tiles,
a Postgres-backed Watchlist and Top Movers; every displayed value carries source,
units, per-symbol precision, delay tier and freshness metadata from the shared
validation/display foundation (`packages/shared/src/market-snapshot.ts`,
`catalog.ts`, `display.ts`).

- **Snapshot tiles** (`GET /api/market/snapshot`): six tiles in fixed order —
  US indices (SPY/QQQ/DIA), crypto majors (BTC/ETH/SOL/XRP), US 10Y yield,
  DXY proxy, realised volatility and US large-cap breadth. Crypto values,
  1D changes, day ranges and sparklines derive from the same validated hourly
  Coinbase candle series; US indices, realised volatility and breadth use
  validated Alpaca BYOK data; US 10Y uses the official US Treasury Daily
  Treasury Par Yield Curve CSV; DXY proxy uses the Federal Reserve H.10 broad
  dollar index CSV. Missing Alpaca credentials or unavailable sources render
  explicit visible gaps with no fabricated values; cached values are labelled
  stale (never live) after provider failures or stale thresholds.
- **Watchlist** (`GET /api/market/watchlist`, `POST /api/market/watchlist`,
  `DELETE /api/market/watchlist/:symbol`): symbols persist in Postgres
  (`watchlist_symbols`, migrations `0008_expand_watchlist` /
  `0009_contract_watchlist`), restricted to the shared instrument catalog.
  Each item shows last price, 1D change, sparkline, day range/position, source,
  delay/freshness and per-symbol precision, or an explicit gap. Mutations
  require the Admin session plus Origin/`Sec-Fetch-Site`/CSRF checks and append
  `watchlist.symbol.added` / `watchlist.symbol.removed` Audit Log records
  (fixed-shape `symbol` metadata only). Stored Alpaca credentials are decrypted
  only inside the server process for outgoing requests.
- **Top Movers** (`GET /api/market/movers`): crypto top-3 from validated
  Coinbase hourly candles and US large-cap top-3 from validated Alpaca
  snapshot data (BYOK). Without Alpaca credentials the US group is an explicit
  gap with no rows; sparse valid provider payloads report partial coverage and
  missing symbols without fabricating missing rows.
- **Chart Workspace** (`/charts`, `/charts?symbol=...&timeframe=...&range=...`,
  grid `/charts?layout=grid&symbol=...&timeframe=...&range=...`):
  the Charts route lazy-loads the Vela workspace chunk only when opened, so
  Market Pulse does not load the chart bundle. The default symbol is `BTC-USD`,
  default timeframe `1h` and default range `1M`; Watchlist and Top Movers link
  to the route with their symbol context. The browser never calls providers: a
  Vela `DataProvider` reads the authenticated Chartheart bridge.
  - **2×2 multi-chart grid & saved layouts**: the layout bar switches between
    the single chart and a responsive 2×2 grid of four Vela chart cells. Every
    cell keeps its own symbol, timeframe, range, indicator configuration,
    drawings and legend/source/venue/freshness/delay state; controls are scoped
    per cell (`chart-cell-N-*`), while the toolbar, drawing tools and side
    panels act on the active cell (clicking or focusing a cell activates it).
    Watchlist/symbol switching from a grid cell updates that cell and the URL
    without a page reload; failures remain isolated per cell. A shared
    `ChartFeedHub` coalesces history requests by symbol/timeframe/range and
    shares one validated SSE live stream per symbol/timeframe across all cells
    (duplicate BTC-USD 1h cells reuse one history request and one stream). The
    layout bar saves/loads/deletes named layouts (arrangement, active cell,
    symbols, timeframes, ranges and indicators) through
    `GET/PUT/DELETE /api/market/chart/layouts`; invalid saved layout rows are
    skipped and reported without crashing or overwriting them, and the current
    layout/cells/indicators persist across reload.
  - **Paginating Coinbase adapter**: `GET /api/market/chart/bars?symbol=...&timeframe=...&range=...`
    (session required, `Cache-Control: no-store`) serves Chartheart's own
    paginated Coinbase Exchange candles adapter. It requests bounded provider
    windows (`granularity` plus `start`/`end`, max 300 rows/request), advances
    by the earliest returned timestamp (fixing the bundled provider's 299-bar
    stop), merges pages with timestamp ordering/deduplication and strict OHLC,
    alignment, precision and snapshot-identity validation. Direct provider
    timeframes are `5m`, `15m`, `1h`, `6h` and `1d`; `2h`, `4h` and `12h` are
    deterministically aggregated from `1h` and labelled with source timeframe
    and provider granularity. Range presets are `1D`, `1W`, `1M` and `3M`
    (plus an optional explicit `limit`); responses include `aggregation` and
    `coverage` metadata and are bounded at 5,000 bars with explicit
    `truncated` coverage. Provider failures return safe 502/503 errors and a
    cached validated snapshot stays labelled `stale`, never live.
  - **Alpaca BYOK equities/ETFs adapter**: the same chart-history route serves
    catalog US equities and ETFs (SPY/QQQ/DIA, AAPL, MSFT, NVDA etc.) using
    the Alpaca API key ID and secret decrypted server-side from the Secret
    Vault only. Missing, invalid or vault-locked credentials return explicit
    settings gaps (HTTP 409/423/502 with `missing_credentials` /
    `vault_locked` / `invalid_credentials`, a Settings action link and no
    bars or fake candles). The adapter requests `/v2/stocks/{symbol}/bars`
    with bounded `limit`/`start`/`end`, follows `next_page_token` pagination
    with duplicate-token/loop protection, and strictly validates symbol,
    pagination token, timestamps, ordering/dedup, OHLC invariants, precision
    and snapshot identity on every page. Direct Alpaca timeframes are `5m`,
    `15m`, `1h` and `1d` (other chart timeframes return explicit
    `unsupported_timeframe` errors and are disabled in the controls); range
    presets use the same `1D`/`1W`/`1M`/`3M` contract with 5,000-bar
    truncation coverage. The feed is selected server-side by
    `CHARTHEART_ALPACA_FEED` (`iex` default real-time IEX; `sip` requires an
    entitled plan; `delayed_sip` is labelled 15-minute delayed). Feed
    entitlement failures return an explicit `feed_unavailable` error and
    labels show venue/source (`Alpaca IEX` or delayed) and freshness/delay
    tier. Rate limits return HTTP 429 with `Retry-After`/`retryAfterSeconds`;
    malformed pages return safe 502 errors without echoing payloads; cached
    validated bars become `stale` after provider failures and recover live.
  - **Cross-market symbol search**: `GET /api/market/chart/symbols?query=...&limit=...`
    validates Coinbase's official `/products` payload and merges the validated
    catalog US equities/ETFs with per-symbol metadata (`source`, `venue`,
    `assetClass`, precision, tick size, delay tier and supported
    timeframes), provider status entries (including an explicit Alpaca
    credentials gap without calling the network) and truncated/error flags.
    Coinbase catalog majors and extra products (fixture: `LTC-USD`,
    `LINK-USD`) and US equities/ETFs chart without page reloads; switching
    between Coinbase crypto and Alpaca equities updates the URL/state,
    provider source, Vela provider and timeframe availability in place.
    Partial Coinbase failures still return Alpaca results with the explicit
    provider error, while non-catalog symbols show explicit gaps instead of
    fabricated candles.
  - **Live chart stream**: `GET /api/market/chart/stream?symbol=...&timeframe=...`
    is an authenticated SSE stream (server-secrets/Origin/session protections
    unchanged) for Coinbase and Alpaca symbols, emitting validated `status`
    (`live`/`delayed`/`stale` + safe error) and `bars` events for
    forming-candle changes and newly appended bars. The server refreshes the
    latest validated bars on `CHARTHEART_CHART_STREAM_POLL_INTERVAL_MS`
    (default 3 s); missing Alpaca credentials emit a `stale` status carrying
    the settings gap, provider errors/rate limits are labelled stale and
    recovery resumes updates. The SPA consumes the stream, reconnects with
    backoff, refetches history to backfill missed bars, and shows
    stale/reconnecting/error states (`chart-stale-note`,
    `chart-stream-status`) while keeping only validated data. A bounded
    lookahead (`CHARTHEART_CHART_STREAM_LOOKAHEAD_MS`, default 0; fixture
    E2E uses 2 h, capped by the timeframe and disabled for aggregated series)
    exists only for deterministic fixture append tests.
  - **Host controls and attribution**: visible cross-market symbol search
    (keyboard navigable combobox/listbox with venue/asset badges and provider
    gap notes), provider-aware timeframe selector (unsupported Alpaca
    intervals disabled and labelled) and range preset buttons stay outside
    Vela, sync the URL query and reload series without a full page reload. The
    host legend/status renders accessible DOM labels for symbol, timeframe,
    venue, source, aggregation label, range/coverage, freshness, delay, last
    price, OHLC, bar count and timestamps; Vela renders candles on canvas with
    its default attribution mark visible in every grid cell, plus host
    “Vela™”/Apache-2.0/license-notice footer links (a global multi-chart
    footer plus per-cell data attribution in 2×2 view). The host theme switch
    calls `ws.setTheme` with Chartheart dark/light tokens (`#131722` /
    `#ffffff`) for every cell. Loading, provider error and empty states
    preserve the workspace panel and controls and name the missing dependency
    (Chartheart API, Coinbase/Alpaca provider, credentials in Settings,
    timeframe support, empty bar series or unsupported catalog symbol).
  - **Performance gates & soak**: `e2e/performance.spec.ts` measures the
    warm-cache Chart route first interactive median ≤3.0 s for single chart and
    2×2 grid, and samples `requestAnimationFrame` frames during mouse pan/wheel
    zoom on both layouts with a documented ≥55 fps gate (annotations print
    samples, rAF frame count, duration and p95 frame time). `compose-smoke`
    runs a bounded live-update soak loop over the authenticated SSE stream,
    checking OOM/restart state, container memory against the 768 MB app cap and
    bounded growth, then reports the measured values; existing 2 vCPU / 4 GB
    container caps are enforced.
- **Vela attribution and license shipment**: `@luxalgo/vela` 0.11.7 and
  `@luxalgo/vela-ui` 0.4.7 are pinned exact versions (Apache-2.0, no
  `pinets`/`@luxalgo/vela-pinets`). `THIRD-PARTY-NOTICES.md`,
  `licenses/vela/{LICENSE,NOTICE}` and the web-served
  `/third-party-notices.txt`, `/vela-LICENSE.txt` and `/vela-NOTICE.txt` are
  shipped by the Docker image and Vite dist; `pnpm license-boundary` checks
  them and the exact Vela pins.
- **Optional AGPL PineTS add-on (disabled by default)**: `addons/pinets` is a
  separate AGPL-3.0-only npm project/image (`chartheart-pinets`) and optional
  Compose profile `pinets` with its own lockfile, LICENSE/NOTICE, SBOM and
  caps (768 MB, 1.0 CPU; internal `core` network only, no host ports, no
  vault/DB secrets). Core manifests, `pnpm-lock.yaml`, core Dockerfile/build
  context/image and core SBOM contain no PineTS runtime. Set
  `CHARTHEART_PINETS_ADDON_URL=http://pinets-preview:8090` and start with
  `--profile pinets` to opt in; `GET /api/market/chart/pinets/status` stays
  `disabled` otherwise. The Charts workspace shows a clearly labelled
  `PineTS preview · AGPL-3.0-only · opt-in` panel; only after the Operator
  opts in does it load the iframe preview under `/pinets-addon/*`. The
  authenticated restricted proxy offers only safe GET static assets (no
  traversal/internal files, strips cookies/auth/CSRF headers, timeouts/size
  limits) with strict CSP (`default-src 'none'`, `script-src 'self'`,
  `style-src 'self' 'unsafe-inline'`, `connect-src 'self'`, `worker-src
  'self'`, `frame-ancestors 'self'`, no-store, `x-frame-options: SAMEORIGIN`).
  The preview runs `PineWorkerEngine` in a self-hosted Web Worker
  (`/pinets-addon/pine-worker.js`, no `blob:` worker); dedicated workers use
  their own response CSP (`default-src 'none'; script-src 'self'
  'unsafe-eval'; connect-src 'none'; worker-src 'none'`) because PineTS
  evaluates transpiled scripts inside the worker, while the preview document
  CSP stays eval-free and the worker has no network/DOM/secret access. It
  fetches validated bars
  only from `/api/market/chart/bars`, renders sample Pine v6 indicator
  `Chartheart EMA 20` and strategy `Chartheart EMA Cross` trade markers,
  exposes visible diagnostics, and offers a custom Pine v6 script editor with
  input length cap, timeouts, worker restart on timeout and sanitised
  `role=alert` errors (no stack/paths/secrets). Preview only — no server
  backtests yet. Verify with `e2e/charts-pinets.spec.ts` (CI E2E runs
  `--profile pinets` with `CHARTHEART_PINETS_ADDON_URL=http://pinets-preview:8090`;
  `compose.e2e.yaml` leaves the URL empty when core-only), `scripts/verify-pinets-image.mjs`,
  `scripts/check-license-boundary.mjs` and `scripts/check-sbom-boundary.mjs`.
- **Chart fixtures & tests**: `scripts/coinbase-fixture-server.mjs` exposes
  deterministic deep Coinbase candle pages (300 rows/page), `/products`,
  deterministic deep Alpaca 5m/15m/1h/1d bars with page tokens for every
  catalog US equity/ETF, `/__fixture/chart?symbol=...&timeframe=...&range=...`
  (720 bars for 1M 1h), and test controls `/__fixture/chart/tick` (forming
  candle) and `/__fixture/chart/append` (new bar) for both markets plus
  `alpacaMode` error controls (missing/unauthorized credentials, malformed
  payload, HTTP 429 with `Retry-After: 5`, 503, feed entitlement 403 and
  unsupported timeframe). `apps/server/test/chart-history.test.ts`,
  `chart-stream.test.ts`, `alpaca-chart.test.ts`,
  `coinbase-fixture-server.test.ts`, `apps/web/test/chart-workspace.test.tsx`,
  `apps/web/test/charts-grid.test.tsx`, `apps/web/test/chart-feed-hub.test.ts`,
  `packages/shared/test/chart.test.ts`, `e2e/charts.spec.ts`,
  `e2e/charts-grid.spec.ts` and `e2e/charts-alpaca.spec.ts` cover
  auth/validation, grid/saved-layout schema/API/hub/component behavior and
  Coinbase pagination
  beyond 299/300 bars (1M and 3M), Alpaca pagination across pages with
  deduplication/ordering/OHLC/precision corruption rejection, unsupported
  timeframes, feed tiers/labels, deterministic aggregation labels, coverage
  truncation, cross-market search/partial provider payloads, SSE forming-candle
  updates/new-bar append/error/recovery for both markets, parser/theme
  tokens/state panels/controls, lazy chunk loading, fixture candle equality,
  DOM legend values/precision/venue/delay/freshness, Settings credential gap
  and Settings save flow, URL-synced timeframe/range/symbol/market switching
  without reload, stale/reconnect backfill, rate-limit/error/unsupported
  states, dark/light themes and viewports, attribution/NOTICE serving, no
  credential leakage in network/DOM/logs and no console errors in normal
  flows.
- **Offline fixtures & tests**: provider contract tests cover malformed,
  duplicate, out-of-order, unaligned, precision-overflow, OHLC-invariant and
  stale-data cases; Postgres integration tests cover watchlist persistence and
  audit rows; Playwright E2E checks tile/watchlist/mover values, deltas, ranges
  and sources against the deterministic fixture summary, including missing-key
  gaps, sparse coverage, stale labels, loading/error/empty states and chart
  navigation. `compose.e2e.yaml` points Coinbase, Alpaca, Treasury and Fed H.10
  at the test-only fixture services via optional endpoint overrides
  (`CHARTHEART_ALPACA_BASE_URL`, `CHARTHEART_TREASURY_YIELD_BASE_URL`,
  `CHARTHEART_FED_H10_BASE_URL`, and `CHARTHEART_MARKETDATA_FED_H10_BASE_URL`
  when market data and macro fixtures differ); production defaults remain the
  official hosts. No live network is used by tests. The chart bridge uses the
  same `CHARTHEART_COINBASE_BASE_URL` and `CHARTHEART_ALPACA_BASE_URL` fixture
  overrides for its validated deep multi-timeframe history and cross-market
  symbol search; `CHARTHEART_ALPACA_FEED` selects `iex` (default), `sip` or
  `delayed_sip` and never silently claims an unavailable feed.

See [`deploy/README.md`](deploy/README.md) for the service topology, memory
caps, healthchecks, Postgres migrations, job queue CLI, secret-file setup,
rotation, reverse-proxy/TLS configuration and `scripts/compose-smoke.mjs`. The
core stack has `app` (SPA + API), `worker` and `postgres` containers; only the
app port is published and Postgres data is stored in a named volume.

`pnpm test` runs unit/API tests and skips the real Postgres integration tests
when `CHARTHEART_TEST_DATABASE_URL` is unset. CI supplies a Postgres service so
those integration tests run for real (including vault crypto/repository,
rotation CLI, provider settings API and append-only audit rows). Browser E2E
uses Playwright against the Compose stack:

```bash
# Requires Chromium (pnpm exec playwright install chromium), a fresh stack
# started with CHARTHEART_SETUP_TOKEN, a generated secrets/vault_keyring.json,
# CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS=8,
# CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS=30 and CHARTHEART_PUBLIC_ORIGIN.
E2E_SETUP_TOKEN="$CHARTHEART_SETUP_TOKEN" pnpm test:e2e
```

CI runs the Playwright suites (setup, login, protected-route redirects,
logout/logout-all, expired session rejection and login throttling; the minimal
Market Pulse quote live updates, stale/error states, invalid payload rejection
and accessible loading/empty/error states against the deterministic Coinbase
fixture service; the Macro-Regime-Score regime card values, weights, sources,
gaps, readings and releases compared against the validated macro API fixture
and its loading/empty/error states against `scripts/macro-fixture-server.mjs`;
the official news/release calendar values, sources, timestamps, release
details, allowlisted links, BLS/BEA key-missing placeholders and gaps compared
against `/api/news/calendar` plus loading/empty/error states and complete
Market Pulse navigation; provider settings save/store/test/replace/delete with
offline fixture, rate-limit retry guidance, optional-key BLS state/gap updates,
Settings state/capability gaps matching the server API fixture data for the
full M1 provider registry, locked-vault UI/API denial, secret-absence checks in
API/DOM/logs and append-only audit rows; the M2 Charts workspace
`e2e/charts.spec.ts` (lazy Vela chunk only on Charts, validated deep 720-bar
1M/2160-bar 3M history, legend/venue/timeframe/aggregation/range equality,
live forming-candle and appended-bar updates without reload, Coinbase product
search and URL-synced symbol/timeframe/range switching without reload,
stale/reconnecting/error states with reconnect backfill, dark/light themes at
1366×768 and 1920×1080 with no console errors in normal flows, plus
loading/provider-error/empty/unsupported states) and
`e2e/charts-alpaca.spec.ts` (missing/invalid key Settings gap, Settings UI
credential save/replace, AAPL/SPY fixture bar equality with precision/venue/
delay/freshness labels, cross-market search switching without reload, live
Alpaca forming-candle/new-bar updates, rate-limit 429 + Retry-After, stale/
recovery, malformed/unauthorized payload protection, unsupported timeframe
state and no key leakage in network/DOM/logs); the M2 chart workspace suite
`e2e/charts-workspace.spec.ts` (built-in Vela indicators added/configured/
hidden/removed with data-window values checked against deterministic fixture
SMA/RSI math and study panes inspected, trend line/horizontal line/rectangle/
Fibonacci/text/ruler tools with selection/edit/undo/redo/hide/lock/delete/clear
in the object tree, Watchlist/Data Window/News panels, selecting a Watchlist
symbol switching the chart in place, persisted layout/drawings/indicators
restoring after reload, corrupted/unsupported Postgres workspace state falling
back safely, keyboard/focus/ARIA checks and dark/light themes at 1366×768 and
1920×1080 with zero console errors and no external network);
`e2e/charts-grid.spec.ts` (single ↔ 2×2 layout switch, four independently
configured cells with live updates and per-cell indicators, shared history/SSE
deduplication for duplicate BTC-USD 1h cells, Watchlist symbol switching from a
grid cell, saved layout save/load/delete + reload persistence, corrupt saved
layout fallback, multi-chart attribution presence, responsive dark/light themes
at 1366×768 and 1920×1080, keyboard layout switching/focus and zero console or
external network errors); the compact design gate in
`e2e/design-gate.spec.ts` checking login, Settings and the complete Market
Pulse at 1366×768 and 1920×1080 in dark/light themes for overflow, accessible
controls/names/labels, theme switching, WCAG contrast tokens and keyboard
focus indicators; and the warm-cache performance gates in
`e2e/performance.spec.ts` (Market Pulse ≤2.5 s; Chart single and 2×2 grid
first interactive ≤3.0 s warm cache; pan/zoom ≥55 fps by rAF sampling during
mouse drag/wheel) in the `e2e` job. The `compose-smoke` job also
exercises the authenticated quote REST snapshot, validation, stale error and
recovery path, the authenticated Coinbase and Alpaca chart history/search/
stream fixture values, rate-limit/unsupported/error states, the authenticated
chart workspace save/load round-trip and restart persistence, saved layout
save/list/delete and audit events, a live-update SSE soak with container
OOM/restart/memory cap and bounded-growth assertions (printing measured
`appMemMiB` before/after and update count), the authenticated macro regime
snapshot/score/gaps and the news/release calendar
snapshot/placeholders/gaps against the same test fixture override. The `build`
job additionally runs `pnpm bundle-budget` (shell + Market Pulse ≤300 kB gzip
and lazy Chart route ≤650 kB gzip; v0.2.0 shell measured 95,917 B gzip in CI
run `51801069392`, v0.1.0 was 79,044 B; final v0.3.0 local build measures
**97,833 B** shell and **538,265 B** Chart route gzip via `pnpm bundle-budget`,
including the opt-in Pine panel) and `pnpm license-boundary` (core
manifests/lockfile/Dockerfile/image exclude `pinets`/`@luxalgo/vela-pinets`
and Vela notices/license files ship, while `addons/pinets` is validated as a
separate AGPL-3.0-only add-on with its own lockfile/notices/pins). The
`pinets-addon` CI job builds/tests the add-on, verifies the AGPL image and
generates/validates a separate SPDX SBOM; `e2e/charts-pinets.spec.ts` runs
against the real `pinets` profile with fixture data.

Chart workspace indicators, drawings, panel layout, drawing-tool modes,
watchlist context and the single/2×2 grid cell state persist per Operator in
Postgres via `0010_expand_chart_workspace` / `0011_contract_chart_workspace`
(`chart_workspaces`, schema version 2 JSONB validated by strict Zod schemas at
`GET/PUT /api/market/chart/workspace`, which requires the Admin session,
Origin/`Sec-Fetch-Site`, CSRF and writes the `chart.workspace.saved` audit
event without state content); valid version 1 single-chart documents are
migrated on read/save into the four-cell v2 shape. Named saved layouts persist
in `chart_layouts` via `0012_expand_chart_layouts` /
`0013_contract_chart_layouts` and `GET/PUT/DELETE /api/market/chart/layouts`
with `chart.layout.saved`/`chart.layout.deleted` audit events; invalid stored
layout rows are skipped with a visible warning and bounded by strict schemas.
Corrupted or unsupported future workspace state returns an explicit invalid
response and the UI falls back to safe defaults with a visible notice instead
of crashing.

The secret scan exits non-zero on detected credentials or forbidden tracked
paths (for example `.env` or private key files) and never prints the detected
value. Test fixtures that intentionally contain synthetic secrets are generated
at test time in temporary directories and are not committed.

Without a global pnpm installation, prefix commands with
`npx --yes pnpm@12.30.1`, for example `npx --yes pnpm@12.30.1 verify`.

## Security and public repository hygiene

The repository is prepared to become public safely:

- `.gitignore` excludes local planning/tooling state (`.scratch/`, `.opencode/`,
  `AGENTS.md`, `docs/agents/`), environment files, keys, local databases,
  dumps, `node_modules/`, build outputs and coverage.
- `.env.example` contains placeholders only, including only the host path to
  the mounted vault keyring file and the public Coinbase feed defaults. Real
  credentials never belong in git; BYOK provider keys are stored encrypted in
  the server-side Secret Vault. The Coinbase adapter uses no API key.
- CI runs typecheck, lint, tests, build (with bundle budget and AGPL license
  boundary gates) and the local secret scan on every pull request and push to
  `main`/`integration`, with read-only `contents` token permissions. The
  tag-only release workflow uses the protected `release` environment and
  least-privilege job-level writes. No workflow uses `pull_request_target` or
  self-hosted runners.
- `tests/secret-scan.test.ts` proves a synthetic fake-secret commit is detected
  and redacted, while clean files and ignored local files pass.
- Dependabot version-update groups are configured in `.github/dependabot.yml`
  (including the grouped `vela-pine` stack); alerts, security updates and
  dependency update PRs are active on the live repository. Merge policy is in
  [`docs/operations/dependency-updates.md`](docs/operations/dependency-updates.md).

Runbooks:

- [GitHub hardening runbook and settings checklist](docs/operations/github-hardening.md)
  — collaborators-only Issues/PRs, protected `main` ruleset, read-only Actions
  token, fork workflow approval, no self-hosted runners, secret scanning/push
  protection, Dependabot and the read-only `scripts/verify-github-hardening.mjs`
  verifier.
- [Public-release hygiene runbook](docs/operations/public-release-hygiene.md)
  — history audit, private staging verification and the final switch to public
  visibility.
- [Release notes v0.4.0 (M3)](docs/releases/v0.4.0.md),
  [release notes v0.3.0 (M2)](docs/releases/v0.3.0.md),
  [release notes v0.2.0 (M1)](docs/releases/v0.2.0.md),
  [release notes v0.1.0 (M0)](docs/releases/v0.1.0.md),
  [release gates (M0 + M1 + M2 + M3)](docs/operations/release-gates.md),
  [clean-host install](docs/operations/release-install.md),
  [Arcane click-update and rollback](docs/operations/arcane-updates.md) and
  [dependency update policy](docs/operations/dependency-updates.md).

**Live GitHub status:** [Broda24/chartheart](https://github.com/Broda24/chartheart)
is public (since 2026-12-25). The protected `release` environment exists with
custom deployment tag policy `v*`, and the read-only verifier passes **18/18**
with `--expect-visibility public` (it passed 17/17 before Ticket 28 added the
`release-environment` check):

```bash
node scripts/verify-github-hardening.mjs --repo Broda24/chartheart --expect-visibility public
```

CI and CodeQL are active and green on pull requests and pushes (including PR #7
with the auth rate-limiting and linear base-URL trimming fixes, and PR #13
with the release verification fix); protected `main` requires the five CI check
contexts. Issues and pull requests stay enabled, but creation is restricted to
collaborators only. Do not disable the Pull requests feature entirely: it
blocks merges to protected `main` for the Operator too.

**M3 v0.4.0 release gate status:** version `0.4.0` and the M3 Quant Workspace
release gate preparation are complete locally (Audit Log viewer/export/
retention, Kill Switch/provider disable, CLI, tests/E2E spec, docs and release
metadata). Final tag/CI/digest publication and clean-host verification evidence
are recorded during release in
[`docs/releases/v0.4.0.md`](docs/releases/v0.4.0.md) and
[`docs/operations/release-gates.md`](docs/operations/release-gates.md); v0.4.0
is not claimed as released here.

**M2 release candidate status (historical):** `v0.3.0` is prepared with final
tag/CI/digest publication pending orchestrator finalization in
[`docs/releases/v0.3.0.md`](docs/releases/v0.3.0.md) and
[`docs/operations/release-gates.md`](docs/operations/release-gates.md).

**Live release status (M1):** `v0.2.0` is published at
[GitHub Release v0.2.0](https://github.com/Broda24/chartheart/releases/tag/v0.2.0)
(tag `v0.2.0` on `ebf0301` from PR #15, image digest
`sha256:c9b5a377348f51aa3434c66614bd15cfba28185e51afba72f1fcb10450a3576d`,
SPDX-2.3 SBOM asset `chartheart-0.2.0.spdx.json` with 287 packages, keyless
Cosign signed/verified, anonymous GHCR pull and clean-host verification PASS
in release run `51802854978`). Release notes and M1 gate evidence are in
[`docs/releases/v0.2.0.md`](docs/releases/v0.2.0.md) and
[`docs/operations/release-gates.md`](docs/operations/release-gates.md); all M1
exit gates are complete. The live hardening verifier remains 18/18 PASS.

**Live release status (M0):** `v0.1.0` is published at
[GitHub Release v0.1.0](https://github.com/Broda24/chartheart/releases/tag/v0.1.0)
(tag on `aa5d9fc`, image digest
`sha256:954c325a54034e8bd7a97bfef147f0e1a7ae358fa6181a298f6e1a95c7f7e5a6`,
SPDX-2.3 SBOM asset `chartheart-0.1.0.spdx.json` with 287 packages, keyless
Cosign signed/verified). Release notes are in
[`docs/releases/v0.1.0.md`](docs/releases/v0.1.0.md); the clean-host verification
run `51784929357` passed on a fresh GitHub-hosted runner after the initial
`verify-install` harness failure was fixed in PR #13 (`main` `29212dc`). All M0
exit gates are complete — see
[`docs/operations/release-gates.md`](docs/operations/release-gates.md).
