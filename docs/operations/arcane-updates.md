# Arcane click-update and rollback runbook

Chartheart releases are published as immutable GHCR images with SemVer tags and
digests. Arcane watches the registry and notifies the Operator, but **never
auto-deploys** — there is no auto-deploy path. The Operator decides when to
update, backs up first, updates with a click, verifies, and rolls back through
the previous image tag/digest or a Proxmox snapshot if needed.

## Preconditions for an Arcane-managed host

- Arcane runs outside the Chartheart core stack (recommended: separate
  Proxmox VM/CT with TLS/reverse proxy, minimal roles and a restricted Docker
  socket proxy). Pin Arcane itself and update it separately after reviewing
  advisories; do not rely on auto-update.
- Chartheart runs as a local Arcane Compose project using
  [`compose.release.yaml`](../../compose.release.yaml) (or an equivalent
  release Compose file with no `build:` section). Keep the project files
  (`compose.release.yaml`, `.env`, keyring/setup secret files) outside
  GitOps sync if tag-based click updates are desired; GitOps/`include`/anchors
  restrict Arcane tag updates.
- Auto-update is off:

  ```bash
  # Arcane runtime defaults / environment (names as documented by Arcane v3)
  ARCANE_AUTO_UPDATE=false
  ARCANE_POLLING_ENABLED=true
  ```

  Optionally add `com.getarcaneapp.arcane.updater=false` to Chartheart service
  labels to opt out of automatic installation; manual click updates remain an
  explicit Operator action. Subscribe notifications to **Image Update
  Detected**, **Deployment failed**, **Container Crashed/Unhealthy** and
  **Container Updated**. Arcane reads `org.opencontainers.image.source` and
  `.version` labels to link GitHub Release notes.
- The GHCR `chartheart` package is public (or Arcane has registry credentials).
  Arcane does not verify Cosign signatures itself; verify the release digest
  with Cosign before accepting an update if you need signature assurance.
- `compose.release.yaml` pins the image explicitly, for example
  `CHARTHEART_IMAGE=ghcr.io/broda24/chartheart:0.2.0` (or `:0.1.0` for
  rollback) or preferably
  `CHARTHEART_IMAGE=ghcr.io/broda24/chartheart@sha256:<digest>` in `.env`.
  Arcane tag updates rewrite the Compose image reference or env value; digest
  references are never auto-moved. Do not use `latest` for reproducible hosts.

## Backup before a click update (required)

Chartheart has no built-in backup feature. Back up **both** Postgres and the
vault master keyring separately before changing the image:

- **Proxmox snapshot** (simplest complete rollback): snapshot the VM/CT that
  holds Docker volumes and deployment files. For a DB-consistent snapshot,
  stop the stack or Postgres first (or use storage-assisted/guest-quiesced
  snapshots). Remember that restoring the snapshot rolls back app, database,
  volumes and keyring together.
- **Logical Postgres backup** (optional alongside snapshot), with permissions
  restricted on the host:

  ```bash
  docker compose -f compose.release.yaml exec -T postgres \
    pg_dump -U chartheart -d chartheart > "chartheart-db-$(date -u +%Y%m%dT%H%M%SZ).sql"
  ```

- **Vault keyring backup**: copy `secrets/vault_keyring.json` to a separate
  protected location/time, outside the database backup. Losing the keyring
  means stored provider credentials cannot be decrypted; restore the keyring
  backup or re-enter provider keys in Settings.
- Record the currently running version/digest so you can pin it for rollback:

  ```bash
  docker compose -f compose.release.yaml ps
  docker inspect --format '{{.Config.Image}} {{index .RepoDigests 0}}' \
    "$(docker compose -f compose.release.yaml ps -q app)"
  ```

## Click update

1. Wait for Arcane's **Image Update Detected** notification (or check Updates).
2. Open the GitHub Release for the new `vX.Y.Z` tag: read release notes, note
   the image digest and attached SPDX SBOM, and verify the Cosign signature
   with the release workflow identity (see
   [`docs/operations/release-install.md`](release-install.md)).
3. Complete the backup above (Proxmox snapshot or logical dump + keyring).
4. In Arcane, review the detected update and click **Update** (or update the
   Chartheart project/deploy). Arcane pulls the target image, recreates the
   changed `app`/`worker` services, waits on healthchecks and reports
   **Deployment failed** if health depends_on conditions are not met.
5. If deploying manually instead of Arcane, set `CHARTHEART_IMAGE` to the new
   immutable tag/digest and run:

   ```bash
   docker compose -f compose.release.yaml pull
   docker compose -f compose.release.yaml up -d --wait
   ```

6. Migrations run automatically at startup and are expand/contract plus
   idempotent. Code N is expected to run against schema N/N-1-compatible
   changes; never add destructive migrations in the same release.

### Verification after update

- `docker compose -f compose.release.yaml ps` shows `postgres`, `app` and
  `worker` healthy; inspect the running app image/digest matches the release.
- `curl --fail http://127.0.0.1:${CHARTHEART_PORT:-3000}/health` returns
  `status: ok`, `checks.api: ok`, `checks.database: ok`.
- Open the app: login works, **Settings** shows Secret Vault ready, Market
  Pulse displays a validated/source-labelled quote (or explicit gap/error),
  and history survives (Postgres volume intact).
- Worker health and a queued smoke job succeed:

  ```bash
  docker compose -f compose.release.yaml exec -T worker \
    node packages/db/dist/cli.js worker-health
  docker compose -f compose.release.yaml logs --since 10m app worker postgres
  ```

- Check container logs for errors without copying secrets; logs are redacted,
  but never paste tokens/cookies/keys anywhere.
- Record the new image digest and verification timestamp.

## Rollback

There is no automatic application rollback for Compose projects; a failed
update may leave the new image reference in the Compose file. Roll back
deliberately:

### Option A — previous image tag/digest (preferred for small rollback)

1. Pin `CHARTHEART_IMAGE` back to the previous immutable
   `ghcr.io/broda24/chartheart:<old-version>` or `@sha256:<old-digest>`
   (Arcane project version history can restore the previous Compose/override
   file; restore it and deploy, or edit `.env`/Compose and redeploy).
2. Pull and recreate:

   ```bash
   docker compose -f compose.release.yaml pull
   docker compose -f compose.release.yaml up -d --wait
   ```

   In Arcane, use **Redeploy** on the restored project version.
3. This works without restoring the database **only if** the schema change was
   expand/contract-compatible with the previous code. If the release notes
   announced a breaking/destructive migration, use the Proxmox snapshot
   instead.
4. Re-run the post-update verification checklist and record the rolled-back
   digest. Do not overwrite the failed release's immutable SemVer tag; fix
   forward with a new patch release.

### Option B — Proxmox snapshot (complete rollback)

1. Stop the Chartheart stack if it is still running.
2. Restore the pre-update Proxmox snapshot (rolls back app image/containers,
   Postgres volume and deployment files). Ensure the keyring file matches the
   database state; restore the separate keyring backup if they came from
   different times.
3. Start the stack and run the post-update verification checklist.
4. If only the database was restored, restore the matching keyring backup or
   delete and re-enter unreadable provider credentials in Settings.

Never reuse an old SemVer tag for new code: publish a new patch version and
let CI create a new immutable image digest.
