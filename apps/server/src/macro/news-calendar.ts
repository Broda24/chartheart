import {
  NEWS_CALENDAR_OFFICIAL_URLS,
  createSnapshotIdentity,
  evaluateFreshness,
  isOfficialNewsCalendarUrl,
  newsCalendarSnapshotSchema,
  staleAfterMsForQuote,
  type MacroFrequency,
  type MacroUnit,
  type NewsCalendarGap,
  type NewsCalendarKeyState,
  type NewsCalendarNewsItem,
  type NewsCalendarReleaseId,
  type NewsCalendarReleaseItem,
  type NewsCalendarSnapshot,
  type NewsCalendarSourceId,
  type NewsCalendarSourceStatus,
  type QuoteDelayTier,
} from "@chartheart/shared";
import {
  MACRO_VALUE_KEYS,
  type MacroSecretResolution,
  type MacroSourceId,
  type MacroSourceOutcome,
  type MacroSourcePayload,
} from "./types.js";

export interface AssembleNewsCalendarOptions {
  readonly sources: Readonly<Record<MacroSourceId, MacroSourceOutcome>>;
  readonly secrets: MacroSecretResolution;
  readonly now: Date;
}

interface SourceDefinition {
  readonly outcomeId: MacroSourceId;
  readonly label: string;
  readonly category: "official_news" | "macro_release";
}

const SOURCE_DEFINITIONS: Readonly<
  Record<NewsCalendarSourceId, SourceDefinition>
> = Object.freeze({
  fed_rss: {
    outcomeId: "rss",
    label: "Federal Reserve RSS",
    category: "official_news",
  },
  treasury: {
    outcomeId: "treasury",
    label: "US Treasury",
    category: "macro_release",
  },
  fed_h10: {
    outcomeId: "fed_h10",
    label: "Fed H.10",
    category: "macro_release",
  },
  bls: { outcomeId: "bls", label: "BLS", category: "macro_release" },
  bea: { outcomeId: "bea", label: "BEA", category: "macro_release" },
});

const SOURCE_ORDER: readonly NewsCalendarSourceId[] = [
  "fed_rss",
  "treasury",
  "fed_h10",
  "bls",
  "bea",
];

interface ReleaseDescriptor {
  readonly id: NewsCalendarReleaseId;
  readonly title: string;
  readonly details: string;
  readonly sourceId: Exclude<NewsCalendarSourceId, "fed_rss">;
  readonly valueKey: string;
  readonly seriesId: string;
  readonly unit: MacroUnit;
  readonly frequency: MacroFrequency;
  readonly delayTier: QuoteDelayTier;
  readonly link: string;
  readonly detailLabel: string;
}

const RELEASE_DESCRIPTORS: readonly ReleaseDescriptor[] = [
  {
    id: "treasury_10y",
    title: "US 10-year Treasury yield",
    details:
      "Daily Treasury Par Yield Curve Rates, 10-year constant maturity (end of day).",
    sourceId: "treasury",
    valueKey: MACRO_VALUE_KEYS.treasury10y,
    seriesId: "10Y",
    unit: "percent",
    frequency: "daily",
    delayTier: "eod",
    link: NEWS_CALENDAR_OFFICIAL_URLS.treasury,
    detailLabel: "Treasury yield release",
  },
  {
    id: "fed_h10_broad_dollar",
    title: "Broad US dollar index (H.10)",
    details:
      "Nominal Broad U.S. Dollar Index (DTWEXBGS), Federal Reserve H.10 weekly release (end of day).",
    sourceId: "fed_h10",
    valueKey: MACRO_VALUE_KEYS.fedH10BroadDollar,
    seriesId: "DTWEXBGS",
    unit: "index",
    frequency: "daily",
    delayTier: "eod",
    link: NEWS_CALENDAR_OFFICIAL_URLS.fed_h10,
    detailLabel: "H.10 release",
  },
  {
    id: "bls_cpi",
    title: "US CPI (CPI-U)",
    details:
      "Consumer Price Index for All Urban Consumers (CUUR0000SA0), BLS monthly release.",
    sourceId: "bls",
    valueKey: MACRO_VALUE_KEYS.blsCpi,
    seriesId: "CUUR0000SA0",
    unit: "index",
    frequency: "monthly",
    delayTier: "eod",
    link: "https://www.bls.gov/cpi/",
    detailLabel: "CPI release",
  },
  {
    id: "bls_unemployment",
    title: "US unemployment rate",
    details:
      "Unemployment rate, seasonally adjusted (LNS14000000), BLS monthly release.",
    sourceId: "bls",
    valueKey: MACRO_VALUE_KEYS.blsUnemployment,
    seriesId: "LNS14000000",
    unit: "percent",
    frequency: "monthly",
    delayTier: "eod",
    link: "https://www.bls.gov/cps/",
    detailLabel: "unemployment release",
  },
  {
    id: "bea_gdp",
    title: "US real GDP growth",
    details:
      "Real GDP percent change from preceding period (BEA NIPA T10101 line 1), quarterly national accounts release.",
    sourceId: "bea",
    valueKey: MACRO_VALUE_KEYS.beaGdp,
    seriesId: "NIPA:T10101:1",
    unit: "percent",
    frequency: "quarterly",
    delayTier: "eod",
    link: "https://www.bea.gov/data/gdp/gross-domestic-product",
    detailLabel: "GDP release",
  },
];

