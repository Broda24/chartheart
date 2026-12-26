# Release install from GHCR (clean host)

This runbook installs Chartheart from the published release image without
building from source. Use [`compose.release.yaml`](../../compose.release.yaml),
which has no `build:` section and runs the isolated `app`, `worker` and
`postgres` services with the same caps, ports, secrets, healthchecks and
environments as the local development stack in `compose.yaml`.

The v0.4.0 M3 release gate preparation defaults `CHARTHEART_IMAGE` to
`ghcr.io/broda24/chartheart:0.4.0` and `CHARTHEART_PINETS_IMAGE` to
`ghcr.io/broda24/chartheart-pinets:0.4.0` for the optional AGPL-3.0-only
`pinets` profile (disabled by default). Final tag/CI/digest publication and
clean-host evidence are recorded during release in
[`docs/releases/v0.4.0.md`](../releases/v0.4.0.md). The default core-only
install keeps `CHARTHEART_PINETS_ADDON_URL` empty, starts no `pinets-preview`
or `pinets-worker` container, reports the add-on status as `disabled`, and
ships a core image/SBOM free of `pinets`/`@luxalgo/vela-pinets`.

The v0.2.0 M1 release defaults were `CHARTHEART_IMAGE` to
`ghcr.io/broda24/chartheart:0.2.0`; it was published on 2026-12-25 as
[GitHub Release v0.2.0](https://github.com/Broda24/chartheart/releases/tag/v0.2.0)
(tag `v0.2.0` on `ebf0301`, PR #15), image digest
`ghcr.io/broda24/chartheart@sha256:c9b5a377348f51aa3434c66614bd15cfba28185e51afba72f1fcb10450a3576d`,
SPDX-2.3 SBOM `chartheart-0.2.0.spdx.json` (287 packages) and verified keyless
Cosign signature; release workflow run `51802854978` passed clean-host
verification from the published digest (see
[`docs/releases/v0.2.0.md`](../releases/v0.2.0.md)). The v0.1.0 material below
is preserved as published history.

## Release artifact conventions

- Registry: `ghcr.io/broda24/chartheart` (owner lowercase; the release workflow
  derives it from the repository owner).
- Architecture: `linux/amd64` (documented target for M0; no ARM64 image is
  published yet).
- v0.4.0 M3 release gate preparation (current; final tag/digest/CI evidence
  recorded during release):
  core image `ghcr.io/broda24/chartheart:0.4.0` with SPDX SBOM
  `chartheart-0.4.0.spdx.json` (artifact `release-sbom`, no PineTS), plus the
  optional separate AGPL-3.0-only add-on image
  `ghcr.io/broda24/chartheart-pinets:0.4.0` with SPDX SBOM
  `chartheart-pinets-0.4.0.spdx.json` (artifact `release-sbom-pinets`). Both
  digests are keyless Cosign signed/verified; both SBOMs are attached to the
  GitHub Release; archive/package visibility checks run in the tag workflow.
- Published v0.2.0 release (historical):
  [GitHub Release v0.2.0](https://github.com/Broda24/chartheart/releases/tag/v0.2.0)
  (tag `v0.2.0` on `ebf0301`, PR #15), tags `0.2.0`, `sha-ebf0301` and stable
  `latest`, digest
  `ghcr.io/broda24/chartheart@sha256:c9b5a377348f51aa3434c66614bd15cfba28185e51afba72f1fcb10450a3576d`,
  SPDX-2.3 SBOM `chartheart-0.2.0.spdx.json` (287 packages), keyless Cosign
  signed/verified in release run `51802854978`.
- Published v0.1.0 release (historical):
  [GitHub Release v0.1.0](https://github.com/Broda24/chartheart/releases/tag/v0.1.0)
  (tag `v0.1.0` on `aa5d9fc`), tags `0.1.0`, `sha-aa5d9fc` and stable `latest`,
  digest
  `ghcr.io/broda24/chartheart@sha256:954c325a54034e8bd7a97bfef147f0e1a7ae358fa6181a298f6e1a95c7f7e5a6`.
- Immutable SemVer tags: `0.4.0` (v0.4.0 gate preparation; finalized during
  release) plus historical `0.3.0` (`v0.3.0`), `0.2.0` (`v0.2.0`) and `0.1.0` (`v0.1.0`); `latest` is only
  a moving pointer for stable SemVer releases; `sha-<short>` identifies the
  release commit.
- Canonical reproducible reference is the digest from the GitHub Release:
  `ghcr.io/broda24/chartheart@sha256:<digest>` (and
  `ghcr.io/broda24/chartheart-pinets@sha256:<addon-digest>` for the optional
  AGPL add-on). Pin the digest for production and rollback. Never reuse or move
  a SemVer tag.
- OCI labels on the image include `org.opencontainers.image.source`,
  `.revision`, `.version`, `.title` and `.description`.
- Each GitHub Release attaches the core SPDX-2.3 SBOM
  (`chartheart-<version>.spdx.json`; v0.2.0: `chartheart-0.2.0.spdx.json`,
  287 packages; v0.1.0: `chartheart-0.1.0.spdx.json`, 287 packages; v0.3.0
  candidate also attaches `chartheart-pinets-0.3.0.spdx.json` for the
  optional AGPL add-on image) and documents the digests and keyless Cosign
  signatures (v0.2.0 signed and verified in release workflow run `51802854978`;
  v0.1.0 in run `51783063318`; v0.3.0 recorded in v0.3.0 notes; v0.4.0
  recorded during release). Verify the
  v0.2.0 signature (and use the same pattern with the v0.4.0 core/add-on
  digests):

  ```bash
  cosign verify \
    --certificate-identity "https://github.com/Broda24/chartheart/.github/workflows/release.yml@refs/tags/v0.2.0" \
    --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
    ghcr.io/broda24/chartheart@sha256:c9b5a377348f51aa3434c66614bd15cfba28185e51afba72f1fcb10450a3576d
  ```

## Requirements

- Fresh Linux host with Docker Engine and Docker Compose v2, `linux/amd64`.
- Reference resource budget: 2 vCPU / 4 GB Docker allocation. Container caps:
  core `postgres` 768 MB, `app` 768 MB, `worker` 512 MB (2,048 MB total); the
  optional AGPL `pinets` profile adds `pinets-preview` 256 MB (`cpus: 0.5`) and
  `pinets-worker` 768 MB (`cpus: 1.0`, `pids_limit: 64`) (3,072 MB / 3.0 GB
  total when opted in).
- Host port `${CHARTHEART_PORT:-3000}` reachable only from the reverse proxy /
  LAN; terminate TLS and WebSocket upgrades outside the core stack.
- Outbound HTTPS to `ghcr.io` and the official Coinbase public API
  (`https://api.coinbase.com`) unless overridden by the operator.
- Docker secrets/keyring files kept outside git with restricted permissions.
- The `chartheart` package on GHCR is **public** (confirmed by anonymous
  fresh-runner pulls in clean-host verification run `51784929357`, release
  runs `51783063318` and `51802854978`), so clean hosts can pull without
  credentials. For private
  mirrors or alternative registries, log the host in with a read-only package
  token. The release workflow still prefers an anonymous pull and falls back
  to `GITHUB_TOKEN` with a warning if verification runs before a package is
  made public; switch visibility in GitHub
  **Packages → chartheart → Package settings → Change visibility**.

## Prepare the host directory

Copy `compose.release.yaml` and `deploy/pinets-seccomp.json` (keeping the
relative `deploy/` path required by the optional sandbox `security_opt`) to the
host deployment directory (for example from the `v0.4.0` tag or the GitHub
Release). Create a local `.env` from the
placeholder template (`.env.example` in the repository; never commit it) and
adjust placeholders only:

```dotenv
# Host deployment placeholders — replace/keep local values, never commit.
CHARTHEART_PORT=3000
CHARTHEART_PUBLIC_ORIGIN=https://chartheart.example.com
CHARTHEART_TRUST_PROXY=false
POSTGRES_DB=chartheart
POSTGRES_USER=chartheart
POSTGRES_PASSWORD=replace-with-a-long-random-local-password
CHARTHEART_VAULT_KEYRING_FILE=./secrets/vault_keyring.json
# Pin the immutable release digest from the GitHub Release:
CHARTHEART_IMAGE=ghcr.io/broda24/chartheart@sha256:<digest>
# Optional AGPL-3.0-only PineTS add-on (leave empty/unset for core-only):
CHARTHEART_PINETS_ADDON_URL=
# CHARTHEART_PINETS_IMAGE=ghcr.io/broda24/chartheart-pinets@sha256:<addon-digest>
```

Create the required Docker secret files outside git. `secrets/` is ignored by
the repository and must never be committed:

```bash
mkdir -p secrets
chmod 700 secrets

# Secret Vault master keyring (only mounted into app as a Docker secret).
# Generate 32 random bytes base64-encoded for key version 1.
printf '{"activeVersion":1,"keys":{"1":"%s"}}\n' "$(openssl rand -base64 32)" \
  > secrets/vault_keyring.json
chmod 600 secrets/vault_keyring.json
# The container runs as node (UID 1000); make it readable with e.g.:
chown 1000:1000 secrets/vault_keyring.json

# One-time first-run setup token (file delivery preferred over env):
openssl rand -hex 32 > secrets/setup_token
chmod 600 secrets/setup_token
chown 1000:1000 secrets/setup_token
```

`CHARTHEART_VAULT_KEYRING_FILE` is a host path to the keyring file, not the key
bytes. `CHARTHEART_VAULT_KEY_FILE` inside the container is fixed to
`/run/secrets/chartheart_vault_keyring`. The worker and Postgres never receive
the keyring. If using a setup token file, add an untracked local override that
mounts `secrets/setup_token` as a Docker secret and sets
`CHARTHEART_SETUP_TOKEN_FILE=/run/secrets/chartheart_setup_token` for `app`
(see the snippet in [`deploy/README.md`](../../deploy/README.md)); otherwise
supply `CHARTHEART_SETUP_TOKEN` once in the environment for first run.

Back up Postgres and the keyring **separately**: losing the keyring makes
stored provider credentials unreadable and requires re-entering them.

## First start and verification

```bash
# Pull the pinned release image and start with health waits.
docker compose -f compose.release.yaml pull
docker compose -f compose.release.yaml up -d --wait

# Verify service health and public endpoints.
docker compose -f compose.release.yaml ps
curl --fail http://127.0.0.1:${CHARTHEART_PORT:-3000}/health
curl --fail http://127.0.0.1:${CHARTHEART_PORT:-3000}/

# Verify the worker heartbeat and database queue path.
docker compose -f compose.release.yaml exec -T worker \
  node packages/db/dist/cli.js worker-health
```

Open the configured public origin, create the single Admin with the setup
token, sign in, open **Settings** to confirm the Secret Vault is unlocked, and
check the Market Pulse home view and the Charts route (single chart ↔ 2×2
grid, named saved layouts surviving reload, attribution visible). The
`verify-release-install.mjs` check also verifies the v2 chart workspace and
saved layout API round-trip against Postgres. After the Admin exists, setup is
permanently closed; remove `CHARTHEART_SETUP_TOKEN`/the setup-token secret
override from the deployment and recreate `app` if needed. Provider API keys
are entered only in Settings and stored encrypted in Postgres; never put them
in `.env` or Compose environment.

The release workflow exercises this same path on a fresh runner using the
published digest: `scripts/verify-release-install.mjs` checks health, SPA
shell/fallback, first-run setup, setup closure, login/session, vault readiness,
Market Pulse endpoint, chart workspace/layouts, migrations, worker heartbeat,
queued job execution, memory caps, published image reference, secret isolation,
optional PineTS add-on status `disabled` by default and that the core image
contains no PineTS add-on files. The workflow pre-pulls the external
`postgres:17-alpine` image before starting Compose with `--pull never`,
alongside the anonymous pull of the exact core image digest. A separate
verification step pulls the published AGPL add-on digest and runs
`scripts/verify-pinets-image.mjs` (OCI AGPL labels, non-root user, caps,
preview `/health`, LICENSE/NOTICE/SOURCE, self-hosted worker, CSP,
static/traversal/method guards, no core secrets, plus an isolated sandbox run
checking `network none`, read-only rootfs, cap-drop ALL, no-new-privileges,
seccomp, PID/CPU/RAM limits and no secret env).

## Optional AGPL-3.0-only PineTS preview and backtest sandbox (opt-in)

The PineTS add-on is a separate AGPL-3.0-only image/Compose profile named
`pinets`, disabled by default, with two services: `pinets-preview` (opt-in
browser preview on the internal `core` network) and `pinets-worker` (approved
server-backtest sandbox with `network_mode: none`). The core stack never
starts either service by default, never receives a non-empty
`CHARTHEART_PINETS_ADDON_URL`, and its core image/SBOM never contains `pinets`
or `@luxalgo/vela-pinets`. To opt in deliberately:

1. Review the AGPL-3.0-only licence and source notice (`addons/pinets/NOTICE`
   in the repository, or `/pinets-addon/NOTICE` through the authenticated
   preview proxy after enabling).
2. Pin the published add-on digest from the GitHub Release:
   `CHARTHEART_PINETS_IMAGE=ghcr.io/broda24/chartheart-pinets@sha256:<digest>`.
3. Set `CHARTHEART_PINETS_ADDON_URL=http://pinets-preview:8090` and start with
   `docker compose -f compose.release.yaml --profile pinets pull` then
   `up -d --wait`. `pinets-preview` stays internal on the `core` network
   (no host port, no vault secret, no database credentials, 256 MB / 0.5 CPU);
   `pinets-worker` executes approved backtests with no network, no secrets/DB
   env, non-root user, read-only rootfs + `/tmp` tmpfs, `cap_drop: ALL`,
   `no-new-privileges`, explicit seccomp, PID/memory/CPU limits and only the
   shared `backtest_spool` volume mounted writable (768 MB / 1.0 CPU), polling
   one request at a time with a 60 s timeout. The spool volume is also mounted
   into `worker` at `/var/lib/chartheart/backtest-spool`.
4. Sign in and open Charts; the `PineTS preview · AGPL-3.0-only · opt-in` panel
   stays iframe-free until you tick **Load AGPL Pine preview (opt-in)**. The
   preview runs `PineWorkerEngine` in a self-hosted Web Worker under strict
   document CSP (the dedicated worker response has its own eval-only-for-
   transpiled-Pine CSP with `connect-src 'none'`), reads validated bars only
   through `/api/market/chart/bars` and is preview-only. `GET /api/market/chart/pinets/status` reports `enabled` with
   preview/worker URL, source, version `0.4.0` and `AGPL-3.0-only`.
5. To disable again, stop with `--profile pinets`, clear
   `CHARTHEART_PINETS_ADDON_URL`, and start the core-only stack; no core data
   changes.

Live v0.2.0 history: release workflow run `51802854978` passed
`validate-release`, `publish-ghcr-image`, `verify-release-install` and
`publish-github-release` (tag `v0.2.0` on `ebf0301`, PR #15, digest
`sha256:c9b5a377348f51aa3434c66614bd15cfba28185e51afba72f1fcb10450a3576d`,
tags `:0.2.0`, `:sha-ebf0301`, `:latest`, SPDX-2.3 SBOM
`chartheart-0.2.0.spdx.json` with 287 packages, keyless Cosign signed and
verified, anonymous GHCR pull succeeded, and clean-host `--pull never`
verification passed health/auth/vault/Market Pulse/news calendar/migrations/
worker/caps before the GitHub Release was published). The database migrations
`0007_expand_macro_cache`, `0008_expand_watchlist` and
`0009_contract_watchlist` apply automatically on startup and are idempotent.

Live v0.1.0 history: release workflow run `51783063318` passed
`validate-release` and `publish-ghcr-image` (digest
`sha256:954c325a54034e8bd7a97bfef147f0e1a7ae358fa6181a298f6e1a95c7f7e5a6`,
tags `:0.1.0`, `:sha-aa5d9fc`, `:latest`, SPDX-2.3 SBOM
`chartheart-0.1.0.spdx.json` with 287 packages, keyless Cosign signed and
verified, anonymous GHCR pull succeeded). Its first `verify-install` failed
because `postgres:17-alpine` was not pre-pulled under `--pull never` and the
GitHub Release job was skipped. PR #13 (merged to `main` at `29212dc`,
integration `de04cb4`) fixed the workflow to pre-pull Postgres and added the
read-only manual verifier; future tag releases run the corrected workflow
end-to-end.

## Manual verification of a published digest (read-only workflow)

To re-verify an already published immutable digest on a fresh GitHub-hosted
runner without rerunning the tag-only release or modifying GitHub Releases,
dispatch the read-only workflow
[`.github/workflows/verify-release.yml`](../../.github/workflows/verify-release.yml):

```bash
gh workflow run verify-release.yml \
  -f image_ref=ghcr.io/broda24/chartheart@sha256:<64 lowercase hex digest>
# Then watch the run (or open the Actions run in GitHub):
gh run watch "$(gh run list --workflow=verify-release.yml --limit=1 --json databaseId --jq '.[0].databaseId')"
```

The input is validated strictly to
`ghcr.io/broda24/chartheart@sha256:<64 lowercase hex>` before use and passed
via environment variables only. The workflow has `contents: read` top-level
and job permissions (no write scopes, no secrets), checks out `main`, generates
synthetic masked setup/admin/Postgres credentials and an ephemeral keyring
file, pulls the exact core image anonymously from public GHCR, pre-pulls
`postgres:17-alpine`, starts `compose.release.yaml` with `--pull never` (no
local build), runs `scripts/verify-release-install.mjs`, and tears the stack
down.

Live clean-host verification for v0.1.0: manual read-only workflow run
`51784929357` on `main` verified digest
`ghcr.io/broda24/chartheart@sha256:954c325a54034e8bd7a97bfef147f0e1a7ae358fa6181a298f6e1a95c7f7e5a6`
with anonymous pull + release Compose stack (`--pull never`) + health, auth,
vault, Market Pulse, migrations, worker and caps: **PASS**. The GitHub Release
was published afterwards. The published package is public; for a private mirror
the anonymous pull fails by design—configure read-only registry credentials
there instead.

## Upgrade path

1. Read the GitHub Release notes, verify the Cosign signature and review the
   SBOM.
2. Back up Postgres and the vault keyring separately, or take a
   DB-consistent Proxmox snapshot (see
   [`docs/operations/arcane-updates.md`](arcane-updates.md)).
3. Update `CHARTHEART_IMAGE` to the new immutable core tag or digest. Leave the
   optional `pinets` profile disabled for core-only upgrades; only update
   `CHARTHEART_PINETS_IMAGE`/enable `CHARTHEART_PINETS_ADDON_URL` if you
   deliberately opt into the AGPL add-on.
4. Pull and recreate (add `--profile pinets` only when opting into the add-on):

   ```bash
   docker compose -f compose.release.yaml pull
   docker compose -f compose.release.yaml up -d --wait
   ```

5. Verify `/health`, login, Settings vault status, Market Pulse, Charts
   workspace/grid/layouts and worker health; for core-only installs
   `/api/market/chart/pinets/status` must report `disabled`. Inspect
   `docker compose -f compose.release.yaml logs --since 10m` without searching
   for secrets in logs (they are redacted, never copy them).
6. Roll back with the previous image tag/digest or Proxmox snapshot if
   verification fails.

For Arcane-managed hosts, use the click-update and rollback procedure in
[`docs/operations/arcane-updates.md`](arcane-updates.md). There is no
auto-deploy and no built-in application backup feature.
