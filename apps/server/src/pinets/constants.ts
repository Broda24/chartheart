export const PINETS_STATUS_PATH = "/api/market/chart/pinets/status";
export const PINETS_PROXY_PREFIX = "/pinets-addon";
export const PINETS_PREVIEW_PATH = "/pinets-addon/index.html";
export const PINETS_WORKER_PATH = "/pinets-addon/pine-worker.js";
export const PINETS_ADDON_VERSION = "0.4.0";
export const PINETS_ADDON_LICENSE = "AGPL-3.0-only";
export const PINETS_ADDON_SOURCE_URL =
  "https://github.com/Broda24/chartheart/tree/v0.4.0/addons/pinets";
export const PINETS_PREVIEW_CSP = [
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

/**
 * Dedicated same-origin workers receive their own CSP from the worker script
 * response headers (not the owner document's policy). PineTS transpiles Pine
 * to JavaScript inside the worker and evaluates it with `Function`, so only
 * the worker policy allows `'unsafe-eval'`; the preview document remains
 * strict `script-src 'self'`, and the worker has no network/DOM/secrets access.
 */
export const PINETS_WORKER_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-eval'",
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join("; ");

export function isPinetsProxyPath(url: string): boolean {
  const pathname = url.split("?")[0] ?? "";
  return (
    pathname === PINETS_PROXY_PREFIX ||
    pathname.startsWith(`${PINETS_PROXY_PREFIX}/`)
  );
}

export function pinetsCspForPath(url: string): string | null {
  const pathname = url.split("?")[0] ?? "";
  if (pathname === PINETS_WORKER_PATH) {
    return PINETS_WORKER_CSP;
  }
  return isPinetsProxyPath(url) ? PINETS_PREVIEW_CSP : null;
}