const BLS_KEYLESS_PLACEHOLDER =
  "BLS optional API key is not configured; keyless BLS public API v1 access is used with lower limits.";
const BEA_KEY_MISSING_PLACEHOLDER =
  "BEA API UserID is not configured; BEA national accounts are unavailable.";

function pushUniqueGap(
  gaps: NewsCalendarGap[],
  seen: Set<string>,
  gap: NewsCalendarGap,
): void {
  const key = `${gap.code}|${gap.sourceId ?? ""}|${gap.itemId ?? ""}|${gap.message}`;
  if (!seen.has(key)) {
    seen.add(key);
    gaps.push(gap);
  }
}

function freshnessForValue(
  value: { readonly sourceId: string; readonly asOf: string; readonly delayTier: QuoteDelayTier },
  outcome: MacroSourceOutcome,
  now: Date,
): NewsCalendarReleaseItem["freshness"] {
  const assessment = evaluateFreshness({
    asOfMs: Date.parse(value.asOf),
    nowMs: now.getTime(),
    staleAfterMs: staleAfterMsForQuote(value.sourceId),
    delayTier: value.delayTier,
    cached: outcome.fromCache,
    providerError: outcome.failure !== null,
  });
  return assessment.state === "missing" ? "stale" : assessment.state;
}

function valueFromOutcome(
  outcome: MacroSourceOutcome,
  valueKey: string,
): MacroSourcePayload["values"][string] | null {
  return outcome.payload?.values[valueKey] ?? null;
}

function keyStateForSource(
  sourceId: NewsCalendarSourceId,
  secrets: MacroSecretResolution,
): { readonly keyState: NewsCalendarKeyState; readonly placeholder: string | null } {
  if (sourceId === "bls") {
    return secrets.bls.apiKey === null
      ? {
          keyState: "optional_key_missing",
          placeholder: secrets.bls.note ?? BLS_KEYLESS_PLACEHOLDER,
        }
      : { keyState: "configured", placeholder: null };
  }
  if (sourceId === "bea") {
    return secrets.bea.apiKey === null
      ? {
          keyState: "key_missing",
          placeholder: secrets.bea.note ?? BEA_KEY_MISSING_PLACEHOLDER,
        }
      : { keyState: "configured", placeholder: null };
  }
  return { keyState: "not_required", placeholder: null };
}

function combinePlaceholders(
  keyPlaceholder: string | null,
  extra: string | null,
): string | null {
  if (keyPlaceholder === null) {
    return extra;
  }
  if (extra === null) {
    return keyPlaceholder.slice(0, 500);
  }
  return `${keyPlaceholder} ${extra}`.slice(0, 500);
}

