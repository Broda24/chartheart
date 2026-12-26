# Chartheart deploy assets

This directory owns the container build and deployment documentation for the
single-operator Chartheart stack. [`compose.yaml`](../compose.yaml) builds the
core image locally for development and smoke/E2E tests; [`compose.release.yaml`](../compose.release.yaml)
is the clean-host/release entrypoint for the published GHCR image with no local
build step. The shared application image is built from
[`deploy/Dockerfile`](Dockerfile), which embeds OCI labels
(`org.opencontainers.image.source`, `.revision`, `.version`, `.title`,
`.description`).

## Release image and operations

- Release workflow: [`.github/workflows/release.yml`](../.github/workflows/release.yml)
  runs only on `v*.*.*` tag pushes under the protected `release` environment.
  It validates tag/version/release notes, refuses existing immutable SemVer
  tags, publishes `ghcr.io/<owner>/chartheart` (core) and the separate AGPL
  optional `ghcr.io/<owner>/chartheart-pinets` add-on (`linux/amd64`) with
  immutable SemVer tags + `sha-<short>` + stable-only `latest`, generates
  separate SPDX SBOMs (`chartheart-<version>.spdx.json` without PineTS and
  `chartheart-pinets-<version>.spdx.json` with AGPL PineTS), validates both
  SBOM boundaries, signs/verifies both digests with keyless Cosign, verifies a
  fresh-runner core install (core-only, add-on disabled by default) and the
  published add-on container, and creates the GitHub Release with notes, both
  digests and both SBOM assets.
- Optional AGPL-3.0-only PineTS add-on: [`addons/pinets`](../addons/pinets)
  (separate npm project/lockfile, Dockerfile, LICENSE/NOTICE, SBOM; Compose
  profile `pinets`, disabled by default; built image `chartheart-pinets:local`
  locally or `ghcr.io/broda24/chartheart-pinets:0.4.0` in release).
- Clean-host install, placeholder env/secret files and upgrade path:
  [`docs/operations/release-install.md`](../docs/operations/release-install.md).
- Arcane click-update (no auto-deploy) and rollback via previous image
  tag/digest or Proxmox snapshot:
  [`docs/operations/arcane-updates.md`](../docs/operations/arcane-updates.md).
- Dependency update policy (Dependabot, grouped Vela/Pine stack, green gates):
  [`docs/operations/dependency-updates.md`](../docs/operations/dependency-updates.md).
- v0.4.0 M3 release notes (release gate preparation; CI/release digest evidence
  recorded during release) and M3/M2/M1/M0 gates:
  [`docs/releases/v0.4.0.md`](../docs/releases/v0.4.0.md),
  [`docs/releases/v0.3.0.md`](../docs/releases/v0.3.0.md),
  [`docs/releases/v0.2.0.md`](../docs/releases/v0.2.0.md),
  [`docs/operations/release-gates.md`](../docs/operations/release-gates.md).
- v0.1.0 release notes and M0 gates:
  [`docs/releases/v0.1.0.md`](../docs/releases/v0.1.0.md),
  [`docs/operations/release-gates.md`](../docs/operations/release-gates.md).

## Core services and optional add-on

| Service | Build / image | Profile | Host port | Memory cap | Healthcheck |
| --- | --- | --- | --- | --- | --- |
| `app` | `chartheart-core:local` (local build) / `${CHARTHEART_IMAGE:-ghcr.io/broda24/chartheart:0.4.0}` in `compose.release.yaml` (server command) | default | `${CHARTHEART_PORT:-3000}` → `3000` | 768 MB | HTTP `GET /health` |
| `worker` | same core image as `app` (worker command) | default | none | 512 MB | Postgres worker heartbeat via `worker-health` |
| `postgres` | `postgres:17-alpine` | default | none | 768 MB | `pg_isready` |
| `pinets-preview` | `chartheart-pinets:local` built from [`addons/pinets`](../addons/pinets) locally / `${CHARTHEART_PINETS_IMAGE:-ghcr.io/broda24/chartheart-pinets:0.4.0}` in `compose.release.yaml` | **`pinets` (disabled by default)** | none | 256 MB, `cpus: 0.5` | HTTP `GET /health` (port 8090) |
| `pinets-worker` | same AGPL add-on image, sandbox command `node sandbox.mjs` | **`pinets` (disabled by default)** | none (`network_mode: none`) | 768 MB, `cpus: 1.0`, `pids_limit: 64` | spool directory check `/spool/inbox` |

