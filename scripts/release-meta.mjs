#!/usr/bin/env node
/**
 * Validates release metadata for a version tag push.
 *
 * Checks that the git tag is exactly `v<package.json version>`, that the
 * version is valid SemVer, that all workspace manifests, the optional PineTS
 * add-on manifest/Dockerfile/status constant and the core Dockerfile default
 * version agree with the root version, and that the matching release notes
 * file exists and is non-empty. Fails closed with a non-zero exit code.
 *
 * Usage:
 *   node scripts/release-meta.mjs --tag v0.4.0 [--root .] [--github-output]
 */
import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function fail(message) {
  process.stderr.write(`release-meta: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = {
    tag: process.env.GITHUB_REF_NAME ?? null,
    root: process.cwd(),
    githubOutput: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--tag") {
      options.tag = argv[index + 1] ?? null;
      index += 1;
    } else if (arg === "--root") {
      options.root = argv[index + 1] ?? "";
      index += 1;
    } else if (arg === "--github-output") {
      options.githubOutput = true;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node scripts/release-meta.mjs --tag vX.Y.Z [--root DIR] [--github-output]\n",
      );
      process.exit(0);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }

  return options;
}

function readJson(path, label) {
  if (!existsSync(path)) {
    fail(`missing ${label}: ${path}`);
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`cannot parse ${label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function collectWorkspaceManifests(root) {
  const manifests = [];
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
      if (!existsSync(manifestPath)) {
        continue;
      }
      manifests.push({
        label: `${group}/${entry.name}/package.json`,
        manifest: readJson(manifestPath, `${group}/${entry.name}/package.json`),
      });
    }
  }
  return manifests;
}

function dockerfileVersion(path, label) {
  if (!existsSync(path)) {
    fail(`missing ${label}`);
  }
  const dockerfile = readFileSync(path, "utf8");
  const version = /^ARG VERSION=(\S+)\s*$/m.exec(dockerfile)?.[1];
  if (version === undefined) {
    fail(`${label} is missing ARG VERSION=...`);
  }
  return version;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.tag === null || options.tag.length === 0) {
    fail("--tag (or GITHUB_REF_NAME) is required");
  }
  if (options.root.length === 0) {
    fail("--root must not be empty");
  }
  const root = resolve(options.root);

  const rootPackage = readJson(join(root, "package.json"), "root package.json");
  const version = rootPackage.version;
  if (typeof version !== "string" || !SEMVER_PATTERN.test(version)) {
    fail(`root package.json version is not valid SemVer: ${String(version)}`);
  }

  const expectedTag = `v${version}`;
  if (options.tag !== expectedTag) {
    fail(`tag ${options.tag} does not match root package.json version (expected ${expectedTag})`);
  }

  for (const { label, manifest } of collectWorkspaceManifests(root)) {
    if (manifest.version !== version) {
      fail(
        `${label} version ${String(manifest.version)} does not match root package.json version ${version}`,
      );
    }
  }

  const addonManifestPath = join(root, "addons", "pinets", "package.json");
  if (existsSync(addonManifestPath)) {
    const addonManifest = readJson(addonManifestPath, "addons/pinets/package.json");
    if (addonManifest.version !== version) {
      fail(
        `addons/pinets/package.json version ${String(addonManifest.version)} does not match root package.json version ${version}`,
      );
    }
    const addonDockerVersion = dockerfileVersion(
      join(root, "addons", "pinets", "Dockerfile"),
      "addons/pinets/Dockerfile",
    );
    if (addonDockerVersion !== version) {
      fail(
        `addons/pinets/Dockerfile ARG VERSION default (${addonDockerVersion}) does not match root package.json version ${version}`,
      );
    }
  }

  const dockerVersion = dockerfileVersion(
    join(root, "deploy", "Dockerfile"),
    "deploy/Dockerfile",
  );
  if (dockerVersion !== version) {
    fail(
      `deploy/Dockerfile ARG VERSION default (${dockerVersion}) does not match root package.json version ${version}`,
    );
  }

  const constantsPath = join(root, "apps", "server", "src", "pinets", "constants.ts");
  if (existsSync(constantsPath)) {
    const constants = readFileSync(constantsPath, "utf8");
    const constantVersion = /PINETS_ADDON_VERSION\s*=\s*"([^"]+)"/.exec(constants)?.[1];
    if (constantVersion !== version) {
      fail(
        `apps/server/src/pinets/constants.ts PINETS_ADDON_VERSION (${String(constantVersion)}) does not match root package.json version ${version}`,
      );
    }
    if (!constants.includes(`/tree/v${version}/addons/pinets`)) {
      fail(
        `apps/server/src/pinets/constants.ts PINETS_ADDON_SOURCE_URL must reference tag v${version}`,
      );
    }
  }

  const releaseComposePath = join(root, "compose.release.yaml");
  if (existsSync(releaseComposePath)) {
    const compose = readFileSync(releaseComposePath, "utf8");
    if (!compose.includes(`ghcr.io/broda24/chartheart:${version}`)) {
      fail(
        `compose.release.yaml default core image tag does not match version ${version}`,
      );
    }
    if (!compose.includes(`ghcr.io/broda24/chartheart-pinets:${version}`)) {
      fail(
        `compose.release.yaml default pinets add-on image tag does not match version ${version}`,
      );
    }
  }

  const notesFile = `docs/releases/v${version}.md`;
  const notesPath = join(root, notesFile);
  if (!existsSync(notesPath)) {
    fail(`missing release notes file: ${notesFile}`);
  }
  if (readFileSync(notesPath, "utf8").trim().length === 0) {
    fail(`release notes file is empty: ${notesFile}`);
  }

  const prerelease = version.includes("-") ? "true" : "false";

  if (options.githubOutput) {
    const outputPath = process.env.GITHUB_OUTPUT;
    if (outputPath === undefined || outputPath.length === 0) {
      fail("--github-output requires GITHUB_OUTPUT");
    }
    appendFileSync(
      outputPath,
      [
        `version=${version}`,
        `tag=${options.tag}`,
        `prerelease=${prerelease}`,
        `notes_file=${notesFile}`,
        "",
      ].join("\n"),
      "utf8",
    );
  }

  process.stdout.write(
    `release-meta: valid release ${options.tag} (version=${version}, prerelease=${prerelease}, notes=${notesFile})\n`,
  );
}

main();
