import { z } from "zod";
import { isSignedDecimalString } from "./decimal.js";
import { DATA_FRESHNESS_STATES } from "./freshness.js";
import { QUOTE_DELAY_TIERS } from "./market.js";

export const MACRO_REGIME_PATH = "/api/macro/regime";

export const MACRO_INPUT_IDS = [
  "yield_curve_2s10s",
  "broad_dollar",
  "realized_volatility",
  "market_breadth",
  "crypto_sentiment",
] as const;

export type MacroInputId = (typeof MACRO_INPUT_IDS)[number];

export const MACRO_UNITS = [
  "percentage_points",
  "percent_change",
  "percent",
  "percent_funding",
  "index",
  "sentiment_index",
] as const;

export type MacroUnit = (typeof MACRO_UNITS)[number];

export const MACRO_FREQUENCIES = [
  "daily",
  "weekly",
  "monthly",
  "quarterly",
  "intraday",
  "event",
] as const;

export type MacroFrequency = (typeof MACRO_FREQUENCIES)[number];

export const MACRO_LABEL_IDS = ["risk_off", "neutral", "risk_on"] as const;
export type MacroLabelId = (typeof MACRO_LABEL_IDS)[number];

export const MACRO_LABELS: Readonly<Record<MacroLabelId, string>> =
  Object.freeze({
    risk_off: "Risk-off",
    neutral: "Neutral",
    risk_on: "Risk-on",
  });

export interface MacroRegimeBand {
  readonly id: MacroLabelId;
  readonly label: string;
  readonly minScore: number;
  readonly maxScore: number;
}

export interface MacroRegimeRuleSet {
  readonly id: string;
  readonly version: string;
  readonly weights: Readonly<Record<MacroInputId, number>>;
  readonly bands: readonly MacroRegimeBand[];
}

export const MACRO_REGIME_BANDS: readonly MacroRegimeBand[] = Object.freeze([
  Object.freeze({
    id: "risk_off",
    label: MACRO_LABELS.risk_off,
    minScore: 0,
    maxScore: 39,
  }),
  Object.freeze({
    id: "neutral",
    label: MACRO_LABELS.neutral,
    minScore: 40,
    maxScore: 59,
  }),
  Object.freeze({
    id: "risk_on",
    label: MACRO_LABELS.risk_on,
    minScore: 60,
    maxScore: 100,
  }),
]);

/**
 * Versioned deterministic rule set. Weights are integer percentages that sum
 * to 100; when an input is missing its weight is excluded and the remaining
 * weights are renormalised, never replaced by invented values.
 */
export const MACRO_REGIME_RULE_SET: MacroRegimeRuleSet = Object.freeze({
  id: "macro-regime-score",
  version: "1.0.0",
  weights: Object.freeze({
    yield_curve_2s10s: 25,
    broad_dollar: 20,
    realized_volatility: 20,
    market_breadth: 20,
    crypto_sentiment: 15,
  }),
  bands: MACRO_REGIME_BANDS,
});

export interface MacroInputDefinition {
  readonly id: MacroInputId;
  readonly label: string;
  readonly unit: MacroUnit;
  readonly ruleNote: string;
}

/** Documented thresholds used by each pure input scoring function. */
export const MACRO_INPUT_DEFINITIONS: Readonly<
  Record<MacroInputId, MacroInputDefinition>
> = Object.freeze({
  yield_curve_2s10s: Object.freeze({
    id: "yield_curve_2s10s",
    label: "Yield curve 2s10y",
    unit: "percentage_points",
    ruleNote:
      "10Y minus 2Y par yield spread: <= -1.00 pp = 0; -1.00 pp = 0, 0.00 pp = 40, +1.00 pp = 80 (linear segments); >= +2.00 pp = 100.",
  }),
  broad_dollar: Object.freeze({
    id: "broad_dollar",
    label: "US Dollar (broad H.10)",
    unit: "percent_change",
    ruleNote:
      "1-day percent change in the Fed H.10 broad dollar index (inverse): <= -1.00% = 100; -1.00% = 100, 0.00% = 50, +1.00% = 0 (linear segments); >= +1.00% = 0.",
  }),
  realized_volatility: Object.freeze({
    id: "realized_volatility",
    label: "Realized volatility (20D)",
    unit: "percent",
    ruleNote:
      "Annualised 20-day realized volatility: <= 12.00% = 100; 12.00% = 100, 30.00% = 0 (linear); >= 30.00% = 0.",
  }),
  market_breadth: Object.freeze({
    id: "market_breadth",
    label: "Market breadth",
    unit: "percent",
    ruleNote:
      "Percent of tracked US constituents above their 200-day moving average: score equals breadth percent, clamped to 0..100.",
  }),
  crypto_sentiment: Object.freeze({
    id: "crypto_sentiment",
    label: "Crypto sentiment (Fear & Greed)",
    unit: "sentiment_index",
    ruleNote:
      "Alternative.me Crypto Fear & Greed index (0..100): score equals the index value, clamped to 0..100.",
  }),
});