Only `app` publishes a port to the host. `postgres`, `worker` and the optional
`pinets-preview` share the internal `core` network and stay unreachable from
outside the Docker host. The optional `pinets-worker` backtest sandbox has no
network interface at all (`network_mode: none`). Reverse proxy/TLS terminates
outside the core stack.

The total core memory cap is 768 + 768 + 512 = 2048 MB, leaving headroom
inside the 2 vCPU / 4 GB home-server Docker budget for Docker, Arcane, the
reverse proxy and page cache. The optional `pinets` profile adds 256 MB
(`pinets-preview`) + 768 MB (`pinets-worker`) = **3,072 MB = 3.0 GB total**,
still inside the 4 GB budget. Compose sets both `mem_limit` and
`memswap_limit` to the cap.

### Optional AGPL-3.0-only PineTS preview and backtest sandbox (opt-in)

The `pinets-preview` and `pinets-worker` services and the shared add-on image
(`chartheart-pinets`) are **AGPL-3.0-only** and disabled by default. The core
image, default stack and core SBOM contain no `pinets` or
`@luxalgo/vela-pinets` code. Only enable the profile after reviewing the
licence/source notice in `addons/pinets/NOTICE` and `LICENSE`. Neither service
receives a vault secret, database credentials or host port, and both run as the
non-root `node` user.

`pinets-preview` is the opt-in browser preview HTTP service (`/health`, AGPL
LICENSE/NOTICE/SOURCE, preview assets). `pinets-worker` is the execution-only
sandbox for approved server backtests: it has `network_mode: none`, a
read-only rootfs with only `/tmp` tmpfs and the shared named `backtest_spool`
volume writable, `cap_drop: ALL`, `no-new-privileges`, explicit
`deploy/pinets-seccomp.json`, PID/memory/CPU limits, no secrets/DB env and no
host mounts or ports. It polls the spool inbox, processes strictly one request
at a time in a killable child (60 s timeout, cancel markers) and writes atomic
bounded `BacktestResult` files back to the spool; the core worker validates and
persists them. The spool volume is mounted into `worker` at
`/var/lib/chartheart/backtest-spool` and into `pinets-worker` at `/spool`.

```bash
# Optional AGPL add-on (separate image, preview on internal core network,
# backtest sandbox with network none):
export CHARTHEART_PINETS_ADDON_URL=http://pinets-preview:8090
docker compose --profile pinets up -d --wait
# Release stack: pull the pinned AGPL add-on digest and start the profile:
#   CHARTHEART_PINETS_IMAGE=ghcr.io/broda24/chartheart-pinets@sha256:<digest>
docker compose -f compose.release.yaml --profile pinets up -d --wait
```

The core app status route `GET /api/market/chart/pinets/status` (Admin
session, `Cache-Control: no-store`) reports `disabled` when
`CHARTHEART_PINETS_ADDON_URL` is empty and `enabled` with preview/worker URL,
source URL, version `0.4.0` and `AGPL-3.0-only` when configured. The Charts
workspace exposes a clearly labelled `PineTS preview · AGPL-3.0-only · opt-in`
control; no preview iframe loads until the Operator opts in. The authenticated
restricted `/pinets-addon/*` proxy forwards only safe GET static paths, strips
cookies/auth/CSRF headers toward the add-on, blocks traversal/internal files,
enforces upstream timeout and response-size limits and applies strict CSP
(`default-src 'none'`, `script-src 'self'`, `style-src 'self'
'unsafe-inline'`, `connect-src 'self'`, `worker-src 'self'`, `frame-ancestors
'self'`, no-store, `x-frame-options: SAMEORIGIN`). The preview runs
`PineWorkerEngine` in a self-hosted Web Worker (`/pinets-addon/pine-worker.js`,
no `blob:` worker). The dedicated worker response has its own tighter CSP
(`default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'none';
worker-src 'none'`) because PineTS evaluates transpiled code inside the worker;
the preview document CSP stays eval-free and the worker has no network, DOM or
secret access. The preview reads validated bars only through
`/api/market/chart/bars`, renders sample Pine v6 EMA indicator/strategy trade
markers and offers a capped/timeouted custom script editor with clean
`role=alert` errors and no settings/secrets/network access beyond the chart
data adapter. It is preview-only and is never mixed with server backtest
results. Server backtests execute only in the isolated `pinets-worker` sandbox
after an explicit Admin Approval Gate in Quant, and their authoritative trade
markers are rendered separately on the chart.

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

### Secret Vault keyring and provider settings

