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
asserts the memory caps and published-port boundary, checks the SPA shell and
`/health`, verifies idempotent migrations, enqueues a job and waits for the
worker to complete it, inspects structured logs for secret leakage, shuts the
stack down, and restarts it to confirm the Postgres volume preserves job state.

## Environment variables

Compose reads these optional values from `.env` or the caller environment:

| Variable | Default | Purpose |
| --- | --- | --- |
| `CHARTHEART_PORT` | `3000` | Host port published for `app` |
| `LOG_LEVEL` | `info` | Pino log level |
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