function assembleNews(
  outcome: MacroSourceOutcome,
  gaps: NewsCalendarGap[],
  seenGaps: Set<string>,
): readonly NewsCalendarNewsItem[] {
  const items: NewsCalendarNewsItem[] = [];
  const seenIds = new Set<string>();
  const releases = outcome.payload?.releases ?? [];
  for (const release of releases) {
    if (!isOfficialNewsCalendarUrl("fed_rss", release.link)) {
      pushUniqueGap(gaps, seenGaps, {
        code: "invalid_response",
        sourceId: "fed_rss",
        itemId: null,
        message:
          "Federal Reserve RSS returned an item with a non-official link; the item was rejected.",
      });
      continue;
    }
    const identity = createSnapshotIdentity({
      sourceId: release.sourceId,
      link: release.link,
      title: release.title,
      publishedAt: release.publishedAt,
    });
    const id = `news:${identity.snapshotHash.slice(0, 16)}`;
    if (seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);
    items.push({
      id,
      title: release.title,
      link: release.link,
      sourceId: "fed_rss",
      sourceLabel: release.sourceLabel,
      publishedAt: release.publishedAt,
      fetchedAt: release.fetchedAt,
    });
  }
  items.sort((left, right) => {
    if (left.publishedAt !== right.publishedAt) {
      if (left.publishedAt === null) {
        return 1;
      }
      if (right.publishedAt === null) {
        return -1;
      }
      return right.publishedAt.localeCompare(left.publishedAt);
    }
    return left.link.localeCompare(right.link);
  });
  const limited = items.slice(0, 10);
  if (limited.length === 0) {
    const message =
      outcome.failure !== null
        ? `Federal Reserve RSS unavailable: ${outcome.failure.message}`
        : "Federal Reserve RSS returned no validated official news items.";
    const code =
      outcome.failure !== null ? outcome.failure.reason : "missing_release_feed";
    pushUniqueGap(gaps, seenGaps, {
      code,
      sourceId: "fed_rss",
      itemId: null,
      message,
    });
  }
  return limited;
}

function assembleReleaseItem(
  descriptor: ReleaseDescriptor,
  outcome: MacroSourceOutcome,
  secrets: MacroSecretResolution,
  now: Date,
  nowIso: string,
  gaps: NewsCalendarGap[],
  seenGaps: Set<string>,
): NewsCalendarReleaseItem {
  const { keyState, placeholder: keyPlaceholder } = keyStateForSource(
    descriptor.sourceId,
    secrets,
  );
  const sourceLabel = SOURCE_DEFINITIONS[descriptor.sourceId].label;
  const value = valueFromOutcome(outcome, descriptor.valueKey);
  if (value !== null) {
    return {
      id: descriptor.id,
      title: descriptor.title,
      details: descriptor.details,
      sourceId: descriptor.sourceId,
      sourceLabel: value.sourceLabel,
      link: descriptor.link,
      seriesId: value.seriesId ?? descriptor.seriesId,
      unit: value.unit,
      frequency: value.frequency,
      delayTier: value.delayTier,
      releaseDate: value.releaseDate,
      asOf: value.asOf,
      fetchedAt: outcome.fetchedAt ?? nowIso,
      rawValue: value.rawValue,
      freshness: freshnessForValue(value, outcome, now),
      status: "available",
      keyState,
      note: value.note,
      placeholder: keyPlaceholder,
      gap: null,
    };
  }
  const gapMessage =
    outcome.failure !== null
      ? `${sourceLabel} unavailable: ${outcome.failure.message}`
      : `${sourceLabel} did not return a validated ${descriptor.detailLabel}.`;
  const gap: NewsCalendarGap = {
    code: outcome.failure?.reason ?? "missing_value",
    sourceId: descriptor.sourceId,
    itemId: descriptor.id,
    message: gapMessage.slice(0, 500),
  };
  pushUniqueGap(gaps, seenGaps, gap);
  return {
    id: descriptor.id,
    title: descriptor.title,
    details: descriptor.details,
    sourceId: descriptor.sourceId,
    sourceLabel,
    link: descriptor.link,
    seriesId: descriptor.seriesId,
    unit: descriptor.unit,
    frequency: descriptor.frequency,
    delayTier: descriptor.delayTier,
    releaseDate: null,
    asOf: null,
    fetchedAt: null,
    rawValue: null,
    freshness: "missing",
    status: "gap",
    keyState,
    note: null,
    placeholder: keyPlaceholder,
    gap,
  };
}