Provider API keys are entered by the Admin in the `/settings` page and stored in
Postgres encrypted with AES-256-GCM (random 96-bit nonce per write, AAD binding
provider, secret type and `keyVersion`). Plaintext is never returned to the
browser, written to logs or cached; it is decrypted only in the `app` process
when an outgoing provider connection test needs it.

The vault master keyring is loaded only from a Docker secret file mounted into
`app` at `/run/secrets/chartheart_vault_keyring`; Compose sets
`CHARTHEART_VAULT_KEY_FILE` to that path. Only `app` receives the secret —
`worker` and `postgres` do not, and no plaintext key environment variable or
default key exists. The keyring is JSON with an active version and old versions
kept for decrypt, each key 32 random bytes base64-encoded:

```bash
mkdir -p secrets
printf '{"activeVersion":1,"keys":{"1":"%s"}}\n' "$(openssl rand -base64 32)" \
  > secrets/vault_keyring.json
chmod 600 secrets/vault_keyring.json   # must be readable by container user node (UID 1000)
```

`secrets/` is gitignored; never commit the keyring or real keys. If the host
user is not UID 1000, adjust ownership (for example
`chown 1000:1000 secrets/vault_keyring.json`) so the `node` user can read the
bind-mounted secret. The compose secret points at
`${CHARTHEART_VAULT_KEYRING_FILE:-./secrets/vault_keyring.json}`.
Back up the Postgres database and keyring separately. Losing the keyring means
stored provider credentials cannot be decrypted; restore the keyring backup, or
supply a new valid keyring file, delete the unreadable credentials in Settings
and re-enter them.

The vault fails closed when the keyring is missing, unreadable or invalid, when
a stored row's key version is missing, or when decryption/AAD fails: the app
still serves static, auth and `/health`, Settings displays a clear locked
message, provider test/save/delete calls return HTTP `423 vault_locked`, no
outgoing provider call happens and existing ciphertext is never overwritten.
Delete is allowed with a valid keyring to recover from unusable ciphertext.

Provider settings API (all routes require the Admin session; mutations require
the same `Origin`, `Sec-Fetch-Site: same-origin` and `X-CSRF-Token` checks as
auth mutations):

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/settings/providers` | Vault status and provider status, capability metadata/gaps, last-test retry guidance (never secrets) |
| `PUT` | `/api/settings/providers/:provider/credentials` | Save or replace encrypted credentials (plus Base URL for OpenAI-compatible); BLS/BEA accept an optional API key |
| `DELETE` | `/api/settings/providers/:provider/credentials` | Delete stored credentials |
| `POST` | `/api/settings/providers/:provider/test` | Decrypt server-side and test the provider contract via an outgoing call (offline fixtures in CI) |

The M1 registry exposes keyless public Coinbase, US Treasury, Fed H.10,
official RSS, Alternative.me Fear & Greed and Deribit (DVOL/funding); BYOK
Alpaca; optional-key BLS and BEA (keyless access remains available with an
explicit key-missing gap and lower public rate limits); and placeholder
DeepSeek, OpenAI-compatible and Ollama AI providers with explicit gaps until
Ticket 40 (no AI chat is implemented). Capability entries include asset
classes, live/delayed/EOD delay tier and history depth. Connection failures are
normalized (including rate limits with `Retry-After` guidance and network
errors) and shown with retry guidance. Provider keys are never displayed, not
even masked suffixes.

The append-only `audit_events` table records provider credential changes,
connection test outcomes, vault rotation and locked-vault denials with metadata
only (actor, timestamp, action, provider, outcome, safe reason/key-version/
field names). The repository exposes only an insert method and a Postgres
trigger rejects `UPDATE`/`DELETE`. Audit viewer/export/retention arrives later.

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

### Secret rotation CLI

`rotate-secrets` re-encrypts all vault rows with the keyring's active version in
one transaction. To rotate deliberately, add a new active version to the keyring
file while keeping old versions available for decrypt, then run:

```bash
docker compose exec -T app node packages/db/dist/cli.js rotate-secrets
```

It prints only a JSON summary (`rotated`, `activeKeyVersion`,
`previousKeyVersions`) and records a `vault.rotated` Audit Log event with key
version metadata. If any row cannot be decrypted with the supplied keyring, the
transaction rolls back without modifying ciphertext and the CLI exits non-zero.
An old key version can be removed from the keyring only after a successful
rotation. The CLI reads the keyring from `CHARTHEART_VAULT_KEY_FILE` and never
prints key material.

### Coinbase live quote feed (keyless public)

The app server polls Coinbase's public spot endpoint
`GET https://api.coinbase.com/v2/prices/BTC-USD/spot` without any API key or
secret. The official endpoint is the production Compose default;
`CHARTHEART_COINBASE_BASE_URL` exists for operator or test overrides. The quote
is cached in memory, exposed to authenticated clients through
`GET /api/market/quote` (or `/api/market/quote/BTC-USD`) and the authenticated
same-origin WebSocket `/api/market/stream`, and displayed on the minimal Market
Pulse home route `/` with source, as-of/fetch UTC timestamps, freshness/delay
labels and loading/empty/stale/error states. The public spot endpoint carries no
provider timestamp, so `asOf`/`fetchedAt` are the server fetch time
(`timestampSource: "server_fetch"`). Invalid payloads, duplicate/out-of-order
timestamps, HTTP errors, rate limits and timeouts are rejected and surfaced;
a provider failure turns the snapshot stale (or error before the first quote)
and the UI never shows old data as live. A later valid quote recovers to live.
See `README.md` for the validation and log-redaction contract.

