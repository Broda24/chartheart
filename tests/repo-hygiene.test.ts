import { spawnSync } from "node:child_process";
import {
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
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

  it("keeps core source free of PineTS imports and dynamic script evaluation", () => {
    const sourceRoots = ["apps/server/src", "apps/worker/src", "packages/shared/src"];
    const files: string[] = [];
    const visit = (relativePath: string): void => {
      const absolute = join(repoRoot, relativePath);
      for (const entry of readdirSync(absolute)) {
        const next = `${relativePath}/${entry}`;
        const stats = statSync(join(repoRoot, next));
        if (stats.isDirectory()) {
          visit(next);
          continue;
        }
        if (/\.(?:ts|tsx|mjs|cjs|js)$/.test(entry)) {
          files.push(next);
        }
      }
    };
    for (const root of sourceRoots) {
      visit(root);
    }
    expect(files.length).toBeGreaterThan(0);
    const violations: string[] = [];
    for (const relativePath of files) {
      const text = readFileSync(join(repoRoot, relativePath), "utf8");
      if (
        /(?:from\s+|require\(\s*|import\(\s*)["'](?:pinets|@luxalgo\/vela-pinets)["']/.test(
          text,
        )
      ) {
        violations.push(`${relativePath}: PineTS package import`);
      }
      if (/\b(?:new Function\s*\(|eval\s*\()/.test(text)) {
        violations.push(`${relativePath}: dynamic code evaluation`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps the environment template tracked", () => {
    expect(isIgnored(".env.example")).toBe(false);
  });

  it("keeps CI workflows read-only and restricts release workflow writes to tag-only protected releases", () => {
    const workflowDir = join(repoRoot, ".github", "workflows");
    const files = readdirSync(workflowDir).filter((name) => /\.ya?ml$/.test(name));

    expect(files.length).toBeGreaterThan(0);
    expect(files).toContain("release.yml");
    for (const file of files) {
      const content = readFileSync(join(workflowDir, file), "utf8");
      expect(content, file).not.toContain("pull_request_target");
      expect(content, file).not.toContain("self-hosted");
      expect(content, file).toMatch(/^permissions:\n {2}contents: read\n/m);
      expect(content, file).not.toMatch(/permissions:\s*write-all/);
      if (file === "release.yml") {
        expect(content).toMatch(/^on:\n {2}push:\n {4}tags:\n {6}- "v\*\.\*\.\*"\n/m);
        expect(content).toContain("environment: release");
        const writes = [
          ...content.matchAll(/^\s+([A-Za-z0-9_-]+):\s*write\s*$/gm),
        ].map((match) => match[1]);
        expect(new Set(writes)).toEqual(new Set(["packages", "id-token", "contents"]));
        for (const match of content.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)) {
          expect(match[1]).toBe("GITHUB_TOKEN");
        }
      } else {
        expect(content, file).not.toMatch(/^\s+[A-Za-z0-9_-]+:\s*write\s*$/m);
      }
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
    expect(readme).toContain("docs/releases/v0.1.0.md");
    expect(readme).toContain("docs/releases/v0.2.0.md");
    expect(readme).toContain("docs/operations/release-install.md");
    expect(readme).toContain("docs/operations/arcane-updates.md");
    expect(readme).toContain("docs/operations/dependency-updates.md");
    expect(readme).toContain("docs/operations/release-gates.md");
    expect(hardening).toContain("collaborators_only");
    expect(hardening).toContain("pull_request_target");
    expect(hardening).toContain("scripts/verify-github-hardening.mjs");
    expect(hardening).toContain("environment `release`");
    expect(hygiene.toLowerCase()).toContain("private");
    expect(hygiene.toLowerCase()).toContain("public");
  });
});
