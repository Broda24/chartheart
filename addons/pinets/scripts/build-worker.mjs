#!/usr/bin/env node
/**
 * Emits the self-hosted PineTS worker asset (`dist/pine-worker.js`) from the
 * pinned `@luxalgo/vela-pinets` package. The add-on's Vite config strips the
 * package's unused inline Blob worker string from the main bundle, so the
 * worker is shipped once as a same-origin file compatible with
 * `worker-src 'self'`.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { extractEmbeddedWorker } from "./worker-source.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const packagePath = join(
  root,
  "node_modules",
  "@luxalgo",
  "vela-pinets",
  "dist",
  "index.js",
);
let code;
try {
  code = readFileSync(packagePath, "utf8");
} catch (error) {
  process.stderr.write(
    `build-worker: cannot read ${packagePath}: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
}
const extracted = extractEmbeddedWorker(code);
if (extracted === null) {
  process.stderr.write(
    "build-worker: could not locate the embedded @luxalgo/vela-pinets worker source\n",
  );
  process.exit(1);
}
const distDir = join(root, "dist");
mkdirSync(distDir, { recursive: true });
const outputPath = join(distDir, "pine-worker.js");
writeFileSync(outputPath, extracted.source, "utf8");
const rawBytes = Buffer.byteLength(extracted.source, "utf8");
const gzipBytes = gzipSync(Buffer.from(extracted.source), { level: 9 }).length;
const workerBudget = 600_000;
if (gzipBytes > workerBudget) {
  process.stderr.write(
    `build-worker: pine-worker.js gzip ${String(gzipBytes)} B exceeds the ${String(workerBudget)} B Pine chunk budget\n`,
  );
  process.exit(1);
}
process.stdout.write(
  `build-worker: emitted dist/pine-worker.js raw=${String(rawBytes)} B gzip=${String(gzipBytes)} B (Pine chunk budget ${String(workerBudget)} B)\n`,
);