| Variable | Default | Purpose |
| --- | --- | --- |
| `CHARTHEART_COINBASE_BASE_URL` | `https://api.coinbase.com` | Coinbase public API base URL (http/https, no credentials/query/hash); test stacks override this only via the test Compose override |
| `CHARTHEART_COINBASE_TIMEOUT_MS` | `5000` | Per-request Coinbase timeout in ms (100–3600000, not above stale threshold) |
| `CHARTHEART_COINBASE_POLL_INTERVAL_MS` | `5000` | Quote poll interval in ms (must be shorter than stale threshold) |
| `CHARTHEART_COINBASE_STALE_AFTER_MS` | `30000` | Freshness threshold in ms; older quotes or provider errors are marked stale |

The test-only [`compose.e2e.yaml`](../compose.e2e.yaml) override adds a
`coinbase-fixture` service on the internal `core` network and points `app` at
it with short timeouts/intervals. The fixture service also serves deterministic
deep Alpaca 5m/15m/1h/1d bars with page tokens for all catalog US equities/ETFs,
Alpaca snapshots, US Treasury 10Y CSV and Fed H.10 CSV responses and exposes
`GET /__fixture/market` with its validated dataset summary. It includes
`alpacaMode` controls for unauthorized/malformed/rate-limited/feed-gated/
unsupported-timeframe failure scenarios. Never include that
override in production deployments; production `compose.yaml` defaults to the
official Coinbase, Alpaca, US Treasury and Federal Reserve hosts.
`scripts/coinbase-fixture-server.mjs` is used only by the smoke and Playwright
tests and exposes a localhost-only control endpoint for deterministic valid,
sparse, failure, invalid-payload and stale test scenarios.

### Market snapshot, Watchlist and Top Movers

