import {
  MACRO_INPUT_DEFINITIONS,
  MACRO_INPUT_IDS,
  MACRO_REGIME_RULE_SET,
  computeMacroRegimeScore,
  createSnapshotIdentity,
  evaluateFreshness,
  macroRegimeSnapshotSchema,
  staleAfterMsForQuote,
  type MacroFrequency,
  type MacroGap,
  type MacroInputId,
  type MacroObservedValue,
  type MacroReading,
  type MacroRegimeInput,
  type MacroRegimeSnapshotResponse,
  type MacroReleaseItem,
  type MacroUnit,
  type QuoteDelayTier,
} from "@chartheart/shared";
import {
  MACRO_VALUE_KEYS,
  type MacroSecretResolution,
  type MacroSourceId,
  type MacroSourceOutcome,
  type MacroSourcePayload,
} from "./types.js";
import { macroSourceLabel } from "./sources.js";

export interface AssembleMacroSnapshotOptions {
  readonly sources: Readonly<Record<MacroSourceId, MacroSourceOutcome>>;
  readonly secrets: MacroSecretResolution;
  readonly now: Date;
}

interface ObservationDescriptor {
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly seriesId: string | null;
  readonly unit: MacroUnit;
  readonly frequency: MacroFrequency;
  readonly delayTier: QuoteDelayTier;
  readonly note: string | null;
}

type InputSourceConfig =
  | {
      readonly kind: "source";
      readonly sourceId: MacroSourceId;
      readonly valueKey: string;
      readonly descriptor: ObservationDescriptor;
    }
  | {
      readonly kind: "always-gap";
      readonly descriptor: ObservationDescriptor;
      readonly code: string;
      readonly message: string;
    };

const TREASURY_INPUT: InputSourceConfig = {
  kind: "source",
  sourceId: "treasury",
  valueKey: MACRO_VALUE_KEYS.yieldCurve2s10s,
  descriptor: {
    sourceId: "treasury",
    sourceLabel: "US Treasury",
    seriesId: "2Y-10Y",
    unit: "percentage_points",
    frequency: "daily",
    delayTier: "eod",
    note: null,
  },
};

const FED_H10_INPUT: InputSourceConfig = {
  kind: "source",
  sourceId: "fed_h10",
  valueKey: MACRO_VALUE_KEYS.broadDollar,
  descriptor: {
    sourceId: "fed_h10",
    sourceLabel: "Fed H.10",
    seriesId: "DTWEXBGS",
    unit: "percent_change",
    frequency: "daily",
    delayTier: "eod",
    note: null,
  },
};

const REALIZED_VOLATILITY_INPUT: InputSourceConfig = {
  kind: "always-gap",
  descriptor: {
    sourceId: "us_equity_market_data",
    sourceLabel: "US equity/ETF daily bars",
    seriesId: null,
    unit: "percent",
    frequency: "daily",
    delayTier: "eod",
    note: null,
  },
  code: "source_unavailable",
  message:
    "Realized volatility is unavailable: no validated US equity/ETF price history source is configured yet; the input is excluded from the weighted score.",
};

const MARKET_BREADTH_INPUT: InputSourceConfig = {
  kind: "always-gap",
  descriptor: {
    sourceId: "us_equity_breadth",
    sourceLabel: "US equity breadth calculation",
    seriesId: null,
    unit: "percent",
    frequency: "daily",
    delayTier: "eod",
    note: null,
  },
  code: "source_unavailable",
  message:
    "Market breadth is unavailable: no validated US equity constituent price history source is configured yet; the input is excluded from the weighted score.",
};

const CRYPTO_SENTIMENT_INPUT: InputSourceConfig = {
  kind: "source",
  sourceId: "fear_greed",
  valueKey: MACRO_VALUE_KEYS.crypto_sentiment,
  descriptor: {
    sourceId: "fear_greed",
    sourceLabel: "Alternative.me Fear & Greed",
    seriesId: "fng",
    unit: "sentiment_index",
    frequency: "daily",
    delayTier: "eod",
    note: null,
  },
};

const INPUT_CONFIGS: Readonly<Record<MacroInputId, InputSourceConfig>> = {
  yield_curve_2s10s: TREASURY_INPUT,
  broad_dollar: FED_H10_INPUT,
  realized_volatility: REALIZED_VOLATILITY_INPUT,
  market_breadth: MARKET_BREADTH_INPUT,
  crypto_sentiment: CRYPTO_SENTIMENT_INPUT,
};

