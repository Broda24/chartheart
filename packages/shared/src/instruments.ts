import type { QuoteDelayTier } from "./market.js";

/**
 * Per-symbol precision, currency and tick metadata used for normalization and
 * display. Unknown symbols must supply explicit metadata instead of guessing.
 */
export interface InstrumentSpec {
  readonly symbol: string;
  readonly base: string;
  readonly currency: string;
  readonly precision: number;
  readonly tickSize: string;
  readonly source: string;
  readonly venue: string;
  readonly delayTier: QuoteDelayTier;
}

export const DEFAULT_INSTRUMENT_SPECS: readonly InstrumentSpec[] = Object.freeze([
  {
    symbol: "BTC-USD",
    base: "BTC",
    currency: "USD",
    precision: 2,
    tickSize: "0.01",
    source: "coinbase",
    venue: "Coinbase",
    delayTier: "real-time",
  },
  {
    symbol: "ETH-USD",
    base: "ETH",
    currency: "USD",
    precision: 2,
    tickSize: "0.01",
    source: "coinbase",
    venue: "Coinbase",
    delayTier: "real-time",
  },
]);

export function instrumentSpecFor(symbol: string): InstrumentSpec | null {
  return DEFAULT_INSTRUMENT_SPECS.find((spec) => spec.symbol === symbol) ?? null;
}
