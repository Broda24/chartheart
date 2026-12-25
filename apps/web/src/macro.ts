import type {
  MacroFrequency,
  MacroGap,
  MacroInputId,
  MacroLabelId,
  MacroReading,
  MacroRegimeInput,
  MacroRegimeSnapshot,
  MacroReleaseItem,
  MacroUnit,
} from "@chartheart/shared";

export type {
  MacroFrequency,
  MacroGap,
  MacroInputId,
  MacroLabelId,
  MacroReading,
  MacroRegimeInput,
  MacroRegimeSnapshot,
  MacroReleaseItem,
  MacroUnit,
};

const INPUT_IDS: readonly MacroInputId[] = [
  "yield_curve_2s10s",
  "broad_dollar",
  "realized_volatility",
  "market_breadth",
  "crypto_sentiment",
];
const UNITS = [
  "percentage_points",
  "percent_change",
  "percent",
  "percent_funding",
  "index",
  "sentiment_index",
] as const;
const FREQUENCIES = [
  "daily",
  "weekly",
  "monthly",
  "quarterly",
  "intraday",
  "event",
] as const;
const LABEL_IDS = ["risk_off", "neutral", "risk_on"] as const;
const LABELS = ["Risk-off", "Neutral", "Risk-on"] as const;
const DELAY_TIERS = ["real-time", "delayed", "eod"] as const;
const FRESHNESS = ["live", "stale", "delayed", "cached", "missing"] as const;
const SIGNED_DECIMAL_PATTERN = /^-?(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ISO_TIMESTAMP_PATTERN.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) {
    return false;
  }
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function isUnit(value: unknown): value is MacroUnit {
  return (UNITS as readonly unknown[]).includes(value);
}

function isFrequency(value: unknown): value is MacroFrequency {
  return (FREQUENCIES as readonly unknown[]).includes(value);
}

function parseGap(value: unknown): MacroGap | null {
  if (
    !isRecord(value) ||
    typeof value.code !== "string" ||
    value.code.length === 0 ||
    (value.sourceId !== null && typeof value.sourceId !== "string") ||
    (value.inputId !== null &&
      !(INPUT_IDS as readonly unknown[]).includes(value.inputId)) ||
    typeof value.message !== "string" ||
    value.message.length === 0
  ) {
    return null;
  }
  return {
    code: value.code,
    sourceId: value.sourceId,
    inputId: value.inputId as MacroInputId | null,
    message: value.message,
  };
}

function isDelayTier(value: unknown): boolean {
  return (DELAY_TIERS as readonly unknown[]).includes(value);
}

function isFreshness(value: unknown): boolean {
  return (FRESHNESS as readonly unknown[]).includes(value);
}

function parseObservation(value: unknown): {
  sourceId: string;
  sourceLabel: string;
  seriesId: string | null;
  rawValue: string | null;
  unit: MacroUnit;
  frequency: MacroFrequency;
  asOf: string | null;
  releaseDate: string | null;
  delayTier: "real-time" | "delayed" | "eod";
  note: string | null;
  status: "available" | "gap";
  freshness: "live" | "stale" | "delayed" | "cached" | "missing";
  fetchedAt: string | null;
  gap: MacroGap | null;
} | null {
  if (
    !isRecord(value) ||
    typeof value.sourceId !== "string" ||
    typeof value.sourceLabel !== "string" ||
    (value.seriesId !== null && typeof value.seriesId !== "string") ||
    (value.rawValue !== null &&
      (typeof value.rawValue !== "string" ||
        !SIGNED_DECIMAL_PATTERN.test(value.rawValue))) ||
    !isUnit(value.unit) ||
    !isFrequency(value.frequency) ||
    (value.asOf !== null && !isTimestamp(value.asOf)) ||
    (value.releaseDate !== null && !isDate(value.releaseDate)) ||
    !isDelayTier(value.delayTier) ||
    (value.note !== null && typeof value.note !== "string") ||
    (value.status !== "available" && value.status !== "gap") ||
    !isFreshness(value.freshness) ||
    (value.fetchedAt !== null && !isTimestamp(value.fetchedAt)) ||
    (value.gap !== null && parseGap(value.gap) === null)
  ) {
    return null;
  }
  if (value.status === "available") {
    if (
      value.rawValue === null ||
      value.asOf === null ||
      value.fetchedAt === null ||
      value.gap !== null ||
      value.freshness === "missing"
    ) {
      return null;
    }
  } else if (
    value.rawValue !== null ||
    value.asOf !== null ||
    value.fetchedAt !== null ||
    value.gap === null ||
    value.freshness !== "missing"
  ) {
    return null;
  }
  return {
    sourceId: value.sourceId,
    sourceLabel: value.sourceLabel,
    seriesId: value.seriesId,
    rawValue: value.rawValue,
    unit: value.unit,
    frequency: value.frequency,
    asOf: value.asOf,
    releaseDate: value.releaseDate,
    delayTier: value.delayTier as "real-time" | "delayed" | "eod",
    note: value.note,
    status: value.status,
    freshness: value.freshness as
      | "live"
      | "stale"
      | "delayed"
      | "cached"
      | "missing",
    fetchedAt: value.fetchedAt,
    gap: value.gap === null ? null : parseGap(value.gap),
  };
}

