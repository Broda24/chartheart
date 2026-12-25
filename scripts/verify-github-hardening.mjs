#!/usr/bin/env node
/**
 * Read-only verifier for the Chartheart public repository hardening baseline.
 *
 * Usage:
 *   node scripts/verify-github-hardening.mjs --repo OWNER/REPO \
 *     [--operator LOGIN] [--expect-visibility private|public]
 *
 * Requires an authenticated `gh` CLI with read access to the repository's
 * administration settings. Run from a checkout so workflow files can be
 * checked statically as well. Never mutates GitHub state.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

const EXPECTED_CHECKS = ["typecheck", "lint", "test", "build", "secret-scan"];
const REQUIRED_RULES = ["deletion", "non_fast_forward", "pull_request", "required_status_checks"];
const REQUIRED_SECRET_PUSH_PROTECTION = true;

const USAGE = `Usage: node scripts/verify-github-hardening.mjs --repo OWNER/REPO [options]

Options:
  --repo OWNER/REPO                 Repository to verify (required)
  --operator LOGIN                  Expected sole operator login (default: repo owner)
  --expect-visibility private|public
                                    Fail if repository visibility differs
  --help                            Show this help
`;

function parseArgs(argv) {
  const options = {
    repo: null,
    operator: null,
    expectVisibility: null,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--repo") {
      options.repo = argv[index + 1] ?? null;
      index += 1;
    } else if (arg === "--operator") {
      options.operator = argv[index + 1] ?? null;
      index += 1;
    } else if (arg === "--expect-visibility") {
      options.expectVisibility = argv[index + 1] ?? null;
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (options.expectVisibility !== null && !["private", "public"].includes(options.expectVisibility)) {
    throw new Error("--expect-visibility must be 'private' or 'public'");
  }

  return options;
}

function runGh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8" });
  if (result.error) {
    throw new Error(`cannot execute gh: ${result.error.message}`);
  }
  return result;
}

function ghJson(args) {
  const result = runGh(args);
  if (result.status !== 0) {
    const message = (result.stderr || result.stdout || `gh exited ${result.status}`).trim();
    throw new Error(message);
  }
  const text = result.stdout.trim();
  return text === "" ? null : JSON.parse(text);
}

function fetched(fn) {
  try {
    return { ok: true, data: fn() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function matchesPattern(pattern, branchRef, defaultBranch) {
  if (pattern === "~ALL") {
    return true;
  }
  if (pattern === "~DEFAULT_BRANCH") {
    return branchRef === `refs/heads/${defaultBranch}`;
  }
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`).test(branchRef);
}

function rulesetCoversMain(ruleset, defaultBranch) {
  const refName = ruleset.conditions?.ref_name;
  if (refName === undefined) {
    return false;
  }
  const include = Array.isArray(refName.include) ? refName.include : [];
  const exclude = Array.isArray(refName.exclude) ? refName.exclude : [];
  const branchRef = "refs/heads/main";
  const included = include.some((pattern) => matchesPattern(pattern, branchRef, defaultBranch));
  const excluded = exclude.some((pattern) => matchesPattern(pattern, branchRef, defaultBranch));
  return included && !excluded;
}

function checkWorkflowFiles(cwd) {
  const workflowDir = join(cwd, ".github", "workflows");
  const issues = [];

  if (!existsSync(workflowDir)) {
    return ["missing .github/workflows directory"];
  }

  const files = readdirSync(workflowDir).filter((name) => /\.ya?ml$/.test(name));
  if (files.length === 0) {
    return ["no workflow files found in .github/workflows"];
  }

  for (const file of files) {
    const content = readFileSync(join(workflowDir, file), "utf8");
    if (content.includes("pull_request_target")) {
      issues.push(`${file}: pull_request_target trigger is forbidden`);
    }
    if (/\bself-hosted\b/.test(content)) {
      issues.push(`${file}: self-hosted runners are forbidden on a public repository`);
    }
    if (!/^permissions:\s*$/m.test(content)) {
      issues.push(`${file}: must declare top-level read-only permissions`);
    }
    if (!/^\s+contents:\s*read\s*$/m.test(content)) {
      issues.push(`${file}: must grant only contents: read`);
    }
    if (/permissions:\s*write-all/.test(content) || /^\s+[a-z-]+:\s*write\s*$/m.test(content)) {
      issues.push(`${file}: write permissions are not allowed in default CI workflows`);
    }
  }

  return issues;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }

  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  if (options.repo === null || !/^[^/\s]+\/[^/\s]+$/.test(options.repo)) {
    process.stderr.write(`--repo OWNER/REPO is required.\n${USAGE}`);
    return 2;
  }

  const [owner, name] = options.repo.split("/");
  const repoPath = `repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

  const data = {
    repo: fetched(() => ghJson(["api", repoPath])),
    workflowPermissions: fetched(() =>
      ghJson(["api", `${repoPath}/actions/permissions/workflow`]),
    ),
    forkApproval: fetched(() =>
      ghJson(["api", `${repoPath}/actions/permissions/fork-pr-contributor-approval`]),
    ),
    runners: fetched(() => ghJson(["api", `${repoPath}/actions/runners?per_page=100`])),
    collaborators: fetched(() =>
      ghJson(["api", `${repoPath}/collaborators?affiliation=direct&per_page=100`]),
    ),
    rulesets: fetched(() => ghJson(["api", `${repoPath}/rulesets?per_page=100`])),
    policies: fetched(() => {
      const query =
        "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { issueCreationPolicy pullRequestCreationPolicy } }";
      return ghJson([
        "api",
        "graphql",
        "-f",
        `query=${query}`,
        "-F",
        `owner=${owner}`,
        "-F",
        `name=${name}`,
      ]);
    }),
    vulnerabilityAlerts: fetched(() => ghJson(["api", `${repoPath}/vulnerability-alerts`])),
    automatedSecurityFixes: fetched(() =>
      ghJson(["api", `${repoPath}/automated-security-fixes`]),
    ),
    codeScanning: fetched(() => ghJson(["api", `${repoPath}/code-scanning/default-setup`])),
  };

  const checks = [];
  const add = (id, passed, detail) => {
    checks.push({ id, status: passed ? "pass" : "fail", detail });
  };
  const addError = (id, detail) => {
    checks.push({ id, status: "error", detail });
  };

  const repo = data.repo.ok ? data.repo.data : null;
  const policies =
    data.policies.ok && data.policies.data !== null
      ? data.policies.data?.data?.repository
      : null;

  if (repo === null) {
    addError("repo-features", `unable to read repository: ${data.repo.error}`);
    addError("default-branch-main", `unable to read repository: ${data.repo.error}`);
  } else {
    const mismatches = [];
    if (repo.has_issues !== true) mismatches.push("Issues must be enabled");
    if (repo.has_pull_requests !== true) mismatches.push("Pull requests must be enabled");
    if (repo.has_wiki !== false) mismatches.push("Wiki must be disabled");
    if (repo.has_discussions !== false) mismatches.push("Discussions must be disabled");
    if (repo.has_projects !== false) mismatches.push("Projects must be disabled");
    add(
      "repo-features",
      mismatches.length === 0,
      mismatches.length === 0
        ? "Issues/PR enabled; Wiki/Discussions/Projects disabled"
        : mismatches.join("; "),
    );
    add(
      "default-branch-main",
      repo.default_branch === "main",
      `default_branch=${String(repo.default_branch)}`,
    );
  }

  if (options.expectVisibility !== null) {
    if (repo === null) {
      addError("repository-visibility", `unable to read repository: ${data.repo.error}`);
    } else {
      const actual = repo.visibility ?? (repo.private === true ? "private" : "public");
      add(
        "repository-visibility",
        actual === options.expectVisibility,
        `expected ${options.expectVisibility}, got ${String(actual)}`,
      );
    }
  }

  if (policies === null) {
    add("issue-creation-collaborators-only", false, `unable to read issueCreationPolicy: ${data.policies.error}`);
  } else {
    const issuePolicy = policies.issueCreationPolicy;
    add(
      "issue-creation-collaborators-only",
      issuePolicy === "COLLABORATORS_ONLY",
      `issueCreationPolicy=${String(issuePolicy)}`,
    );
  }

  if (repo === null) {
    addError("pr-creation-collaborators-only", `unable to read repository: ${data.repo.error}`);
  } else {
    const restPolicy = repo.pull_request_creation_policy;
    const graphqlPolicy = policies?.pullRequestCreationPolicy;
    const effectivePolicy =
      restPolicy !== undefined
        ? restPolicy
        : graphqlPolicy === "COLLABORATORS_ONLY"
          ? "collaborators_only"
          : graphqlPolicy;
    add(
      "pr-creation-collaborators-only",
      effectivePolicy === "collaborators_only",
      `pull_request_creation_policy=${String(effectivePolicy)}`,
    );
  }

  if (!data.collaborators.ok) {
    addError("only-operator-has-access", `unable to read collaborators: ${data.collaborators.error}`);
  } else {
    const operator = options.operator ?? repo?.owner?.login ?? owner;
    const ownerLogin = repo?.owner?.login ?? owner;
    const allowed = new Set([String(operator).toLowerCase(), String(ownerLogin).toLowerCase()]);
    const collaborators = Array.isArray(data.collaborators.data) ? data.collaborators.data : [];
    const unexpected = collaborators.filter(
      (collaborator) => !allowed.has(String(collaborator.login).toLowerCase()),
    );
    add(
      "only-operator-has-access",
      unexpected.length === 0,
      unexpected.length === 0
        ? `only ${operator} has repository access`
        : `unexpected collaborators: ${unexpected.map((collaborator) => collaborator.login).join(", ")}`,
    );
  }

  if (!data.workflowPermissions.ok || data.workflowPermissions.data === null) {
    addError(
      "actions-default-token-read-only",
      `unable to read workflow permissions: ${data.workflowPermissions.error ?? "empty response"}`,
    );
    addError(
      "actions-cannot-approve-prs",
      `unable to read workflow permissions: ${data.workflowPermissions.error ?? "empty response"}`,
    );
  } else {
    const permissions = data.workflowPermissions.data;
    add(
      "actions-default-token-read-only",
      permissions.default_workflow_permissions === "read",
      `default_workflow_permissions=${String(permissions.default_workflow_permissions)}`,
    );
    add(
      "actions-cannot-approve-prs",
      permissions.can_approve_pull_request_reviews === false,
      `can_approve_pull_request_reviews=${String(permissions.can_approve_pull_request_reviews)}`,
    );
  }

  if (!data.forkApproval.ok || data.forkApproval.data === null) {
    addError(
      "fork-workflow-approval-all-external",
      `unable to read fork approval policy: ${data.forkApproval.error ?? "empty response"}`,
    );
  } else {
    add(
      "fork-workflow-approval-all-external",
      data.forkApproval.data.approval_policy === "all_external_contributors",
      `approval_policy=${String(data.forkApproval.data.approval_policy)}`,
    );
  }

  if (!data.runners.ok || data.runners.data === null) {
    addError("no-self-hosted-runners", `unable to read runners: ${data.runners.error ?? "empty response"}`);
  } else {
    const total = data.runners.data.total_count;
    const listed = Array.isArray(data.runners.data.runners) ? data.runners.data.runners.length : 0;
    add(
      "no-self-hosted-runners",
      total === 0 && listed === 0,
      `repository self-hosted runners=${String(total ?? listed)}`,
    );
  }

  if (!data.rulesets.ok) {
    addError("main-ruleset", `unable to list rulesets: ${data.rulesets.error}`);
  } else {
    const rulesetSummaries = Array.isArray(data.rulesets.data) ? data.rulesets.data : [];
    const branchRulesets = rulesetSummaries.filter((ruleset) => ruleset.target === "branch");
    const details = [];
    const fetchErrors = [];

    for (const summary of branchRulesets) {
      const detail = fetched(() => ghJson(["api", `${repoPath}/rulesets/${summary.id}`]));
      if (detail.ok) {
        details.push(detail.data);
      } else {
        fetchErrors.push(`ruleset ${summary.id}: ${detail.error}`);
      }
    }

    const defaultBranch = repo?.default_branch ?? "main";
    const covering = details.filter(
      (ruleset) =>
        ruleset.enforcement === "active" && rulesetCoversMain(ruleset, defaultBranch),
    );

    if (fetchErrors.length > 0) {
      addError("main-ruleset", `unable to read ruleset details: ${fetchErrors.join("; ")}`);
    } else if (covering.length === 0) {
      add(
        "main-ruleset",
        false,
        "no active ruleset covers refs/heads/main",
      );
    } else {
      const issues = [];
      const ruleTypes = new Set();
      const requiredChecks = new Set();
      const bypassActors = [];

      for (const ruleset of covering) {
        for (const rule of ruleset.rules ?? []) {
          ruleTypes.add(rule.type);
          if (rule.type === "required_status_checks") {
            for (const check of rule.parameters?.required_status_checks ?? []) {
              requiredChecks.add(check.context);
            }
          }
        }
        bypassActors.push(...(ruleset.bypass_actors ?? []));
      }

      for (const requiredRule of REQUIRED_RULES) {
        if (!ruleTypes.has(requiredRule)) {
          issues.push(`missing rule ${requiredRule}`);
        }
      }
      const missingChecks = EXPECTED_CHECKS.filter((check) => !requiredChecks.has(check));
      if (missingChecks.length > 0) {
        issues.push(`missing required checks: ${missingChecks.join(", ")}`);
      }
      if (bypassActors.length > 0) {
        issues.push(`bypass actors configured: ${bypassActors.length}`);
      }

      add(
        "main-ruleset",
        issues.length === 0,
        issues.length === 0
          ? `active rulesets on main: ${covering.map((ruleset) => ruleset.name).join(", ")}; required checks present; no bypass actors`
          : issues.join("; "),
      );
    }
  }

  if (repo === null) {
    addError("secret-scanning", `unable to read repository: ${data.repo.error}`);
    addError("secret-scanning-push-protection", `unable to read repository: ${data.repo.error}`);
  } else {
    const security = repo.security_and_analysis;
    const secretScanning = security?.secret_scanning?.status;
    add(
      "secret-scanning",
      secretScanning === "enabled",
      `secret_scanning=${String(secretScanning)}`,
    );
    if (REQUIRED_SECRET_PUSH_PROTECTION) {
      const pushProtection = security?.secret_scanning_push_protection?.status;
      add(
        "secret-scanning-push-protection",
        pushProtection === "enabled",
        `secret_scanning_push_protection=${String(pushProtection)}`,
      );
    }
  }

  if (data.vulnerabilityAlerts.ok) {
    add("dependabot-alerts", true, "vulnerability alerts enabled");
  } else if (/404|Not Found/i.test(data.vulnerabilityAlerts.error)) {
    add("dependabot-alerts", false, "Dependabot alerts are disabled");
  } else {
    addError("dependabot-alerts", `unable to verify alerts: ${data.vulnerabilityAlerts.error}`);
  }

  if (!data.automatedSecurityFixes.ok || data.automatedSecurityFixes.data === null) {
    addError(
      "dependabot-security-updates",
      `unable to read Dependabot security updates: ${data.automatedSecurityFixes.error ?? "empty response"}`,
    );
  } else {
    const fixes = data.automatedSecurityFixes.data;
    add(
      "dependabot-security-updates",
      fixes.enabled === true && fixes.paused !== true,
      `enabled=${String(fixes.enabled)}, paused=${String(fixes.paused)}`,
    );
  }

  if (!data.codeScanning.ok || data.codeScanning.data === null) {
    addError(
      "code-scanning-default-setup",
      `unable to read code scanning default setup: ${data.codeScanning.error ?? "empty response"}`,
    );
  } else {
    const state = data.codeScanning.data.state;
    add(
      "code-scanning-default-setup",
      state === "configured",
      `code scanning default setup state=${String(state)}`,
    );
  }

  const workflowIssues = checkWorkflowFiles(process.cwd());
  add(
    "workflow-safety",
    workflowIssues.length === 0,
    workflowIssues.length === 0
      ? "workflows: no pull_request_target, no self-hosted runners, read-only permissions"
      : workflowIssues.join("; "),
  );

  process.stdout.write(`GitHub hardening verification for ${options.repo}\n`);
  for (const check of checks) {
    const label = check.status === "pass" ? "PASS" : check.status === "error" ? "ERROR" : "FAIL";
    process.stdout.write(`${label.padEnd(5)} ${check.id} - ${check.detail}\n`);
  }

  const passed = checks.filter((check) => check.status === "pass").length;
  const failed = checks.filter((check) => check.status === "fail").length;
  const errors = checks.filter((check) => check.status === "error").length;
  process.stdout.write(`Result: ${passed} passed, ${failed} failed, ${errors} errors.\n`);

  return failed === 0 && errors === 0 ? 0 : 1;
}

process.exitCode = main();
