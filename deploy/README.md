# Chartheart deploy assets

This directory owns the container build and deployment documentation for the
single-operator Chartheart stack. The Compose entrypoint is the repository-root
[`compose.yaml`](../compose.yaml); the shared application image is built from
[`deploy/Dockerfile`](Dockerfile).

## Core services

| Service | Build / image | Host port | Memory cap | Healthcheck |
| --- | --- | --- | --- | --- |
| `app` | `chartheart-core:local` (shared image, server command) | `${CHARTHEART_PORT:-3000}` → `3000` | 768 MB | HTTP `GET /health` |
| `worker` | `chartheart-core:local` (shared image, worker command) | none | 512 MB | Postgres worker heartbeat via `worker-health` |
| `postgres` | `postgres:17-alpine` | none | 768 MB | `pg_isready` |

Only `app` publishes a port to the host. `postgres` and `worker` share the
internal `core` network and stay unreachable from outside the Docker host.
Reverse proxy/TLS terminates outside the core stack.

The total core memory cap is 768 + 768 + 512 = 2048 MB, leaving headroom
inside the 2 vCPU / 4 GB home-server Docker budget for Docker, Arcane, the
reverse proxy and page cache. The optional PineTS add-on later adds 768 MB
(2.75 GB total). Compose sets both `mem_limit` and `memswap_limit` to the cap.

Postgres data lives in the named volume `chartheart_postgres_data` (mounted at
`/var/lib/postgresql/data`). Backups stay external to the application stack;
there is no built-in backup feature. Containers stop on `SIGTERM` with a grace
period and the Node services close listeners and the database pool cleanly.

## Commands

Copy `.env.example` to `.env` and adjust locally; never commit `.env`, real
credentials or provider keys. The Compose defaults are local placeholders only.

```bash
# Build and start the core stack and wait for all healthchecks
docker compose up -d --wait

# Check status and follow structured JSON logs
docker compose ps
docker compose logs -f app worker postgres

# Stop cleanly (keeps the Postgres data volume)
docker compose down
```

### First-run setup token

First-run Admin creation requires a one-time setup token with no default
credentials. Supply at least 16 characters (32 random bytes recommended) once:

```bash
export CHARTHEART_SETUP_TOKEN="$(openssl rand -hex 32)"
docker compose up -d --wait
```

Then open the app, create the single Admin and remove the token from the
environment. After the Admin exists, setup is permanently closed and the token
is no longer accepted (HTTP `409 setup_closed`).

For file/secret delivery (recommended for production), mount a secret file and
use `CHARTHEART_SETUP_TOKEN_FILE` instead of the env variable. Create the file
outside git (`secrets/` is ignored), then apply a local untracked override:

```bash
mkdir -p secrets
openssl rand -hex 32 > secrets/setup_token
chmod 600 secrets/setup_token
```

```yaml
# compose.secrets.yaml (local, untracked)
services:
  app:
    environment:
      CHARTHEART_SETUP_TOKEN_FILE: /run/secrets/chartheart_setup_token
    secrets:
      - chartheart_setup_token
secrets:
  chartheart_setup_token:
    file: ./secrets/setup_token
```

```bash
docker compose -f compose.yaml -f compose.secrets.yaml up -d --wait
```

`CHARTHEART_SETUP_TOKEN_FILE` takes precedence over `CHARTHEART_SETUP_TOKEN`.
When neither is configured, the app starts in a safe state with setup disabled
and `/api/auth/setup` returns `503 setup_unavailable` naming the missing
configuration; no default Admin is created.

### Admin password reset CLI

Password recovery runs from the host through the `app` container; no e-mail flow
exists. Pipe the new password on stdin (recommended) or set
`CHARTHEART_NEW_ADMIN_PASSWORD`; passwords are never accepted as command-line
arguments:

```bash
printf '%s\n' "$NEW_PASSWORD" | \
  docker compose exec -T app node packages/db/dist/cli.js reset-password
```

