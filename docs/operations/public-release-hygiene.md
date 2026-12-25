# Public-release hygiene runbook

The Chartheart repository will become public. Git history is permanent once
pushed, so the repository must be safe from the very first commit: no secrets,
real credentials, personal paths, private notes or local environment data may
enter history. This runbook describes how to audit a checkout, verify the
repository while it is still private, and only then switch visibility to
public.

## Never commit

- Real `.env` files, secrets, API keys, tokens, passwords, private key files,
  certificates or vault master keys. Only `.env.example`-style placeholders.
- Local planning and agent state: `.scratch/`, `.opencode/`, `AGENTS.md`,
  `docs/agents/` (all ignored).
- Personal home-directory paths, usernames, e-mail accounts, internal hostnames
  or private infrastructure addresses in code, docs, fixtures, commit messages
  or screenshots.
- Local databases, backups, core dumps, logs, coverage, `node_modules/` or build
  outputs (all ignored).
- Real provider payloads or account identifiers in fixtures or CI logs; use
  synthetic fixtures only.

## 1. Local pre-push audit

Run from the repository root before the first push or any public release:

```bash
git status --short --branch
git ls-files

# Confirm ignored local/private files are not tracked:
git ls-files | grep -E '^(\.scratch|\.opencode|AGENTS\.md|docs/agents)/' || true
git ls-files | grep -Ei '(^|/)(\.env(\..*)?|.*\.(pem|key|p12|pfx)|id_rsa|id_ed25519|\.npmrc)$' || true
```

The second grep should only show `.env.example` if it matches the `.env.*`
pattern; no other environment or key file may be tracked.

Review history and content:

```bash
# Inspect every commit and changed path (small history at first push):
git log --all --stat

# Search history for suspicious local paths or private markers:
git log --all -p | grep -nE '(/home/|/Users/|C:\\\\|BEGIN .*PRIVATE KEY)' || true

# Run the deterministic secret scan on tracked/staged files:
pnpm secret-scan

# Optionally run an additional established scanner if installed locally
# (gitleaks/trufflehog are optional; CI only depends on the local scanner).
```

Run all local quality gates with a clean install:

```bash
pnpm install --frozen-lockfile
pnpm verify
```

If any real credential or private datum is found **before the first push**,
remove it from the working tree and, if already committed locally, rewrite the
local history (for example with `git filter-repo`) or recreate the affected
commits before pushing. Always rotate any real credential that was ever written
to disk or committed, even if it was never pushed.

## 2. Private staging verification on GitHub

1. Create the GitHub repository as **private**. Push `main` and `integration`.
2. Apply the [GitHub hardening runbook](github-hardening.md) checklist and run:
   ```bash
   node scripts/verify-github-hardening.mjs --repo OWNER/REPO --expect-visibility private
   ```
3. Trigger CI on a pull request and confirm all five required checks
   (`typecheck`, `lint`, `test`, `build`, `secret-scan`) appear with those exact
   names and pass. Inspect workflow logs and artifacts to confirm no secrets,
   tokens or private payloads are printed.
4. Verify the ruleset blocks direct pushes/force-pushes/deletions on `main` and
   that a failing check blocks merging. Use a throwaway branch for testing.
5. Confirm from a logged-out browser (or a non-collaborator account) that:
   - Issues and pull requests cannot be created by non-collaborators.
   - Wiki and Discussions are absent/disabled.
   - Fork workflow runs require maintainer approval.
6. Confirm Dependabot alerts/security updates and any available security
   scanning features are enabled. On a private free-plan repo, rulesets,
   fork-workflow approval, secret scanning/push protection and Code scanning are
   unavailable; note the gap, complete the local audit while private, and enable
   these protections immediately after switching to public before announcing
   the repository.
7. Verify the Operator account has 2FA enabled and no unexpected collaborators,
   deploy keys, webhooks, GitHub Apps or personal access tokens have access.
8. Re-run `pnpm verify` on the exact commit to be public and check
   `git status --short --branch` is clean.

## 3. Switch to public

Only switch visibility when the local audits are complete and the private
staging checklist above is complete, except for protections unavailable on a
free private plan that are enabled immediately after the switch.

Live record: `Broda24/chartheart` passed the local audit and secret scan,
switched to public on 2026-12-25, and passed the verifier 17/17 with
`--expect-visibility public` (later **18/18** after the protected `release`
environment for Ticket 28 was configured; see the
[GitHub hardening runbook](github-hardening.md)).

1. Change repository visibility to public.
2. Immediately enable/verify secret scanning + push protection and Code
   scanning default setup (if not already active on the private repo).
3. Re-run the verifier expecting public visibility:
   ```bash
   node scripts/verify-github-hardening.mjs --repo OWNER/REPO --expect-visibility public
   ```
4. Re-check the collaborators-only Issues/PR settings and protected `main`
   ruleset after the visibility change (confirm they did not reset).
5. Check from a logged-out browser that the code is readable but issues/PR
   creation is restricted to collaborators.
6. Record the verifier output and completion date in the ticket/release notes.

If a leak is discovered **after** publication, treat the credential as
compromised and rotate/revoke it immediately first; rewriting public history is
not a substitute for rotation.

## 4. Ongoing hygiene

- Every pull request and push runs typecheck, lint, tests, build, bundle-budget, license-boundary and the local secret scan. Never disable the `secret-scan` check or push protection.
- Never use `pull_request_target` or self-hosted runners; keep workflow token permissions read-only by default. Write permissions are allowed only in the tag-only `.github/workflows/release.yml` under the protected `release` environment restricted to tags `v*`.
- Review Dependabot PRs and merge only when all CI gates are green; see [`docs/operations/dependency-updates.md`](dependency-updates.md).
- Re-run the GitHub hardening verifier after any repository settings change or
  release milestone.
- Keep `.gitignore`, `.env.example`, CI rules and this runbook up to date as
  deployment assets are added.
