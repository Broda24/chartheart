# GitHub repository hardening runbook

Status: applied live on `Broda24/chartheart` (public since 2026-12-25). The
protected `release` environment exists with custom deployment tag policy `v*`,
and the read-only verifier passes **18/18** with `--expect-visibility public`
(17/17 before Ticket 28 added the `release-environment` check). CI and CodeQL
runs are green, including the CodeQL fixes in PR #7, the release verification
fix in PR #13 and the M1 CodeQL fixes in PR #15. `v0.2.0` (M1 Market Pulse) is
published from tag `v0.2.0` on `ebf0301`; `v0.1.0` (M0) remains published from
tag `v0.1.0` on `aa5d9fc`. See the live activation record below and
[`docs/releases/v0.2.0.md`](../releases/v0.2.0.md) /
[`docs/releases/v0.1.0.md`](../releases/v0.1.0.md). Re-run the verifier after
any repository settings change. The checklist below remains the procedure for
new deployments or re-verification.

The repository is intended to be public, read-only for everyone except the
Operator: only the Operator can create issues and pull requests, push, merge
or change settings. External users may fork and read, but cannot open issues or
PRs and cannot run workflows without approval.

## Baseline requirements

| Area | Required setting | How to verify |
| --- | --- | --- |
| Issues | Enabled, creation restricted to collaborators only | GraphQL `repository.issueCreationPolicy == COLLABORATORS_ONLY` (verifier) |
| Pull requests | Enabled, `pull_request_creation_policy: collaborators_only` | REST repository metadata + GraphQL (verifier) |
| Other features | Wiki, Discussions and Projects disabled | REST repository metadata (verifier) |
| Default branch | `main` protected by an active ruleset | Rulesets API (verifier) |
| Main protection | Deletion + non-fast-forward (force-push) blocked, changes require a pull request, required status checks present, no bypass actors | Rulesets API (verifier) |
| Required checks | `typecheck`, `lint`, `test`, `build`, `secret-scan` | Rulesets API (verifier) |
| Access | Only the Operator (repo owner) has access; no other collaborators or write-capable bots | Collaborators API (verifier) + manual review |
| Actions token | Default `GITHUB_TOKEN` permissions: read-only repository contents; `can_approve_pull_request_reviews: false` | Actions workflow permissions API (verifier) |
| Fork workflows | Require approval for all external contributors | Fork PR contributor approval API (verifier) |
| Runners | GitHub-hosted runners only; zero repository self-hosted runners | Runners API (verifier) + org/enterprise check |
| Workflow triggers | No `pull_request_target`; no self-hosted labels; top-level read-only `permissions`; no write permissions in CI workflows; writes only in `.github/workflows/release.yml` under the protected `release` environment | Static workflow check (verifier) + manual review |
| Release environment | Protected environment `release` exists with custom deployment branch policy restricted to tag pattern `v*`; tag-only release workflow uses it for publishing/signing/release jobs | Environments API + deployment branch policies (verifier) |
| Secret scanning | Secret scanning enabled with push protection enabled | Repository metadata `security_and_analysis` (verifier) |
| Dependabot | Dependabot alerts enabled and Dependabot security updates enabled | Vulnerability-alerts + automated-security-fixes APIs (verifier) |
| Code scanning | CodeQL default setup configured | Code scanning default-setup API (verifier) |
| Account | Operator has 2FA enabled; signed commits recommended | GitHub account settings (manual) |

## Apply checklist (after the GitHub repository exists)

Set `REPO=OWNER/REPO` in your shell. All commands are examples to run manually
after authenticating with `gh auth login`. The live repository is
`REPO=Broda24/chartheart`.

### 1. Create repository and push

Create the GitHub repository as **private** for staging, push `main` and
`integration`, and keep it private until the public-release hygiene checklist
passes.

### 2. Repository features and access

UI: **Settings → General → Features**.

- Issues: enabled, dropdown set to **Collaborators only**.
- Pull requests: enabled, dropdown set to **Collaborators only**.
- Wiki, Discussions, Projects: disabled.
- Add no other collaborators. Remove any bot/app installation with write
  access unless explicitly required later for releases.

API for the feature flags and PR policy (the Issues dropdown is UI-only at the
time of writing; the verifier checks it through GraphQL):

```bash
gh api --method PATCH "repos/$REPO" --input - <<'JSON'
{
  "has_issues": true,
  "has_pull_requests": true,
  "pull_request_creation_policy": "collaborators_only",
  "has_wiki": false,
  "has_discussions": false,
  "has_projects": false
}
JSON
```

