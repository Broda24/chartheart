# GitHub repository hardening runbook

Status: runbook ready; **live GitHub settings are pending** because this
checkout has no remote repository yet. Apply this checklist immediately after
creating the GitHub repository, before working with real data or publishing.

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
| Workflow triggers | No `pull_request_target`; no self-hosted labels; top-level read-only `permissions`; no write permissions in CI workflows | Static workflow check (verifier) + manual review |
| Secret scanning | Secret scanning enabled with push protection enabled | Repository metadata `security_and_analysis` (verifier) |
| Dependabot | Dependabot alerts enabled and Dependabot security updates enabled | Vulnerability-alerts + automated-security-fixes APIs (verifier) |
| Code scanning | CodeQL default setup configured | Code scanning default-setup API (verifier) |
| Account | Operator has 2FA enabled; signed commits recommended | GitHub account settings (manual) |

## Apply checklist (after the GitHub repository exists)

Set `REPO=OWNER/REPO` in your shell. All commands are examples to run manually
after authenticating with `gh auth login`; this ticket did not run them because
there is no remote yet.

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

Release publishing later must use a protected GitHub environment with
environment-scoped secrets (dedicated release ticket), not broad workflow
permissions.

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

Entitlement note for private staging: on a private repository, secret
scanning/push protection and code scanning can require GitHub Secret
Protection/Code Security entitlements, while they are free on public
repositories. Enable everything the private staging repo allows, run the
manual checklist, and enable/verify the remaining security features immediately
when switching to public. The verifier must pass fully on the public repo.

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
- `workflow-safety` (static scan of `.github/workflows` in the current checkout)

The verifier was tested locally against synthetic `gh` fixtures
(`tests/github-hardening.test.ts`). It has not been executed against a live
GitHub repository yet; record the output when the remote is created.

## Live activation checklist (pending)

- [ ] GitHub repository created (private staging first) and `main`/`integration` pushed.
- [ ] Issues creation set to Collaborators only (UI) and PR creation policy `collaborators_only`.
- [ ] Wiki, Discussions, Projects disabled; no extra collaborators.
- [ ] Actions workflow token read-only; PR approval disabled; fork approval `all_external_contributors`; zero self-hosted runners.
- [ ] Active `main` ruleset with deletion/non-fast-forward/PR/required checks, no bypass actors.
- [ ] Secret scanning + push protection, Dependabot alerts/security updates, CodeQL default setup enabled.
- [ ] `node scripts/verify-github-hardening.mjs --repo OWNER/REPO --expect-visibility private` passes during staging.
- [ ] Public release hygiene runbook completed and visibility switched to public.
- [ ] Verifier re-run with `--expect-visibility public` and attached to the ticket.
