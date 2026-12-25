#!/usr/bin/env node
/**
 * Validates that the core image SBOM contains no PineTS packages while the
 * separate AGPL add-on SBOM does contain the pinned PineTS runtime.
 *
 * Usage:
 *   node scripts/check-sbom-boundary.mjs --mode core --file chartheart-0.3.0.spdx.json
 *   node scripts/check-sbom-boundary.mjs --mode addon --file chartheart-pinets-0.3.0.spdx.json
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

const PINE_PATTERN = /(^|[^a-z0-9-])(pinets|vela-pinets|@vela-pinets)(?=$|[^a-z0-9-])/i;

function fail(message) {
  process.stderr.write(`sbom-boundary: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = { mode: null, file: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--mode") {
      options.mode = argv[index + 1] ?? null;
      index += 1;
    } else if (arg === "--file") {
      options.file = argv[index + 1] ?? null;
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node scripts/check-sbom-boundary.mjs --mode core|addon --file FILE\n",
      );
      process.exit(0);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  if (options.mode !== "core" && options.mode !== "addon") {
    fail("--mode must be core or addon");
  }
  if (options.file === null || options.file.length === 0) {
    fail("--file is required");
  }
  return options;
}

function packageNames(document) {
  if (!Array.isArray(document.packages)) {
    fail("SBOM packages must be an array");
  }
  const names = [];
  for (const entry of document.packages) {
    if (typeof entry === "object" && entry !== null) {
      const record = entry;
      for (const field of ["name", "SPDXID", "versionInfo"]) {
        const value = record[field];
        if (typeof value === "string") {
          names.push(value);
        }
      }
      if (typeof record.externalRefs === "object" && record.externalRefs !== null) {
        for (const reference of Array.isArray(record.externalRefs)
          ? record.externalRefs
          : []) {
          if (
            typeof reference === "object" &&
            reference !== null &&
            typeof reference.referenceLocator === "string"
          ) {
            names.push(reference.referenceLocator);
          }
        }
      }
    }
  }
  return names;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const filePath = resolve(options.file);
  if (!existsSync(filePath)) {
    fail(`SBOM file does not exist: ${options.file}`);
  }
  let document;
  try {
    document = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    fail(`cannot parse SBOM JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (
    typeof document !== "object" ||
    document === null ||
    typeof document.spdxVersion !== "string" ||
    !Array.isArray(document.packages) ||
    document.packages.length === 0
  ) {
    fail("SBOM must be a non-empty SPDX JSON document with packages");
  }
  const names = packageNames(document);
  const pineNames = names.filter((name) => PINE_PATTERN.test(name));
  if (options.mode === "core") {
    if (pineNames.length > 0) {
      fail(
        `core SBOM contains forbidden PineTS packages: ${pineNames.slice(0, 5).join(", ")}`,
      );
    }
    process.stdout.write(
      `sbom-boundary: PASS core SBOM ${options.file} (spdxVersion=${document.spdxVersion}, packages=${String(document.packages.length)}, no PineTS packages)\n`,
    );
    return;
  }
  if (pineNames.length === 0) {
    fail("addon SBOM is missing the expected PineTS packages (pinets / vela-pinets)");
  }
  const raw = JSON.stringify(document);
  if (!/AGPL-3\.0(-only)?/i.test(raw)) {
    fail("addon SBOM does not record an AGPL-3.0-only license");
  }
  process.stdout.write(
    `sbom-boundary: PASS addon SBOM ${options.file} (spdxVersion=${document.spdxVersion}, packages=${String(document.packages.length)}, PineTS entries=${String(pineNames.length)}, AGPL-3.0-only)\n`,
  );
}

main();
