import process from "node:process";
import { trimTrailingSlashes } from "@chartheart/shared";

export interface MacroEndpoints {
  readonly treasuryBaseUrl: string;
  readonly fedH10BaseUrl: string;
  readonly blsBaseUrl: string;
  readonly beaBaseUrl: string;
  readonly rssBaseUrl: string;
  readonly fearGreedBaseUrl: string;
  readonly deribitBaseUrl: string;
}

export interface MacroConfig {
  readonly endpoints: MacroEndpoints;
  readonly refreshMs: number;
  readonly timeoutMs: number;
}

export const DEFAULT_MACRO_ENDPOINTS: MacroEndpoints = Object.freeze({
  treasuryBaseUrl: "https://home.treasury.gov",
  fedH10BaseUrl: "https://www.federalreserve.gov",
  blsBaseUrl: "https://api.bls.gov",
  beaBaseUrl: "https://apps.bea.gov",
  rssBaseUrl: "https://www.federalreserve.gov",
  fearGreedBaseUrl: "https://api.alternative.me",
  deribitBaseUrl: "https://www.deribit.com",
});

export const DEFAULT_MACRO_REFRESH_MS = 300_000;
export const DEFAULT_MACRO_TIMEOUT_MS = 5_000;

function parseBaseUrl(
  raw: string | undefined,
  envName: string,
  fallback: string,
): string {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`${envName} must be a valid http:// or https:// URL`);
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.hostname.length === 0 ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error(
      `${envName} must be a valid http:// or https:// URL without credentials, query or fragment`,
    );
  }
  return `${url.origin}${trimTrailingSlashes(url.pathname)}`;
}

function parseIntegerSetting(
  raw: string | undefined,
  envName: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`${envName} must be an integer`);
  }
  const value = Number(raw.trim());
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${envName} must be between ${min} and ${max}`);
  }
  return value;
}

/** Parses test/production endpoint overrides; defaults are official sources. */
export function parseMacroConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): MacroConfig {
  const endpoints: MacroEndpoints = {
    treasuryBaseUrl: parseBaseUrl(
      env.CHARTHEART_TREASURY_BASE_URL,
      "CHARTHEART_TREASURY_BASE_URL",
      DEFAULT_MACRO_ENDPOINTS.treasuryBaseUrl,
    ),
    fedH10BaseUrl: parseBaseUrl(
      env.CHARTHEART_FED_H10_BASE_URL,
      "CHARTHEART_FED_H10_BASE_URL",
      DEFAULT_MACRO_ENDPOINTS.fedH10BaseUrl,
    ),
    blsBaseUrl: parseBaseUrl(
      env.CHARTHEART_BLS_BASE_URL,
      "CHARTHEART_BLS_BASE_URL",
      DEFAULT_MACRO_ENDPOINTS.blsBaseUrl,
    ),
    beaBaseUrl: parseBaseUrl(
      env.CHARTHEART_BEA_BASE_URL,
      "CHARTHEART_BEA_BASE_URL",
      DEFAULT_MACRO_ENDPOINTS.beaBaseUrl,
    ),
    rssBaseUrl: parseBaseUrl(
      env.CHARTHEART_RSS_BASE_URL,
      "CHARTHEART_RSS_BASE_URL",
      DEFAULT_MACRO_ENDPOINTS.rssBaseUrl,
    ),
    fearGreedBaseUrl: parseBaseUrl(
      env.CHARTHEART_FEAR_GREED_BASE_URL,
      "CHARTHEART_FEAR_GREED_BASE_URL",
      DEFAULT_MACRO_ENDPOINTS.fearGreedBaseUrl,
    ),
    deribitBaseUrl: parseBaseUrl(
      env.CHARTHEART_DERIBIT_BASE_URL,
      "CHARTHEART_DERIBIT_BASE_URL",
      DEFAULT_MACRO_ENDPOINTS.deribitBaseUrl,
    ),
  };
  return {
    endpoints,
    refreshMs: parseIntegerSetting(
      env.CHARTHEART_MACRO_REFRESH_MS,
      "CHARTHEART_MACRO_REFRESH_MS",
      DEFAULT_MACRO_REFRESH_MS,
      1_000,
      3_600_000,
    ),
    timeoutMs: parseIntegerSetting(
      env.CHARTHEART_MACRO_TIMEOUT_MS,
      "CHARTHEART_MACRO_TIMEOUT_MS",
      DEFAULT_MACRO_TIMEOUT_MS,
      500,
      30_000,
    ),
  };
}