### 3. Actions permissions

```bash
# Default GITHUB_TOKEN is read-only and cannot approve PR reviews.
gh api --method PUT "repos/$REPO/actions/permissions/workflow" \
  --input - <<'JSON'
{
  "default_workflow_permissions": "read",
  "can_approve_pull_request_reviews": false
}
JSON

# Every external contributor's fork PR workflows require approval.
gh api --method PUT "repos/$REPO/actions/permissions/fork-pr-contributor-approval" \
  --input - <<'JSON'
{"approval_policy": "all_external_contributors"}
JSON

# Ensure repository-level Actions are enabled but no self-hosted runners exist.
gh api "repos/$REPO/actions/runners"
```

Also confirm at the organization level (if the repository is owned by an
organization) that no self-hosted runner groups are shared with this
repository. Never add a self-hosted runner to a public repository.

With a read-only default token, read-only workflow `permissions`, and CI
workflows forbidden from requesting write access, Actions cannot create or
approve pull requests, push commits, or modify repository contents. Keep
workflow files free of `pull_request_target`: it runs with base-repository
context and bypasses fork workflow approval.

### Protected `release` environment and release workflow exception

Release publishing is the only workflow write exception. Configure the
protected GitHub environment `release` and restrict deployments to tags
matching `v*` before pushing the first version tag:

```bash
gh api --method PUT "repos/$REPO/environments/release" --input - <<'JSON'
{
  "deployment_branch_policy": {
    "protected_branches": false,
    "custom_branch_policies": true
  }
}
JSON

gh api --method POST "repos/$REPO/environments/release/deployment-branch-policies" \
  --input - <<'JSON'
{"name": "v*", "type": "tag"}
JSON
```

If a `v*` policy already exists, update/reuse it instead of creating a
duplicate. The verifier requires a `release` environment whose deployment
branch policy is custom and includes a tag rule matching `v*` tags.

`.github/workflows/release.yml` is the only workflow allowed to request write
permissions, with strict limits enforced statically by the verifier:

- triggered only by version tag pushes matching `v*.*.*`;
- top-level `permissions: contents: read`;
- `publish-image` uses `environment: release` with job-level `packages: write`
  and `id-token: write` (plus `contents: read`);
- `verify-install` uses `environment: release` with `contents: read` and
  `packages: read`;
- `github-release` uses `environment: release` with `contents: write`;
- no `write-all`, no `pull_request_target`, no self-hosted runners, runner
  pinned to `ubuntu-latest`, and no secrets beyond `GITHUB_TOKEN`.

The release workflow builds and pushes `ghcr.io/<owner>/chartheart` (lowercase
owner, `linux/amd64`), refuses to overwrite an existing immutable SemVer tag,
attaches OCI labels, generates an SPDX SBOM, signs and verifies the digest with
keyless Cosign via GitHub OIDC, verifies a fresh-runner Compose install from the
published digest, and creates the published GitHub Release with release notes,
digest link and SBOM asset. The external `postgres:17-alpine` image is
pre-pulled before Compose runs with `--pull never`. The first live v0.1.0 run
(`51783063318`) failed `verify-install` before this pre-pull was added; PR #13
fixed the workflow and is active for future tag releases. The GHCR `chartheart`
package visibility was switched to **public** after the first publish and
anonymous fresh-runner pulls are confirmed (release run `51783063318` and
clean-host verification run `51784929357`); keep anonymous pull working for
clean hosts or configure registry credentials in Arcane/host Docker login for
private mirrors. See [`docs/operations/release-install.md`](release-install.md).

A separate read-only manual workflow,
[`.github/workflows/verify-release.yml`](../../.github/workflows/verify-release.yml), can
re-run the same fresh-runner clean-install verification against any already
published immutable digest:

```bash
gh workflow run verify-release.yml \
  -f image_ref=ghcr.io/broda24/chartheart@sha256:<64 lowercase hex digest>
```

It is `workflow_dispatch` only, validates the input strictly to
`ghcr.io/broda24/chartheart@sha256:<64 lowercase hex>` via environment
variables (no shell interpolation), has only `contents: read` permissions at
workflow and job level, uses no secrets, runs only on `ubuntu-latest`
GitHub-hosted runners, checks out `main`, pulls the core digest and
`postgres:17-alpine`, runs the Compose release stack with `--pull never` and
tears it down. It cannot publish, tag, push or modify repository
contents/releases; keep all write-capable release publishing in the tag-only
`release.yml` under the protected `release` environment.