All routes below require the Admin session; watchlist mutations also require
the same `Origin`, `Sec-Fetch-Site: same-origin` and `X-CSRF-Token` checks as
other mutations.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/market/snapshot` | Six validated snapshot tiles (US indices, crypto majors, US 10Y, DXY proxy, realised volatility, breadth) with source, unit, precision, delay and freshness metadata, or explicit gaps |
| `GET` | `/api/market/watchlist` | Persisted watchlist symbols with validated price, 1D change, sparkline, day range/position, source and precision, plus available catalog symbols |
| `POST` | `/api/market/watchlist` | Add a catalog symbol `{ "symbol": "BTC-USD" }`; audited as `watchlist.symbol.added` |
| `DELETE` | `/api/market/watchlist/:symbol` | Remove a persisted symbol; audited as `watchlist.symbol.removed` |
| `GET` | `/api/market/movers` | Crypto majors top-3 (Coinbase candles) and US large caps top-3 (Alpaca BYOK), with explicit gaps/partial coverage for missing inputs |
| `GET` | `/api/market/chart/bars?symbol=BTC-USD&timeframe=1h&range=1M` | Validated deep paginated Coinbase chart bars (`1D/1W/1M/3M` ranges; direct `5m/15m/1h/6h/1d` + aggregated `2h/4h/12h`) or Alpaca BYOK US equity/ETF bars (direct `5m/15m/1h/1d`, paginated, feed/delay labelled) with aggregation/coverage metadata, snapshot identity, explicit 409/423/429/400/502/503 errors and stale-labelled cached bars |
| `GET` | `/api/market/chart/symbols?query=link&limit=12` | Coinbase product plus catalog US equity/ETF symbol search with per-symbol venue/asset-class/precision/tick-size/supported-timeframe metadata and provider status gaps |
| `GET` | `/api/market/chart/stream?symbol=BTC-USD&timeframe=1h` | Authenticated SSE chart stream for Coinbase and Alpaca symbols emitting validated `status` (`live`/`delayed`/`stale` with safe error) and `bars` (forming candle/new bar) events with reconnect/backfill support |
| `GET` | `/api/market/chart/workspace` | Persisted per-Operator v2 chart workspace (single/2×2 grid layout, four cells with symbols/timeframes/ranges/indicators, panels, per-symbol drawings, tool modes, watchlist context); valid v1 documents migrate on read; returns `empty`, `ok`, or an explicit `invalid` fallback for corrupted/unsupported state |
| `PUT` | `/api/market/chart/workspace` | Replace the validated versioned chart workspace document (v2, or legacy v1 migrated to v2); requires `Origin`, `Sec-Fetch-Site: same-origin` and `X-CSRF-Token`; audited as `chart.workspace.saved` without state content |
| `GET` | `/api/market/chart/layouts` | List named saved chart layouts for the Operator with strict validation; invalid/unsupported rows are skipped and counted in `invalidCount` without leaking content |
| `PUT` | `/api/market/chart/layouts/:id` | Save/replace a named layout document (arrangement, active cell, four cells with symbols/timeframes/ranges/indicators; bounded count); requires Origin/`Sec-Fetch-Site`/CSRF; audited as `chart.layout.saved` |
| `DELETE` | `/api/market/chart/layouts/:id` | Delete a named saved layout; requires Origin/`Sec-Fetch-Site`/CSRF; audited as `chart.layout.deleted` |
| `GET` | `/api/macro/regime` | Deterministic Macro-Regime-Score snapshot with inputs, weights, scores, sources, timestamps, readings, releases and gaps |
| `GET` | `/api/news/calendar` | Official Federal Reserve RSS news and validated Treasury/Fed H.10/BLS/BEA macro-release calendar with official allowlisted links, timestamps, release details and explicit BLS/BEA key-missing placeholders/gaps |

Watchlist symbols persist in Postgres table `watchlist_symbols` (migrations
`0008_expand_watchlist`, `0009_contract_watchlist`); chart workspace state
persists per Operator in `chart_workspaces` (migrations
`0010_expand_chart_workspace`, `0011_contract_chart_workspace`) and named
saved layouts persist in `chart_layouts` (migrations
`0012_expand_chart_layouts`, `0013_contract_chart_layouts`). Snapshot and
watchlist values derive from the shared validation/freshness/display foundation: crypto
values are validated hourly Coinbase candles, US equities/ETFs require decrypted
Alpaca BYOK credentials inside the server, US 10Y comes from the official
Treasury Daily Treasury Par Yield Curve CSV, and the DXY proxy comes from the
Federal Reserve H.10 broad dollar index CSV. Missing keys/sources render
explicit gaps with no fabricated values; provider failures label cached values
stale, never live. The SPA exposes `/charts?symbol=...&timeframe=...&range=...`
as the lazy-loaded Vela™ chart workspace (default `BTC-USD`, 1h, 1M range via
`GET /api/market/chart/bars`) with visible cross-market symbol search,
timeframe selector, range presets, stream status, deep paginated Coinbase
history (fixing the 299-bar stop), validated Alpaca BYOK US equity/ETF history
(direct `5m/15m/1h/1d`, feed/delay/freshness labels, explicit credential/
timeframe/rate-limit gaps and Settings link), deterministic aggregation labels,
live forming/new bar SSE updates for both markets with reconnect/backfill,
accessible legend labels, built-in Vela indicator picker/settings (14 native
studies with validated data-window values/panes), drawing tools (trend line,
horizontal line, rectangle, Fibonacci retracement, text, ruler plus magnet/stay,
undo/redo, object tree selection/edit/hide/lock/delete/clear), Watchlist/Data
Window/News panels around the chart, single-chart ↔ 2×2 grid switching with
four independently configured live cells sharing one feed/SSE cache, named
saved layouts with strict validation and corrupt-row fallback, dark/light host
tokens, visible Vela attribution in multi-chart view plus shipped
NOTICE/LICENSE files (`/third-party-notices.txt`, `/vela-LICENSE.txt`,
`/vela-NOTICE.txt`, `licenses/vela/` in the image) and explicit
loading/error/empty/unsupported states. Alpaca credentials are decrypted
server-side from the Secret Vault only and never reach browser responses,
DOM or logs; unsupported timeframes and unavailable feeds are explicit rather
than substituted. Chart stream polling defaults to 3 s
(`CHARTHEART_CHART_STREAM_POLL_INTERVAL_MS`) and the lookahead override defaults
to 0 (`CHARTHEART_CHART_STREAM_LOOKAHEAD_MS`, used only by the deterministic
fixture E2E).

The complete Market Pulse home also renders the official news/release calendar
from `GET /api/news/calendar` (Admin session required, `Cache-Control:
no-store`). News items come from the official Federal Reserve RSS feed with
source attribution, published/fetched timestamps and allowlisted HTTPS links;
macro release entries cover the validated US 10Y, Fed H.10 broad dollar, BLS
CPI/unemployment and BEA GDP readings with release dates, as-of/fetched
timestamps, units, frequency, delay tier and details. BLS without its optional
key is labelled `optional_key_missing` while keyless v1 values remain visible;
BEA without a UserID is labelled `key_missing` with an explicit gap/placeholder
and no invented value or date. Malformed/non-official links and payloads are
rejected server-side and client-side. The responsive dark/light Market Pulse
grid is checked at 1366×768 and 1920×1080, including keyboard focus, contrast
tokens, loading/error/empty states, chart/watchlist links and the ≤2.5 s
warm-cache startpage budget in Playwright E2E.

| Variable | Default | Purpose |
| --- | --- | --- |
| `CHARTHEART_ALPACA_BASE_URL` | `https://data.alpaca.markets` | Optional Alpaca data API base URL override (http/https, no credentials/query/hash); test Compose points this at the fixture service |
| `CHARTHEART_ALPACA_FEED` | `iex` | Alpaca data feed (`iex`, `sip` or `delayed_sip`); IEX is the free-tier real-time feed, SIP requires entitlement, delayed_sip is labelled 15-minute delayed |
| `CHARTHEART_TREASURY_YIELD_BASE_URL` | `https://home.treasury.gov` | Optional US Treasury base URL override for the official 10Y par yield CSV |
| `CHARTHEART_FED_H10_BASE_URL` | `https://www.federalreserve.gov` | Optional Federal Reserve base URL override for the official H.10 CSV (macro ingestion and market data default) |
| `CHARTHEART_MARKETDATA_FED_H10_BASE_URL` | unset | Optional market-data-only Fed H.10 override that takes precedence over `CHARTHEART_FED_H10_BASE_URL` for snapshot/watchlist metrics |

