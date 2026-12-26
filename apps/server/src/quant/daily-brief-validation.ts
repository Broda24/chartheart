import {
  dailyBriefModelOutputSchema,
  type DailyBriefCitation,
  type DailyBriefModelOutput,
  type DailyBriefSnapshot,
  type QuantToolGap,
} from "@chartheart/shared";
import type { z } from "zod";
import type {
  macroRegimeToolDataSchema,
  marketSnapshotToolDataSchema,
} from "./tools.js";

export type DailyBriefMacroData = z.infer<typeof macroRegimeToolDataSchema>;
export type DailyBriefMarketData = z.infer<typeof marketSnapshotToolDataSchema>;

export interface DailyBriefGrounding {
  readonly identity: DailyBriefSnapshot;
  readonly macro: DailyBriefMacroData;
  readonly market: DailyBriefMarketData;
  readonly citations: readonly DailyBriefCitation[];
  readonly gaps: readonly QuantToolGap[];
}

export type DailyBriefValidationResult =
  | { readonly ok: true; readonly output: DailyBriefModelOutput }
  | { readonly ok: false; readonly message: string };

const HASH_LIKE_PATTERN = /\b(?:sha256:)?[0-9a-f]{32,}\b/gi;
const NUMERIC_TOKEN_PATTERN = /[+-]?\d+(?:\.\d+)*/g;
const ISO_TIMESTAMP_PATTERN =
  /\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?/g;
const MARKDOWN_URL_PATTERN = /https?:\/\/[^\s)\]]+/gi;
const MARKDOWN_LINK_TARGET_PATTERN = /\]\([^)]*\)/g;
const CITATION_MARKER_PATTERN = /\[(C[1-9][0-9]?)\]/g;
const FORECAST_PATTERN =
  /\b(?:forecast(?:s|ed|ing)?|price target|target price|will (?:rise|fall|increase|decrease|climb|drop|rally|decline)|expected to (?:rise|fall|increase|decrease)|recommend(?:s|ed|ation)? to (?:buy|sell)|strong (?:buy|sell)|guaranteed return)\b/i;
const GAP_LANGUAGE_PATTERN =
  /\b(?:gap|gaps|missing|unavailable|excluded|not configured|no validated)\b/i;

function normalizeNumericToken(raw: string): string {
  let sign = raw.startsWith("-") ? "-" : "";
  let body = raw.replace(/^[+-]/, "");
  if (body.length === 0) {
    return "0";
  }
  const segments = body.split(".");
  if (segments.length === 2) {
    const integer = (segments[0] ?? "").replace(/^0+(?=\d)/, "") || "0";
    const fraction = (segments[1] ?? "").replace(/0+$/, "");
    body = fraction.length === 0 ? integer : `${integer}.${fraction}`;
  } else if (segments.length > 2) {
    body = segments
      .map((segment, index) =>
        index === 0
          ? segment.replace(/^0+(?=\d)/, "") || "0"
          : segment.replace(/0+$/, "") || "0",
      )
      .join(".");
  } else {
    body = body.replace(/^0+(?=\d)/, "") || "0";
  }
  if (/^0(?:\.0*)?$/.test(body)) {
    sign = "";
  }
  return `${sign}${body}`;
}

export function extractNumericTokens(text: string): readonly string[] {
  const tokens: string[] = [];
  for (const match of text.matchAll(NUMERIC_TOKEN_PATTERN)) {
    tokens.push(normalizeNumericToken(match[0]));
  }
  return tokens;
}

export function collectAllowedNumericTokens(
  grounding: DailyBriefGrounding,
): ReadonlySet<string> {
  const sourceText = JSON.stringify({
    macro: grounding.macro,
    market: grounding.market,
    citations: grounding.citations.map((citation) => ({
      id: citation.id,
      sourceId: citation.sourceId,
      sourceLabel: citation.sourceLabel,
      asOf: citation.asOf,
      freshness: citation.freshness,
      gap: citation.gap,
    })),
    gaps: grounding.gaps,
    identity: {
      macroRuleSetVersion: grounding.identity.macroRuleSetVersion,
      macroComputedAt: grounding.identity.macroComputedAt,
      macroStatus: grounding.identity.macroStatus,
      macroScore: grounding.identity.macroScore,
      macroLabel: grounding.identity.macroLabel,
      marketTileCount: grounding.identity.marketTileCount,
      marketReadyTileCount: grounding.identity.marketReadyTileCount,
      marketGapTileCount: grounding.identity.marketGapTileCount,
    },
  });
  const cleaned = sourceText.replace(HASH_LIKE_PATTERN, "");
  return new Set(extractNumericTokens(cleaned));
}