The command validates a minimum of 12 characters, hashes with Argon2id, revokes
all sessions and clears persisted login throttling. It prints only a JSON
summary (`{"adminUpdated":true,"sessionsRevoked":N}`), never the password or hash.

### Authentication, sessions and reverse proxy / TLS

- Single Admin only: no signup, registration or user-management routes. The
  setup token is compared timing-safely and setup closes permanently after the
  Admin row exists.
- Passwords use Argon2id with a minimum length of 12 characters. Failed logins
  increment a persisted Postgres throttle; after 2 free failures backoff starts
  at `CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS` (default 2 s) and doubles up to
  `CHARTHEART_LOGIN_BACKOFF_MAX_SECONDS` (default 300 s). Successful login resets
  the throttle. API errors stay generic and never include password/token values.
- Session tokens are random 256-bit values; only the SHA-256 hash is stored in
  Postgres. The raw token exists only in the `HttpOnly`, `SameSite=Lax`,
  `Path=/` cookie. Sessions rotate on login, expire after 12 h idle
  (`CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS`, default `43200`) or 7 d absolute
  (`CHARTHEART_SESSION_ABSOLUTE_TIMEOUT_SECONDS`, default `604800`), and are
  revoked by logout, logout-all or the password-reset CLI.
- Mutating API requests require `Origin` matching the configured public origin
  (or the request `Host`/protocol when unset) and
  `Sec-Fetch-Site: same-origin`; authenticated mutations also require the
  session CSRF token in `X-CSRF-Token`. No wildcard CORS headers are emitted.

Set `CHARTHEART_PUBLIC_ORIGIN` to the external URL when running behind a reverse
proxy or TLS terminator:

```bash
CHARTHEART_PUBLIC_ORIGIN=https://chartheart.example.com
```

An `https://` public origin enables `Secure` cookies and fixes the accepted
`Origin` to that exact origin. `CHARTHEART_TRUST_PROXY=true` is only needed when
the app must trust `X-Forwarded-Proto`/`X-Forwarded-Host` from a reverse proxy
without a fixed public origin; keep it `false` for direct access so clients
cannot spoof those headers. With a public origin configured, Secure cookies and
Origin validation remain safe without enabling proxy trust.

Health and SPA checks from the Docker host:

```bash
curl --fail http://127.0.0.1:3000/health
curl --fail http://127.0.0.1:3000/
```

`GET /health` returns `200` with `checks.api` and `checks.database` both `ok`
when the API and Postgres are reachable. It returns `503` with
`status: "degraded"` and `checks.database: "unavailable"` when Postgres is not
reachable; it never returns database error details.

## Migrations, job queue and worker heartbeat

`packages/db` owns the Postgres pool, expand/contract migration baseline and
the Postgres-backed job queue. The baseline has an expand phase that creates
tables/indexes and a contract phase that tightens constraints; every statement
is idempotent. The runner takes a Postgres advisory transaction lock and
records applied migrations in `schema_migrations`. Both `app` and `worker` run
the runner at startup, so restarting either container is safe.

Jobs are claimed with `FOR UPDATE SKIP LOCKED` in Postgres (no Redis). The
worker polls, validates job payloads with Zod, executes the handler, stores the
result and refreshes its heartbeat row. The CLI path is available in both
images and from the host through `docker compose exec`:

```bash
docker compose exec -T app node packages/db/dist/cli.js migrate
docker compose exec -T app node packages/db/dist/cli.js enqueue smoke '{"message":"hello"}'
docker compose exec -T app node packages/db/dist/cli.js wait <job-id> --timeout-ms 15000
docker compose exec -T worker node packages/db/dist/cli.js worker-health
```

The enqueue command prints the job JSON (including its id). `wait` exits `0`
only once the worker has marked the job `succeeded`; its result includes the
echoed message and the worker id. Run `migrate` again after startup and it
reports `{"applied":[]}`.

## Logging and verification

