# Chartheart

Chartheart is a self-hosted, AI-native market workstation for power users: a
chart-native workspace, a deterministic macro-regime home (Market Pulse) and an
auditable AI Quant without order execution. This repository holds the pnpm
TypeScript monorepo that will deliver the Docker Compose stack milestone by
milestone.

> **Status:** Walking-skeleton core stack (tickets 23–24): pnpm workspace,
> React/Vite SPA shell served by Fastify, `/health` with Postgres status,
> expand/contract Postgres migrations, a Postgres-backed job queue and worker
> heartbeat, and the three-container Compose stack (`app`, `worker`,
> `postgres`) with resource caps. Product features, auth, Secret Vault and
> market providers arrive in later tickets. Live GitHub repository hardening
> status is recorded in the GitHub hardening runbook.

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
docker compose up -d --wait
curl --fail http://127.0.0.1:3000/health
docker compose down
```

See [`deploy/README.md`](deploy/README.md) for the service topology, memory
caps, healthchecks, Postgres migrations, job queue CLI and
`scripts/compose-smoke.mjs`. The core stack has `app` (SPA + API), `worker`
and `postgres` containers; only the app port is published and Postgres data is
stored in a named volume.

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