function roundScore(value: number): number {
  return Math.min(100, Math.max(0, Math.floor(value + 0.5)));
}

function boundedLinear(
  value: number,
  inputMin: number,
  inputMax: number,
  outputMin: number,
  outputMax: number,
): number {
  const ratio = (value - inputMin) / (inputMax - inputMin);
  return roundScore(outputMin + ratio * (outputMax - outputMin));
}

/**
 * Pure, deterministic mapping from a validated raw input decimal string to a
 * 0..100 per-input score. Returns null for an unvalidated/absent value.
 */
export function scoreMacroInput(
  id: MacroInputId,
  rawValue: string | null,
): number | null {
  if (rawValue === null || !isSignedDecimalString(rawValue)) {
    return null;
  }
  const value = Number(rawValue);
  if (!Number.isFinite(value)) {
    return null;
  }
  switch (id) {
    case "yield_curve_2s10s": {
      if (value <= -1) {
        return 0;
      }
      if (value < 0) {
        return boundedLinear(value, -1, 0, 0, 40);
      }
      if (value < 1) {
        return boundedLinear(value, 0, 1, 40, 80);
      }
      if (value < 2) {
        return boundedLinear(value, 1, 2, 80, 100);
      }
      return 100;
    }
    case "broad_dollar": {
      if (value <= -1) {
        return 100;
      }
      if (value < 0) {
        return boundedLinear(value, -1, 0, 100, 50);
      }
      if (value < 1) {
        return boundedLinear(value, 0, 1, 50, 0);
      }
      return 0;
    }
    case "realized_volatility": {
      if (value <= 12) {
        return 100;
      }
      if (value < 30) {
        return boundedLinear(value, 12, 30, 100, 0);
      }
      return 0;
    }
    case "market_breadth":
    case "crypto_sentiment":
      return roundScore(value);
  }
}

export interface MacroRegimeScoreResult {
  readonly ruleSetId: string;
  readonly ruleSetVersion: string;
  readonly inputScores: Readonly<Record<MacroInputId, number | null>>;
  readonly availableInputs: readonly MacroInputId[];
  readonly missingInputs: readonly MacroInputId[];
  readonly availableInputCount: number;
  readonly totalInputCount: number;
  readonly availableWeight: number;
  readonly totalWeight: number;
  readonly complete: boolean;
  readonly status: "complete" | "partial" | "unavailable";
  readonly score: number | null;
  readonly labelId: MacroLabelId | null;
  readonly label: string | null;
}

function validateRuleSet(ruleSet: MacroRegimeRuleSet): void {
  if (ruleSet.id.trim().length === 0 || ruleSet.version.trim().length === 0) {
    throw new RangeError("Macro regime rule set id and version are required");
  }
  let total = 0;
  for (const id of MACRO_INPUT_IDS) {
    const weight = ruleSet.weights[id];
    if (!Number.isInteger(weight) || weight < 0 || weight > 100) {
      throw new RangeError(`Invalid macro regime weight for ${id}`);
    }
    total += weight;
  }
  if (total <= 0 || total > 100) {
    throw new RangeError("Macro regime weights must total between 1 and 100");
  }
}

export function labelForMacroScore(
  score: number,
  bands: readonly MacroRegimeBand[] = MACRO_REGIME_RULE_SET.bands,
): MacroRegimeBand | null {
  if (!Number.isFinite(score)) {
    return null;
  }
  for (const band of bands) {
    if (score >= band.minScore && score <= band.maxScore) {
      return band;
    }
  }
  return null;
}

/**
 * Pure weighted aggregation over the five regime inputs. Missing inputs are
 * excluded and remaining weights are renormalised; if all inputs are missing
 * the result has score null and status "unavailable".
 */
