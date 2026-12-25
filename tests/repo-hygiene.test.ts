import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function isIgnored(path: string): boolean {
  const result = spawnSync("git", ["check-ignore", "-q", "--no-index", path], {
    cwd: repoRoot,
  });
  return result.status === 0;
}

describe("repository hygiene", () => {
  it.each([
    ".scratch/chartheart/spec.md",
    ".opencode/skills/tdd/SKILL.md",
    "AGENTS.md",
    "docs/agents/issue-tracker.md",
    ".env",
    ".env.local",
    "deploy/.env",
    "certs/server.pem",
    "id_rsa",
    ".npmrc",
    "node_modules/example/index.js",
    "apps/web/dist/index.html",
    "coverage/lcov.info",
    "core.1234",
    "backup.sqlite",
    ".vscode/settings.json",
  ])("ignores local/private or generated path %s", (path) => {
    expect(isIgnored(path)).toBe(true);
  });

  it("keeps the environment template tracked", () => {
    expect(isIgnored(".env.example")).toBe(false);
  });

  it("keeps CI workflows free of pull_request_target, self-hosted runners and write permissions", () => {
    const workflowDir = join(repoRoot, ".github", "workflows");
    const files = readdirSync(workflowDir).filter((name) => /\.ya?ml$/.test(name));

    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = readFileSync(join(workflowDir, file), "utf8");
      expect(content, file).not.toContain("pull_request_target");
      expect(content, file).not.toContain("self-hosted");
      expect(content, file).toMatch(/^permissions:\s*$/m);
      expect(content, file).toMatch(/^\s+contents:\s*read\s*$/m);
      expect(content, file).not.toMatch(/permissions:\s*write-all/);
    }
  });

  it("keeps .env.example placeholders safe and includes the vault keyring file path only", () => {
    const envExample = readFileSync(join(repoRoot, ".env.example"), "utf8");
    expect(envExample).toContain("CHARTHEART_VAULT_KEYRING_FILE=./secrets/vault_keyring.json");
    expect(envExample).toContain("POSTGRES_PASSWORD=replace-with-local-postgres-password");
    expect(envExample).not.toMatch(/"activeVersion"\s*:\s*\d+\s*,\s*"keys"\s*:\s*\{\s*"\d+"\s*:\s*"[A-Za-z0-9+/]{20,}/);
    expect(envExample).not.toContain("CHARTHEART_VAULT_KEY=");
  });

  it("documents repository hardening and public-release hygiene", () => {
    const readme = readFileSync(join(repoRoot, "README.md"), "utf8");
    const hardening = readFileSync(
      join(repoRoot, "docs", "operations", "github-hardening.md"),
      "utf8",
    );
    const hygiene = readFileSync(
      join(repoRoot, "docs", "operations", "public-release-hygiene.md"),
      "utf8",
    );

    expect(readme).toContain("docs/operations/github-hardening.md");
    expect(readme).toContain("docs/operations/public-release-hygiene.md");
    expect(hardening).toContain("collaborators_only");
    expect(hardening).toContain("pull_request_target");
    expect(hardening).toContain("scripts/verify-github-hardening.mjs");
    expect(hygiene.toLowerCase()).toContain("private");
    expect(hygiene.toLowerCase()).toContain("public");
  });
});
