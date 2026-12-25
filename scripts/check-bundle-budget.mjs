#!/usr/bin/env node
/**
 * Enforces the gzip size budgets for:
 *   1. the app shell plus Market Pulse route (JavaScript referenced by
 *      apps/web/dist/index.html), and
 *   2. the lazy-loaded Chart route chunks (Vite manifest dynamic entry and its
 *      static imports, excluding the already-loaded shell).
 *
 * The chart route must stay out of index.html references so navigating from
 * Market Pulse never loads the Vela chart bundle.
 *
 * Usage:
 *   node scripts/check-bundle-budget.mjs
 *     [--dist-dir DIR]
 *     [--budget-bytes N]
 *     [--chart-budget-bytes N]
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import process from "node:process";
import { gzipSync } from "node:zlib";

const DEFAULT_BUDGET_BYTES = 300 * 1000;
const DEFAULT_CHART_BUDGET_BYTES = 650 * 1000;
const CHART_ROUTE_PATTERN = /Charts(?:Page|Workspace)\.tsx?$|(?:^|[-/])Charts(?:Page|Workspace)?[-.]/;

function fail(message) {
  process.stderr.write(`bundle-budget: ${message}\n`);
  process.exit(1);
}

function parsePositiveInteger(raw, label) {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    fail(`invalid ${label} value: ${String(raw)}`);
  }
  return parsed;
}

function parseArgs(argv) {
  const options = {
    distDir: null,
    budgetBytes: DEFAULT_BUDGET_BYTES,
    chartBudgetBytes: DEFAULT_CHART_BUDGET_BYTES,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dist-dir") {
      options.distDir = argv[index + 1] ?? null;
      index += 1;
    } else if (arg === "--budget-bytes") {
      options.budgetBytes = parsePositiveInteger(
        argv[index + 1],
        "--budget-bytes",
      );
      index += 1;
    } else if (arg === "--chart-budget-bytes") {
      options.chartBudgetBytes = parsePositiveInteger(
        argv[index + 1],
        "--chart-budget-bytes",
      );
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node scripts/check-bundle-budget.mjs [--dist-dir DIR] [--budget-bytes N] [--chart-budget-bytes N]\n",
      );
      process.exit(0);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }

  const envBudget = process.env.CHARTHEART_JS_BUDGET_BYTES;
  if (options.budgetBytes === DEFAULT_BUDGET_BYTES && envBudget !== undefined) {
    options.budgetBytes = parsePositiveInteger(
      envBudget,
      "CHARTHEART_JS_BUDGET_BYTES",
    );
  }
  const envChartBudget = process.env.CHARTHEART_CHART_JS_BUDGET_BYTES;
  if (
    options.chartBudgetBytes === DEFAULT_CHART_BUDGET_BYTES &&
    envChartBudget !== undefined
  ) {
    options.chartBudgetBytes = parsePositiveInteger(
      envChartBudget,
      "CHARTHEART_CHART_JS_BUDGET_BYTES",
    );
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

function measureFiles(distDir, references, label) {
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
      fail(`referenced ${label} asset is missing: ${reference}`);
    }
    const buffer = readFileSync(assetPath);
    const gzipSize = gzipSync(buffer, { level: 9 }).length;
    totalGzip += gzipSize;
    totalRaw += buffer.length;
    process.stdout.write(
      `bundle-budget: ${label} ${reference} raw=${String(buffer.length)} B gzip=${String(gzipSize)} B\n`,
    );
  }
  return { totalGzip, totalRaw };
}

function normalizeAssetFile(file) {
  return file.startsWith("/") ? file : `/${file}`;
}

function manifestStaticClosure(manifest, startKey) {
  const files = new Set();
  const visited = new Set();
  const visit = (key) => {
    if (visited.has(key)) {
      return;
    }
    visited.add(key);
    const entry = manifest[key];
    if (entry === undefined || typeof entry !== "object" || entry === null) {
      return;
    }
    if (typeof entry.file === "string" && entry.file.endsWith(".js")) {
      files.add(normalizeAssetFile(entry.file));
    }
    for (const imported of Array.isArray(entry.imports) ? entry.imports : []) {
      if (typeof imported === "string") {
        visit(imported);
      }
    }
  };
  visit(startKey);
  return files;
}

function chartRouteReferencesFromManifest(manifest, shellReferences) {
  const entry = Object.entries(manifest).find(
    ([, value]) =>
      typeof value === "object" &&
      value !== null &&
      value.isEntry === true &&
      (value.src === "index.html" || value.file === "assets/index.js"),
  );
  if (entry === undefined) {
    fail("Vite manifest has no index entry");
  }
  const shellKeys = new Set([entry[0]]);
  for (const [key, value] of Object.entries(manifest)) {
    if (
      typeof value === "object" &&
      value !== null &&
      typeof value.file === "string" &&
      shellReferences.some(
        (reference) =>
          normalizeAssetFile(reference) === normalizeAssetFile(value.file),
      )
    ) {
      shellKeys.add(key);
    }
  }
  const candidates = Object.entries(manifest).filter(
    ([key, value]) =>
      typeof value === "object" &&
      value !== null &&
      value.isDynamicEntry === true &&
      (CHART_ROUTE_PATTERN.test(key) ||
        (typeof value.src === "string" && CHART_ROUTE_PATTERN.test(value.src))),
  );
  if (candidates.length === 0) {
    fail("Vite manifest has no lazy Chart route dynamic entry");
  }
  const chartFiles = new Set();
  for (const [key, value] of candidates) {
    if (
      typeof value === "object" &&
      value !== null &&
      typeof value.file === "string" &&
      shellReferences.some(
        (reference) =>
          normalizeAssetFile(reference) === normalizeAssetFile(value.file),
      )
    ) {
      fail(
        `Chart route chunk is referenced by index.html and would load eagerly: ${normalizeAssetFile(value.file)}`,
      );
    }
    for (const file of manifestStaticClosure(manifest, key)) {
      const shellEntry = Object.entries(manifest).find(
        ([, entryValue]) =>
          typeof entryValue === "object" &&
          entryValue !== null &&
          typeof entryValue.file === "string" &&
          normalizeAssetFile(entryValue.file) === file,
      );
      if (shellEntry !== undefined && shellKeys.has(shellEntry[0])) {
        continue;
      }
      chartFiles.add(file);
    }
  }
  return [...chartFiles].sort();
}

function chartRouteReferencesFromAssets(distDir, shellReferences) {
  const assetsDir = resolve(distDir, "assets");
  if (!existsSync(assetsDir)) {
    return [];
  }
  const shellSet = new Set(shellReferences.map(normalizeAssetFile));
  const chartFiles = [];
  for (const name of readdirSync(assetsDir)) {
    if (!name.endsWith(".js")) {
      continue;
    }
    const reference = `/assets/${name}`;
    if (!/^Charts(?:Page|Workspace)?[-.]/.test(name)) {
      continue;
    }
    if (shellSet.has(reference)) {
      fail(
        `Chart route chunk is referenced by index.html and would load eagerly: ${reference}`,
      );
    }
    chartFiles.push(reference);
  }
  return chartFiles.sort();
}

function enforceBudget(name, totalGzip, totalRaw, budgetBytes) {
  const usedPercent = Math.round((totalGzip / budgetBytes) * 1000) / 10;
  process.stdout.write(
    `bundle-budget: ${name} raw=${String(totalRaw)} B gzip=${String(totalGzip)} B (budget ${String(budgetBytes)} B, ${String(usedPercent)}% used)\n`,
  );
  if (totalGzip > budgetBytes) {
    fail(
      `${name} gzip budget exceeded: ${String(totalGzip)} B > ${String(budgetBytes)} B`,
    );
  }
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
  const shell = measureFiles(distDir, references, "shell");
  enforceBudget(
    "shell+Market Pulse",
    shell.totalGzip,
    shell.totalRaw,
    options.budgetBytes,
  );

  const manifestPath = resolve(distDir, ".vite", "manifest.json");
  let chartReferences;
  if (existsSync(manifestPath)) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch {
      fail(`cannot parse Vite manifest ${manifestPath}`);
    }
    chartReferences = chartRouteReferencesFromManifest(manifest, references);
    if (chartReferences.length === 0) {
      fail("lazy Chart route manifest entry resolved to no JavaScript chunks");
    }
    for (const reference of chartReferences) {
      if (references.some((shellReference) => normalizeAssetFile(shellReference) === reference)) {
        fail(
          `Chart route chunk is referenced by index.html and would load eagerly: ${reference}`,
        );
      }
    }
  } else {
    chartReferences = chartRouteReferencesFromAssets(distDir, references);
    if (chartReferences.length === 0) {
      process.stdout.write(
        "bundle-budget: lazy Chart route chunks not present in dist; chart budget skipped\n",
      );
      return;
    }
  }

  const chart = measureFiles(distDir, chartReferences, "chart route");
  enforceBudget(
    "chart route",
    chart.totalGzip,
    chart.totalRaw,
    options.chartBudgetBytes,
  );
}

main();