export function computeMacroRegimeScore(
  values: Partial<Record<MacroInputId, string | null>>,
  ruleSet: MacroRegimeRuleSet = MACRO_REGIME_RULE_SET,
): MacroRegimeScoreResult {
  validateRuleSet(ruleSet);
  const inputScores: Record<MacroInputId, number | null> = {
    yield_curve_2s10s: null,
    broad_dollar: null,
    realized_volatility: null,
    market_breadth: null,
    crypto_sentiment: null,
  };
  const availableInputs: MacroInputId[] = [];
  const missingInputs: MacroInputId[] = [];
  let weightedSum = 0;
  let availableWeight = 0;
  let totalWeight = 0;

  for (const id of MACRO_INPUT_IDS) {
    const weight = ruleSet.weights[id];
    totalWeight += weight;
    const rawValue = values[id] ?? null;
    const inputScore = scoreMacroInput(id, rawValue);
    inputScores[id] = inputScore;
    if (inputScore === null) {
      missingInputs.push(id);
      continue;
    }
    availableInputs.push(id);
    availableWeight += weight;
    weightedSum += inputScore * weight;
  }

  const score =
    availableWeight > 0 && availableInputs.length > 0
      ? roundScore(weightedSum / availableWeight)
      : null;
  const band = score === null ? null : labelForMacroScore(score, ruleSet.bands);
  const complete =
    availableInputs.length === MACRO_INPUT_IDS.length &&
    totalWeight === availableWeight;
  const status: MacroRegimeScoreResult["status"] =
    score === null
      ? "unavailable"
      : complete
        ? "complete"
        : "partial";

  return {
    ruleSetId: ruleSet.id,
    ruleSetVersion: ruleSet.version,
    inputScores,
    availableInputs,
    missingInputs,
    availableInputCount: availableInputs.length,
    totalInputCount: MACRO_INPUT_IDS.length,
    availableWeight,
    totalWeight,
    complete,
    status,
    score,
    labelId: band?.id ?? null,
    label: band?.label ?? null,
  };
}

export const macroInputIdSchema = z.enum(MACRO_INPUT_IDS);
export const macroUnitSchema = z.enum(MACRO_UNITS);
export const macroFrequencySchema = z.enum(MACRO_FREQUENCIES);
export const macroLabelIdSchema = z.enum(MACRO_LABEL_IDS);

const decimalValueSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isSignedDecimalString, "Expected a signed decimal string");

