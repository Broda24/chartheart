import { describe, expect, it } from "vitest";
import {
  normalizeProviderBars,
  type FreshnessAssessment,
} from "@chartheart/shared";
import {
  MARKET_CONTRACT_FIXTURE_CASES,
  MARKET_PROVENANCE_CASES,
  executeMarketFixtureCase,
  executeProvenanceCase,
  validBarOptions,
  validBarPayload,
} from "./support/market-fixture-harness.js";

describe("market-data contract fixture harness", () => {
  it("covers valid, corrupt, duplicate, out-of-order and stale payload cases", () => {
    const ids = new Set(MARKET_CONTRACT_FIXTURE_CASES.map((testCase) => testCase.id));
    for (const requiredId of [
      "valid-bars",
      "valid-quote",
      "corrupt-bars-high-below-open",
      "corrupt-bars-low-above-close",
      "corrupt-bars-negative-volume",
      "duplicate-bars",
      "out-of-order-bars",
      "wrong-symbol-bars",
      "wrong-timeframe-bars",
      "stale-bars",
      "stale-quote",
    ]) {
      expect(ids.has(requiredId)).toBe(true);
    }
  });

  it.each(MARKET_CONTRACT_FIXTURE_CASES.map((testCase) => [testCase.id, testCase] as const))(
    "%s",
    (_id, testCase) => {
      const result = executeMarketFixtureCase(testCase);
      if (testCase.kind === "stale-bars" || testCase.kind === "stale-quote") {
        expect(result.outcome).toBe("freshness");
        const assessment = (result as { readonly assessment: FreshnessAssessment }).assessment;
        expect(assessment.state).toBe(testCase.expectedState);
        expect(assessment.labels).toEqual(testCase.expectedLabels);
        expect(assessment.isLive).toBe(false);
        return;
      }
      expect(result.outcome).toBe(testCase.expected.outcome);
      if (testCase.expected.outcome === "rejected") {
        expect(result).toMatchObject({
          outcome: "rejected",
          code: testCase.expected.code,
          reason: testCase.expected.reason,
          errorName: "ProviderDataError",
          retryable: false,
        });
      } else if (result.outcome === "accepted") {
        expect(result.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(result.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
      } else {
        throw new Error("Expected an accepted fixture result");
      }
    },
  );

  it("production paths refuse unlabelled and labelled fixture/demo data; only explicit opt-in accepts labelled data", () => {
    for (const testCase of MARKET_PROVENANCE_CASES) {
      const result = executeProvenanceCase(testCase);
      expect(result.outcome).toBe(testCase.expected.outcome);
      if (testCase.expected.outcome === "rejected") {
        expect(result).toMatchObject({
          outcome: "rejected",
          code: testCase.expected.code,
          reason: testCase.expected.reason,
          errorName: "ProviderDataError",
        });
        continue;
      }
      const snapshot = normalizeProviderBars(validBarPayload(), {
        ...validBarOptions(),
        dataOrigin: testCase.origin,
        demoLabel: testCase.label,
        allowNonProductionData: true,
      });
      expect(snapshot.dataOrigin).toBe(testCase.origin);
      expect(snapshot.demoLabel).toBe(testCase.label);
      expect(snapshot.bars.every((bar) => bar.dataOrigin === testCase.origin)).toBe(true);
      expect(snapshot.bars.every((bar) => bar.demoLabel === testCase.label)).toBe(true);
    }
  });
});
