import {
  DEFAULT_COINBASE_BASE_URL,
  trimTrailingSlashes,
  type MarketSurfaceError,
  type MarketSurfaceErrorCode,
} from "@chartheart/shared";

export const DEFAULT_ALPACA_BASE_URL = "https://data.alpaca.markets";
export const DEFAULT_TREASURY_YIELD_BASE_URL = "https://home.treasury.gov";
export const DEFAULT_FED_H10_BASE_URL = "https://www.federalreserve.gov";

export const ALPACA_FEEDS = ["iex", "sip", "delayed_sip"] as const;
export type AlpacaFeed = (typeof ALPACA_FEEDS)[number];
export const DEFAULT_ALPACA_FEED: AlpacaFeed = "iex";

/**
 * Selects the Alpaca market-data feed. IEX is included with the free tier and
 * provides real-time IEX trades; SIP requires a paid entitlement; delayed_sip
 * is the optional 15-minute delayed consolidated feed.
 */
export function parseAlpacaFeed(env: MarketDataEnv): AlpacaFeed {
  const raw = (env.CHARTHEART_ALPACA_FEED ?? "").trim().toLowerCase();
  if (raw.length === 0) {
    return DEFAULT_ALPACA_FEED;
  }
  if ((ALPACA_FEEDS as readonly string[]).includes(raw)) {
    return raw as AlpacaFeed;
  }
  throw new Error(
    `CHARTHEART_ALPACA_FEED must be one of ${ALPACA_FEEDS.join(", ")}`,
  );
}

export interface MarketDataEndpoints {
  readonly coinbaseBaseUrl: string;
  readonly alpacaBaseUrl: string;
  readonly treasuryYieldBaseUrl: string;
  readonly fedH10BaseUrl: string;
}

export const DEFAULT_MARKET_DATA_ENDPOINTS: MarketDataEndpoints = Object.freeze({
  coinbaseBaseUrl: DEFAULT_COINBASE_BASE_URL,
  alpacaBaseUrl: DEFAULT_ALPACA_BASE_URL,
  treasuryYieldBaseUrl: DEFAULT_TREASURY_YIELD_BASE_URL,
  fedH10BaseUrl: DEFAULT_FED_H10_BASE_URL,
});

export interface MarketDataEndpointOverrides {
  readonly alpacaBaseUrl?: string;
  readonly treasuryYieldBaseUrl?: string;
  readonly fedH10BaseUrl?: string;
}

export type MarketDataEnv = Readonly<Record<string, string | undefined>>;

function normalizeEndpointUrl(
  raw: string,
  envName: string,
): string {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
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
  const path = trimTrailingSlashes(url.pathname);
  return `${url.origin}${path}`;
}

function readEndpointOverride(
  env: MarketDataEnv,
  name: string,
  fallback: string,
): string {
  const raw = env[name];
  if (raw === undefined || raw.trim().length === 0) {
    return fallback;
  }
  return normalizeEndpointUrl(raw, name);
}

function readEndpointOverrideWithAlias(
  env: MarketDataEnv,
  primaryName: string,
  fallbackName: string,
  fallback: string,
): string {
  const primaryRaw = env[primaryName];
  if (primaryRaw !== undefined && primaryRaw.trim().length > 0) {
    return normalizeEndpointUrl(primaryRaw, primaryName);
  }
  return readEndpointOverride(env, fallbackName, fallback);
}

/**
 * Optional official-endpoint overrides for deterministic offline fixtures and
 * operator proxies. Empty values fall back to the official production hosts.
 */
export function parseMarketDataEndpointOverrides(
  env: MarketDataEnv,
): MarketDataEndpointOverrides {
  const overrides: {
    alpacaBaseUrl?: string;
    treasuryYieldBaseUrl?: string;
    fedH10BaseUrl?: string;
  } = {};
  const alpaca = readEndpointOverride(
    env,
    "CHARTHEART_ALPACA_BASE_URL",
    DEFAULT_ALPACA_BASE_URL,
  );
  if (alpaca !== DEFAULT_ALPACA_BASE_URL) {
    overrides.alpacaBaseUrl = alpaca;
  }
  const treasury = readEndpointOverride(
    env,
    "CHARTHEART_TREASURY_YIELD_BASE_URL",
    DEFAULT_TREASURY_YIELD_BASE_URL,
  );
  if (treasury !== DEFAULT_TREASURY_YIELD_BASE_URL) {
    overrides.treasuryYieldBaseUrl = treasury;
  }
  const fed = readEndpointOverrideWithAlias(
    env,
    "CHARTHEART_MARKETDATA_FED_H10_BASE_URL",
    "CHARTHEART_FED_H10_BASE_URL",
    DEFAULT_FED_H10_BASE_URL,
  );
  if (fed !== DEFAULT_FED_H10_BASE_URL) {
    overrides.fedH10BaseUrl = fed;
  }
  return overrides;
}

export function resolveMarketDataEndpoints(
  options: {
    readonly coinbaseBaseUrl?: string;
    readonly overrides?: MarketDataEndpointOverrides;
  } = {},
): MarketDataEndpoints {
  return {
    coinbaseBaseUrl:
      options.coinbaseBaseUrl === undefined
        ? DEFAULT_MARKET_DATA_ENDPOINTS.coinbaseBaseUrl
        : normalizeEndpointUrl(
            options.coinbaseBaseUrl,
            "CHARTHEART_COINBASE_BASE_URL",
          ),
    alpacaBaseUrl:
      options.overrides?.alpacaBaseUrl ?? DEFAULT_MARKET_DATA_ENDPOINTS.alpacaBaseUrl,
    treasuryYieldBaseUrl:
      options.overrides?.treasuryYieldBaseUrl ??
      DEFAULT_MARKET_DATA_ENDPOINTS.treasuryYieldBaseUrl,
    fedH10BaseUrl:
      options.overrides?.fedH10BaseUrl ?? DEFAULT_MARKET_DATA_ENDPOINTS.fedH10BaseUrl,
  };
}

export function marketSurfaceError(
  code: MarketSurfaceErrorCode,
  reason: string,
  message: string,
  occurredAt: string,
  retryable: boolean,
): MarketSurfaceError {
  return {
    code,
    reason: reason.slice(0, 64),
    message: message.slice(0, 240),
    occurredAt,
    retryable,
  };
}
