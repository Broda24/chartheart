import type { FastifyInstance, FastifyReply } from "fastify";
import type { AuthStore } from "@chartheart/db";
import type { AuthRuntimeConfig, Logger } from "@chartheart/shared";
import { resolveSessionFromCookie } from "../auth.js";
import {
  PINETS_ADDON_LICENSE,
  PINETS_ADDON_SOURCE_URL,
  PINETS_ADDON_VERSION,
  PINETS_PREVIEW_CSP,
  PINETS_PREVIEW_PATH,
  PINETS_PROXY_PREFIX,
  PINETS_STATUS_PATH,
  PINETS_WORKER_CSP,
  PINETS_WORKER_PATH,
  isPinetsProxyPath,
  pinetsCspForPath,
} from "./constants.js";

export {
  PINETS_ADDON_LICENSE,
  PINETS_ADDON_SOURCE_URL,
  PINETS_ADDON_VERSION,
  PINETS_PREVIEW_CSP,
  PINETS_PREVIEW_PATH,
  PINETS_PROXY_PREFIX,
  PINETS_STATUS_PATH,
  PINETS_WORKER_CSP,
  PINETS_WORKER_PATH,
  isPinetsProxyPath,
  pinetsCspForPath,
};

const DEFAULT_PROXY_TIMEOUT_MS = 5_000;
const DEFAULT_PROXY_MAX_BYTES = 8_000_000;
const ALLOWED_FILE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DENIED_PROXY_PATHS = new Set([
  "package.json",
  "package-lock.json",
  "server.mjs",
  "health",
  "dist",
]);
const DENIED_PROXY_PREFIXES = ["scripts/", "src/", "node_modules/"];
const ALLOWED_UPSTREAM_CONTENT_TYPES = new Map<string, string>([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".md", "text/plain; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".ico", "image/x-icon"],
  [".woff2", "font/woff2"],
]);
const TEXT_PUBLIC_FILES = new Set([
  "LICENSE",
  "NOTICE",
  "SOURCE",
  "VELA-LICENSE",
  "VELA-NOTICE",
]);

export interface PinetsRoutesOptions {
  readonly authStore: AuthStore;
  readonly authConfig: AuthRuntimeConfig;
  readonly clock: () => Date;
  readonly logger: Logger;
  readonly addonUrl?: string;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

interface PinetsStatusResponse {
  readonly status: "disabled" | "enabled";
  readonly enabled: boolean;
  readonly addon: "pinets";
  readonly license: typeof PINETS_ADDON_LICENSE;
  readonly engine: "PineWorkerEngine";
  readonly workerMode: "self-hosted";
  readonly previewOnly: true;
  readonly previewUrl: string | null;
  readonly workerUrl: string | null;
  readonly sourceUrl: string | null;
  readonly version: string | null;
  readonly message: string;
}

function sendError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
): FastifyReply {
  return reply
    .header("cache-control", "no-store")
    .code(statusCode)
    .send({ error: { code, message } });
}

function normalizeAddonPath(rawUrl: string): string | null {
  const pathname = rawUrl.split("?")[0] ?? "";
  const prefix = `${PINETS_PROXY_PREFIX}/`;
  if (!pathname.startsWith(prefix)) {
    return null;
  }
  const rawRelative = pathname.slice(prefix.length);
  const relative = rawRelative.length === 0 ? "index.html" : rawRelative;
  if (
    relative.length > 512 ||
    relative.includes("%") ||
    relative.includes("\\") ||
    relative.includes("\0") ||
    relative.includes("//") ||
    relative.startsWith("/") ||
    relative.endsWith("/")
  ) {
    return null;
  }
  const segments = relative.split("/");
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      !ALLOWED_FILE_SEGMENT.test(segment)
    ) {
      return null;
    }
  }
  if (
    DENIED_PROXY_PATHS.has(relative) ||
    DENIED_PROXY_PREFIXES.some((denied) => relative.startsWith(denied)) ||
    (!relative.includes(".") && !TEXT_PUBLIC_FILES.has(relative))
  ) {
    return null;
  }
  return relative;
}

