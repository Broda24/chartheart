import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const verifierPath = join(repoRoot, "scripts", "verify-github-hardening.mjs");
const tempDirs: string[] = [];

const fakeGhSource = `#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const fixtures = process.env.FAKE_GH_DIR;
const args = process.argv.slice(2);
if (args[0] !== "api") {
  process.stderr.write("unexpected gh invocation\\n");
  process.exit(2);
}
const target = (args[1] ?? "").replace(/^\\//, "");
if (target === "graphql") {
  process.stdout.write(readFileSync(join(fixtures, "graphql.json"), "utf8"));
  process.exit(0);
}
const route = target.split("?")[0];
const files = {
  "repos/acme/chartheart": "repo.json",
  "repos/acme/chartheart/actions/permissions/workflow": "workflow.json",
  "repos/acme/chartheart/actions/permissions/fork-pr-contributor-approval": "fork.json",
  "repos/acme/chartheart/actions/runners": "runners.json",
  "repos/acme/chartheart/rulesets": "rulesets.json",
  "repos/acme/chartheart/rulesets/42": "ruleset.json",
  "repos/acme/chartheart/collaborators": "collaborators.json",
  "repos/acme/chartheart/automated-security-fixes": "automated-security-fixes.json",
  "repos/acme/chartheart/code-scanning/default-setup": "code-scanning.json",
  "repos/acme/chartheart/environments/release": "environment.json",
  "repos/acme/chartheart/environments/release/deployment-branch-policies": "environment-branch-policies.json",
};
if (route === "repos/acme/chartheart/vulnerability-alerts") {
  process.exit(0);
}
const file = files[route];
if (file === undefined) {
  process.stderr.write("gh: Not Found (HTTP 404)\\n");
  process.exit(1);
}
if (!existsSync(join(fixtures, file))) {
  process.stderr.write("gh: Not Found (HTTP 404)\\n");
  process.exit(1);
}
process.stdout.write(readFileSync(join(fixtures, file), "utf8"));
`;

function setFixture(dir: string, name: string, value: unknown): void {
  writeFileSync(join(dir, name), JSON.stringify(value, null, 2), "utf8");
}

function baseRepo() {
  return {
    full_name: "acme/chartheart",
    owner: { login: "operator" },
    private: false,
    visibility: "public",
    default_branch: "main",
    has_issues: true,
    has_pull_requests: true,
    pull_request_creation_policy: "collaborators_only",
    has_wiki: false,
    has_discussions: false,
    has_projects: false,
    security_and_analysis: {
      secret_scanning: { status: "enabled" },
      secret_scanning_push_protection: { status: "enabled" },
    },
  };
}

function baseRuleset() {
  return {
    id: 42,
    name: "main-protection",
    target: "branch",
    enforcement: "active",
    bypass_actors: [],
    conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
    rules: [
      { type: "deletion" },
      { type: "non_fast_forward" },
      {
        type: "pull_request",
        parameters: {
          required_approving_review_count: 0,
          dismiss_stale_reviews_on_push: true,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: false,
        },
      },
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: true,
          required_status_checks: [
            { context: "typecheck" },
            { context: "lint" },
            { context: "test" },
            { context: "build" },
            { context: "secret-scan" },
          ],
        },
      },
    ],
  };
}

function createFixtures(overrides: {
  repo?: Record<string, unknown>;
  workflow?: Record<string, unknown>;
  fork?: Record<string, unknown>;
  ruleset?: Record<string, unknown>;
  graphql?: Record<string, unknown>;
  collaborators?: unknown;
  environment?: Record<string, unknown>;
  branchPolicies?: Record<string, unknown>;
  omitEnvironment?: boolean;
} = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "chartheart-gh-fixture-"));
  tempDirs.push(dir);
  setFixture(dir, "repo.json", { ...baseRepo(), ...overrides.repo });
  setFixture(dir, "workflow.json", {
    default_workflow_permissions: "read",
    can_approve_pull_request_reviews: false,
    ...overrides.workflow,
  });
  setFixture(dir, "fork.json", {
    approval_policy: "all_external_contributors",
    ...overrides.fork,
  });
  setFixture(dir, "runners.json", { total_count: 0, runners: [] });
  setFixture(dir, "rulesets.json", [
    { id: 42, name: "main-protection", target: "branch", enforcement: "active" },
  ]);
  setFixture(dir, "ruleset.json", { ...baseRuleset(), ...overrides.ruleset });
  setFixture(dir, "collaborators.json", overrides.collaborators ?? [
    {
      login: "operator",
      role_name: "admin",
      permissions: { admin: true, maintain: true, push: true, triage: true, pull: true },
    },
  ]);
  setFixture(dir, "automated-security-fixes.json", { enabled: true, paused: false });
  setFixture(dir, "code-scanning.json", { state: "configured" });
  if (overrides.omitEnvironment !== true) {
    setFixture(dir, "environment.json", {
      id: 1,
      name: "release",
      deployment_branch_policy: {
        protected_branches: false,
        custom_branch_policies: true,
      },
      ...overrides.environment,
    });
    setFixture(
      dir,
      "environment-branch-policies.json",
      overrides.branchPolicies ?? {
        total_count: 1,
        branch_policies: [{ id: 1, name: "v*", type: "tag" }],
      },
    );
  }
  setFixture(dir, "graphql.json", overrides.graphql ?? {
    data: {
      repository: {
        issueCreationPolicy: "COLLABORATORS_ONLY",
        pullRequestCreationPolicy: "COLLABORATORS_ONLY",
      },
    },
  });
  return dir;
}