### Authentication, sessions and reverse proxy / TLS

- Single Admin only: no signup, registration or user-management routes. The
  setup token is compared timing-safely and setup closes permanently after the
  Admin row exists.
- Passwords use Argon2id with a minimum length of 12 characters. Failed logins
  increment a persisted Postgres throttle; after 2 free failures backoff starts
  at `CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS` (default 2 s) and doubles up to
  `CHARTHEART_LOGIN_BACKOFF_MAX_SECONDS` (default 300 s). Successful login resets
  the throttle. API errors stay generic and never include password/token values.
- `/api/auth/setup` and `/api/auth/login` are also rate-limited per client IP
  with `@fastify/rate-limit` as defense-in-depth (defaults: setup 5 requests /
  10 minutes, login 30 requests / 5 minutes; configurable via the
  `CHARTHEART_SETUP_RATE_LIMIT_*` and `CHARTHEART_LOGIN_RATE_LIMIT_*` variables
  below). Exceeded limits return HTTP 429 with `Retry-After` and a structured
  `{ "error": { "code": "rate_limited", ... } }` body. The persisted login
  throttle remains active independently.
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

`packages/db` owns the Postgres pool, expand/contract migrations and the
Postgres-backed job queue. Migrations create and tighten the job/worker tables,
single-admin/session/throttle tables, encrypted `vault_secrets` and
`provider_configs` tables, and the append-only `audit_events` table (with a
trigger that rejects UPDATE/DELETE). Every statement is idempotent. The runner
takes a Postgres advisory transaction lock and records applied migrations in
`schema_migrations`. Both `app` and `worker` run the runner at startup, so
restarting either container is safe.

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

Local verification without Docker (available on all development machines,
runs typecheck, lint, tests, build, bundle budget, AGPL license boundary and
secret scan):

```bash
pnpm verify
```

The clean-host release Compose stack uses the published image and has no build
section; see [`docs/operations/release-install.md`](../docs/operations/release-install.md)
for the install/update flow and `scripts/verify-release-install.mjs` used by
the release workflow's fresh-runner install verification.

The integration smoke check needs a Docker host (CI runs it on
`ubuntu-latest`):

```bash
docker compose build
node scripts/compose-smoke.mjs
```

