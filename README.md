# Chartheart

Chartheart is a self-hosted, AI-native market workstation for power users: a
chart-native workspace, a deterministic macro-regime home (Market Pulse) and an
auditable AI Quant without order execution. This repository holds the pnpm
TypeScript monorepo that will deliver the Docker Compose stack milestone by
milestone.

> **Status:** Walking-skeleton core stack (tickets 23–25): pnpm workspace,
> React/Vite SPA shell served by Fastify with first-run setup, login and a
> protected workspace shell, `/health` with Postgres status, expand/contract
> Postgres migrations, a Postgres-backed job queue and worker heartbeat, the
> three-container Compose stack (`app`, `worker`, `postgres`) with resource
> caps, and hardened single-Admin sessions with a container password-reset CLI.
> Secret Vault, market providers and product views arrive in later tickets.
> Live GitHub repository hardening status is recorded in the GitHub hardening
> runbook.

## Repository layout

| Path | Purpose |
| --- | --- |
| `apps/web` | React 19 + Vite SPA shell (served by the app service) |
| `apps/server` | Fastify HTTP API (`GET /health`, static SPA shell) |
| `apps/worker` | Dedicated background worker draining the Postgres job queue |
| `packages/shared` | Shared contracts, Zod schemas, env config and pino logging |
| `packages/db` | Postgres pool, expand/contract migrations, job queue, heartbeat and CLI |
| `packages/widget-catalog` | Governed widget catalog placeholder (empty registry) |
| `services/pinets-worker` | Optional PineTS worker placeholder; disabled by default, separate AGPL add-on later |
| `deploy/` | Shared container Dockerfile and Compose operations documentation |
| `compose.yaml` | Three-container core stack (`app`, `worker`, `postgres`) |
| `scripts/` | Compose smoke check, local secret scan and GitHub hardening verifier |
| `docs/operations/` | Operational runbooks |
| `.github/` | CI workflow and Dependabot configuration |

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
pnpm secret-scan    # deterministic local secret scan of tracked/staged files
pnpm verify         # all checks in CI order
```

Stack commands (Docker/Podman required; CI runs the smoke check on a
GitHub-hosted runner):

```bash
cp .env.example .env   # local placeholders only; never commit .env
export CHARTHEART_SETUP_TOKEN="$(openssl rand -hex 32)"
docker compose up -d --wait
curl --fail http://127.0.0.1:3000/health
```

Open `http://127.0.0.1:3000` and create the single Admin with the configured
setup token. The token is required only for first-run setup; once the Admin
exists setup is permanently closed (even if the token is removed). Remove the
token from the environment after setup (`docker compose down` first if you
exported it in your shell). Only the app port is published.

For file/secret delivery, mount a secret file and set
`CHARTHEART_SETUP_TOKEN_FILE=/run/secrets/chartheart_setup_token` instead of the
env variable; see [`deploy/README.md`](deploy/README.md) for the Compose override
snippet. Never commit tokens, passwords or real `.env` values.

### Admin authentication, sessions and password reset

Chartheart has exactly one Admin account and no signup, registration or
user-management routes. First-run setup requires the configured one-time setup
token (timing-safe comparison); passwords need at least 12 characters and are
stored as Argon2id hashes. Login failures are throttled with exponential backoff
persisted in Postgres; sessions rotate on login, are stored hashed in Postgres,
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

See [`deploy/README.md`](deploy/README.md) for the service topology, memory
caps, healthchecks, Postgres migrations, job queue CLI, reverse-proxy/TLS
configuration and `scripts/compose-smoke.mjs`. The core stack has `app` (SPA +
API), `worker` and `postgres` containers; only the app port is published and
Postgres data is stored in a named volume.

`pnpm test` runs unit/API tests and skips the real Postgres integration tests
when `CHARTHEART_TEST_DATABASE_URL` is unset. CI supplies a Postgres service so
those integration tests run for real. Browser E2E uses Playwright against the
Compose stack:

```bash
# Requires Chromium (pnpm exec playwright install chromium) and a fresh stack
# started with CHARTHEART_SETUP_TOKEN, CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS=8,
# CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS=30 and CHARTHEART_PUBLIC_ORIGIN.
E2E_SETUP_TOKEN="$CHARTHEART_SETUP_TOKEN" pnpm test:e2e
```

CI runs the Playwright auth suite (setup, login, protected-route redirects,
logout/logout-all, expired session rejection and login throttling) in the `e2e`
job.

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
- `.env.example` contains placeholders only. Real credentials never belong in
  git; BYOK provider keys are stored later in the server-side Secret Vault.
- CI runs typecheck, lint, tests, build and the local secret scan on every pull
  request and push to `main`/`integration`, with read-only `contents` token
  permissions. No workflow uses `pull_request_target` or self-hosted runners.
- `tests/secret-scan.test.ts` proves a synthetic fake-secret commit is detected
  and redacted, while clean files and ignored local files pass.
- Dependabot version-update groups are configured in `.github/dependabot.yml`;
  alerts, security updates and dependency update PRs are active on the live
  repository.

Runbooks:

- [GitHub hardening runbook and settings checklist](docs/operations/github-hardening.md)
  — collaborators-only Issues/PRs, protected `main` ruleset, read-only Actions
  token, fork workflow approval, no self-hosted runners, secret scanning/push
  protection, Dependabot and the read-only `scripts/verify-github-hardening.mjs`
  verifier.
- [Public-release hygiene runbook](docs/operations/public-release-hygiene.md)
  — history audit, private staging verification and the final switch to public
  visibility.

**Live GitHub status:** [Broda24/chartheart](https://github.com/Broda24/chartheart)
is public (since 2026-12-25) and the read-only verifier passes 17/17:

```bash
node scripts/verify-github-hardening.mjs --repo Broda24/chartheart --expect-visibility public
```

CI and CodeQL are active on pull requests and pushes; protected `main` requires
the five CI check contexts. Issues and pull requests stay enabled, but creation
is restricted to collaborators only. Do not disable the Pull requests feature
entirely: it blocks merges to protected `main` for the Operator too.
