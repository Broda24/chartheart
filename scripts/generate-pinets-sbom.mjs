#!/usr/bin/env node
/**
 * Generates the separate SPDX-2.3 SBOM for the optional AGPL-3.0-only PineTS
 * add-on from its own pinned `package-lock.json`.
 *
 * Usage:
 *   node scripts/generate-pinets-sbom.mjs --output chartheart-pinets-0.4.0.spdx.json
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_LOCKFILE = join(repoRoot, "addons", "pinets", "package-lock.json");

function fail(message) {
  process.stderr.write(`pinets-sbom: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = {
    lockfile: DEFAULT_LOCKFILE,
    output: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--lockfile") {
      options.lockfile = argv[index + 1] ?? "";
      index += 1;
    } else if (arg === "--output") {
      options.output = argv[index + 1] ?? "";
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node scripts/generate-pinets-sbom.mjs --output FILE [--lockfile FILE]\n",
      );
      process.exit(0);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  if (options.output.length === 0) {
    fail("--output is required");
  }
  if (options.lockfile.length === 0) {
    fail("--lockfile must not be empty");
  }
  return options;
}

function packageNameFromLockPath(lockPath, rootName) {
  if (lockPath.length === 0) {
    return rootName;
  }
  const marker = "node_modules/";
  const lastIndex = lockPath.lastIndexOf(marker);
  if (lastIndex < 0) {
    return null;
  }
  return lockPath.slice(lastIndex + marker.length);
}

function spdxIdFor(index, name, version) {
  const safe = `${name}-${version}`.replace(/[^A-Za-z0-9.-]+/g, "-");
  return `SPDXRef-Package-npm-${String(index)}-${safe}`;
}

function normalizeLicense(entry) {
  const license = entry.license;
  if (typeof license === "string" && license.trim().length > 0) {
    return license.trim();
  }
  return "NOASSERTION";
}

function purlFor(name, version) {
  const encodedName = encodeURIComponent(name);
  return `pkg:npm/${encodedName}@${encodeURIComponent(version)}`;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const lockfilePath = resolve(options.lockfile);
  if (!existsSync(lockfilePath)) {
    fail(`missing lockfile: ${options.lockfile}`);
  }
  let lock;
  try {
    lock = JSON.parse(readFileSync(lockfilePath, "utf8"));
  } catch (error) {
    fail(`cannot parse lockfile: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (
    typeof lock !== "object" ||
    lock === null ||
    typeof lock.name !== "string" ||
    typeof lock.version !== "string" ||
    typeof lock.packages !== "object" ||
    lock.packages === null
  ) {
    fail("package-lock.json is missing name, version or packages");
  }

  const packages = [];
  let index = 0;
  for (const [lockPath, rawEntry] of Object.entries(lock.packages)) {
    if (typeof rawEntry !== "object" || rawEntry === null) {
      continue;
    }
    const entry = rawEntry;
    if (typeof entry.link === "boolean" && entry.link) {
      continue;
    }
    const name = packageNameFromLockPath(lockPath, lock.name);
    const version = entry.version;
    if (typeof name !== "string" || name.length === 0) {
      continue;
    }
    if (typeof version !== "string" || version.length === 0) {
      continue;
    }
    const license = lockPath.length === 0 ? "AGPL-3.0-only" : normalizeLicense(entry);
    const downloadLocation =
      typeof entry.resolved === "string" && entry.resolved.length > 0
        ? entry.resolved
        : "NOASSERTION";
    const spdxId = spdxIdFor(index, name, version);
    index += 1;
    packages.push({
      SPDXID: spdxId,
      name,
      versionInfo: version,
      downloadLocation,
      filesAnalyzed: false,
      licenseConcluded: license,
      licenseDeclared: license,
      copyrightText: "NOASSERTION",
      sourceInfo: "Generated from the pinned optional AGPL-3.0-only add-on package-lock.json",
      externalRefs: [
        {
          referenceCategory: "PACKAGE-MANAGER",
          referenceType: "purl",
          referenceLocator: purlFor(name, version),
        },
      ],
    });
  }

  if (packages.length === 0) {
    fail("no packages were found in the add-on lockfile");
  }

  const document = {
    spdxVersion: "SPDX-2.3",
    dataLicense: "CC0-1.0",
    SPDXID: "SPDXRef-DOCUMENT",
    name: `chartheart-pinets-${lock.version}`,
    documentNamespace: `https://github.com/Broda24/chartheart/spdx/chartheart-pinets-${lock.version}`,
    creationInfo: {
      created: new Date().toISOString(),
      creators: ["Tool: chartheart-generate-pinets-sbom"],
    },
    packages,
  };

  const outputPath = resolve(options.output);
  writeFileSync(outputPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  process.stdout.write(
    `pinets-sbom: wrote ${options.output} (SPDX-2.3, packages=${String(packages.length)}, license=AGPL-3.0-only)\n`,
  );
}

main();