function markdownNumericTokens(markdown: string): readonly string[] {
  const cleaned = markdown
    .replace(MARKDOWN_LINK_TARGET_PATTERN, "]")
    .replace(MARKDOWN_URL_PATTERN, " ")
    .replace(ISO_TIMESTAMP_PATTERN, " ")
    .replace(CITATION_MARKER_PATTERN, " ")
    .replace(/^(\s*)\d+[.)]\s+/gm, "$1")
    .replace(/^(#{1,6}\s+)\d+[.)]\s+/gm, "$1");
  return extractNumericTokens(cleaned);
}

export function validateDailyBriefModelOutput(
  rawOutput: unknown,
  grounding: DailyBriefGrounding,
): DailyBriefValidationResult {
  const parsed = dailyBriefModelOutputSchema.safeParse(rawOutput);
  if (!parsed.success) {
    return {
      ok: false,
      message: "Output failed the strict brief schema validation.",
    };
  }
  const output = parsed.data;
  const { markdown } = output;
  const lower = markdown.toLowerCase();

  if (FORECAST_PATTERN.test(markdown)) {
    return {
      ok: false,
      message:
        "Output contains forecast or recommendation language, which the deterministic brief forbids.",
    };
  }

  const catalogIds = new Map(
    grounding.citations.map((citation) => [citation.id, citation]),
  );
  const citedIds = new Set(output.citationIds);
  for (const id of citedIds) {
    if (!catalogIds.has(id)) {
      return {
        ok: false,
        message: `Citation id ${id} is not present in the validated snapshot catalog.`,
      };
    }
  }
  const markers = new Set<string>();
  for (const match of markdown.matchAll(CITATION_MARKER_PATTERN)) {
    const id = match[1] ?? "";
    if (!catalogIds.has(id)) {
      return {
        ok: false,
        message: `Citation marker ${id} is not present in the validated snapshot catalog.`,
      };
    }
    markers.add(id);
  }
  if (grounding.citations.length === 0) {
    if (citedIds.size > 0 || markers.size > 0) {
      return {
        ok: false,
        message: "No citations exist in this snapshot, so none may be cited.",
      };
    }
  } else {
    if (citedIds.size === 0 || markers.size === 0) {
      return {
        ok: false,
        message:
          "The brief must cite at least one validated source using [C1] style markers and citationIds.",
      };
    }
    if (markers.size !== citedIds.size) {
      return {
        ok: false,
        message: "Citation ids must match citation markers in the markdown.",
      };
    }
    for (const id of markers) {
      if (!citedIds.has(id)) {
        return {
          ok: false,
          message: "Citation ids must match citation markers in the markdown.",
        };
      }
    }
  }

  const allowedNumbers = collectAllowedNumericTokens(grounding);
  const usedNumbers = markdownNumericTokens(markdown);
  for (const token of usedNumbers) {
    if (!allowedNumbers.has(token)) {
      return {
        ok: false,
        message: `Numeric value ${token} is not present in the validated snapshot; do not invent values.`,
      };
    }
  }
  const usedNumberSet = new Set(usedNumbers);

  if (grounding.macro.score !== null) {
    if (!usedNumberSet.has(normalizeNumericToken(String(grounding.macro.score)))) {
      return {
        ok: false,
        message: "The brief must state the current deterministic macro-regime score.",
      };
    }
    if (
      grounding.macro.label !== null &&
      !lower.includes(grounding.macro.label.toLowerCase())
    ) {
      return {
        ok: false,
        message: "The brief must state the current deterministic macro-regime label.",
      };
    }
  }
  for (const input of grounding.macro.inputs) {
    if (!lower.includes(input.label.toLowerCase())) {
      return {
        ok: false,
        message: `The brief must mention the macro input "${input.label}" (value or explicit gap).`,
      };
    }
    if (input.status === "available" && input.rawValue !== null) {
      if (!usedNumberSet.has(normalizeNumericToken(input.rawValue))) {
        return {
          ok: false,
          message: `The brief must include the validated value for "${input.label}".`,
        };
      }
    }
  }
  for (const tile of grounding.market.tiles) {
    if (!lower.includes(tile.label.toLowerCase())) {
      return {
        ok: false,
        message: `The brief must mention the market snapshot tile "${tile.label}".`,
      };
    }
    const primary = tile.components[0];
    if (
      tile.state === "ready" &&
      primary !== undefined &&
      !usedNumberSet.has(normalizeNumericToken(primary.raw))
    ) {
      return {
        ok: false,
        message: `The brief must include the validated value for "${tile.label}".`,
      };
    }
  }
  if (
    grounding.gaps.length > 0 &&
    !GAP_LANGUAGE_PATTERN.test(markdown)
  ) {
    return {
      ok: false,
      message:
        "The brief must describe missing inputs and tiles explicitly as gaps.",
    };
  }

  return { ok: true, output };
}
