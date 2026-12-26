import type {
  MacroObservedValue,
  MacroReleaseItem,
} from "@chartheart/shared";

export const MACRO_SOURCE_IDS = [
  "treasury",
  "fed_h10",
  "bls",
  "bea",
  "rss",
  "fear_greed",
  "deribit",
] as const;

export type MacroSourceId = (typeof MACRO_SOURCE_IDS)[number];

export const MACRO_VALUE_KEYS = {
  yieldCurve2s10s: "yield_curve_2s10s",
  treasury10y: "treasury_10y",
  broadDollar: "broad_dollar",
  fedH10BroadDollar: "fed_h10_broad_dollar",
  crypto_sentiment: "crypto_sentiment",
  blsCpi: "bls_cpi",
  blsUnemployment: "bls_unemployment",
  beaGdp: "bea_gdp",
  deribitDvol: "deribit_dvol",
  deribitFunding: "deribit_funding",
} as const;

export interface MacroSourcePayload {
  readonly values: Readonly<Record<string, MacroObservedValue>>;
  readonly releases: readonly MacroReleaseItem[];
}

export type MacroSourceFailureReason =
  | "missing_credentials"
  | "invalid_credentials"
  | "rate_limited"
  | "provider_unavailable"
  | "provider_disabled"
  | "invalid_response"
  | "network_error"
  | "timeout";

export interface MacroSourceFailure {
  readonly reason: MacroSourceFailureReason;
  readonly message: string;
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | null;
}

export type MacroSourceFetchResult =
  | { readonly ok: true; readonly payload: MacroSourcePayload }
  | { readonly ok: false; readonly failure: MacroSourceFailure };

export interface MacroSecretEntry {
  readonly apiKey: string | null;
  readonly note: string | null;
}

export interface MacroSecretResolution {
  readonly bls: MacroSecretEntry;
  readonly bea: MacroSecretEntry;
}

export interface MacroSourceOutcome {
  readonly sourceId: MacroSourceId;
  readonly payload: MacroSourcePayload | null;
  readonly fetchedAt: string | null;
  readonly failure: MacroSourceFailure | null;
  readonly fromCache: boolean;
}

export const DEFAULT_MACRO_SECRETS: MacroSecretResolution = Object.freeze({
  bls: Object.freeze({
    apiKey: null,
    note: "BLS optional API key is not configured; keyless BLS public API v1 access is used with lower limits.",
  }),
  bea: Object.freeze({
    apiKey: null,
    note: "BEA API UserID is not configured; BEA national accounts are unavailable.",
  }),
});
