import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const scannerPath = fileURLToPath(new URL("../scripts/secret-scan.mjs", import.meta.url));
const tempRepos: string[] = [];

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function createRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "chartheart-secret-scan-"));
  tempRepos.push(dir);
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "fixture@example.invalid"]);
  git(dir, ["config", "user.name", "Fixture User"]);
  writeFiles(dir, files);
  return dir;
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const filePath = join(dir, path);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content, "utf8");
  }
}

function commitAll(dir: string, message = "fixture commit"): void {
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", message]);
}

function scan(cwd: string) {
  return spawnSync(process.execPath, [scannerPath], { cwd, encoding: "utf8" });
}

function fakeGithubToken(): string {
  return "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8".slice(0, 36);
}

function fakeAwsKey(): string {
  return "AKIA" + "IOSFODNN7EXAMPL".padEnd(16, "E");
}

afterEach(() => {
  while (tempRepos.length > 0) {
    const dir = tempRepos.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("secret scan", () => {
  it("passes for tracked files without secrets, including .env.example placeholders", () => {
    const dir = createRepo({
      "README.md": "# Fixture\n\nNo credentials in this file.\n",
      ".env.example": "NODE_ENV=development\nPOSTGRES_PASSWORD=replace-me\n",
    });
    commitAll(dir);

    const result = scan(dir);

    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/secret scan passed/i);
  });

  it("fails on a fake-secret commit and redacts the detected value", () => {
    const token = fakeGithubToken();
    const dir = createRepo({
      "README.md": "# Fixture\n",
      "src/leaked-config.ts": `// synthetic fixture\nexport const token = "${token}";\n`,
    });
    commitAll(dir, "test: commit synthetic fake secret fixture");

    const result = scan(dir);
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toContain("src/leaked-config.ts:2");
    expect(output).toContain("github-token");
    expect(output).not.toContain(token);
    expect(output).not.toContain("A1b2C3d4E5f6");
  });

  it("detects fake cloud keys and private key blocks", () => {
    const awsKey = fakeAwsKey();
    const privateKeyHeader = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
    const dir = createRepo({
      "config/aws.txt": `aws_access_key_id = ${awsKey}\n`,
      "config/signing.txt": `${privateKeyHeader}\nMIIBOgIBAAJBAKfake\n`,
    });
    commitAll(dir);

    const result = scan(dir);
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toContain("config/aws.txt:1");
    expect(output).toContain("aws-access-key-id");
    expect(output).toContain("config/signing.txt:1");
    expect(output).toContain("private-key-block");
    expect(output).not.toContain(awsKey);
  });

  it("rejects tracked environment and private-key files by path", () => {
    const dir = createRepo({
      ".env": "NODE_ENV=test\n",
      "certs/dev.pem": "not a real certificate\n",
    });
    commitAll(dir);

    const result = scan(dir);
    const output = `${result.stdout}${result.stderr}`;

    expect(result.status).toBe(1);
    expect(output).toContain(".env");
    expect(output).toContain("certs/dev.pem");
    expect(output).toContain("forbidden-path");
  });

  it("ignores local ignored and untracked files", () => {
    const token = fakeGithubToken();
    const dir = createRepo({
      ".gitignore": ".env\n.scratch/\n",
      "README.md": "# Fixture\n",
    });
    commitAll(dir);
    writeFiles(dir, {
      ".env": `LEAKED=${token}\n`,
      ".scratch/private-notes.md": `token ${token}\n`,
      "untracked.txt": `token ${token}\n`,
    });

    const result = scan(dir);

    expect(result.status).toBe(0);
  });

  it("scans staged new files before they are committed", () => {
    const token = fakeGithubToken();
    const dir = createRepo({ "README.md": "# Fixture\n" });
    commitAll(dir);
    writeFiles(dir, { "staged-leak.txt": `token = ${token}\n` });
    git(dir, ["add", "staged-leak.txt"]);

    const result = scan(dir);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("staged-leak.txt:1");
  });
});