interface ReadingDescriptor {
  readonly id: string;
  readonly label: string;
  readonly sourceId: MacroSourceId;
  readonly valueKey: string;
  readonly descriptor: ObservationDescriptor;
}

const READING_DESCRIPTORS: readonly ReadingDescriptor[] = [
  {
    id: "treasury_10y",
    label: "US 10-year Treasury yield",
    sourceId: "treasury",
    valueKey: MACRO_VALUE_KEYS.treasury10y,
    descriptor: {
      sourceId: "treasury",
      sourceLabel: "US Treasury",
      seriesId: "10Y",
      unit: "percent",
      frequency: "daily",
      delayTier: "eod",
      note: null,
    },
  },
  {
    id: "fed_h10_broad_dollar",
    label: "Broad US dollar index (H.10)",
    sourceId: "fed_h10",
    valueKey: MACRO_VALUE_KEYS.fedH10BroadDollar,
    descriptor: {
      sourceId: "fed_h10",
      sourceLabel: "Fed H.10",
      seriesId: "DTWEXBGS",
      unit: "index",
      frequency: "daily",
      delayTier: "eod",
      note: null,
    },
  },
  {
    id: "bls_cpi",
    label: "US CPI (CPI-U)",
    sourceId: "bls",
    valueKey: MACRO_VALUE_KEYS.blsCpi,
    descriptor: {
      sourceId: "bls",
      sourceLabel: "BLS",
      seriesId: "CUUR0000SA0",
      unit: "index",
      frequency: "monthly",
      delayTier: "eod",
      note: null,
    },
  },
  {
    id: "bls_unemployment",
    label: "US unemployment rate",
    sourceId: "bls",
    valueKey: MACRO_VALUE_KEYS.blsUnemployment,
    descriptor: {
      sourceId: "bls",
      sourceLabel: "BLS",
      seriesId: "LNS14000000",
      unit: "percent",
      frequency: "monthly",
      delayTier: "eod",
      note: null,
    },
  },
  {
    id: "bea_gdp",
    label: "US real GDP growth",
    sourceId: "bea",
    valueKey: MACRO_VALUE_KEYS.beaGdp,
    descriptor: {
      sourceId: "bea",
      sourceLabel: "BEA",
      seriesId: "NIPA:T10101:1",
      unit: "percent",
      frequency: "quarterly",
      delayTier: "eod",
      note: null,
    },
  },
  {
    id: "deribit_dvol",
    label: "BTC volatility index (DVOL)",
    sourceId: "deribit",
    valueKey: MACRO_VALUE_KEYS.deribitDvol,
    descriptor: {
      sourceId: "deribit",
      sourceLabel: "Deribit",
      seriesId: "DVOL",
      unit: "index",
      frequency: "intraday",
      delayTier: "real-time",
      note: null,
    },
  },
  {
    id: "deribit_funding",
    label: "BTC perpetual funding (8h)",
    sourceId: "deribit",
    valueKey: MACRO_VALUE_KEYS.deribitFunding,
    descriptor: {
      sourceId: "deribit",
      sourceLabel: "Deribit",
      seriesId: "BTC-PERPETUAL:funding_8h",
      unit: "percent_funding",
      frequency: "intraday",
      delayTier: "real-time",
      note: null,
    },
  },
];

function sourceLabelForDescriptor(descriptor: ObservationDescriptor): string {
  return descriptor.sourceLabel;
}

interface ObservationAvailability {
  readonly rawValue: string;
  readonly status: "available";
  readonly freshness: "live" | "stale" | "delayed" | "cached";
  readonly fetchedAt: string;
  readonly gap: null;
}

function availableObservation(
  value: MacroObservedValue,
  outcome: MacroSourceOutcome,
  now: Date,
): ObservationAvailability {
  const asOfMs = Date.parse(value.asOf);
  const staleAfterMs = staleAfterMsForQuote(value.sourceId);
  const assessment = evaluateFreshness({
    asOfMs,
    nowMs: now.getTime(),
    staleAfterMs,
    delayTier: value.delayTier,
    cached: outcome.fromCache,
    providerError: outcome.failure !== null,
  });
  return {
    rawValue: value.rawValue,
    status: "available",
    freshness: assessment.state === "missing" ? "stale" : assessment.state,
    fetchedAt: outcome.fetchedAt ?? now.toISOString(),
    gap: null,
  };
}