function runVerifier(
  fixtureDir: string,
  options: { cwd?: string; repo?: string } = {},
) {
  const binDir = mkdtempSync(join(tmpdir(), "chartheart-fake-gh-bin-"));
  tempDirs.push(binDir);
  const ghPath = join(binDir, "gh");
  writeFileSync(ghPath, fakeGhSource, "utf8");
  chmodSync(ghPath, 0o755);

  return spawnSync(
    process.execPath,
    [verifierPath, "--repo", options.repo ?? "acme/chartheart"],
    {
      cwd: options.cwd ?? repoRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        FAKE_GH_DIR: fixtureDir,
      },
    },
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("GitHub hardening verifier", () => {
  it("passes when repository, ruleset, Actions and security settings meet the baseline", () => {
    const fixtures = createFixtures();

    const result = runVerifier(fixtures);
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(0);
    expect(output).toContain("GitHub hardening verification");
    expect(output).toContain("0 failed");
    expect(output).not.toContain("FAIL");
  });

  it("fails when workflow tokens are writable, PR approval is allowed or fork approval is relaxed", () => {
    const fixtures = createFixtures({
      workflow: {
        default_workflow_permissions: "write",
        can_approve_pull_request_reviews: true,
      },
      fork: { approval_policy: "first_time_contributors" },
    });

    const result = runVerifier(fixtures);
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toContain("actions-default-token-read-only");
    expect(output).toContain("actions-cannot-approve-prs");
    expect(output).toContain("fork-workflow-approval-all-external");
  });

  it("fails when issues/PR creation is open, features are enabled or extra collaborators exist", () => {
    const fixtures = createFixtures({
      repo: {
        pull_request_creation_policy: "all",
        has_wiki: true,
        has_discussions: true,
      },
      graphql: {
        data: { repository: { issueCreationPolicy: "ALL", pullRequestCreationPolicy: "ALL" } },
      },
      collaborators: [
        { login: "operator", permissions: { admin: true, push: true } },
        { login: "stranger", permissions: { admin: false, push: true } },
      ],
    });

    const result = runVerifier(fixtures);
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toContain("repo-features");
    expect(output).toContain("issue-creation-collaborators-only");
    expect(output).toContain("pr-creation-collaborators-only");
    expect(output).toContain("only-operator-has-access");
  });

  it("fails when main lacks deletion/force-push protection, required checks or has bypass actors", () => {
    const fixtures = createFixtures({
      ruleset: {
        bypass_actors: [
          { actor_id: 1, actor_type: "RepositoryRole", bypass_mode: "always" },
        ],
        rules: [
          { type: "pull_request", parameters: { required_approving_review_count: 0 } },
          {
            type: "required_status_checks",
            parameters: {
              required_status_checks: [{ context: "typecheck" }, { context: "lint" }],
            },
          },
        ],
      },
    });

    const result = runVerifier(fixtures);
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toContain("main-ruleset");
    expect(output).toContain("non_fast_forward");
    expect(output).toContain("deletion");
    expect(output).toContain("build");
    expect(output).toContain("bypass");
  });

  it("fails when the protected release environment is missing or not restricted to v* tags", () => {
    const missingFixtures = createFixtures({ omitEnvironment: true });
    const missingResult = runVerifier(missingFixtures);
    const missingOutput = `${missingResult.stdout}${missingResult.stderr}`;
    expect(missingResult.status).toBe(1);
    expect(missingOutput).toContain("release-environment");
    expect(missingOutput).toContain("environment release is missing");

    const wrongPolicyFixtures = createFixtures({
      environment: {
        deployment_branch_policy: {
          protected_branches: false,
          custom_branch_policies: true,
        },
      },
      branchPolicies: {
        total_count: 2,
        branch_policies: [
          { id: 1, name: "main", type: "branch" },
          { id: 2, name: "*", type: "tag" },
        ],
      },
    });
    const wrongPolicyResult = runVerifier(wrongPolicyFixtures);
    const wrongPolicyOutput = `${wrongPolicyResult.stdout}${wrongPolicyResult.stderr}`;
    expect(wrongPolicyResult.status).toBe(1);
    expect(wrongPolicyOutput).toContain("release-environment");
    expect(wrongPolicyOutput).toContain("missing tag deployment policy restricted to v* tags");
  });

  it("allows writes only in the tag-only release workflow with the protected release environment", () => {
    const fixtures = createFixtures();

    const writableCiRoot = mkdtempSync(join(tmpdir(), "chartheart-writable-ci-"));
    tempDirs.push(writableCiRoot);
    mkdirSync(join(writableCiRoot, ".github", "workflows"), { recursive: true });
    writeFileSync(
      join(writableCiRoot, ".github", "workflows", "ci.yml"),
      [
        "name: CI",
        "on: pull_request",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  build:",
        "    runs-on: ubuntu-latest",
        "    permissions:",
        "      contents: read",
        "      packages: write",
        "    steps: []",
        "",
      ].join("\n"),
      "utf8",
    );
    writeFileSync(
      join(writableCiRoot, ".github", "workflows", "release.yml"),
      readFileSync(join(repoRoot, ".github", "workflows", "release.yml"), "utf8"),
      "utf8",
    );
    const writableCiResult = runVerifier(fixtures, { cwd: writableCiRoot });
    const writableCiOutput = `${writableCiResult.stdout}${writableCiResult.stderr}`;
    expect(writableCiResult.status).toBe(1);
    expect(writableCiOutput).toContain("workflow-safety");
    expect(writableCiOutput).toContain("write permissions are only allowed in release.yml");

    const releaseSource = readFileSync(
      join(repoRoot, ".github", "workflows", "release.yml"),
      "utf8",
    );
    const unsafeReleaseRoot = mkdtempSync(join(tmpdir(), "chartheart-unsafe-release-"));
    tempDirs.push(unsafeReleaseRoot);
    mkdirSync(join(unsafeReleaseRoot, ".github", "workflows"), { recursive: true });
    const unsafeRelease = releaseSource
      .replace('tags:\n      - "v*.*.*"', 'tags:\n      - "v*.*.*"\n  pull_request:')
      .replace("environment: release", "environment: staging")
      .replace("packages: write", "actions: write");
    writeFileSync(
      join(unsafeReleaseRoot, ".github", "workflows", "release.yml"),
      unsafeRelease,
      "utf8",
    );
    const unsafeReleaseResult = runVerifier(fixtures, { cwd: unsafeReleaseRoot });
    const unsafeReleaseOutput = `${unsafeReleaseResult.stdout}${unsafeReleaseResult.stderr}`;
    expect(unsafeReleaseResult.status).toBe(1);
    expect(unsafeReleaseOutput).toContain("release.yml: must be triggered only by push tags matching v*.*.*");
    expect(unsafeReleaseOutput).toContain("write permissions require environment: release");
    expect(unsafeReleaseOutput).toContain("write scope actions is not allowed");
  });

  it("flags workflows that use pull_request_target or self-hosted runners", () => {
    const fixtures = createFixtures();
    const unsafeRoot = mkdtempSync(join(tmpdir(), "chartheart-unsafe-workflows-"));
    tempDirs.push(unsafeRoot);
    mkdirSync(join(unsafeRoot, ".github", "workflows"), { recursive: true });
    writeFileSync(
      join(unsafeRoot, ".github", "workflows", "unsafe.yml"),
      [
        "name: Unsafe",
        "on: pull_request_target",
        "permissions:",
        "  contents: read",
        "jobs:",
        "  test:",
        "    runs-on: self-hosted",
        "    steps: []",
        "",
      ].join("\n"),
      "utf8",
    );

    const result = runVerifier(fixtures, { cwd: unsafeRoot });
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toContain("workflow-safety");
    expect(output).toContain("pull_request_target");
    expect(output).toContain("self-hosted");
  });
});
