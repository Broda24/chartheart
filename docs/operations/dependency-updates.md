# Dependency update policy (M0 baseline)

Chartheart follows an **Always-Latest stable** policy: dependencies move to the
newest stable releases through automated pull requests, and only green CI may
merge. The baseline uses GitHub **Dependabot** (Renovate is not configured for
M0); version updates are configured in [`.github/dependabot.yml`](../../.github/dependabot.yml)
and security alerts/updates are enabled by the repository hardening baseline
(see [`docs/operations/github-hardening.md`](github-hardening.md)).

## Configured update groups

Weekly Dependabot checks cover the root pnpm workspace and GitHub Actions:

| Group | Patterns / scope | Purpose |
| --- | --- | --- |
| `typescript-tooling` | TypeScript, ESLint, Node types | One PR for toolchain bumps |
| `testing` | Vitest | Test runner updates |
| `web` | React, Vite and type packages | SPA stack updates |
| `server` | Fastify | API server updates |
| `vela-pine` | `@luxalgo/*`, `pinets` | **Vela/Pine stack treated as one review/update group** |
| GitHub Actions | `github-actions` ecosystem | Workflow action version bumps |

The `vela-pine` group updates the core Vela chart packages (`@luxalgo/vela`,
`@luxalgo/vela-ui`) and the optional Pine packages (`@luxalgo/vela-pinets`,
`pinets`) together as one review unit; core Vela and Vela UI are pinned to
exact stable versions (`0.11.7` / `0.4.7` at ticket 34) and the optional AGPL
PineTS add-on remains a separately packaged image/profile with its own
lockfile/SBOM. The core workspace lockfile and release image must stay free of
`pinets` and `@luxalgo/vela-pinets` (enforced by `pnpm license-boundary`, which
also checks that Vela attribution/NOTICE/LICENSE files are shipped).

## Merge, auto-merge and red-CI policy

1. **Newest stable only**: Dependabot PRs update to the latest stable version
   and include the regenerated `pnpm-lock.yaml`; no prerelease or arbitrary
   range widening without review.
2. **Green required**: all required checks (`typecheck`, `lint`, `test`,
   `build`, `secret-scan`) and the additional CI gates (`compose-smoke`,
   `e2e`, bundle budget and license boundary in `build`) must pass. Never
   merge a red dependency PR and never bypass the `main` ruleset.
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
   `pnpm-lock.yaml` (frozen install in CI/Docker), pinned Node/pnpm/tooling
   versions and the immutable GHCR image digest. After a dependency update
   lands, the next release publishes a new SemVer tag/digest; old images are
   never overwritten. The release workflow uses lockfile-frozen installs and
   SBOM/Cosign artifacts for the exact image.

## Review notes

- Check changelogs/breaking changes for Vela/Pine updates and verify core
  bundle budgets (shell + Market Pulse ≤300 kB; lazy Chart route ≤650 kB;
  browser Pine chunk separate ≤600 kB). `pnpm bundle-budget` enforces the shell
  ≤300 kB and lazy Chart route ≤650 kB budgets and rejects chart chunks
  preloaded by `index.html`.
- Confirm `pnpm license-boundary` still passes after every dependency change.
- Dependency changes never introduce local secrets, provider payloads or
  committed build artifacts; the deterministic secret scan remains blocking.
