#!/usr/bin/env node
/**
 * Verifies the AGPL separation baseline for Chartheart.
 *
 * The core workspace manifests, shared pnpm lockfile, build and Docker image
 * must not contain the optional PineTS packages `pinets`,
 * `@luxalgo/vela-pinets` or `@vela-pinets` runtime. The optional PineTS add-on
 * lives outside the pnpm workspace under `addons/pinets` with its own npm
 * lockfile, AGPL-3.0-only license, notices, build, Dockerfile, image and SBOM.
 *
 * Usage:
 *   node scripts/check-license-boundary.mjs [--root DIR]
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

const FORBIDDEN_PACKAGES = new Set([
  "pinets",
  "@luxalgo/vela-pinets",
  "@vela-pinets",
]);
const LOCKFILE_PATTERN =
  /(^|[^A-Za-z0-9_-])(pinets|@luxalgo\/vela-pinets|@vela-pinets)(?=$|[^A-Za-z0-9_-])/m;
const EXACT_STABLE_VERSION = /^\d+\.\d+\.\d+$/;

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

function requireFile(root, relativePath) {
  const filePath = join(root, relativePath);
  if (!existsSync(filePath)) {
    fail(`missing required file: ${relativePath}`);
  }
  return filePath;
}

function readRequiredText(root, relativePath, markers) {
  const text = readFileSync(requireFile(root, relativePath), "utf8");
  for (const marker of markers) {
    if (!text.includes(marker)) {
      fail(`${relativePath} is missing marker: ${marker}`);
    }
  }
  return text;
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
    readRequiredText(root, relativePath, markers);
  }
  const dockerfile = readRequiredText(root, "deploy/Dockerfile", [
    "COPY THIRD-PARTY-NOTICES.md ./",
    "COPY licenses ./licenses",
  ]);
  for (const forbidden of [
    "addons",
    "pinets-worker",
    "pinets",
    "@luxalgo/vela-pinets",
    "@vela-pinets",
  ]) {
    if (dockerfile.includes(forbidden)) {
      fail(`deploy/Dockerfile must stay free of the PineTS add-on (${forbidden})`);
    }
  }
  const dockerignorePath = join(root, ".dockerignore");
  if (existsSync(dockerignorePath)) {
    const dockerignore = readFileSync(dockerignorePath, "utf8");
    if (!dockerignore.split(/\r?\n/).some((line) => line.trim() === "addons")) {
      fail(".dockerignore must exclude addons from the core Docker build context");
    }
  }
  const workspacePath = join(root, "pnpm-workspace.yaml");
  if (existsSync(workspacePath)) {
    const workspace = readFileSync(workspacePath, "utf8");
    if (/^\s*-\s*["']?addons\//m.test(workspace)) {
      fail("pnpm-workspace.yaml must not include addons/* in the core workspace");
    }
  }
  const webManifestPath = join(root, "apps", "web", "package.json");
  if (existsSync(webManifestPath)) {
    const manifest = JSON.parse(readFileSync(webManifestPath, "utf8"));
    for (const name of ["@luxalgo/vela", "@luxalgo/vela-ui"]) {
      const version = manifest.dependencies?.[name];
      if (typeof version !== "string" || !EXACT_STABLE_VERSION.test(version)) {
        fail(
          `apps/web/package.json must pin an exact stable ${name} version (found ${String(version)})`,
        );
      }
    }
  }
}

function checkAddonBoundary(root) {
  const manifestPath = join(root, "addons", "pinets", "package.json");
  if (!existsSync(manifestPath)) {
    fail("missing optional add-on manifest: addons/pinets/package.json");
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    fail(
      `cannot parse ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (manifest.license !== "AGPL-3.0-only") {
    fail("addons/pinets/package.json must declare license AGPL-3.0-only");
  }
  const dependencies = manifest.dependencies ?? {};
  for (const name of [
    "@luxalgo/vela",
    "@luxalgo/vela-ui",
    "@luxalgo/vela-pinets",
    "pinets",
  ]) {
    const version = dependencies[name];
    if (typeof version !== "string" || !EXACT_STABLE_VERSION.test(version)) {
      fail(
        `addons/pinets/package.json must pin exact stable ${name} (found ${String(version)})`,
      );
    }
  }
  const coreWebManifest = JSON.parse(
    readFileSync(requireFile(root, "apps/web/package.json"), "utf8"),
  );
  if (dependencies["@luxalgo/vela"] !== coreWebManifest.dependencies?.["@luxalgo/vela"]) {
    fail(
      "addons/pinets/package.json must pin the same @luxalgo/vela version as apps/web/package.json",
    );
  }
  const addonLockPath = requireFile(root, "addons/pinets/package-lock.json");
  let addonLock;
  try {
    addonLock = JSON.parse(readFileSync(addonLockPath, "utf8"));
  } catch (error) {
    fail(
      `cannot parse addons/pinets/package-lock.json: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof addonLock.lockfileVersion !== "number") {
    fail("addons/pinets/package-lock.json is missing lockfileVersion");
  }
  for (const name of ["pinets", "@luxalgo/vela-pinets", "@luxalgo/vela", "@luxalgo/vela-ui"]) {
    if (addonLock.packages?.[`node_modules/${name}`] === undefined) {
      fail(`addons/pinets/package-lock.json is missing locked package ${name}`);
    }
  }
  for (const name of ["pinets", "@luxalgo/vela-pinets"]) {
    const locked = addonLock.packages?.[`node_modules/${name}`];
    if (locked?.license !== "AGPL-3.0-only") {
      fail(`addon lockfile package ${name} must carry AGPL-3.0-only license metadata`);
    }
  }
  readRequiredText(root, "addons/pinets/LICENSE", [
    "GNU AFFERO GENERAL PUBLIC LICENSE",
    "Version 3",
  ]);
  readRequiredText(root, "addons/pinets/NOTICE", [
    "AGPL-3.0-only",
    "LuxAlgo",
    "ATTRIBUTION REQUIREMENT",
    "@luxalgo/vela-pinets",
    "pinets",
    "https://github.com/Broda24/chartheart",
  ]);
  readRequiredText(root, "addons/pinets/VELA-LICENSE", [
    "Apache License",
    "Version 2.0",
  ]);
  readRequiredText(root, "addons/pinets/VELA-NOTICE", [
    "LuxAlgo",
    "ATTRIBUTION REQUIREMENT",
  ]);
  const addonDockerfile = readRequiredText(root, "addons/pinets/Dockerfile", [
    "npm ci",
    "npm run build",
    "COPY --from=builder /app/package-lock.json ./package-lock.json",
    "COPY --from=builder /app/LICENSE ./LICENSE",
    "COPY --from=builder /app/NOTICE ./NOTICE",
    "COPY --from=builder /app/VELA-LICENSE ./VELA-LICENSE",
    "COPY --from=builder /app/VELA-NOTICE ./VELA-NOTICE",
    'org.opencontainers.image.licenses="AGPL-3.0-only"',
    "USER node",
  ]);
  for (const forbidden of ["DATABASE_URL", "VAULT_KEY", "chartheart_vault_keyring"]) {
    if (addonDockerfile.includes(forbidden)) {
      fail(`addons/pinets/Dockerfile must not reference core secret ${forbidden}`);
    }
  }
  readRequiredText(root, "addons/pinets/server.mjs", [
    "/health",
    "worker-src 'self'",
    "AGPL-3.0-only",
  ]);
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
  checkAddonBoundary(root);
  process.stdout.write(
    `license-boundary: PASS (checked ${String(checked)} core manifest(s), pnpm-lock.yaml and Vela attribution/NOTICE/LICENSE files; no pinets, @luxalgo/vela-pinets or @vela-pinets in the core workspace or core Dockerfile; addons/pinets verified as separate AGPL-3.0-only add-on with own lockfile, pinned Vela/Pine versions, licenses, notices and image)\n`,
  );
}

main();
