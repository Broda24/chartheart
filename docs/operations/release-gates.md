# Release gates and M0 exit checklist

All five gate categories are blocking for milestone releases. Local/CI gates
run in `pnpm verify` and the CI workflow on every pull request and push to
`main`/`integration`; the tag-only release workflow re-runs verification and
adds image publication, signing, SBOM and clean-install verification before a
GitHub Release is created.

**M0 exit summary (2026-12-25): all five categories are complete and v0.1.0 is
released.** `v0.1.0` is published at
https://github.com/Broda24/chartheart/releases/tag/v0.1.0 from tag `v0.1.0` on
`aa5d9fc` (PR #7) with image digest
`sha256:954c325a54034e8bd7a97bfef147f0e1a7ae358fa6181a298f6e1a95c7f7e5a6`,
SPDX-2.3 SBOM `chartheart-0.1.0.spdx.json` (287 packages) and a verified keyless
Cosign signature. The first release workflow run `51783063318` passed
validation and GHCR publication but its `verify-install` harness failed because
`postgres:17-alpine` was not pre-pulled under `--pull never`; PR #13 (merged to
`main` at `29212dc`, integration `de04cb4`) fixed the workflow and added the
read-only manual verifier. Clean-host verification run `51784929357` on `main`
then passed on a fresh GitHub-hosted runner, and the GitHub Release was
published. The protected release environment `release` has custom deployment
tag policy `v*`, the hardening verifier passes 18/18, and CI and CodeQL are
green on the main PRs.

## Function (M0 walking skeleton)

- [x] Single-Admin first-run setup with one-time token, setup closure,
  Argon2id password minimum 12, login backoff, per-IP rate limiting on setup
  and login routes, hashed sessions, idle/absolute
  expiry, Logout-all and `reset-password` CLI covered by Vitest, Playwright
  `e2e/auth.spec.ts` and `scripts/compose-smoke.mjs`.
- [x] Secret Vault AES-256-GCM encryption, keyring Docker secret mounted only
  into `app`, rotation/locked-vault fail-closed behaviour, provider settings
  and append-only Audit Log covered by unit/Postgres integration tests,
  `e2e/settings.spec.ts` and `compose-smoke`.
- [x] Coinbase BTC-USD live quote validation/freshness/error/recovery,
  authenticated REST snapshot and WebSocket stream feeding minimal Market
  Pulse covered by adapter/server tests, `e2e/market-pulse.spec.ts` and
  `compose-smoke`.
- [x] `/health` API/Postgres status, idempotent expand/contract migrations,
  Postgres job queue and worker heartbeat/job execution covered by tests,
  `compose-smoke`, `e2e` and release install verification
  (`scripts/verify-release-install.mjs`).
- [x] Release workflow `verify-install` job pulls the published image by
  digest on a fresh runner (no local build), pre-pulls external Postgres,
  starts [`compose.release.yaml`](../../compose.release.yaml) and verifies
  health, SPA, setup/auth, vault, Market Pulse endpoint, DB/worker and caps
  before creating the GitHub Release.
