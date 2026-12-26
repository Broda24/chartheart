# Dependency update policy (M0 baseline)

Chartheart follows an **Always-Latest stable** policy: dependencies move to the
newest stable releases through automated pull requests, and only green CI may
merge. The baseline uses GitHub **Dependabot** (Renovate is not configured for
M0); version updates are configured in [`.github/dependabot.yml`](../../.github/dependabot.yml)
and security alerts/updates are enabled by the repository hardening baseline
(see [`docs/operations/github-hardening.md`](github-hardening.md)).

## Configured update groups

Weekly Dependabot checks cover the root pnpm workspace, the separate
`/addons/pinets` npm package (lockfile `addons/pinets/package-lock.json`) and
GitHub Actions:

| Ecosystem / directory | Group | Patterns / scope | Purpose |
| --- | --- | --- | --- |
| npm `/` (pnpm) | `typescript-tooling` | TypeScript, ESLint, Node types | One PR for toolchain bumps |
| npm `/` (pnpm) | `testing` | Vitest | Test runner updates |
| npm `/` (pnpm) | `web` | React, Vite and type packages | SPA stack updates |
| npm `/` (pnpm) | `server` | Fastify | API server updates |
| npm `/` (pnpm) | `vela-pine` | `@luxalgo/*`, `pinets` | **Core Vela/Pine stack review/update group** |
| npm `/addons/pinets` (npm) | `vela-pine` | `@luxalgo/*`, `pinets` | **Add-on Vela/Pine stack review/update group** |
| npm `/addons/pinets` (npm) | `typescript-tooling` | TypeScript, Node types | Add-on build toolchain |
| GitHub Actions `/` | `github-actions` | workflow actions | Action version bumps |

The `vela-pine` group updates the Vela/Pine stack as one review unit across
**both** lockfiles: core Vela (`@luxalgo/vela` 0.11.7, `@luxalgo/vela-ui`
0.4.7) in `pnpm-lock.yaml`, and the optional AGPL add-on (`@luxalgo/vela`
0.11.7 matching core, `@luxalgo/vela-ui` 0.4.7, `@luxalgo/vela-pinets` 0.3.8,
`pinets` 0.13.2) in `addons/pinets/package-lock.json`. Because
`@luxalgo/vela-pinets` peers on Vela `^0.11.0`, Vela and Pine versions must
move together; do not bump core Vela without the add-on peer check or vice
versa. The optional AGPL PineTS add-on remains a separately packaged
`pinets-preview`/`pinets-worker` image/profile (same add-on image, preview and
isolated network-none backtest sandbox) with its own npm lockfile,
AGPL-3.0-only LICENSE/NOTICE and separate SPDX SBOM. The core workspace manifests,
`pnpm-lock.yaml`, core image and core SBOM must stay free of `pinets`,
`@luxalgo/vela-pinets` and `@vela-pinets` (enforced by `pnpm license-boundary`,
which also checks that Vela attribution/NOTICE/LICENSE files are shipped and
that the add-on has its own lockfile/licenses/pins; `scripts/check-sbom-boundary.mjs`
checks core/add-on SBOMs).

## Merge, auto-merge and red-CI policy

1. **Newest stable only**: Dependabot PRs update to the latest stable version
   and include the regenerated lockfile (`pnpm-lock.yaml` for core or
   `addons/pinets/package-lock.json` for the add-on); no prerelease or
   arbitrary range widening without review. Vela/Pine packages stay pinned to
   exact stable versions in both manifests.
2. **Green required**: all required checks (`typecheck`, `lint`, `test`,
   `build`, `secret-scan`) and the additional CI gates (`compose-smoke`,
   `pinets-addon` add-on build/image/SBOM, `e2e`, bundle budget, SBOM boundary
   and license boundary in `build`) must pass. Never merge a red dependency PR
   and never bypass the `main` ruleset.
3. **Green auto-merge (Operator-enabled)**: enable GitHub's native auto-merge
   for the repository once (no custom write-token workflow is used):

   ```bash
   gh api --method PATCH "repos/$REPO" --input - <<'JSON'
   {"allow_auto_merge": true}
   JSON
   ```

   With required status checks on `main`, native auto-merge lets green
   Dependabot PRs merge automatically while red PRs stay blocked. If auto-merge
   is not enabled yet, the Operator merges manually only after every gate is
   green. No automation may approve or bypass checks.
4. **Red blocks and alerts**: a failing check keeps the PR unmergeable and
   produces GitHub Actions failure notifications; Dependabot alerts and
   security updates cover vulnerabilities. The Operator reviews and fixes or
   closes the PR; never force-merge. Security updates take priority and, when
   urgent, ship as a new patch release.
5. **Reproducibility**: releases are reproducible from the committed
   `pnpm-lock.yaml` (frozen install in CI/Docker), the committed add-on
   `addons/pinets/package-lock.json` (`npm ci` in CI/add-on Docker), pinned
   Node/pnpm/tooling versions and the immutable GHCR image digests. After a
   dependency update lands, the next release publishes new SemVer tag/digests
   for the core and optional add-on images; old images are never overwritten.
   The release workflow uses lockfile-frozen installs and separate
   SBOM/Cosign artifacts for the exact core and `pinets-preview`/`pinets-worker`
add-on images.

## Review notes

- Check changelogs/breaking changes for Vela/Pine updates and verify core
  bundle budgets (shell + Market Pulse ≤300 kB; lazy Chart route ≤650 kB;
  browser Pine chunk separate ≤600 kB). `pnpm bundle-budget` enforces the shell
  ≤300 kB and lazy Chart route ≤650 kB budgets and rejects chart chunks
  preloaded by `index.html`. The add-on's own `npm test` enforces the separate
  preview bundle ≤1.1 MB gzip and self-hosted Pine worker chunk ≤600 kB gzip.
- Confirm `pnpm license-boundary` and `check-sbom-boundary.mjs` still pass
  after every dependency change, and that the add-on lockfile/license/version
  pins agree with the core Vela pin.
- Dependency changes never introduce local secrets, provider payloads or
  committed build artifacts; the deterministic secret scan remains blocking.