const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
  .refine((value) => {
    const ms = Date.parse(`${value}T00:00:00.000Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
  }, "Expected a valid calendar date");

export const macroGapSchema = z
  .object({
    code: z.string().min(1).max(80),
    sourceId: z.string().min(1).max(80).nullable(),
    inputId: macroInputIdSchema.nullable(),
    message: z.string().min(1).max(500),
  })
  .strict();

export type MacroGap = z.infer<typeof macroGapSchema>;

export const macroObservedValueSchema = z
  .object({
    sourceId: z.string().min(1).max(80),
    sourceLabel: z.string().min(1).max(120),
    seriesId: z.string().min(1).max(120).nullable(),
    rawValue: decimalValueSchema,
    unit: macroUnitSchema,
    frequency: macroFrequencySchema,
    asOf: z.iso.datetime(),
    releaseDate: isoDateSchema.nullable(),
    delayTier: z.enum(QUOTE_DELAY_TIERS),
    note: z.string().min(1).max(500).nullable(),
  })
  .strict();

export type MacroObservedValue = z.infer<typeof macroObservedValueSchema>;

export const macroReleaseItemSchema = z
  .object({
    title: z.string().min(1).max(240),
    link: z
      .string()
      .min(1)
      .max(2048)
      .refine((value) => {
        try {
          const url = new URL(value);
          return url.protocol === "http:" || url.protocol === "https:";
        } catch {
          return false;
        }
      }, "Expected an http(s) URL"),
    publishedAt: z.iso.datetime().nullable(),
    sourceId: z.string().min(1).max(80),
    sourceLabel: z.string().min(1).max(120),
    fetchedAt: z.iso.datetime(),
  })
  .strict();

export type MacroReleaseItem = z.infer<typeof macroReleaseItemSchema>;

const observationObjectSchema = z
  .object({
    sourceId: z.string().min(1).max(80),
    sourceLabel: z.string().min(1).max(120),
    seriesId: z.string().min(1).max(120).nullable(),
    rawValue: decimalValueSchema.nullable(),
    unit: macroUnitSchema,
    frequency: macroFrequencySchema,
    asOf: z.iso.datetime().nullable(),
    releaseDate: isoDateSchema.nullable(),
    delayTier: z.enum(QUOTE_DELAY_TIERS),
    note: z.string().min(1).max(500).nullable(),
    status: z.enum(["available", "gap"]),
    freshness: z.enum(DATA_FRESHNESS_STATES),
    fetchedAt: z.iso.datetime().nullable(),
    gap: macroGapSchema.nullable(),
  })
  .strict();

type ObservationShape = z.infer<typeof observationObjectSchema>;
type ObservationRefinementContext = {
  addIssue(issue: { code: "custom"; path: PropertyKey[]; message: string }): void;
};

function validateObservation(
  observation: ObservationShape,
  context: ObservationRefinementContext,
): void {
  if (observation.status === "available") {
    if (
      observation.rawValue === null ||
      observation.asOf === null ||
      observation.gap !== null ||
      observation.fetchedAt === null ||
      observation.freshness === "missing"
    ) {
      context.addIssue({
        code: "custom",
        path: ["status"],
        message:
          "Available macro observations require rawValue, asOf, fetchedAt, freshness other than missing and no gap",
      });
    }
    return;
  }
  if (
    observation.rawValue !== null ||
    observation.asOf !== null ||
    observation.gap === null ||
    observation.fetchedAt !== null ||
    observation.freshness !== "missing"
  ) {
    context.addIssue({
      code: "custom",
      path: ["gap"],
      message:
        "Gap macro observations require an explicit gap, no rawValue/asOf/fetchedAt and missing freshness",
    });
  }
}

export const macroRegimeInputSchema = observationObjectSchema
  .extend({
    id: macroInputIdSchema,
    label: z.string().min(1).max(160),
    weight: z.number().int().min(0).max(100),
    perInputScore: z.number().int().min(0).max(100).nullable(),
    ruleNote: z.string().min(1).max(500),
  })
  .strict()
  .superRefine((input, context) => {
    validateObservation(input, context);
    if (input.status === "available" && input.perInputScore === null) {
      context.addIssue({
        code: "custom",
        path: ["perInputScore"],
        message: "Available macro inputs require a per-input score",
      });
    }
    if (input.status === "gap" && input.perInputScore !== null) {
      context.addIssue({
        code: "custom",
        path: ["perInputScore"],
        message: "Gap macro inputs must not carry a per-input score",
      });
    }
    if (input.gap !== null && input.gap.inputId !== input.id) {
      context.addIssue({
        code: "custom",
        path: ["gap", "inputId"],
        message: "Input gap must name the input",
      });
    }
  });

export type MacroRegimeInput = z.infer<typeof macroRegimeInputSchema>;

export const macroReadingSchema = observationObjectSchema
  .extend({
    id: z.string().min(1).max(80),
    label: z.string().min(1).max(160),
  })
  .strict()
  .superRefine((reading, context) => {
    validateObservation(reading, context);
    if (reading.gap !== null && reading.gap.inputId !== null) {
      context.addIssue({
        code: "custom",
        path: ["gap", "inputId"],
        message: "Reading gaps must not reference a regime input",
      });
    }
  });

export type MacroReading = z.infer<typeof macroReadingSchema>;

export const macroRegimeBandSchema = z
  .object({
    id: macroLabelIdSchema,
    label: z.string().min(1).max(40),
    minScore: z.number().int().min(0).max(100),
    maxScore: z.number().int().min(0).max(100),
  })
  .strict();

const macroRegimeRuleSetSchema = z
  .object({
    id: z.string().min(1).max(80),
    version: z.string().min(1).max(40),
    weights: z
      .object({
        yield_curve_2s10s: z.number().int().min(0).max(100),
        broad_dollar: z.number().int().min(0).max(100),
        realized_volatility: z.number().int().min(0).max(100),
        market_breadth: z.number().int().min(0).max(100),
        crypto_sentiment: z.number().int().min(0).max(100),
      })
      .strict(),
    bands: z.array(macroRegimeBandSchema).min(1).max(5),
  })
  .strict();

export const macroRegimeSnapshotSchema = z
  .object({
    ruleSet: macroRegimeRuleSetSchema,
    status: z.enum(["complete", "partial", "unavailable"]),
    score: z.number().int().min(0).max(100).nullable(),
    label: z.enum(["Risk-on", "Neutral", "Risk-off"]).nullable(),
    labelId: macroLabelIdSchema.nullable(),
    coverage: z
      .object({
        availableWeight: z.number().int().min(0).max(100),
        totalWeight: z.number().int().min(1).max(100),
        availableInputs: z.number().int().min(0).max(MACRO_INPUT_IDS.length),
        totalInputs: z.literal(MACRO_INPUT_IDS.length),
        complete: z.boolean(),
      })
      .strict(),
    inputs: z.array(macroRegimeInputSchema).length(MACRO_INPUT_IDS.length),
    readings: z.array(macroReadingSchema).max(32),
    releases: z.array(macroReleaseItemSchema).max(50),
    gaps: z.array(macroGapSchema).max(64),
    computedAt: z.iso.datetime(),
    snapshotId: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    snapshotHash: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()
  .superRefine((snapshot, context) => {
    const totalWeight =
      snapshot.ruleSet.weights.yield_curve_2s10s +
      snapshot.ruleSet.weights.broad_dollar +
      snapshot.ruleSet.weights.realized_volatility +
      snapshot.ruleSet.weights.market_breadth +
      snapshot.ruleSet.weights.crypto_sentiment;
    if (totalWeight !== 100) {
      context.addIssue({
        code: "custom",
        path: ["ruleSet", "weights"],
        message: "Macro regime rule set weights must sum to 100",
      });
    }
    const inputIds = snapshot.inputs.map((input) => input.id);
    if (
      inputIds.length !== MACRO_INPUT_IDS.length ||
      inputIds.some((id, index) => id !== MACRO_INPUT_IDS[index])
    ) {
      context.addIssue({
        code: "custom",
        path: ["inputs"],
        message: "Macro regime inputs must be present in canonical order",
      });
      return;
    }
    for (const input of snapshot.inputs) {
      if (input.weight !== snapshot.ruleSet.weights[input.id]) {
        context.addIssue({
          code: "custom",
          path: ["inputs"],
          message: `Input ${input.id} weight must match the rule set`,
        });
      }
    }
    const recomputed = computeMacroRegimeScore(
      Object.fromEntries(
        snapshot.inputs.map((input) => [input.id, input.rawValue]),
      ),
      {
        id: snapshot.ruleSet.id,
        version: snapshot.ruleSet.version,
        weights: snapshot.ruleSet.weights,
        bands: snapshot.ruleSet.bands,
      },
    );
    if (snapshot.status !== recomputed.status) {
      context.addIssue({
        code: "custom",
        path: ["status"],
        message: "Snapshot status does not match the deterministic score result",
      });
    }
    if (snapshot.score !== recomputed.score) {
      context.addIssue({
        code: "custom",
        path: ["score"],
        message: "Snapshot score does not match the deterministic score result",
      });
    }
    if (snapshot.label !== recomputed.label || snapshot.labelId !== recomputed.labelId) {
      context.addIssue({
        code: "custom",
        path: ["label"],
        message: "Snapshot label does not match the deterministic score result",
      });
    }
    if (
      snapshot.coverage.availableWeight !== recomputed.availableWeight ||
      snapshot.coverage.totalWeight !== recomputed.totalWeight ||
      snapshot.coverage.availableInputs !== recomputed.availableInputCount ||
      snapshot.coverage.totalInputs !== recomputed.totalInputCount ||
      snapshot.coverage.complete !== recomputed.complete
    ) {
      context.addIssue({
        code: "custom",
        path: ["coverage"],
        message: "Snapshot coverage does not match the available inputs",
      });
    }
    for (const input of snapshot.inputs) {
      if (input.perInputScore !== recomputed.inputScores[input.id]) {
        context.addIssue({
          code: "custom",
          path: ["inputs"],
          message: `Input ${input.id} per-input score does not match its raw value`,
        });
      }
    }
    const inputGapKeys = new Set(
      snapshot.inputs
        .filter((input) => input.gap !== null)
        .map(
          (input) =>
            `${input.gap?.code ?? ""}:${input.gap?.sourceId ?? ""}:${input.gap?.inputId ?? ""}:${input.gap?.message ?? ""}`,
        ),
    );
    for (const gap of snapshot.gaps) {
      if (
        gap.inputId !== null &&
        !inputGapKeys.has(
          `${gap.code}:${gap.sourceId ?? ""}:${gap.inputId}:${gap.message}`,
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["gaps"],
          message: `Top-level gap for ${gap.inputId} does not match an input gap`,
        });
      }
    }
    const readingIds = new Set<string>();
    for (const reading of snapshot.readings) {
      if (readingIds.has(reading.id)) {
        context.addIssue({
          code: "custom",
          path: ["readings"],
          message: `Duplicate macro reading id ${reading.id}`,
        });
      }
      readingIds.add(reading.id);
    }
  });

export const macroRegimeSnapshotResponseSchema = macroRegimeSnapshotSchema;

export type MacroRegimeSnapshot = z.infer<typeof macroRegimeSnapshotSchema>;
export type MacroRegimeSnapshotResponse = MacroRegimeSnapshot;

export interface MacroRegimeClientParseResult {
  readonly snapshot: MacroRegimeSnapshot;
}

export function parseMacroRegimeSnapshotResponse(
  value: unknown,
): MacroRegimeSnapshot | null {
  const parsed = macroRegimeSnapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
