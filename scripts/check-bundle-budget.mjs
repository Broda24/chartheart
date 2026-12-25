#!/usr/bin/env node
/**
 * Enforces the gzip size budget for the app shell plus Market Pulse route.
 *
 * Measures the JavaScript assets referenced by apps/web/dist/index.html
 * (entry scripts and modulepreload links). Lazy-loaded route chunks for later
 * milestones are not referenced by index.html and therefore not included in
 * the shell + Market Pulse budget.
 *
 * Usage:
 *   node scripts/check-bundle-budget.mjs [--dist-dir DIR] [--budget-bytes N]
 */
import { existsSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import process from "node:process";
import { gzipSync } from "node:zlib";

const DEFAULT_BUDGET_BYTES = 300 * 1000;

function fail(message) {
  process.stderr.write(`bundle-budget: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const options = {
    distDir: null,
    budgetBytes: DEFAULT_BUDGET_BYTES,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dist-dir") {
      options.distDir = argv[index + 1] ?? null;
      index += 1;
    } else if (arg === "--budget-bytes") {
      const raw = argv[index + 1];
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1) {
        fail(`invalid --budget-bytes value: ${String(raw)}`);
      }
      options.budgetBytes = parsed;
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node scripts/check-bundle-budget.mjs [--dist-dir DIR] [--budget-bytes N]\n",
      );
      process.exit(0);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }

  const envBudget = process.env.CHARTHEART_JS_BUDGET_BYTES;
  if (options.budgetBytes === DEFAULT_BUDGET_BYTES && envBudget !== undefined) {
    const parsed = Number(envBudget);
    if (!Number.isInteger(parsed) || parsed < 1) {
      fail(`invalid CHARTHEART_JS_BUDGET_BYTES value: ${envBudget}`);
    }
    options.budgetBytes = parsed;
  }
  return options;
}

function attribute(tag, name) {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, "i");
  return pattern.exec(tag)?.[1] ?? null;
}

function shellJavaScriptReferences(html) {
  const references = new Set();
  for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
    const src = attribute(match[0], "src");
    if (src !== null && src.split("?")[0].endsWith(".js")) {
      references.add(src);
    }
  }
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = attribute(match[0], "rel");
    const href = attribute(match[0], "href");
    if (
      rel !== null &&
      rel.split(/\s+/).includes("modulepreload") &&
      href !== null &&
      href.split("?")[0].endsWith(".js")
    ) {
      references.add(href);
    }
  }
  return [...references].sort();
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const distDir = resolve(options.distDir ?? resolve(process.cwd(), "apps/web/dist"));
  const indexPath = resolve(distDir, "index.html");
  if (!existsSync(indexPath)) {
    fail(`missing ${relative(process.cwd(), indexPath) || indexPath}; run pnpm build first`);
  }

  const html = readFileSync(indexPath, "utf8");
  const references = shellJavaScriptReferences(html);
  if (references.length === 0) {
    fail(`no shell JavaScript assets referenced by ${indexPath}`);
  }

  let totalGzip = 0;
  let totalRaw = 0;
  const distPrefix = `${resolve(distDir)}${sep}`;
  for (const reference of references) {
    const cleanReference = reference.split("?")[0] ?? reference;
    const assetPath = resolve(distDir, cleanReference.replace(/^\/+/, ""));
    if (!assetPath.startsWith(distPrefix)) {
      fail(`asset reference escapes dist directory: ${reference}`);
    }
    if (!existsSync(assetPath)) {
      fail(`referenced shell asset is missing: ${reference}`);
    }
    const buffer = readFileSync(assetPath);
    const gzipSize = gzipSync(buffer, { level: 9 }).length;
    totalGzip += gzipSize;
    totalRaw += buffer.length;
    process.stdout.write(
      `bundle-budget: ${reference} raw=${String(buffer.length)} B gzip=${String(gzipSize)} B\n`,
    );
  }

  const usedPercent = Math.round((totalGzip / options.budgetBytes) * 1000) / 10;
  process.stdout.write(
    `bundle-budget: shell+Market Pulse raw=${String(totalRaw)} B gzip=${String(totalGzip)} B (budget ${String(options.budgetBytes)} B, ${String(usedPercent)}% used)\n`,
  );

  if (totalGzip > options.budgetBytes) {
    fail(
      `shell+Market Pulse gzip budget exceeded: ${String(totalGzip)} B > ${String(options.budgetBytes)} B`,
    );
  }
}

main();