function gapFields(
  descriptor: ObservationDescriptor,
  gap: MacroGap,
): {
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly seriesId: string | null;
  readonly rawValue: null;
  readonly unit: MacroUnit;
  readonly frequency: MacroFrequency;
  readonly asOf: null;
  readonly releaseDate: null;
  readonly delayTier: QuoteDelayTier;
  readonly note: string | null;
  readonly status: "gap";
  readonly freshness: "missing";
  readonly fetchedAt: null;
  readonly gap: MacroGap;
} {
  return {
    sourceId: descriptor.sourceId,
    sourceLabel: sourceLabelForDescriptor(descriptor),
    seriesId: descriptor.seriesId,
    rawValue: null,
    unit: descriptor.unit,
    frequency: descriptor.frequency,
    asOf: null,
    releaseDate: null,
    delayTier: descriptor.delayTier,
    note: descriptor.note,
    status: "gap",
    freshness: "missing",
    fetchedAt: null,
    gap,
  };
}

function gapForMissingValue(
  descriptor: ObservationDescriptor,
  outcome: MacroSourceOutcome | undefined,
  inputId: MacroInputId | null,
  detail: string,
): MacroGap {
  if (outcome !== undefined && outcome.failure !== null) {
    return {
      code: outcome.failure.reason,
      sourceId: descriptor.sourceId,
      inputId,
      message: `${descriptor.sourceLabel} unavailable: ${outcome.failure.message}`,
    };
  }
  return {
    code: "missing_value",
    sourceId: descriptor.sourceId,
    inputId,
    message: `${descriptor.sourceLabel} did not return a validated ${detail} observation.`,
  };
}

function readingAvailable(
  descriptor: ReadingDescriptor,
  value: MacroObservedValue,
  outcome: MacroSourceOutcome,
  now: Date,
): MacroReading {
  return {
    id: descriptor.id,
    label: descriptor.label,
    ...value,
    ...availableObservation(value, outcome, now),
  };
}

function readingGap(
  descriptor: ReadingDescriptor,
  gap: MacroGap,
): MacroReading {
  return {
    id: descriptor.id,
    label: descriptor.label,
    ...gapFields(descriptor.descriptor, gap),
  };
}