### 4. Protect `main` with a ruleset

The CI workflow job names are `typecheck`, `lint`, `test`, `build` and
`secret-scan`; these are the required status check contexts.

Create an active branch ruleset for `main` with no bypass actors:

```bash
gh api --method POST "repos/$REPO/rulesets" --input - <<'JSON'
{
  "name": "protect-main",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": [],
  "conditions": {
    "ref_name": {
      "include": ["refs/heads/main"],
      "exclude": []
    }
  },
  "rules": [
    {"type": "deletion"},
    {"type": "non_fast_forward"},
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": false
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          {"context": "typecheck"},
          {"context": "lint"},
          {"context": "test"},
          {"context": "build"},
          {"context": "secret-scan"}
        ]
      }
    }
  ]
}
JSON
```

Because the repo has a single Operator, `required_approving_review_count` is 0
so the Operator can merge their own PR after all checks pass. Do not add bypass
actors or admin bypass; the operator's own merges must also pass CI. If a
ruleset or classic branch protection already exists, update it instead of
creating a duplicate. Required status checks match only after CI has run at
least once with those job names; verify the names in the GitHub UI and update
the ruleset if they differ.

Optional recommended hardening: require signed commits in the ruleset after
the Operator has configured commit signing.

### 5. Security and dependency settings

Enable the following in **Settings → Security & analysis** (or via API):

- Secret scanning and push protection.
- Dependabot alerts and Dependabot security updates.
- Code scanning: CodeQL default setup for JavaScript/TypeScript.

API examples:

```bash
# Secret scanning + push protection (requires admin access).
gh api --method PATCH "repos/$REPO" --input - <<'JSON'
{
  "security_and_analysis": {
    "secret_scanning": {"status": "enabled"},
    "secret_scanning_push_protection": {"status": "enabled"},
    "secret_scanning_non_provider_patterns": {"status": "enabled"}
  }
}
JSON

# Dependabot alerts and security updates.
gh api --method PUT "repos/$REPO/vulnerability-alerts"
gh api --method PUT "repos/$REPO/automated-security-fixes"

# CodeQL default setup for JavaScript/TypeScript.
gh api --method PATCH "repos/$REPO/code-scanning/default-setup" --input - <<'JSON'
{
  "state": "configured",
  "query_suite": "default",
  "languages": ["javascript-typescript"]
}
JSON
```

Private-staging note: on a private free-plan repository, branch rulesets,
fork-workflow approval, secret scanning/push protection and code scanning are
not available (GitHub returns Pro/entitlement errors). Complete the local
public-release hygiene audit and push while private, switch to public, then
enable rulesets, fork approval, secret scanning, push protection and CodeQL
immediately before announcing the repository, and verify with
`--expect-visibility public`. On the live repository the optional
non-provider-pattern and validity-check features remain disabled.

Version updates are configured in `.github/dependabot.yml` (grouped weekly npm
and GitHub Actions updates). Auto-merge is not enabled by this ticket; if
enabled later, do it through GitHub's native auto-merge with the required
checks above so red CI blocks every merge. The Operator merges dependency PRs
manually until then.

### 6. Verify

Run from the repository checkout with an authenticated `gh` session that can
read repository administration settings:

```bash
node scripts/verify-github-hardening.mjs \
  --repo OWNER/REPO \
  --expect-visibility private
```

After the public switch, run it again with `--expect-visibility public`. Use
`--operator LOGIN` if the Operator login differs from the repository owner.
The script is read-only and exits non-zero if any check fails or errors. It
checks:

- `repo-features`, `default-branch-main`, `repository-visibility` (when requested)
- `issue-creation-collaborators-only`, `pr-creation-collaborators-only`
- `only-operator-has-access`
- `actions-default-token-read-only`, `actions-cannot-approve-prs`
- `fork-workflow-approval-all-external`
- `no-self-hosted-runners`
- `main-ruleset` (active ruleset covering `main`, rules, required checks, bypass actors)
- `secret-scanning`, `secret-scanning-push-protection`
- `dependabot-alerts`, `dependabot-security-updates`
- `code-scanning-default-setup`
- `release-environment` (environment `release` exists with custom tag policy
  restricted to `v*` tags)
- `workflow-safety` (static scan of `.github/workflows` in the current
  checkout, including the release workflow write/trigger/environment rules)