function parseRuleSet(
  value: unknown,
): MacroRegimeSnapshot["ruleSet"] | null {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.version !== "string" ||
    !isRecord(value.weights) ||
    !Array.isArray(value.bands)
  ) {
    return null;
  }
  const weights = value.weights;
  if (
    INPUT_IDS.some(
      (id) =>
        typeof weights[id] !== "number" ||
        !Number.isInteger(weights[id]) ||
        weights[id] < 0 ||
        weights[id] > 100,
    )
  ) {
    return null;
  }
  const bands: Array<{
    id: MacroLabelId;
    label: string;
    minScore: number;
    maxScore: number;
  }> = [];
  for (const band of value.bands) {
    if (
      !isRecord(band) ||
      !(LABEL_IDS as readonly unknown[]).includes(band.id) ||
      typeof band.label !== "string" ||
      typeof band.minScore !== "number" ||
      typeof band.maxScore !== "number"
    ) {
      return null;
    }
    bands.push({
      id: band.id as MacroLabelId,
      label: band.label,
      minScore: band.minScore,
      maxScore: band.maxScore,
    });
  }
  return {
    id: value.id,
    version: value.version,
    weights: {
      yield_curve_2s10s: weights.yield_curve_2s10s as number,
      broad_dollar: weights.broad_dollar as number,
      realized_volatility: weights.realized_volatility as number,
      market_breadth: weights.market_breadth as number,
      crypto_sentiment: weights.crypto_sentiment as number,
    },
    bands,
  };
}

function parseInput(value: unknown): MacroRegimeInput | null {
  if (
    !isRecord(value) ||
    !(INPUT_IDS as readonly unknown[]).includes(value.id) ||
    typeof value.label !== "string" ||
    typeof value.weight !== "number" ||
    !Number.isInteger(value.weight) ||
    (value.perInputScore !== null &&
      (typeof value.perInputScore !== "number" ||
        !Number.isInteger(value.perInputScore) ||
        value.perInputScore < 0 ||
        value.perInputScore > 100)) ||
    typeof value.ruleNote !== "string"
  ) {
    return null;
  }
  const observation = parseObservation(value);
  if (observation === null) {
    return null;
  }
  if (observation.status === "available" && value.perInputScore === null) {
    return null;
  }
  if (observation.status === "gap" && value.perInputScore !== null) {
    return null;
  }
  return {
    ...observation,
    id: value.id as MacroInputId,
    label: value.label,
    weight: value.weight,
    perInputScore: value.perInputScore,
    ruleNote: value.ruleNote,
  };
}

function parseReading(value: unknown): MacroReading | null {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.label !== "string"
  ) {
    return null;
  }
  const observation = parseObservation(value);
  return observation === null
    ? null
    : { ...observation, id: value.id, label: value.label };
}