function dedupeGaps(gaps: readonly MacroGap[]): readonly MacroGap[] {
  const seen = new Set<string>();
  const result: MacroGap[] = [];
  for (const gap of gaps) {
    const key = `${gap.code}|${gap.sourceId ?? ""}|${gap.inputId ?? ""}|${gap.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(gap);
    }
  }
  return result;
}

function expectedPayloadValue(
  outcome: MacroSourceOutcome,
  valueKey: string,
): MacroObservedValue | null {
  const payload: MacroSourcePayload | null = outcome.payload;
  if (payload === null) {
    return null;
  }
  return payload.values[valueKey] ?? null;
}

export function assembleMacroRegimeSnapshot(
  options: AssembleMacroSnapshotOptions,
): MacroRegimeSnapshotResponse {
  const now = options.now;
  const nowIso = now.toISOString();
  const inputsDraft: Array<
    Omit<MacroRegimeInput, "perInputScore">
  > = [];
  const gaps: MacroGap[] = [];

  for (const id of MACRO_INPUT_IDS) {
    const definition = MACRO_INPUT_DEFINITIONS[id];
    const config = INPUT_CONFIGS[id];
    const weight = MACRO_REGIME_RULE_SET.weights[id];
    let input: Omit<MacroRegimeInput, "perInputScore">;
    if (config.kind === "always-gap") {
      const gap: MacroGap = {
        code: config.code,
        sourceId: config.descriptor.sourceId,
        inputId: id,
        message: config.message,
      };
      gaps.push(gap);
      input = {
        id,
        label: definition.label,
        weight,
        ruleNote: definition.ruleNote,
        ...gapFields(config.descriptor, gap),
      };
    } else {
      const outcome = options.sources[config.sourceId];
      const value = expectedPayloadValue(outcome, config.valueKey);
      if (value === null) {
        const gap = gapForMissingValue(
          config.descriptor,
          outcome,
          id,
          "regime input",
        );
        gaps.push(gap);
        input = {
          id,
          label: definition.label,
          weight,
          ruleNote: definition.ruleNote,
          ...gapFields(config.descriptor, gap),
        };
      } else {
        const available = availableObservation(value, outcome, now);
        input = {
          id,
          label: definition.label,
          weight,
          ruleNote: definition.ruleNote,
          ...value,
          ...available,
        };
      }
    }
    inputsDraft.push(input);
  }

  const rawValues: Partial<Record<MacroInputId, string | null>> = {};
  for (const input of inputsDraft) {
    rawValues[input.id] = input.rawValue;
  }
  const scoreResult = computeMacroRegimeScore(
    rawValues,
    MACRO_REGIME_RULE_SET,
  );
  const inputs: MacroRegimeInput[] = inputsDraft.map((input) => ({
    ...input,
    perInputScore: scoreResult.inputScores[input.id],
  }));

  const readings: MacroReading[] = [];
  for (const descriptor of READING_DESCRIPTORS) {
    const outcome = options.sources[descriptor.sourceId];
    const value = expectedPayloadValue(outcome, descriptor.valueKey);
    if (value === null) {
      const gap = gapForMissingValue(
        descriptor.descriptor,
        outcome,
        null,
        "macro reading",
      );
      gaps.push(gap);
      readings.push(readingGap(descriptor, gap));
    } else {
      readings.push(readingAvailable(descriptor, value, outcome, now));
    }
  }

  const rssOutcome = options.sources.rss;
  const releases: readonly MacroReleaseItem[] = rssOutcome.payload?.releases ?? [];
  if (rssOutcome.payload === null || releases.length === 0) {
    const gap: MacroGap =
      rssOutcome.failure !== null
        ? {
            code: rssOutcome.failure.reason,
            sourceId: "rss",
            inputId: null,
            message: `Federal Reserve RSS unavailable: ${rssOutcome.failure.message}`,
          }
        : {
            code: "missing_release_feed",
            sourceId: "rss",
            inputId: null,
            message: "Federal Reserve RSS returned no validated release items.",
          };
    gaps.push(gap);
  }

  if (options.secrets.bls.apiKey === null) {
    gaps.push({
      code: "optional_key_unconfigured",
      sourceId: "bls",
      inputId: null,
      message:
        options.secrets.bls.note ??
        "BLS optional API key is not configured; keyless BLS public API v1 access is used with lower limits.",
    });
  }
  if (options.secrets.bea.apiKey === null && options.sources.bea.failure === null) {
    gaps.push({
      code: "optional_key_unconfigured",
      sourceId: "bea",
      inputId: null,
      message:
        options.secrets.bea.note ??
        "BEA API UserID is not configured; BEA national accounts are unavailable.",
    });
  }

  for (const sourceId of Object.keys(options.sources) as MacroSourceId[]) {
    const outcome = options.sources[sourceId];
    if (outcome.failure !== null && outcome.payload !== null) {
      gaps.push({
        code: "cached_fallback",
        sourceId,
        inputId: null,
        message: `${macroSourceLabel(sourceId)} refresh failed (${outcome.failure.message}); showing cached validated data as stale.`,
      });
    }
  }

  const finalGaps = dedupeGaps(gaps);
  const coverage = {
    availableWeight: scoreResult.availableWeight,
    totalWeight: scoreResult.totalWeight,
    availableInputs: scoreResult.availableInputCount,
    totalInputs: scoreResult.totalInputCount,
    complete: scoreResult.complete,
  };
  const ruleSet = {
    id: MACRO_REGIME_RULE_SET.id,
    version: MACRO_REGIME_RULE_SET.version,
    weights: { ...MACRO_REGIME_RULE_SET.weights },
    bands: MACRO_REGIME_RULE_SET.bands.map((band) => ({ ...band })),
  };

  const identity = createSnapshotIdentity({
    ruleSet,
    status: scoreResult.status,
    score: scoreResult.score,
    label: scoreResult.label,
    labelId: scoreResult.labelId,
    coverage,
    inputs: inputs.map((input) => ({
      ...input,
      fetchedAt: null,
    })),
    readings: readings.map((reading) => ({
      ...reading,
      fetchedAt: null,
    })),
    releases: releases.map((release) => ({
      ...release,
      fetchedAt: null,
    })),
    gaps: finalGaps,
  });

  return macroRegimeSnapshotSchema.parse({
    ruleSet,
    status: scoreResult.status,
    score: scoreResult.score,
    label: scoreResult.label,
    labelId: scoreResult.labelId,
    coverage,
    inputs,
    readings,
    releases,
    gaps: finalGaps,
    computedAt: nowIso,
    snapshotId: identity.snapshotId,
    snapshotHash: identity.snapshotHash,
  });
}