`scripts/compose-smoke.mjs` starts an isolated core-only `chartheart-smoke`
project with an ephemeral synthetic vault keyring, asserts the optional
`pinets` profile is off by default, the core image/package/lock contain no
PineTS add-on files, the add-on status is `disabled` and `/pinets-addon/*` is
unauthenticated 401 / disabled 404, asserts the memory caps and
published-port boundary, checks app-only vault secret mounts and that the worker
does not receive key material, checks the SPA shell, `/health`, first-run setup
with the synthetic setup token, setup closure, protected `/api/auth/me`,
container `reset-password` CLI revocation, verifies idempotent migrations,
exercises provider credential save/store/test/replace/delete through the API
against a local host HTTP provider fixture, verifies encrypted vault rows and
rotation CLI re-encryption, tests locked-vault HTTP 423 denials and recovery,
verifies append-only audit rows and trigger rejection of UPDATE/DELETE, checks
the authenticated Coinbase quote REST snapshot (401 without a session, live
fixture match, stale provider error, rejected invalid payload marker, recovery
to a new live value), Alpaca BYOK chart history/search/stream values and error
modes using the test-only `compose.e2e.yaml` fixture service, saves/loads the
v2 chart workspace and round-trips/deletes a named saved layout with audit
events, runs a bounded live-update SSE soak checking container OOM/restart
state, the 768 MB app memory cap and bounded memory growth (printing measured
MiB before/after), inspects structured logs for secret and payload-marker
leakage, shuts the stack down, and restarts it to confirm the Postgres volume
preserves job, Admin, session, provider settings and audit state. Test fixtures run only inside the
smoke/E2E harness; the production application always performs real HTTP calls
to the official Coinbase endpoint or the operator-configured provider endpoints.

Browser E2E runs Playwright Chromium against a fresh Compose stack with a
synthetic setup token, an ephemeral generated `secrets/vault_keyring.json`, and
short test thresholds:

```bash
# In CI this is the `e2e` job; locally:
mkdir -p secrets
printf '{"activeVersion":1,"keys":{"1":"%s"}}\n' "$(openssl rand -base64 32)" \
  > secrets/vault_keyring.json
chmod 600 secrets/vault_keyring.json   # keep readable by container user node (UID 1000)
export CHARTHEART_PORT=3000
export CHARTHEART_PUBLIC_ORIGIN=http://127.0.0.1:3000
export CHARTHEART_SETUP_TOKEN="$(openssl rand -hex 32)"
export CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS=8
export CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS=30
export CHARTHEART_FIXTURE_PORT=18080
export CHARTHEART_PINETS_ADDON_URL=http://pinets-preview:8090
docker compose -f compose.yaml -f compose.e2e.yaml -p chartheart-e2e --profile pinets up -d --build --wait
E2E_BASE_URL=http://127.0.0.1:3000 \
E2E_SETUP_TOKEN="$CHARTHEART_SETUP_TOKEN" \
E2E_SESSION_IDLE_TIMEOUT_SECONDS=8 \
E2E_COMPOSE_PROJECT=chartheart-e2e \
E2E_VAULT_KEYRING_PATH=secrets/vault_keyring.json \
E2E_COINBASE_FIXTURE_URL=http://127.0.0.1:18080 \
E2E_MACRO_FIXTURE_URL=http://127.0.0.1:18081 \
E2E_STARTPAGE_BUDGET_MS=2500 \
  pnpm test:e2e
docker compose -f compose.yaml -f compose.e2e.yaml -p chartheart-e2e --profile pinets down --volumes --remove-orphans
```

