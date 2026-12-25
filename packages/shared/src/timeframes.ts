/**
 * Deterministic market timeframes, UTC bucket alignment and aggregation rules.
 */

export const MARKET_TIMEFRAMES = [
  "1m",
  "5m",
  "15m",
  "30m",
  "1h",
  "2h",
  "4h",
  "6h",
  "12h",
  "1d",
  "1w",
] as const;

export type MarketTimeframe = (typeof MARKET_TIMEFRAMES)[number];

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;
// 1970-01-05T00:00:00.000Z was the first Monday after the Unix epoch.
const MONDAY_ANCHOR_MS = 4 * DAY_MS;

export const TIMEFRAME_DURATION_MS: Readonly<Record<MarketTimeframe, number>> = Object.freeze({
  "1m": MINUTE_MS,
  "5m": 5 * MINUTE_MS,
  "15m": 15 * MINUTE_MS,
  "30m": 30 * MINUTE_MS,
  "1h": HOUR_MS,
  "2h": 2 * HOUR_MS,
  "4h": 4 * HOUR_MS,
  "6h": 6 * HOUR_MS,
  "12h": 12 * HOUR_MS,
  "1d": DAY_MS,
  "1w": WEEK_MS,
});

export function isMarketTimeframe(value: string): value is MarketTimeframe {
  return (MARKET_TIMEFRAMES as readonly string[]).includes(value);
}

export function timeframeDurationMs(timeframe: MarketTimeframe): number {
  return TIMEFRAME_DURATION_MS[timeframe];
}

/** Start of the UTC bucket containing timestampMs for the timeframe. */
export function alignTimestampToTimeframe(
  timestampMs: number,
  timeframe: MarketTimeframe,
): number {
  if (timeframe === "1w") {
    return (
      MONDAY_ANCHOR_MS +
      Math.floor((timestampMs - MONDAY_ANCHOR_MS) / WEEK_MS) * WEEK_MS
    );
  }
  const durationMs = TIMEFRAME_DURATION_MS[timeframe];
  return Math.floor(timestampMs / durationMs) * durationMs;
}

export function isTimestampAlignedToTimeframe(
  timestampMs: number,
  timeframe: MarketTimeframe,
): boolean {
  return (
    Number.isInteger(timestampMs) &&
    timestampMs >= 0 &&
    alignTimestampToTimeframe(timestampMs, timeframe) === timestampMs
  );
}

/**
 * True when target can be built deterministically by aggregating source bars.
 * A target equal to source is not considered an aggregation step.
 */
export function isHigherTimeframeMultiple(
  source: MarketTimeframe,
  target: MarketTimeframe,
): boolean {
  const sourceMs = TIMEFRAME_DURATION_MS[source];
  const targetMs = TIMEFRAME_DURATION_MS[target];
  return targetMs > sourceMs && targetMs % sourceMs === 0;
}
