import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MACRO_INPUT_IDS,
  MACRO_REGIME_RULE_SET,
  computeMacroRegimeScore,
  scoreMacroInput,
  subtractDecimalStrings,
  type MacroInputId,
  type MacroRegimeRuleSet,
} from "@chartheart/shared";

const partialValues = {
  yield_curve_2s10s: "0.42",
  broad_dollar: "-0.31",
  realized_volatility: null,
  market_breadth: null,
  crypto_sentiment: "57",
} as const;

const completeValues = {
  yield_curve_2s10s: "1.00",
  broad_dollar: "-1.00",
  realized_volatility: "14.8",
  market_breadth: "62",
  crypto_sentiment: "57",
} as const;

function decimalString(value: number): string {
  return value.toFixed(2);
}

describe("Macro-Regime-Score pure domain rules", () => {
  it("pins the documented versioned weights and thresholds", () => {
    expect(MACRO_REGIME_RULE_SET.id).toBe("macro-regime-score");
    expect(MACRO_REGIME_RULE_SET.version).toBe("1.0.0");
    expect(MACRO_REGIME_RULE_SET.weights).toEqual({
      yield_curve_2s10s: 25,
      broad_dollar: 20,
      realized_volatility: 20,
      market_breadth: 20,
      crypto_sentiment: 15,
    });
    expect(
      Object.values(MACRO_REGIME_RULE_SET.weights).reduce(
        (sum, weight) => sum + weight,
        0,
      ),
    ).toBe(100);
    for (const id of MACRO_INPUT_IDS) {
      expect(MACRO_REGIME_RULE_SET.weights[id]).toBeGreaterThan(0);
    }
  });

  it("pins deterministic per-input scores at thresholds and boundaries", () => {
    expect(scoreMacroInput("yield_curve_2s10s", "-2.00")).toBe(0);
    expect(scoreMacroInput("yield_curve_2s10s", "-1.00")).toBe(0);
    expect(scoreMacroInput("yield_curve_2s10s", "-0.50")).toBe(20);
    expect(scoreMacroInput("yield_curve_2s10s", "0.00")).toBe(40);
    expect(scoreMacroInput("yield_curve_2s10s", "0.42")).toBe(57);
    expect(scoreMacroInput("yield_curve_2s10s", "0.50")).toBe(60);
    expect(scoreMacroInput("yield_curve_2s10s", "1.00")).toBe(80);
    expect(scoreMacroInput("yield_curve_2s10s", "1.50")).toBe(90);
    expect(scoreMacroInput("yield_curve_2s10s", "2.00")).toBe(100);
    expect(scoreMacroInput("yield_curve_2s10s", "3.00")).toBe(100);

    expect(scoreMacroInput("broad_dollar", "-2.00")).toBe(100);
    expect(scoreMacroInput("broad_dollar", "-1.00")).toBe(100);
    expect(scoreMacroInput("broad_dollar", "-0.50")).toBe(75);
    expect(scoreMacroInput("broad_dollar", "-0.31")).toBe(66);
    expect(scoreMacroInput("broad_dollar", "0.00")).toBe(50);
    expect(scoreMacroInput("broad_dollar", "0.50")).toBe(25);
    expect(scoreMacroInput("broad_dollar", "1.00")).toBe(0);
    expect(scoreMacroInput("broad_dollar", "2.00")).toBe(0);

    expect(scoreMacroInput("realized_volatility", "10.00")).toBe(100);
    expect(scoreMacroInput("realized_volatility", "12.00")).toBe(100);
    expect(scoreMacroInput("realized_volatility", "14.80")).toBe(84);
    expect(scoreMacroInput("realized_volatility", "21.00")).toBe(50);
    expect(scoreMacroInput("realized_volatility", "30.00")).toBe(0);
    expect(scoreMacroInput("realized_volatility", "40.00")).toBe(0);

    expect(scoreMacroInput("market_breadth", "-5")).toBe(0);
    expect(scoreMacroInput("market_breadth", "62")).toBe(62);
    expect(scoreMacroInput("market_breadth", "120")).toBe(100);
    expect(scoreMacroInput("crypto_sentiment", "-1")).toBe(0);
    expect(scoreMacroInput("crypto_sentiment", "57")).toBe(57);
    expect(scoreMacroInput("crypto_sentiment", "101")).toBe(100);
    expect(scoreMacroInput("crypto_sentiment", null)).toBeNull();
    expect(scoreMacroInput("crypto_sentiment", "not-a-number")).toBeNull();
  });

  it("pins the golden partial-coverage fixture with visible gaps", () => {
    const result = computeMacroRegimeScore(partialValues);
    expect(result.inputScores).toEqual({
      yield_curve_2s10s: 57,
      broad_dollar: 66,
      realized_volatility: null,
      market_breadth: null,
      crypto_sentiment: 57,
    });
    expect(result.availableInputs).toEqual([
      "yield_curve_2s10s",
      "broad_dollar",
      "crypto_sentiment",
    ]);
    expect(result.missingInputs).toEqual([
      "realized_volatility",
      "market_breadth",
    ]);
    expect(result.availableWeight).toBe(60);
    expect(result.totalWeight).toBe(100);
    expect(result.availableInputCount).toBe(3);
    expect(result.totalInputCount).toBe(5);
    expect(result.complete).toBe(false);
    expect(result.status).toBe("partial");
    expect(result.score).toBe(60);
    expect(result.labelId).toBe("risk_on");
    expect(result.label).toBe("Risk-on");
    expect(result.ruleSetVersion).toBe("1.0.0");

    expect(computeMacroRegimeScore(partialValues)).toEqual(result);
  });

  it("pins the golden complete five-input fixture", () => {
    const result = computeMacroRegimeScore(completeValues);
    expect(result.inputScores).toEqual({
      yield_curve_2s10s: 80,
      broad_dollar: 100,
      realized_volatility: 84,
      market_breadth: 62,
      crypto_sentiment: 57,
    });
    expect(result.availableWeight).toBe(100);
    expect(result.complete).toBe(true);
    expect(result.status).toBe("complete");
    expect(result.score).toBe(78);
    expect(result.labelId).toBe("risk_on");
    expect(result.label).toBe("Risk-on");
    expect(result.missingInputs).toEqual([]);
  });

  it("withholds a score when every input is missing and never invents values", () => {
    const empty = computeMacroRegimeScore({});
    expect(empty.score).toBeNull();
    expect(empty.label).toBeNull();
    expect(empty.labelId).toBeNull();
    expect(empty.status).toBe("unavailable");
    expect(empty.complete).toBe(false);
    expect(empty.availableWeight).toBe(0);
    expect(empty.availableInputCount).toBe(0);
    expect(empty.missingInputs).toEqual([...MACRO_INPUT_IDS]);
    for (const id of MACRO_INPUT_IDS) {
      expect(empty.inputScores[id]).toBeNull();
    }

    const onlyBreadth = computeMacroRegimeScore({ market_breadth: "62" });
    expect(onlyBreadth.score).toBe(62);
    expect(onlyBreadth.availableWeight).toBe(20);
    expect(onlyBreadth.status).toBe("partial");
    expect(onlyBreadth.inputScores.market_breadth).toBe(62);
    expect(onlyBreadth.inputScores.crypto_sentiment).toBeNull();
    expect(onlyBreadth.missingInputs).toHaveLength(4);

    const lowScore = computeMacroRegimeScore({
      yield_curve_2s10s: "-2",
      broad_dollar: "2",
      crypto_sentiment: "0",
    });
    expect(lowScore.score).toBe(0);
    expect(lowScore.labelId).toBe("risk_off");
    expect(lowScore.label).toBe("Risk-off");
  });

  it("changes output version and score when the rule set version/weights change", () => {
    const customRuleSet: MacroRegimeRuleSet = {
      ...MACRO_REGIME_RULE_SET,
      version: "2.0.0",
      weights: {
        yield_curve_2s10s: 40,
        broad_dollar: 15,
        realized_volatility: 15,
        market_breadth: 15,
        crypto_sentiment: 15,
      },
    };
    const base = computeMacroRegimeScore(partialValues);
    const custom = computeMacroRegimeScore(partialValues, customRuleSet);
    expect(custom.ruleSetVersion).toBe("2.0.0");
    expect(custom.availableWeight).toBe(70);
    // (57*40 + 66*15 + 57*15) / 70 = 58.93 -> 59
    expect(custom.score).toBe(59);
    expect(custom.score).not.toBe(base.score);
    expect(base.ruleSetVersion).toBe("1.0.0");
  });

  it("subtracts decimal strings exactly for the 2s10s spread", () => {
    expect(subtractDecimalStrings("4.18", "3.76")).toBe("0.42");
    expect(subtractDecimalStrings("3.76", "4.18")).toBe("-0.42");
    expect(subtractDecimalStrings("4.00", "4.00")).toBe("0");
    expect(subtractDecimalStrings("-1.25", "-0.5")).toBe("-0.75");
  });
});

