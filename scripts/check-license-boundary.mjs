#!/usr/bin/env node
/**
 * Verifies the AGPL separation baseline for the core Chartheart workspace.
 *
 * The core workspace manifests and shared pnpm lockfile must not contain the
 * optional PineTS packages `pinets` or `@luxalgo/vela-pinets`. The optional
 * PineTS add-on must be packaged separately with its own dependencies,
 * lockfile, image and SBOM.
 *
 * Usage:
 *   node scripts/check-license-boundary.mjs [--root DIR]
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

const FORBIDDEN_PACKAGES = new Set(["pinets", "@luxalgo/vela-pinets"]);
const LOCKFILE_PATTERN = /(^|[^A-Za-z0-9_-])(pinets|@luxalgo\/vela-pinets)(?=$|[^A-Za-z0-9_-])/m;

function fail(message) {
  process.stderr.write(`license-boundary: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = { root: process.cwd() };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--root") {
      options.root = argv[index + 1] ?? "";
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write("Usage: node scripts/check-license-boundary.mjs [--root DIR]\n");
      process.exit(0);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  if (options.root.length === 0) {
    fail("--root must not be empty");
  }
  return options;
}

function manifestPaths(root) {
  const paths = [join(root, "package.json")];
  for (const group of ["apps", "packages", "services"]) {
    const groupDir = join(root, group);
    if (!existsSync(groupDir)) {
      continue;
    }
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const manifestPath = join(groupDir, entry.name, "package.json");
      if (existsSync(manifestPath)) {
        paths.push(manifestPath);
      }
    }
  }
  return paths;
}

function checkManifests(root) {
  const paths = manifestPaths(root);
  const violations = [];
  for (const manifestPath of paths) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch (error) {
      fail(
        `cannot parse ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      const dependencies = manifest[field];
      if (dependencies === null || typeof dependencies !== "object") {
        continue;
      }
      for (const name of Object.keys(dependencies)) {
        if (FORBIDDEN_PACKAGES.has(name)) {
          violations.push(`${manifestPath}: ${field}.${name}`);
        }
      }
    }
  }
  return { checked: paths.length, violations };
}

function checkLockfile(root) {
  const lockfilePath = join(root, "pnpm-lock.yaml");
  if (!existsSync(lockfilePath)) {
    fail(`missing ${lockfilePath}`);
  }
  const text = readFileSync(lockfilePath, "utf8");
  const violationLines = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (LOCKFILE_PATTERN.test(line)) {
      violationLines.push(`${index + 1}:${line.trim().slice(0, 160)}`);
    }
  }
  return violationLines;
}

function checkVelaNotices(root) {
  const requiredFiles = [
    ["THIRD-PARTY-NOTICES.md", ["Vela", "LuxAlgo", "ATTRIBUTION REQUIREMENT"]],
    ["licenses/vela/LICENSE", ["Apache License", "Version 2.0"]],
    ["licenses/vela/NOTICE", ["LuxAlgo", "ATTRIBUTION REQUIREMENT"]],
    ["apps/web/public/third-party-notices.txt", ["Vela", "LuxAlgo"]],
    ["apps/web/public/vela-NOTICE.txt", ["LuxAlgo"]],
    ["apps/web/public/vela-LICENSE.txt", ["Apache License"]],
  ];
  for (const [relativePath, markers] of requiredFiles) {
    const filePath = join(root, relativePath);
    if (!existsSync(filePath)) {
      fail(`missing Vela attribution file: ${relativePath}`);
    }
    const text = readFileSync(filePath, "utf8");
    for (const marker of markers) {
      if (!text.includes(marker)) {
        fail(`Vela attribution file ${relativePath} is missing marker: ${marker}`);
      }
    }
  }
  const dockerfilePath = join(root, "deploy", "Dockerfile");
  if (!existsSync(dockerfilePath)) {
    fail("missing deploy/Dockerfile for Vela notice shipment check");
  }
  const dockerfile = readFileSync(dockerfilePath, "utf8");
  for (const marker of [
    "COPY THIRD-PARTY-NOTICES.md ./",
    "COPY licenses ./licenses",
  ]) {
    if (!dockerfile.includes(marker)) {
      fail(`deploy/Dockerfile must ship Vela notices (${marker})`);
    }
  }
  const webManifestPath = join(root, "apps", "web", "package.json");
  if (existsSync(webManifestPath)) {
    const manifest = JSON.parse(readFileSync(webManifestPath, "utf8"));
    for (const name of ["@luxalgo/vela", "@luxalgo/vela-ui"]) {
      const version = manifest.dependencies?.[name];
      if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
        fail(
          `apps/web/package.json must pin an exact stable ${name} version (found ${String(version)})`,
        );
      }
    }
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const root = resolve(options.root);
  const { checked, violations } = checkManifests(root);
  if (violations.length > 0) {
    fail(
      `forbidden optional AGPL packages in core manifests: ${violations.join("; ")}`,
    );
  }
  const lockfileViolations = checkLockfile(root);
  if (lockfileViolations.length > 0) {
    fail(
      `forbidden optional AGPL packages in pnpm-lock.yaml: ${lockfileViolations.slice(0, 5).join(" | ")}`,
    );
  }
  checkVelaNotices(root);
  process.stdout.write(
    `license-boundary: PASS (checked ${String(checked)} manifest(s), pnpm-lock.yaml and Vela attribution/NOTICE/LICENSE files; no pinets or @luxalgo/vela-pinets in the core workspace)\n`,
  );
}

main();
