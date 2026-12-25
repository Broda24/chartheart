#!/usr/bin/env node
/**
 * Deterministic local secret scan for Chartheart.
 *
 * Scans tracked and staged files (git index) for obvious credentials and
 * private key blocks, and rejects tracked files that should never be committed
 * such as `.env` files or private key material. Output never prints the
 * detected value.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import process from "node:process";

const SECRET_PATTERNS = [
  {
    id: "github-token",
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/,
  },
  {
    id: "openai-style-key",
    pattern: /\bsk-(?:proj-|svcacct-|ant-)?[A-Za-z0-9_-]{20,}\b/,
  },
  {
    id: "aws-access-key-id",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  },
  {
    id: "slack-token",
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  },
  {
    id: "google-api-key",
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    id: "npm-token",
    pattern: /\bnpm_[A-Za-z0-9]{36}\b/,
  },
  {
    id: "stripe-live-key",
    pattern: /\b[rs]k_live_[A-Za-z0-9]{16,}\b/,
  },
  {
    id: "private-key-block",
    pattern: new RegExp("-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE" + " KEY-----"),
  },
  {
    id: "assigned-credential",
    pattern:
      /\b(?:api[_-]?key|apikey|secret[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password)\b\s*[:=]\s*["'][^"'\s]{16,}["']/i,
  },
];

const FORBIDDEN_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".secret",
]);

const ALLOWED_EXAMPLE_BASENAME = ".env.example";

function isForbiddenPath(filePath) {
  const normalized = filePath.replaceAll("\\", "/");
  const base = basename(normalized);

  if (base === ALLOWED_EXAMPLE_BASENAME) {
    return false;
  }
  if (base === ".env" || base.startsWith(".env.")) {
    return true;
  }
  if (base === ".npmrc" || base === "id_rsa" || base === "id_ed25519") {
    return true;
  }
  if (base.startsWith("id_rsa.") || base.startsWith("id_ed25519.")) {
    return !base.endsWith(".pub");
  }
  if (FORBIDDEN_EXTENSIONS.has(extname(base).toLowerCase())) {
    return true;
  }
  return normalized.split("/").includes("secrets");
}

function listTrackedFiles(cwd) {
  const output = execFileSync("git", ["ls-files", "-z", "--cached"], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return [...new Set(output.split("\0").filter(Boolean))].sort();
}

function scanFile(cwd, filePath) {
  const findings = [];

  if (isForbiddenPath(filePath)) {
    findings.push({
      file: filePath,
      line: 0,
      id: "forbidden-path",
      message: "tracked file type must stay out of git",
    });
  }

  const buffer = readFileSync(join(cwd, filePath));
  if (buffer.includes(0)) {
    return findings;
  }

  const lines = buffer.toString("utf8").split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    for (const { id, pattern } of SECRET_PATTERNS) {
      if (pattern.test(line)) {
        findings.push({
          file: filePath,
          line: index + 1,
          id,
          message: "secret-like value redacted",
        });
      }
    }
  }

  return findings;
}

function main() {
  const cwd = resolve(process.cwd());

  let files;
  try {
    files = listTrackedFiles(cwd);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`secret scan error: cannot list tracked files with git: ${detail}\n`);
    return 2;
  }

  const findings = files.flatMap((file) => scanFile(cwd, file));

  if (findings.length > 0) {
    process.stdout.write(`Secret scan failed: ${findings.length} finding(s)\n`);
    for (const finding of findings) {
      const location = finding.line > 0 ? `${finding.file}:${finding.line}` : finding.file;
      process.stdout.write(`- ${location} [${finding.id}] ${finding.message}\n`);
    }
    return 1;
  }

  process.stdout.write(`Secret scan passed: ${files.length} tracked file(s) checked.\n`);
  return 0;
}

process.exitCode = main();
