#!/usr/bin/env node
/**
 * Local build, bundle-budget, license and separation checks for the optional
 * AGPL-3.0-only PineTS add-on.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
  process.stderr.write(`addon-check: ${message}\n`);
  process.exit(1);
}

function requireFile(relativePath) {
  const path = join(root, relativePath);
  if (!existsSync(path)) {
    fail(`missing ${relativePath}`);
  }
  return path;
}

function requireMarkers(relativePath, markers) {
  const text = readFileSync(requireFile(relativePath), "utf8");
  for (const marker of markers) {
    if (!text.includes(marker)) {
      fail(`${relativePath} is missing marker: ${marker}`);
    }
  }
  return text;
}

const manifest = JSON.parse(
  readFileSync(requireFile("package.json"), "utf8"),
);
if (manifest.license !== "AGPL-3.0-only") {
  fail(`package.json license must be AGPL-3.0-only (found ${String(manifest.license)})`);
}
const expectedPins = {
  "@luxalgo/vela": "0.11.7",
  "@luxalgo/vela-ui": "0.4.7",
  "@luxalgo/vela-pinets": "0.3.8",
  pinets: "0.13.2",
};
for (const [name, version] of Object.entries(expectedPins)) {
  if (manifest.dependencies?.[name] !== version) {
    fail(
      `package.json must pin ${name} exactly to ${version} (found ${String(manifest.dependencies?.[name])})`,
    );
  }
}
requireFile("package-lock.json");
requireMarkers("LICENSE", [
  "GNU AFFERO GENERAL PUBLIC LICENSE",
  "Version 3",
]);
requireMarkers("NOTICE", [
  "AGPL-3.0-only",
  "LuxAlgo",
  "ATTRIBUTION REQUIREMENT",
  "@luxalgo/vela-pinets",
  "pinets",
  "https://github.com/Broda24/chartheart",
]);
requireMarkers("VELA-LICENSE", ["Apache License", "Version 2.0"]);
requireMarkers("VELA-NOTICE", ["LuxAlgo", "ATTRIBUTION REQUIREMENT"]);
requireMarkers("server.mjs", [
  "/health",
  "worker-src 'self'",
  "default-src 'none'",
  "connect-src 'self'",
  "frame-ancestors 'self'",
  "script-src 'self' 'unsafe-eval'",
  "connect-src 'none'",
  "AGPL-3.0-only",
]);
const dockerfile = requireMarkers("Dockerfile", [
  "npm ci",
  "npm ci --omit=dev",
  "npm run build",
  "COPY --from=builder /app/package-lock.json ./package-lock.json",
  "COPY --from=builder /app/LICENSE ./LICENSE",
  "COPY --from=builder /app/NOTICE ./NOTICE",
  "COPY --from=builder /app/VELA-LICENSE ./VELA-LICENSE",
  "COPY --from=builder /app/VELA-NOTICE ./VELA-NOTICE",
  "COPY --from=prod-deps /app/node_modules ./node_modules",
  "COPY sandbox.mjs ./sandbox.mjs",
  "COPY backtest-child.mjs ./backtest-child.mjs",
  "COPY engine.mjs ./engine.mjs",
  "chown -R node:node /spool",
  "USER node",
  'org.opencontainers.image.licenses="AGPL-3.0-only"',
]);
requireMarkers("sandbox.mjs", [
  "chartheart.backtest.request",
  "SIGKILL",
  "spool",
  "concurrency: 1",
]);
requireMarkers("backtest-child.mjs", [
  "chartheart.backtest.result",
  "runBacktest",
]);
requireMarkers("engine.mjs", [
  "pinets",
  "MAX_TRADES",
  "not a TradingView parity guarantee",
  "not investment advice",
]);
if (/COPY\s+\.\s+\./.test(dockerfile)) {
  fail("Dockerfile must copy explicit files, not the whole repository context");
}

const indexPath = requireFile("dist/index.html");
const indexHtml = readFileSync(indexPath, "utf8");
if (!indexHtml.includes('<div id="chart"')) {
  fail("built index.html is missing the #chart mount");
}
if (!/src="(?:\.\/|\/pinets-addon\/)assets\/[^"]+\.js"/.test(indexHtml)) {
  fail("built index.html must reference a hashed assets/*.js preview bundle");
}
const workerPath = requireFile("dist/pine-worker.js");
const workerSource = readFileSync(workerPath, "utf8");
for (const marker of ['"prepare"', '"execute"', "postMessage"]) {
  if (!workerSource.includes(marker)) {
    fail(`dist/pine-worker.js is missing worker marker ${marker}`);
  }
}
const workerGzip = gzipSync(Buffer.from(workerSource), { level: 9 }).length;
const workerBudget = 600_000;
if (workerGzip > workerBudget) {
  fail(
    `pine-worker.js gzip ${String(workerGzip)} B exceeds the ${String(workerBudget)} B Pine chunk budget`,
  );
}

const assetsDir = join(root, "dist", "assets");
if (!existsSync(assetsDir)) {
  fail("missing dist/assets directory");
}
const jsFiles = readdirSync(assetsDir).filter((name) => name.endsWith(".js"));
if (jsFiles.length === 0) {
  fail("no built JavaScript assets found");
}
let mainRaw = 0;
let mainGzip = 0;
let mainSource = "";
for (const name of jsFiles) {
  const buffer = readFileSync(join(assetsDir, name));
  mainRaw += buffer.length;
  mainGzip += gzipSync(buffer, { level: 9 }).length;
  mainSource += buffer.toString("utf8");
}
const mainBudget = 1_100_000;
if (mainGzip > mainBudget) {
  fail(
    `main preview gzip ${String(mainGzip)} B exceeds the ${String(mainBudget)} B budget`,
  );
}
if (mainSource.includes('"use strict";(()=>{')) {
  fail("main preview bundle still contains the embedded inline Pine worker");
}
for (const marker of [
  "Chartheart EMA 20",
  "Chartheart EMA Cross",
  "strategy.percent_of_equity",
  "/api/market/chart/bars",
  "/pinets-addon/pine-worker.js",
]) {
  if (!mainSource.includes(marker)) {
    fail(`main preview bundle is missing expected marker: ${marker}`);
  }
}
for (const marker of [
  'id="pinets-loaded-indicator"',
  'id="pinets-loaded-strategy"',
  'data-testid="pinets-diagnostics"',
  'data-testid="pinets-script-input"',
  'data-testid="pinets-run-script"',
  'data-testid="pinets-script-error"',
  'role="alert"',
  'data-testid="pinets-trade-count"',
  'data-testid="pinets-sample-indicator"',
  'data-testid="pinets-sample-strategy"',
]) {
  if (!indexHtml.includes(marker)) {
    fail(`index.html is missing expected marker: ${marker}`);
  }
}
for (const forbidden of [
  "/api/settings",
  "/api/auth",
  "/api/macro",
  "/api/news",
  "/api/audit",
  "/api/quant",
  "/api/market/chart/pinets",
  "vault_secrets",
]) {
  if (mainSource.includes(forbidden)) {
    fail(`preview bundle unexpectedly references forbidden endpoint ${forbidden}`);
  }
}
if (!mainSource.includes("workerUrl") && !mainSource.includes("pine-worker.js")) {
  fail("preview bundle does not configure the self-hosted workerUrl");
}

const stat = statSync(workerPath);
process.stdout.write(
  `addon-check: preview assets raw=${String(mainRaw)} B gzip=${String(mainGzip)} B (budget ${String(mainBudget)} B)\n`,
);
process.stdout.write(
  `addon-check: pine-worker.js raw=${String(stat.size)} B gzip=${String(workerGzip)} B (Pine chunk budget ${String(workerBudget)} B)\n`,
);
process.stdout.write(
  `addon-check: PASS (AGPL-3.0-only license/notices, pinned Vela/Pine versions, self-hosted worker, no settings/secrets endpoints, budgets)\n`,
);
