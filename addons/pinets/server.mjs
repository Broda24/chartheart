#!/usr/bin/env node
/**
 * Minimal static + health server for the optional AGPL-3.0-only PineTS
 * preview add-on. No external runtime dependencies, no database, no vault
 * secret and no outbound network calls.
 */
import { createServer } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const distDir = resolve(root, "dist");
const packageJson = JSON.parse(
  readFileSync(join(root, "package.json"), "utf8"),
);
const version = String(packageJson.version ?? "0.0.0");
const sourceUrl =
  process.env.CHARTHEART_PINETS_SOURCE_URL ??
  `https://github.com/Broda24/chartheart/tree/v${version}/addons/pinets`;
const LICENSE = "AGPL-3.0-only";
const PORT = parsePort(process.env.PORT ?? "8090");
const HOST = process.env.HOST ?? "0.0.0.0";

const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join("; ");

// Same-origin dedicated workers use their own script response CSP. PineTS
// transpiles and evaluates Pine with Function() inside the worker only; the
// preview document stays on strict script-src 'self' and the worker has no
// network/DOM/secret access (connect-src 'none').
const WORKER_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-eval'",
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join("; ");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const PUBLIC_TEXT_FILES = new Map([
  ["/LICENSE", join(root, "LICENSE")],
  ["/NOTICE", join(root, "NOTICE")],
  ["/VELA-LICENSE", join(root, "VELA-LICENSE")],
  ["/VELA-NOTICE", join(root, "VELA-NOTICE")],
]);

function parsePort(raw) {
  const port = Number.parseInt(raw, 10);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid PORT value: ${raw}`);
  }
  return port;
}

function setCommonHeaders(response, contentType, csp = PREVIEW_CSP) {
  response.setHeader("content-type", contentType);
  response.setHeader("cache-control", "no-store");
  response.setHeader("x-content-type-options", "nosniff");
  response.setHeader("referrer-policy", "no-referrer");
  response.setHeader("x-frame-options", "SAMEORIGIN");
  response.setHeader("cross-origin-resource-policy", "same-origin");
  response.setHeader("content-security-policy", csp);
}

function sendText(response, status, contentType, body) {
  setCommonHeaders(response, contentType);
  response.statusCode = status;
  response.end(body);
}

function sendJson(response, status, body) {
  const payload = JSON.stringify(body);
  setCommonHeaders(response, "application/json; charset=utf-8");
  response.setHeader("content-length", String(Buffer.byteLength(payload)));
  response.statusCode = status;
  response.end(payload);
}

function resolveStaticPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (
    decoded.length === 0 ||
    decoded.includes("\0") ||
    decoded.includes("\\") ||
    decoded.includes("..")
  ) {
    return null;
  }
  const normalized = decoded === "/" ? "/index.html" : decoded;
  const candidate = resolve(distDir, `.${normalized}`);
  if (candidate !== distDir && !candidate.startsWith(`${distDir}${sep}`)) {
    return null;
  }
  return candidate;
}

const server = createServer((request, response) => {
  try {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.setHeader("allow", "GET, HEAD");
      sendJson(response, 405, {
        error: { code: "method_not_allowed", message: "Only GET and HEAD are supported." },
      });
      return;
    }
    const rawUrl = request.url ?? "/";
    let pathname;
    try {
      pathname = new URL(rawUrl, "http://127.0.0.1").pathname;
    } catch {
      sendJson(response, 400, {
        error: { code: "bad_request", message: "Invalid request path." },
      });
      return;
    }
    if (pathname === "/health" || pathname === "/health/") {
      sendJson(response, 200, {
        status: "ok",
        service: "pinets-preview",
        addon: "pinets",
        version,
        license: LICENSE,
        engine: "PineWorkerEngine",
        workerMode: "self-hosted",
        workerPath: "/pine-worker.js",
        previewOnly: true,
        sourceUrl,
      });
      return;
    }
    if (pathname === "/SOURCE" || pathname === "/source") {
      sendText(
        response,
        200,
        "text/plain; charset=utf-8",
        [
          "Chartheart PineTS add-on (AGPL-3.0-only)",
          `Version: ${version}`,
          `Corresponding source: ${sourceUrl}`,
          "Repository: https://github.com/Broda24/chartheart",
          "License: GNU Affero General Public License v3.0 only",
          "",
        ].join("\n"),
      );
      return;
    }
    const publicText = PUBLIC_TEXT_FILES.get(pathname);
    if (publicText !== undefined) {
      if (!existsSync(publicText)) {
        sendJson(response, 404, {
          error: { code: "not_found", message: "File not found." },
        });
        return;
      }
      sendText(
        response,
        200,
        "text/plain; charset=utf-8",
        readFileSync(publicText, "utf8"),
      );
      return;
    }
    // Never expose package metadata or server internals as static files.
    if (
      pathname === "/package.json" ||
      pathname === "/package-lock.json" ||
      pathname === "/server.mjs" ||
      pathname.startsWith("/scripts/") ||
      pathname.startsWith("/src/")
    ) {
      sendJson(response, 404, {
        error: { code: "not_found", message: "File not found." },
      });
      return;
    }
    const filePath = resolveStaticPath(pathname);
    if (filePath === null) {
      sendJson(response, 400, {
        error: { code: "invalid_path", message: "Invalid static path." },
      });
      return;
    }
    if (!existsSync(filePath)) {
      sendJson(response, 404, {
        error: { code: "not_found", message: "File not found." },
      });
      return;
    }
    const stats = statSync(filePath);
    if (!stats.isFile()) {
      sendJson(response, 404, {
        error: { code: "not_found", message: "File not found." },
      });
      return;
    }
    const extension = filePath.slice(filePath.lastIndexOf(".")).toLowerCase();
    const contentType = MIME_TYPES[extension] ?? "application/octet-stream";
    const csp = pathname === "/pine-worker.js" ? WORKER_CSP : PREVIEW_CSP;
    setCommonHeaders(response, contentType, csp);
    response.setHeader("content-length", String(stats.size));
    response.statusCode = 200;
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    const stream = createReadStream(filePath);
    stream.on("error", () => {
      if (!response.headersSent) {
        sendJson(response, 500, {
          error: { code: "read_error", message: "Could not read static file." },
        });
      } else {
        response.destroy();
      }
    });
    stream.pipe(response);
  } catch {
    if (!response.headersSent) {
      sendJson(response, 500, {
        error: { code: "internal_error", message: "Request failed." },
      });
    } else {
      response.destroy();
    }
  }
});

server.listen(PORT, HOST, () => {
  process.stdout.write(
    `${JSON.stringify({
      service: "pinets-preview",
      event: "listening",
      port: PORT,
      host: HOST,
      license: LICENSE,
      version,
    })}\n`,
  );
});

function shutdown(signal) {
  process.stdout.write(
    `${JSON.stringify({ service: "pinets-preview", event: "shutdown", signal })}\n`,
  );
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5_000).unref();
}

process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));