- [x] Live release run: tag `v0.1.0` on `aa5d9fc` pushed. Release workflow run
  `51783063318` passed `validate-release` and `publish-ghcr-image` (digest
  `sha256:954c325a54034e8bd7a97bfef147f0e1a7ae358fa6181a298f6e1a95c7f7e5a6`,
  tags `:0.1.0`, `:sha-aa5d9fc`, `:latest`, SPDX-2.3 SBOM with 287 packages,
  keyless Cosign signed/verified, anonymous GHCR pull succeeded). Its initial
  `verify-install` failed because `postgres:17-alpine` was not pre-pulled under
  `--pull never`; PR #13 fixed the release workflow. Clean-host verification
  run `51784929357` (`verify-release.yml`, read-only, fresh GitHub-hosted
  runner) then passed. GitHub Release
  [v0.1.0](https://github.com/Broda24/chartheart/releases/tag/v0.1.0) was
  published with notes, digest link and SBOM asset.

## Design

- [x] Dark-first design tokens with light theme from the approved prototype;
  tabular numerals, accessible labels/aria states and explicit loading/empty/
  stale/error states.
- [x] Compact Playwright design gate in `e2e/design-gate.spec.ts` (CI `e2e`
  job): login, Settings and Market Pulse at **1366×768** and **1920×1080** in
  **dark** and **light** themes; asserts no horizontal overflow, visible and
  accessible controls/labels and a working theme switch.
- [x] Run `pnpm test:e2e` (CI `e2e` job) with Playwright Chromium against the
  Compose stack; failure screenshots/traces retained by Playwright config.
  Passed in CI on the main PRs, including the compact design gate.

## Performance

- [x] JS gzip budget for shell + Market Pulse ≤300 kB enforced by
  `pnpm bundle-budget` (also run in `pnpm verify` and CI `build` job). Measured
  v0.1.0 production build: **79,044 B gzip** (79.0 kB, 26.3% of the 300,000 B
  budget; Vite asset `index-DGQuggaM.js` 266,194 B raw). Lazy route budgets
  (Chart core ≤650 kB, browser Pine ≤600 kB) apply when those routes arrive in
  M2/M3.
- [x] Container budgets inside the 2 vCPU / 4 GB home-server allocation:

  | Service | Memory cap | Host port | Verified by |
  | --- | --- | --- | --- |
  | `postgres` | 768 MB (`mem_limit`/`memswap_limit`) | none | `compose-smoke` + release install check |
  | `app` | 768 MB | `${CHARTHEART_PORT:-3000}:3000` | `compose-smoke` + release install check |
  | `worker` | 512 MB | none | `compose-smoke` + release install check |

  Total core caps = **2,048 MB** (2 GB), leaving headroom inside 4 GB for
  Docker/Arcane/reverse proxy/page cache. Optional PineTS worker later adds
  768 MB (2.75 GB total). Compose tests assert caps in both `compose.yaml` and
  `compose.release.yaml`; the caps were re-confirmed in clean-host verification
  run `51784929357`.
- [x] Warm-cache Market Pulse interactive ≤2.5 s and Chart route ≤3.0 s are
  measured in later browser performance gates when those full routes arrive;
  M0 verifies the initial shell loads and the minimal Market Pulse flow in
  Playwright.

## Security

- [x] Public-repo hardening checks are encoded in
  `scripts/verify-github-hardening.mjs` (18 checks including the release
  environment) with fixture tests in `tests/github-hardening.test.ts`:
  collaborator-only Issues/PRs, protected `main` with five required checks,
  read-only default Actions token, fork approval for all external
  contributors, zero self-hosted runners, secret scanning/push protection,
  Dependabot, CodeQL, no `pull_request_target`. Live repository status is
  recorded in the hardening runbook.
- [x] Release workflow least privilege: triggered only by `v*.*.*` tag push,
  top-level `permissions: contents: read`, protected GitHub environment
  `release` restricted to tags `v*`, job-level minimal writes (`packages:
  write`, `id-token: write`, `contents: write`) only where required, no
  third-party secrets beyond `GITHUB_TOKEN`, no `write-all`.
- [x] Supply chain: immutable SemVer tag pre-check/fail-closed, `sha-<short>`
  tag, stable-only `latest`, OCI labels (source/revision/version/title/
  description), SPDX SBOM attached to the GitHub Release, keyless Cosign
  signature on the digest verified in-workflow.
- [x] Deterministic local secret scan (`pnpm secret-scan`) blocking; no
  committed secrets, credentials, personal paths or generated artifacts;
  public-release hygiene runbook. Runtime secret protections: pino redaction,
  no key values returned by API/DOM/logs, locked vault HTTP 423, append-only
  audit trigger, keyring only in `app` secret.
- [x] AGPL separation baseline: `pnpm license-boundary` checks all workspace
  manifests and `pnpm-lock.yaml` exclude `pinets` and
  `@luxalgo/vela-pinets` from the core workspace; the optional PineTS add-on
  stays a separate AGPL-3.0-only image/profile with its own lockfile, SBOM and
  notices, disabled by default and never in the core build/image.
- [x] No mock production data path: `compose.yaml` and `compose.release.yaml`
  use the official Coinbase endpoint; `compose.e2e.yaml` fixture service/script
  is test-only and excluded from production/release Compose (asserted by
  `tests/compose-stack.test.ts` and `tests/release.test.ts`).
- [x] Live verification: protected GitHub environment `release` exists with
  custom deployment tag policy `v*`; GHCR package visibility is public and
  anonymous fresh-runner pulls succeeded; verifier passes **18/18** with
  `--expect-visibility public`; CodeQL is green on `main` after the auth
  rate-limiting and linear trailing-slash fixes; Cosign/SBOM verified in
  release run `51783063318`.

## Operations

- [x] Compose release/install path: [`compose.release.yaml`](../../compose.release.yaml)
  has no `build:` section, overrides `app`/`worker` with the published GHCR
  image (tag/digest via `CHARTHEART_IMAGE`) and preserves caps/ports/secrets/
  healthchecks. Clean-host install, env placeholders, Docker secret files and
  upgrade path documented in
  [`docs/operations/release-install.md`](release-install.md).
- [x] Arcane click-update and rollback runbook in
  [`docs/operations/arcane-updates.md`](arcane-updates.md): no auto-deploy,
  pin tag/digest, separate DB/keyring backup and Proxmox snapshot guidance,
  verification checklist, rollback via previous tag/digest or snapshot.
- [x] Dependency update policy in
  [`docs/operations/dependency-updates.md`](dependency-updates.md): Dependabot
  newest-stable updates, grouped Vela/Pine stack, green required checks,
  native auto-merge option, red blocks/alerts, reproducible lockfile + digest.
- [x] Release workflow validates tag equals `v<package.json version>`, release
  notes file exists, runs `pnpm verify`, refuses existing immutable SemVer
  tags, publishes `linux/amd64` image, signs/SBOMs and creates a published
  GitHub Release with release notes, digest link and SBOM asset; reruns fail
  closed rather than overwrite tags/releases. Release verification pre-pulls
  the published core digest and external Postgres image before `--pull never`;
  a read-only `verify-release.yml` workflow_dispatch can re-verify any
  immutable published digest on a fresh runner.
- [x] Live release run and clean-host install verification recorded on GitHub
  Release `v0.1.0`
  (https://github.com/Broda24/chartheart/releases/tag/v0.1.0): GHCR package
  public; `release` environment configured and protected; digest, SBOM asset
  `chartheart-0.1.0.spdx.json` and keyless Cosign signature verified;
  clean-host verification run `51784929357` passed. PR #13 fixed the initial
  `verify-install` harness failure for future tagged releases; all M0 exit
  gates are complete.

## Commands to re-run gates

```bash
pnpm install --frozen-lockfile
pnpm verify                    # typecheck, lint, test, build, bundle budget, license boundary, secret scan
pnpm test:e2e                  # Playwright E2E + design gate against Compose stack
node scripts/compose-smoke.mjs # full stack smoke on Docker host (CI compose-smoke)
node scripts/release-meta.mjs --tag v0.1.0
node scripts/verify-github-hardening.mjs --repo Broda24/chartheart --expect-visibility public
gh workflow run verify-release.yml -f image_ref=ghcr.io/broda24/chartheart@sha256:954c325a54034e8bd7a97bfef147f0e1a7ae358fa6181a298f6e1a95c7f7e5a6
```