CI E2E starts the optional AGPL profile with
`CHARTHEART_PINETS_ADDON_URL=http://pinets-preview:8090` so
`e2e/charts-pinets.spec.ts` exercises the real add-on container; `compose-smoke`
and `verify-release-install` remain core-only and assert the add-on status is
`disabled` by default. For a core-only local E2E run without `charts-pinets.spec.ts`,
leave `CHARTHEART_PINETS_ADDON_URL` empty and omit `--profile pinets`.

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
| `CHARTHEART_VAULT_KEYRING_FILE` | `./secrets/vault_keyring.json` | Host path to the JSON vault keyring file Compose mounts as the `chartheart_vault_keyring` secret into `app` only; never key bytes |
| `CHARTHEART_SESSION_IDLE_TIMEOUT_SECONDS` | `43200` | Sliding idle session timeout (12 h) |
| `CHARTHEART_SESSION_ABSOLUTE_TIMEOUT_SECONDS` | `604800` | Absolute session lifetime (7 d) |
| `CHARTHEART_LOGIN_BACKOFF_BASE_SECONDS` | `2` | Initial login backoff after 2 failed attempts |
| `CHARTHEART_LOGIN_BACKOFF_MAX_SECONDS` | `300` | Maximum login backoff delay |
| `CHARTHEART_SETUP_RATE_LIMIT_MAX` | `5` | Per-IP setup request limit per window |
| `CHARTHEART_SETUP_RATE_LIMIT_WINDOW_SECONDS` | `600` | Setup rate-limit window in seconds |
| `CHARTHEART_LOGIN_RATE_LIMIT_MAX` | `30` | Per-IP login request limit per window (in addition to persisted backoff) |
| `CHARTHEART_LOGIN_RATE_LIMIT_WINDOW_SECONDS` | `300` | Login rate-limit window in seconds |
| `CHARTHEART_COINBASE_BASE_URL` | `https://api.coinbase.com` | Coinbase public API base URL for the keyless BTC-USD quote feed |
| `CHARTHEART_COINBASE_TIMEOUT_MS` | `5000` | Per-request Coinbase quote timeout |
| `CHARTHEART_COINBASE_POLL_INTERVAL_MS` | `5000` | Coinbase quote poll interval |
| `CHARTHEART_COINBASE_STALE_AFTER_MS` | `30000` | Freshness threshold before a quote is marked stale |
| `CHARTHEART_ALPACA_BASE_URL` | `https://data.alpaca.markets` | Optional Alpaca data API base URL override (fixture-only in `compose.e2e.yaml`) |
| `CHARTHEART_ALPACA_FEED` | `iex` | Alpaca feed selection: `iex` (free real-time IEX), `sip` (paid entitlement) or `delayed_sip` (15-minute delayed label) |
| `CHARTHEART_TREASURY_YIELD_BASE_URL` | `https://home.treasury.gov` | Optional US Treasury base URL override for the official 10Y yield CSV |
| `CHARTHEART_FED_H10_BASE_URL` | `https://www.federalreserve.gov` | Optional Federal Reserve base URL override for the official H.10 CSV (macro ingestion and market data default) |
| `CHARTHEART_MARKETDATA_FED_H10_BASE_URL` | unset | Optional market-data-only Fed H.10 override that takes precedence over `CHARTHEART_FED_H10_BASE_URL` for snapshot/watchlist metrics |
| `CHARTHEART_PINETS_ADDON_URL` | empty (disabled) | Core app URL of the optional AGPL PineTS preview add-on, e.g. `http://pinets-preview:8090`; empty keeps the add-on disabled by default (approved backtests use the worker spool volume, not HTTP) |
| `CHARTHEART_PINETS_IMAGE` | `ghcr.io/broda24/chartheart-pinets:0.4.0` | Release add-on image reference for the optional `pinets` profile (pin the published digest for production/rollback) |
| `CHARTHEART_FIXTURE_PORT` | `18080` | Test-only host port used by `compose.e2e.yaml` for the fixture control endpoint |
| `POSTGRES_USER` | `chartheart` | Postgres role (internal only) |
| `POSTGRES_PASSWORD` | local placeholder | Postgres password (internal only) |
| `POSTGRES_DB` | `chartheart` | Postgres database (internal only) |
| `WORKER_ID` | `worker` | Worker heartbeat/job lock identity |
| `WORKER_POLL_INTERVAL_MS` | `500` | Worker queue poll interval |
| `WORKER_HEARTBEAT_INTERVAL_MS` | `2000` | Worker heartbeat refresh interval |
| `WORKER_HEARTBEAT_TTL_MS` | `15000` | Freshness window for worker health |
| `WORKER_BACKTEST_SPOOL_DIR` | `/var/lib/chartheart/backtest-spool` | Worker mount path for the shared backtest spool volume |
| `WORKER_BACKTEST_TIMEOUT_MS` | `60000` | Wall timeout for one isolated sandbox backtest |
| `CHARTHEART_AUDIT_RETENTION_DAYS` | `90` | Audit Log retention window in days (validated minimum 30; app and worker) |
| `WORKER_AUDIT_RETENTION_INTERVAL_MS` | `21600000` | Worker periodic audit retention interval (6 h; min 10 s) |

Provider credentials are not Compose environment variables: BYOK provider keys
are stored only inside the server-side Secret Vault. Compose sets
`CHARTHEART_VAULT_KEY_FILE=/run/secrets/chartheart_vault_keyring` inside `app`
and mounts the keyring file there as a Docker secret; the master key is never
passed as plaintext env, stored in Postgres, returned by the frontend or written
to logs. The worker does not receive the vault secret.