function sourceStatusFor(
  sourceId: NewsCalendarSourceId,
  outcome: MacroSourceOutcome,
  secrets: MacroSecretResolution,
  itemCount: number,
  newsCount: number,
  gaps: NewsCalendarGap[],
  seenGaps: Set<string>,
): NewsCalendarSourceStatus {
  const definition = SOURCE_DEFINITIONS[sourceId];
  const { keyState, placeholder: keyPlaceholder } = keyStateForSource(
    sourceId,
    secrets,
  );
  const hasContent =
    sourceId === "fed_rss" ? newsCount > 0 : outcome.payload !== null;
  let status: NewsCalendarSourceStatus["status"];
  let extraPlaceholder: string | null = null;
  if (outcome.failure !== null) {
    if (hasContent && outcome.payload !== null) {
      status = "stale";
      extraPlaceholder = `Refresh failed: ${outcome.failure.message} Showing cached validated data labelled stale.`;
    } else if (keyState === "key_missing") {
      status = "key_missing";
    } else {
      status = "unavailable";
      extraPlaceholder = outcome.failure.message;
    }
  } else if (hasContent) {
    status = "available";
  } else {
    status = "unavailable";
    extraPlaceholder =
      sourceId === "fed_rss"
        ? "Federal Reserve RSS returned no validated official news items."
        : `${definition.label} returned no validated macro release data.`;
    pushUniqueGap(gaps, seenGaps, {
      code: sourceId === "fed_rss" ? "missing_release_feed" : "missing_value",
      sourceId,
      itemId: null,
      message: extraPlaceholder,
    });
  }
  if (keyPlaceholder !== null) {
    pushUniqueGap(
      gaps,
      seenGaps,
      sourceId === "bls"
        ? {
            code: "optional_key_unconfigured",
            sourceId,
            itemId: null,
            message: keyPlaceholder,
          }
        : {
            code: "missing_credentials",
            sourceId,
            itemId: null,
            message: keyPlaceholder,
          },
    );
  }
  if (outcome.failure !== null && outcome.payload !== null) {
    pushUniqueGap(gaps, seenGaps, {
      code: "cached_fallback",
      sourceId,
      itemId: null,
      message: `${definition.label} refresh failed (${outcome.failure.message}); showing cached validated data as stale.`,
    });
  }
  if (status === "unavailable" && outcome.failure !== null) {
    pushUniqueGap(gaps, seenGaps, {
      code: outcome.failure.reason,
      sourceId,
      itemId: null,
      message: `${definition.label} unavailable: ${outcome.failure.message}`,
    });
  }
  return {
    id: sourceId,
    label: definition.label,
    category: definition.category,
    url: NEWS_CALENDAR_OFFICIAL_URLS[sourceId],
    status,
    keyState,
    placeholder: combinePlaceholders(keyPlaceholder, extraPlaceholder),
    fetchedAt: outcome.fetchedAt,
    itemCount,
  };
}

/**
 * Pure deterministic news and macro-release calendar snapshot assembled from
 * validated official source outcomes. Missing BLS/BEA keys and provider
 * failures remain explicit gaps/placeholders with no fabricated events or
 * values. All rendered links are restricted to the official host allowlist.
 */
export function assembleNewsCalendarSnapshot(
  options: AssembleNewsCalendarOptions,
): NewsCalendarSnapshot {
  const now = options.now;
  const nowIso = now.toISOString();
  const gaps: NewsCalendarGap[] = [];
  const seenGaps = new Set<string>();

  const rssOutcome = options.sources.rss;
  const news = assembleNews(rssOutcome, gaps, seenGaps);

  const releases = RELEASE_DESCRIPTORS.map((descriptor) =>
    assembleReleaseItem(
      descriptor,
      options.sources[descriptor.sourceId],
      options.secrets,
      now,
      nowIso,
      gaps,
      seenGaps,
    ),
  );

  const counts = new Map<NewsCalendarSourceId, number>();
  counts.set("fed_rss", news.length);
  for (const release of releases) {
    counts.set(release.sourceId, (counts.get(release.sourceId) ?? 0) + 1);
  }

  const sources = SOURCE_ORDER.map((sourceId) => {
    const definition = SOURCE_DEFINITIONS[sourceId];
    return sourceStatusFor(
      sourceId,
      options.sources[definition.outcomeId],
      options.secrets,
      counts.get(sourceId) ?? 0,
      news.length,
      gaps,
      seenGaps,
    );
  });

  const base = {
    generatedAt: nowIso,
    news,
    releases,
    sources,
    gaps,
  };
  const identity = createSnapshotIdentity(base);
  return newsCalendarSnapshotSchema.parse({
    ...base,
    snapshotId: identity.snapshotId,
    snapshotHash: identity.snapshotHash,
  });
}