function contentTypeFor(
  relativePath: string,
  upstreamContentType: string | null,
): string {
  const dot = relativePath.lastIndexOf(".");
  const extension =
    dot >= 0 ? relativePath.slice(dot).toLowerCase() : "";
  const mapped = ALLOWED_UPSTREAM_CONTENT_TYPES.get(extension);
  if (mapped !== undefined) {
    return mapped;
  }
  if (TEXT_PUBLIC_FILES.has(relativePath)) {
    return "text/plain; charset=utf-8";
  }
  if (upstreamContentType !== null) {
    const normalized = upstreamContentType.split(";")[0]?.trim().toLowerCase() ?? "";
    for (const allowed of ALLOWED_UPSTREAM_CONTENT_TYPES.values()) {
      if (allowed.split(";")[0] === normalized) {
        return allowed;
      }
    }
  }
  return "application/octet-stream";
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" || error.name === "TimeoutError")
  );
}

export function registerPinetsRoutes(
  app: FastifyInstance,
  options: PinetsRoutesOptions,
): void {
  const addonUrl = options.addonUrl;
  const timeoutMs = Math.max(50, options.timeoutMs ?? DEFAULT_PROXY_TIMEOUT_MS);
  const maxBytes = Math.max(1_024, options.maxBytes ?? DEFAULT_PROXY_MAX_BYTES);
  const authOptions = {
    store: options.authStore,
    config: options.authConfig,
    clock: options.clock,
  };

  app.get(PINETS_STATUS_PATH, async (_request, reply) => {
    const enabled = addonUrl !== undefined && addonUrl.length > 0;
    const response: PinetsStatusResponse = enabled
      ? {
          status: "enabled",
          enabled: true,
          addon: "pinets",
          license: PINETS_ADDON_LICENSE,
          engine: "PineWorkerEngine",
          workerMode: "self-hosted",
          previewOnly: true,
          previewUrl: PINETS_PREVIEW_PATH,
          workerUrl: PINETS_WORKER_PATH,
          sourceUrl: PINETS_ADDON_SOURCE_URL,
          version: PINETS_ADDON_VERSION,
          message:
            "Optional AGPL-3.0-only PineTS preview add-on is configured. The browser preview remains opt-in and preview-only.",
        }
      : {
          status: "disabled",
          enabled: false,
          addon: "pinets",
          license: PINETS_ADDON_LICENSE,
          engine: "PineWorkerEngine",
          workerMode: "self-hosted",
          previewOnly: true,
          previewUrl: null,
          workerUrl: null,
          sourceUrl: null,
          version: null,
          message:
            "Optional AGPL-3.0-only PineTS preview add-on is off by default. Enable the pinets Compose profile and set CHARTHEART_PINETS_ADDON_URL to opt in.",
        };
    return reply.header("cache-control", "no-store").code(200).send(response);
  });

  app.get(`${PINETS_PROXY_PREFIX}/*`, async (request, reply) => {
    const context = await resolveSessionFromCookie(
      request.headers.cookie,
      authOptions,
    );
    if (context === null) {
      return sendError(reply, 401, "unauthenticated", "Authentication required");
    }
    if (addonUrl === undefined || addonUrl.length === 0) {
      return sendError(
        reply,
        404,
        "pinets_addon_disabled",
        "The optional PineTS add-on is disabled by default.",
      );
    }
    const relativePath = normalizeAddonPath(request.url);
    if (relativePath === null) {
      return sendError(
        reply,
        400,
        "invalid_pinets_path",
        "The requested add-on asset path is not allowed.",
      );
    }
    let target: URL;
    try {
      const base = new URL(addonUrl.endsWith("/") ? addonUrl : `${addonUrl}/`);
      target = new URL(relativePath, base);
      if (target.origin !== base.origin) {
        return sendError(
          reply,
          400,
          "invalid_pinets_path",
          "The requested add-on asset path is not allowed.",
        );
      }
    } catch {
      return sendError(
        reply,
        502,
        "pinets_addon_misconfigured",
        "The optional PineTS add-on is not reachable.",
      );
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    timeout.unref?.();
    try {
      let upstream: Response;
      try {
        upstream = await fetch(target, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
          headers: {
            accept:
              "text/html,application/javascript,text/css,application/json,image/svg+xml,text/plain;q=0.9,*/*;q=0.1",
            "accept-encoding": "identity",
            "user-agent": "chartheart-core-pinets-proxy",
          },
        });
      } catch (error) {
        if (isAbortError(error)) {
          options.logger.warn(
            {
              service: "app",
              event: "pinets.proxy.timeout",
              timeoutMs,
            },
            "PineTS add-on request timed out",
          );
          return sendError(
            reply,
            504,
            "pinets_addon_timeout",
            "The optional PineTS add-on did not respond in time.",
          );
        }
        options.logger.warn(
          { service: "app", event: "pinets.proxy.unreachable" },
          "PineTS add-on is unreachable",
        );
        return sendError(
          reply,
          502,
          "pinets_addon_unreachable",
          "The optional PineTS add-on is not reachable.",
        );
      }

      if (upstream.status === 404) {
        await upstream.body?.cancel().catch(() => undefined);
        return sendError(
          reply,
          404,
          "pinets_addon_not_found",
          "The requested add-on asset was not found.",
        );
      }
      if (!upstream.ok) {
        await upstream.body?.cancel().catch(() => undefined);
        options.logger.warn(
          {
            service: "app",
            event: "pinets.proxy.upstream_status",
            status: upstream.status,
          },
          "PineTS add-on returned an unexpected status",
        );
        return sendError(
          reply,
          502,
          "pinets_addon_unreachable",
          "The optional PineTS add-on returned an invalid response.",
        );
      }
      const contentLengthHeader = upstream.headers.get("content-length");
      if (
        contentLengthHeader !== null &&
        /^\d+$/.test(contentLengthHeader) &&
        Number(contentLengthHeader) > maxBytes
      ) {
        await upstream.body?.cancel().catch(() => undefined);
        return sendError(
          reply,
          502,
          "pinets_addon_response_too_large",
          "The optional PineTS add-on response exceeded the size limit.",
        );
      }
      let body: ArrayBuffer;
      try {
        body = await upstream.arrayBuffer();
      } catch (error) {
        if (isAbortError(error)) {
          options.logger.warn(
            { service: "app", event: "pinets.proxy.timeout", timeoutMs },
            "PineTS add-on response timed out",
          );
          return sendError(
            reply,
            504,
            "pinets_addon_timeout",
            "The optional PineTS add-on did not respond in time.",
          );
        }
        return sendError(
          reply,
          502,
          "pinets_addon_unreachable",
          "The optional PineTS add-on response could not be read.",
        );
      }
      if (body.byteLength > maxBytes) {
        return sendError(
          reply,
          502,
          "pinets_addon_response_too_large",
          "The optional PineTS add-on response exceeded the size limit.",
        );
      }
      const contentType = contentTypeFor(
        relativePath,
        upstream.headers.get("content-type"),
      );
      const responseCsp =
        pinetsCspForPath(request.url) ?? PINETS_PREVIEW_CSP;
      return reply
        .code(200)
        .headers({
          "content-type": contentType,
          "content-length": String(body.byteLength),
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "x-frame-options": "SAMEORIGIN",
          "cross-origin-resource-policy": "same-origin",
          "permissions-policy": "camera=(), microphone=(), geolocation=()",
          "content-security-policy": responseCsp,
        })
        .send(Buffer.from(body));
    } finally {
      clearTimeout(timeout);
    }
  });
}

export function pinetsPreviewCspFor(url: string): string | null {
  return pinetsCspForPath(url);
}