The verifier is covered locally against synthetic `gh` fixtures
(`tests/github-hardening.test.ts`). Against the live repository
`Broda24/chartheart` it passed 17/17 checks on 2026-12-25 with
`--expect-visibility public` before the `release-environment` check was added,
and **18/18** after the protected `release` environment was created with custom
tag policy `v*`.

## Live activation record (2026-12-25)

- [x] GitHub repository `Broda24/chartheart` created (private staging first) and `main`/`integration` pushed.
- [x] Issues creation set to Collaborators only and PR creation policy `collaborators_only`; keep Pull requests enabled because disabling the feature also blocks merges to protected `main`.
- [x] Wiki, Discussions, Projects disabled; only `Broda24` has access.
- [x] Actions workflow token read-only; PR approval disabled; fork approval `all_external_contributors`; zero self-hosted runners.
- [x] Active `main` ruleset `protect-main` with deletion/non-fast-forward/PR/required checks, no bypass actors.
- [x] Secret scanning + push protection, Dependabot alerts/security updates, CodeQL default setup enabled.
- [x] `node scripts/verify-github-hardening.mjs --repo Broda24/chartheart --expect-visibility private` passed 12 checks on the private staging repo; the remaining protections were unavailable on the free private plan.
- [x] Public release hygiene: local audit and secret scan passed, visibility switched to public, and `--expect-visibility public` passed 17/17.
- [x] CI passed on push, pull request and merge to `main`; CodeQL analysis passed on `main`.
- [x] Ticket 28 protected release environment `release` created with custom deployment tag policy `v*`; verifier passes **18/18** with `--expect-visibility public`.
- [x] PR #7 (M0 tickets 24–28 plus CodeQL fixes for auth rate limiting and linear trailing-slash trimming) merged to `main` at `aa5d9fc`; tag `v0.1.0` created on that commit; CI and CodeQL green.
- [x] Release workflow run `51783063318`: `validate-release` passed; `publish-ghcr-image` passed with digest `sha256:954c325a54034e8bd7a97bfef147f0e1a7ae358fa6181a298f6e1a95c7f7e5a6`, tags `ghcr.io/broda24/chartheart:0.1.0`, `:sha-aa5d9fc` and `:latest`, SPDX-2.3 SBOM `chartheart-0.1.0.spdx.json` (287 packages, artifact `release-sbom`), keyless Cosign signed and verified, and public anonymous GHCR pull succeeded. Initial `verify-install` failed because `postgres:17-alpine` was not pre-pulled under `--pull never`; `publish-github-release` was skipped.
- [x] PR #13 merged to `main` at `29212dc` (commit `de04cb4` on `integration`): release workflow pre-pulls `postgres:17-alpine` prior to `--pull never`; read-only manual `.github/workflows/verify-release.yml` added; tests updated.
- [x] Clean-host verification after the fix: manual read-only workflow run `51784929357` on `main` (`verify-release.yml`) verified the published digest on a fresh GitHub-hosted runner with anonymous pull, release Compose stack (`--pull never`), health, auth, vault, Market Pulse, migrations, worker and caps: **PASS**.
- [x] GitHub Release `v0.1.0` published by the Operator at https://github.com/Broda24/chartheart/releases/tag/v0.1.0 with release notes, digest link and SBOM asset `chartheart-0.1.0.spdx.json`; future tag releases run the corrected release workflow end-to-end.
- [x] PR #15 (M1 Market Pulse, tickets 29–33) merged to `main` at `ebf0301` with CI and CodeQL green (including fixes for CodeQL polynomial regex/double-unescape alerts and E2E/compose fixture stability); tag `v0.2.0` created on that commit.
- [x] Release workflow run `51802854978` (tag `v0.2.0`) passed `validate-release`, `publish-ghcr-image` (digest `sha256:c9b5a377348f51aa3434c66614bd15cfba28185e51afba72f1fcb10450a3576d`, tags `ghcr.io/broda24/chartheart:0.2.0`, `:sha-ebf0301`, `:latest`, SPDX-2.3 SBOM `chartheart-0.2.0.spdx.json` with 287 packages, keyless Cosign signed/verified, anonymous GHCR pull), `verify-release-install` (corrected end-to-end clean-host `--pull never` PASS) and `publish-github-release`; [GitHub Release v0.2.0](https://github.com/Broda24/chartheart/releases/tag/v0.2.0) published with notes, digest link and SBOM asset.
- [x] Live hardening verifier re-run on 2026-12-25 after v0.2.0: **18 passed, 0 failed, 0 errors** with `--expect-visibility public`.
