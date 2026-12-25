import type { QuoteDelayTier } from "./market.js";
import {
  timeframeDurationMs,
  type MarketTimeframe,
} from "./timeframes.js";

export interface ProviderFreshnessPolicy {
  readonly quoteStaleAfterMs: number;
  readonly barGraceMs: number;
}

/**
 * Known provider grace windows. The stale threshold for bars is the timeframe
 * duration plus the provider grace window; quotes use the provider quote
 * threshold. Unknown providers fall back to a conservative default.
 */
export const PROVIDER_FRESHNESS_POLICIES: Readonly<
  Record<string, ProviderFreshnessPolicy>
> = Object.freeze({
  coinbase: Object.freeze({ quoteStaleAfterMs: 30_000, barGraceMs: 30_000 }),
  alpaca: Object.freeze({ quoteStaleAfterMs: 15_000, barGraceMs: 60_000 }),
  treasury: Object.freeze({
    quoteStaleAfterMs: 86_400_000,
    barGraceMs: 86_400_000,
  }),
  fed_h10: Object.freeze({
    quoteStaleAfterMs: 86_400_000,
    barGraceMs: 86_400_000,
  }),
  bls: Object.freeze({
    quoteStaleAfterMs: 86_400_000,
    barGraceMs: 86_400_000,
  }),
  bea: Object.freeze({
    quoteStaleAfterMs: 86_400_000,
    barGraceMs: 86_400_000,
  }),
  fear_greed: Object.freeze({
    quoteStaleAfterMs: 86_400_000,
    barGraceMs: 86_400_000,
  }),
  deribit: Object.freeze({
    quoteStaleAfterMs: 60_000,
    barGraceMs: 60_000,
  }),
  rss: Object.freeze({
    quoteStaleAfterMs: 86_400_000,
    barGraceMs: 86_400_000,
  }),
});

export const DEFAULT_FRESHNESS_POLICY: ProviderFreshnessPolicy = Object.freeze({
  quoteStaleAfterMs: 30_000,
  barGraceMs: 60_000,
});

export function freshnessPolicyFor(source: string): ProviderFreshnessPolicy {
  return PROVIDER_FRESHNESS_POLICIES[source] ?? DEFAULT_FRESHNESS_POLICY;
}

export function staleAfterMsForQuote(source: string): number {
  return freshnessPolicyFor(source).quoteStaleAfterMs;
}

export function staleAfterMsForBar(
  source: string,
  timeframe: MarketTimeframe,
): number {
  return timeframeDurationMs(timeframe) + freshnessPolicyFor(source).barGraceMs;
}

/** Generic provider/timeframe stale threshold for bar data. */
export function staleAfterMsFor(
  source: string,
  timeframe: MarketTimeframe,
): number {
  return staleAfterMsForBar(source, timeframe);
}

export const DATA_FRESHNESS_STATES = [
  "live",
  "stale",
  "delayed",
  "cached",
  "missing",
] as const;

export type DataFreshnessState = (typeof DATA_FRESHNESS_STATES)[number];

export interface FreshnessEvaluationInput {
  readonly asOfMs: number | null;
  readonly nowMs: number;
  readonly staleAfterMs: number;
  readonly delayTier?: QuoteDelayTier;
  readonly cached?: boolean;
  readonly providerError?: boolean;
}

export interface FreshnessAssessment {
  readonly state: DataFreshnessState;
  readonly isLive: boolean;
  readonly stale: boolean;
  readonly delayed: boolean;
  readonly cached: boolean;
  readonly missing: boolean;
  readonly providerError: boolean;
  readonly label: string;
  readonly labels: readonly string[];
  readonly ageMs: number | null;
  readonly staleAfterMs: number;
  readonly delayTier: QuoteDelayTier;
}

function delayTierLabel(delayTier: QuoteDelayTier): string {
  switch (delayTier) {
    case "real-time":
      return "Real-time";
    case "delayed":
      return "Delayed";
    case "eod":
      return "End of day";
  }
}

/**
 * Pure freshness evaluation. A provider error forces a present value to be
 * stale, so old data is never labelled live while the provider is failing.
 */
export function evaluateFreshness(
  input: FreshnessEvaluationInput,
): FreshnessAssessment {
  const delayTier = input.delayTier ?? "real-time";
  const cached = input.cached === true;
  const providerError = input.providerError === true;
  const missing =
    input.asOfMs === null ||
    !Number.isFinite(input.asOfMs) ||
    !Number.isFinite(input.nowMs) ||
    !Number.isFinite(input.staleAfterMs);
  const ageMs = missing
    ? null
    : Math.max(0, Math.trunc(input.nowMs - (input.asOfMs ?? 0)));
  const expired = !missing && ageMs !== null && ageMs > input.staleAfterMs;
  const stale = !missing && (expired || providerError);
  const delayed = delayTier !== "real-time";

  let state: DataFreshnessState;
  if (missing) {
    state = "missing";
  } else if (stale) {
    state = "stale";
  } else if (cached) {
    state = "cached";
  } else if (delayed) {
    state = "delayed";
  } else {
    state = "live";
  }

  const labels: string[] = [];
  if (missing) {
    labels.push("Missing");
  } else if (stale) {
    labels.push("Stale");
  }
  if (delayed) {
    labels.push(delayTierLabel(delayTier));
  }
  if (cached) {
    labels.push("Cached");
  }
  if (state === "live") {
    labels.push("Live");
  }

  return {
    state,
    isLive: state === "live",
    stale,
    delayed,
    cached,
    missing,
    providerError,
    label: labels[0] ?? "Live",
    labels,
    ageMs,
    staleAfterMs: input.staleAfterMs,
    delayTier,
  };
}

export type QuoteTimestampOrder = "ok" | "duplicate" | "regression";

/** Timestamp ordering check shared by quote feeds and tick handlers. */
export function validateQuoteTimestampOrder(
  previousAsOfMs: number | null | undefined,
  nextAsOfMs: number,
): QuoteTimestampOrder {
  if (previousAsOfMs === null || previousAsOfMs === undefined) {
    return "ok";
  }
  if (nextAsOfMs === previousAsOfMs) {
    return "duplicate";
  }
  if (nextAsOfMs < previousAsOfMs) {
    return "regression";
  }
  return "ok";
}