describe("Macro-Regime-Score properties", () => {
  const unit = fc.double({ min: -5, max: 5, noNaN: true, noDefaultInfinity: true });

  function randomValues(
    values: readonly [number | null, number | null, number | null, number | null, number | null],
  ): Partial<Record<MacroInputId, string | null>> {
    return {
      yield_curve_2s10s: values[0] === null ? null : decimalString(values[0]),
      broad_dollar: values[1] === null ? null : decimalString(values[1]),
      realized_volatility:
        values[2] === null ? null : decimalString(Math.abs(values[2]) * 6),
      market_breadth:
        values[3] === null ? null : decimalString((values[3] + 5) * 10),
      crypto_sentiment:
        values[4] === null ? null : decimalString((values[4] + 5) * 10),
    };
  }

  it("stays deterministic, bounded and renormalises missing-input weights", async () => {
    await fc.assert(
      fc.property(
        fc.tuple(
          fc.option(unit, { nil: null }),
          fc.option(unit, { nil: null }),
          fc.option(unit, { nil: null }),
          fc.option(unit, { nil: null }),
          fc.option(unit, { nil: null }),
        ),
        (raw) => {
          const values = randomValues(raw);
          const first = computeMacroRegimeScore(values);
          const second = computeMacroRegimeScore(values);
          expect(second).toEqual(first);
          if (first.score !== null) {
            expect(first.score).toBeGreaterThanOrEqual(0);
            expect(first.score).toBeLessThanOrEqual(100);
            expect(Number.isInteger(first.score)).toBe(true);
            expect(first.labelId).not.toBeNull();
            expect(first.availableWeight).toBeGreaterThan(0);
            let weightedSum = 0;
            for (const id of first.availableInputs) {
              const score = first.inputScores[id];
              expect(score).not.toBeNull();
              expect(score).toBeGreaterThanOrEqual(0);
              expect(score).toBeLessThanOrEqual(100);
              weightedSum += (score ?? 0) * MACRO_REGIME_RULE_SET.weights[id];
            }
            expect(first.score).toBe(
              Math.floor(weightedSum / first.availableWeight + 0.5),
            );
            expect(first.status).toBe(
              first.complete ? "complete" : "partial",
            );
          } else {
            expect(first.status).toBe("unavailable");
            expect(first.labelId).toBeNull();
            expect(first.availableInputCount).toBe(0);
          }
          for (const id of first.missingInputs) {
            expect(first.inputScores[id]).toBeNull();
            expect(values[id] ?? null).toBeNull();
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("is monotonic in the documented direction for each input", async () => {
    const pairs: Array<{
      readonly id: MacroInputId;
      readonly direction: 1 | -1;
      readonly gen: fc.Arbitrary<number>;
    }> = [
      { id: "yield_curve_2s10s", direction: 1, gen: fc.double({ min: -3, max: 3, noNaN: true, noDefaultInfinity: true }) },
      { id: "broad_dollar", direction: -1, gen: fc.double({ min: -2, max: 2, noNaN: true, noDefaultInfinity: true }) },
      { id: "realized_volatility", direction: -1, gen: fc.double({ min: 0, max: 50, noNaN: true, noDefaultInfinity: true }) },
      { id: "market_breadth", direction: 1, gen: fc.double({ min: -10, max: 110, noNaN: true, noDefaultInfinity: true }) },
      { id: "crypto_sentiment", direction: 1, gen: fc.double({ min: -10, max: 110, noNaN: true, noDefaultInfinity: true }) },
    ];
    for (const { id, direction, gen } of pairs) {
      await fc.assert(
        fc.property(gen, gen, (left, right) => {
          const low = Math.min(left, right);
          const high = Math.max(left, right);
          const lowScore = scoreMacroInput(id, decimalString(low));
          const highScore = scoreMacroInput(id, decimalString(high));
          expect(lowScore).not.toBeNull();
          expect(highScore).not.toBeNull();
          const lowValue = lowScore ?? 0;
          const highValue = highScore ?? 0;
          if (direction === 1) {
            expect(highValue).toBeGreaterThanOrEqual(lowValue);
          } else {
            expect(highValue).toBeLessThanOrEqual(lowValue);
          }
        }),
        { numRuns: 100 },
      );
    }
  });

  it("adding a gap never changes available per-input scores or invents a score", async () => {
    await fc.assert(
      fc.property(
        fc.tuple(unit, unit, unit, unit, unit),
        fc.integer({ min: 0, max: 4 }),
        (raw, gapIndex) => {
          const values = randomValues(raw);
          const base = computeMacroRegimeScore(values);
          const id = MACRO_INPUT_IDS[gapIndex];
          if (id === undefined) {
            return;
          }
          const gapValues = { ...values, [id]: null };
          const withGap = computeMacroRegimeScore(gapValues);
          expect(withGap.inputScores[id]).toBeNull();
          for (const other of MACRO_INPUT_IDS) {
            if (other !== id) {
              expect(withGap.inputScores[other]).toBe(base.inputScores[other]);
            }
          }
          expect(withGap.missingInputs).toContain(id);
          expect(withGap.availableWeight).toBe(
            base.availableWeight - MACRO_REGIME_RULE_SET.weights[id],
          );
        },
      ),
      { numRuns: 150 },
    );
  });
});