function parseRelease(value: unknown): MacroReleaseItem | null {
  if (
    !isRecord(value) ||
    typeof value.title !== "string" ||
    typeof value.link !== "string" ||
    (value.publishedAt !== null && !isTimestamp(value.publishedAt)) ||
    typeof value.sourceId !== "string" ||
    typeof value.sourceLabel !== "string" ||
    !isTimestamp(value.fetchedAt)
  ) {
    return null;
  }
  try {
    const url = new URL(value.link);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return null;
    }
  } catch {
    return null;
  }
  return {
    title: value.title,
    link: value.link,
    publishedAt: value.publishedAt,
    sourceId: value.sourceId,
    sourceLabel: value.sourceLabel,
    fetchedAt: value.fetchedAt,
  };
}

export function parseMacroRegimeSnapshot(
  value: unknown,
): MacroRegimeSnapshot | null {
  if (!isRecord(value)) {
    return null;
  }
  const ruleSet = parseRuleSet(value.ruleSet);
  if (
    ruleSet === null ||
    (value.status !== "complete" &&
      value.status !== "partial" &&
      value.status !== "unavailable") ||
    (value.score !== null &&
      (typeof value.score !== "number" ||
        !Number.isInteger(value.score) ||
        value.score < 0 ||
        value.score > 100)) ||
    (value.label !== null && !(LABELS as readonly unknown[]).includes(value.label)) ||
    (value.labelId !== null &&
      !(LABEL_IDS as readonly unknown[]).includes(value.labelId)) ||
    !isRecord(value.coverage) ||
    typeof value.coverage.availableWeight !== "number" ||
    typeof value.coverage.totalWeight !== "number" ||
    typeof value.coverage.availableInputs !== "number" ||
    value.coverage.totalInputs !== INPUT_IDS.length ||
    typeof value.coverage.complete !== "boolean" ||
    !Array.isArray(value.inputs) ||
    value.inputs.length !== INPUT_IDS.length ||
    !Array.isArray(value.readings) ||
    !Array.isArray(value.releases) ||
    !Array.isArray(value.gaps) ||
    !isTimestamp(value.computedAt) ||
    typeof value.snapshotId !== "string" ||
    !/^sha256:[0-9a-f]{64}$/.test(value.snapshotId) ||
    typeof value.snapshotHash !== "string" ||
    !/^[0-9a-f]{64}$/.test(value.snapshotHash)
  ) {
    return null;
  }
  const inputs = value.inputs.map(parseInput);
  if (inputs.some((input) => input === null)) {
    return null;
  }
  const parsedInputs: MacroRegimeInput[] = [];
  for (const input of inputs) {
    if (input === null) {
      return null;
    }
    parsedInputs.push(input);
  }
  if (
    parsedInputs.some(
      (input, index) => input.id !== INPUT_IDS[index],
    ) ||
    parsedInputs.some(
      (input) => input.weight !== ruleSet.weights[input.id],
    )
  ) {
    return null;
  }
  const readings = value.readings.map(parseReading);
  if (readings.some((reading) => reading === null)) {
    return null;
  }
  const releases = value.releases.map(parseRelease);
  if (releases.some((release) => release === null)) {
    return null;
  }
  const gaps = value.gaps.map(parseGap);
  if (gaps.some((gap) => gap === null)) {
    return null;
  }
  return {
    ruleSet,
    status: value.status,
    score: value.score,
    label: value.label as MacroRegimeSnapshot["label"],
    labelId: value.labelId as MacroLabelId | null,
    coverage: {
      availableWeight: value.coverage.availableWeight,
      totalWeight: value.coverage.totalWeight,
      availableInputs: value.coverage.availableInputs,
      totalInputs: 5,
      complete: value.coverage.complete,
    },
    inputs: parsedInputs,
    readings: readings as MacroReading[],
    releases: releases as MacroReleaseItem[],
    gaps: gaps as MacroGap[],
    computedAt: value.computedAt,
    snapshotId: value.snapshotId,
    snapshotHash: value.snapshotHash,
  };
}