Fastify and the worker use pino structured JSON logs. Authorization headers,
cookies, set-cookie, passwords, tokens, API keys, credentials and database URLs
are redacted (`[Redacted]`); startup logs never print connection strings or
environment values.

Local verification without Docker (available on all development machines):

```bash
pnpm verify
```

The integration smoke check needs a Docker host (CI runs it on
`ubuntu-latest`):

```bash
docker compose build
node scripts/compose-smoke.mjs
```

`scripts/compose-smoke.mjs` starts an isolated `chartheart-smoke` project,
asserts the memory caps and published-port boundary, checks the SPA shell,
`/health`, first-run setup with the synthetic setup token, setup closure,
protected `/api/auth/me`, container `reset-password` CLI revocation, verifies
idempotent migrations, enqueues a job and waits for the worker to complete it,
inspects structured logs for secret leakage (including setup/Admin passwords and
session cookies), shuts the stack down, and restarts it to confirm the Postgres
volume preserves job, Admin and session state.

Browser E2E runs Playwright Chromium against a fresh Compose stack with a
synthetic setup token and short test thresholds:

```bash
# In CI this is the `e2e` job; locally:
export CHARTHEART_PORT=3000
export CHARTHEART_PUBLIC_ORIGIN=http://127.0.0.1:3000
export CHARTHEART_SETUP_TOKEN="$(openssl rand -hex 32)"
export CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS=8
export CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS=30
docker compose -f compose.yaml -p chartheart-e2e up -d --build --wait
E2E_BASE_URL=http://127.0.0.1:3000 \
E2E_SETUP_TOKEN="$CHARTHEART_SETUP_TOKEN" \
E2E_SESSION_IDLE_TIMEOUT_SECONDS=8 \
  pnpm test:e2e
docker compose -f compose.yaml -p chartheart-e2e down --volumes --remove-orphans
```

The E2E stack must start with a fresh Postgres volume because the first test
creates the single Admin and setup closes permanently.

## Environment variables

Compose reads these optional values from `.env` or the caller environment:

| Variable | Default | Purpose |
| --- | --- | --- |
| `CHARTHEART_PORT` | `3000` | Host port published for `app` |
| `LOG_LEVEL` | `info` | Pino log level |
| `CHARTHEART_PUBLIC_ORIGIN` | unset | External origin for Origin checks and `Secure` cookies (set `https://...` behind TLS) |
| `CHARTHEART_TRUST_PROXY` | `false` | Trust `X-Forwarded-*` from a reverse proxy; keep false for direct access |
| `CHARTHEART_SETUP_TOKEN` | unset | One-time first-run setup token (≥16 chars, no default) |
| `CHARTHEART_SETUP_TOKEN_FILE` | unset | Path to a mounted secret file containing the setup token (preferred; overrides env) |
| `CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS` | `43200` | Sliding idle session timeout (12 h) |
| `CHARTHEART_SESSION_ABSOLUTE_TIMEOUT_SECONDS` | `604800` | Absolute session lifetime (7 d) |
| `CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS` | `2` | Initial login backoff after 2 failed attempts |
| `CHARTHEART_LOGIN_BACKOFF_MAX_SECONDS` | `300` | Maximum login backoff delay |
| `POSTGRES_USER` | `chartheart` | Postgres role (internal only) |
| `POSTGRES_PASSWORD` | local placeholder | Postgres password (internal only) |
| `POSTGRES_DB` | `chartheart` | Postgres database (internal only) |
| `WORKER_ID` | `worker` | Worker heartbeat/job lock identity |
| `WORKER_POLL_INTERVAL_MS` | `500` | Worker queue poll interval |
| `WORKER_HEARTBEAT_INTERVAL_MS` | `2000` | Worker heartbeat refresh interval |
| `WORKER_HEARTBEAT_TTL_MS` | `15000` | Freshness window for worker health |

Provider credentials are not Compose environment variables: later BYOK
provider keys belong in the server-side Secret Vault, and its master key is
supplied separately through a Docker secret file, never through plain
environment variables or `.env`.
