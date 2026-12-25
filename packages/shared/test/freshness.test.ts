import { describe, expect, it } from "vitest";
import {
  DEFAULT_FRESHNESS_POLICY,
  PROVIDER_FRESHNESS_POLICIES,
  evaluateFreshness,
  freshnessPolicyFor,
  staleAfterMsFor,
  staleAfterMsForBar,
  staleAfterMsForQuote,
  timeframeDurationMs,
  validateQuoteTimestampOrder,
} from "@chartheart/shared";

const NOW = Date.parse("2026-12-25T10:00:00.000Z");

describe("freshness thresholds per provider and timeframe", () => {
  it("computes provider/timeframe bar thresholds and provider quote thresholds", () => {
    expect(freshnessPolicyFor("coinbase")).toBe(PROVIDER_FRESHNESS_POLICIES.coinbase);
    expect(freshnessPolicyFor("unknown-provider")).toEqual(DEFAULT_FRESHNESS_POLICY);

    expect(staleAfterMsForQuote("coinbase")).toBe(30_000);
    expect(staleAfterMsForQuote("alpaca")).toBe(15_000);
    expect(staleAfterMsForQuote("unknown-provider")).toBe(30_000);

    expect(staleAfterMsForBar("coinbase", "1m")).toBe(
      timeframeDurationMs("1m") + 30_000,
    );
    expect(staleAfterMsForBar("coinbase", "1h")).toBe(3_630_000);
    expect(staleAfterMsForBar("coinbase", "1d")).toBe(86_430_000);
    expect(staleAfterMsForBar("alpaca", "1m")).toBe(120_000);
    expect(staleAfterMsFor("alpaca", "1m")).toBe(120_000);
    expect(staleAfterMsFor("coinbase", "1m")).not.toBe(
      staleAfterMsFor("alpaca", "1m"),
    );
    expect(staleAfterMsFor("coinbase", "1m")).not.toBe(
      staleAfterMsFor("coinbase", "1h"),
    );
  });
});

describe("freshness evaluation model", () => {
  it("is live up to the threshold boundary and stale one millisecond after", () => {
    const atBoundary = evaluateFreshness({
      asOfMs: NOW - 30_000,
      nowMs: NOW,
      staleAfterMs: 30_000,
      delayTier: "real-time",
    });
    expect(atBoundary).toMatchObject({
      state: "live",
      isLive: true,
      stale: false,
      delayed: false,
      cached: false,
      missing: false,
      providerError: false,
      ageMs: 30_000,
      label: "Live",
      labels: ["Live"],
    });

    const beyond = evaluateFreshness({
      asOfMs: NOW - 30_001,
      nowMs: NOW,
      staleAfterMs: 30_000,
      delayTier: "real-time",
    });
    expect(beyond).toMatchObject({
      state: "stale",
      isLive: false,
      stale: true,
      ageMs: 30_001,
      label: "Stale",
      labels: ["Stale"],
    });
  });

  it("labels delayed, end-of-day, cached and missing values without calling them live", () => {
    const delayed = evaluateFreshness({
      asOfMs: NOW,
      nowMs: NOW,
      staleAfterMs: 30_000,
      delayTier: "delayed",
    });
    expect(delayed).toMatchObject({
      state: "delayed",
      isLive: false,
      delayed: true,
      stale: false,
      labels: ["Delayed"],
      label: "Delayed",
    });

    const eod = evaluateFreshness({
      asOfMs: NOW,
      nowMs: NOW,
      staleAfterMs: 86_400_000,
      delayTier: "eod",
    });
    expect(eod).toMatchObject({
      state: "delayed",
      isLive: false,
      delayed: true,
      labels: ["End of day"],
      label: "End of day",
    });

    const cached = evaluateFreshness({
      asOfMs: NOW,
      nowMs: NOW,
      staleAfterMs: 30_000,
      cached: true,
    });
    expect(cached).toMatchObject({
      state: "cached",
      isLive: false,
      cached: true,
      labels: ["Cached"],
      label: "Cached",
    });

    const missing = evaluateFreshness({
      asOfMs: null,
      nowMs: NOW,
      staleAfterMs: 30_000,
    });
    expect(missing).toMatchObject({
      state: "missing",
      isLive: false,
      missing: true,
      stale: false,
      ageMs: null,
      labels: ["Missing"],
      label: "Missing",
    });

    const invalidClock = evaluateFreshness({
      asOfMs: NOW,
      nowMs: Number.NaN,
      staleAfterMs: 30_000,
    });
    expect(invalidClock).toMatchObject({
      state: "missing",
      isLive: false,
      missing: true,
    });
  });

  it("accumulates multiple labels for stale cached delayed data", () => {
    const staleCached = evaluateFreshness({
      asOfMs: NOW - 31_000,
      nowMs: NOW,
      staleAfterMs: 30_000,
      cached: true,
      delayTier: "delayed",
    });
    expect(staleCached).toMatchObject({
      state: "stale",
      isLive: false,
      stale: true,
      cached: true,
      delayed: true,
      labels: ["Stale", "Delayed", "Cached"],
      label: "Stale",
    });
  });

  it("never exposes old data as live while the provider reports an error", () => {
    const freshTimestampWithError = evaluateFreshness({
      asOfMs: NOW,
      nowMs: NOW,
      staleAfterMs: 30_000,
      delayTier: "real-time",
      providerError: true,
    });
    expect(freshTimestampWithError).toMatchObject({
      state: "stale",
      isLive: false,
      stale: true,
      providerError: true,
      ageMs: 0,
      labels: ["Stale"],
    });

    const missingWithError = evaluateFreshness({
      asOfMs: null,
      nowMs: NOW,
      staleAfterMs: 30_000,
      providerError: true,
    });
    expect(missingWithError).toMatchObject({
      state: "missing",
      isLive: false,
      missing: true,
      providerError: true,
      labels: ["Missing"],
    });

    const delayTierWithError = evaluateFreshness({
      asOfMs: NOW,
      nowMs: NOW,
      staleAfterMs: 30_000,
      delayTier: "delayed",
      providerError: true,
    });
    expect(delayTierWithError.isLive).toBe(false);
    expect(delayTierWithError.state).toBe("stale");
    expect(delayTierWithError.labels).toEqual(["Stale", "Delayed"]);
  });

  it("checks quote timestamp order for duplicate and regression rejection", () => {
    expect(validateQuoteTimestampOrder(null, NOW)).toBe("ok");
    expect(validateQuoteTimestampOrder(undefined, NOW)).toBe("ok");
    expect(validateQuoteTimestampOrder(NOW, NOW + 1)).toBe("ok");
    expect(validateQuoteTimestampOrder(NOW, NOW)).toBe("duplicate");
    expect(validateQuoteTimestampOrder(NOW, NOW - 1)).toBe("regression");
  });
});
