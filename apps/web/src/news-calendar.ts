import type {
  MacroFrequency,
  MacroUnit,
} from "@chartheart/shared";

export type NewsCalendarSourceId =
  | "fed_rss"
  | "treasury"
  | "fed_h10"
  | "bls"
  | "bea";
export type NewsCalendarReleaseSourceId = Exclude<
  NewsCalendarSourceId,
  "fed_rss"
>;
export type NewsCalendarSourceCategory = "official_news" | "macro_release";
export type NewsCalendarSourceStatusState =
  | "available"
  | "stale"
  | "key_missing"
  | "unavailable";
export type NewsCalendarKeyState =
  | "not_required"
  | "configured"
  | "optional_key_missing"
  | "key_missing";
export type NewsCalendarReleaseId =
  | "treasury_10y"
  | "fed_h10_broad_dollar"
  | "bls_cpi"
  | "bls_unemployment"
  | "bea_gdp";
export type NewsCalendarDelayTier = "real-time" | "delayed" | "eod";
export type NewsCalendarFreshness =
  | "live"
  | "stale"
  | "delayed"
  | "cached"
  | "missing";

export interface NewsCalendarGap {
  readonly code: string;
  readonly sourceId: NewsCalendarSourceId | null;
  readonly itemId: string | null;
  readonly message: string;
}

export interface NewsCalendarNewsItem {
  readonly id: string;
  readonly title: string;
  readonly link: string;
  readonly sourceId: "fed_rss";
  readonly sourceLabel: string;
  readonly publishedAt: string | null;
  readonly fetchedAt: string;
}

export interface NewsCalendarReleaseItem {
  readonly id: NewsCalendarReleaseId;
  readonly title: string;
  readonly details: string;
  readonly sourceId: NewsCalendarReleaseSourceId;
  readonly sourceLabel: string;
  readonly link: string | null;
  readonly seriesId: string | null;
  readonly unit: MacroUnit;
  readonly frequency: MacroFrequency;
  readonly delayTier: NewsCalendarDelayTier;
  readonly releaseDate: string | null;
  readonly asOf: string | null;
  readonly fetchedAt: string | null;
  readonly rawValue: string | null;
  readonly freshness: NewsCalendarFreshness;
  readonly status: "available" | "gap";
  readonly keyState: NewsCalendarKeyState;
  readonly note: string | null;
  readonly placeholder: string | null;
  readonly gap: NewsCalendarGap | null;
}

export interface NewsCalendarSourceStatus {
  readonly id: NewsCalendarSourceId;
  readonly label: string;
  readonly category: NewsCalendarSourceCategory;
  readonly url: string;
  readonly status: NewsCalendarSourceStatusState;
  readonly keyState: NewsCalendarKeyState;
  readonly placeholder: string | null;
  readonly fetchedAt: string | null;
  readonly itemCount: number;
}

export interface NewsCalendarSnapshot {
  readonly generatedAt: string;
  readonly snapshotId: string;
  readonly snapshotHash: string;
  readonly news: readonly NewsCalendarNewsItem[];
  readonly releases: readonly NewsCalendarReleaseItem[];
  readonly sources: readonly NewsCalendarSourceStatus[];
  readonly gaps: readonly NewsCalendarGap[];
}

export const NEWS_CALENDAR_SOURCE_IDS: readonly NewsCalendarSourceId[] = [
  "fed_rss",
  "treasury",
  "fed_h10",
  "bls",
  "bea",
];
export const NEWS_CALENDAR_RELEASE_IDS: readonly NewsCalendarReleaseId[] = [
  "treasury_10y",
  "fed_h10_broad_dollar",
  "bls_cpi",
  "bls_unemployment",
  "bea_gdp",
];

const ALLOWED_HOSTS: Readonly<
  Record<NewsCalendarSourceId, readonly string[]>
> = {
  fed_rss: ["www.federalreserve.gov"],
  treasury: ["home.treasury.gov"],
  fed_h10: ["www.federalreserve.gov"],
  bls: ["www.bls.gov"],
  bea: ["www.bea.gov"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SIGNED_DECIMAL_PATTERN = /^-?(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/;

function isIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ISO_TIMESTAMP_PATTERN.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function isNullableIsoTimestamp(value: unknown): value is string | null {
  return value === null || isIsoTimestamp(value);
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) {
    return false;
  }
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function isNullableIsoDate(value: unknown): value is string | null {
  return value === null || isIsoDate(value);
}

function isSourceId(value: unknown): value is NewsCalendarSourceId {
  return NEWS_CALENDAR_SOURCE_IDS.includes(value as NewsCalendarSourceId);
}

function isReleaseId(value: unknown): value is NewsCalendarReleaseId {
  return NEWS_CALENDAR_RELEASE_IDS.includes(value as NewsCalendarReleaseId);
}

function isReleaseSourceId(
  value: unknown,
): value is NewsCalendarReleaseSourceId {
  return (
    typeof value === "string" &&
    value !== "fed_rss" &&
    isSourceId(value)
  );
}

function isSourceStatusState(
  value: unknown,
): value is NewsCalendarSourceStatusState {
  return (
    value === "available" ||
    value === "stale" ||
    value === "key_missing" ||
    value === "unavailable"
  );
}

function isKeyState(value: unknown): value is NewsCalendarKeyState {
  return (
    value === "not_required" ||
    value === "configured" ||
    value === "optional_key_missing" ||
    value === "key_missing"
  );
}

function isDelayTier(value: unknown): value is NewsCalendarDelayTier {
  return value === "real-time" || value === "delayed" || value === "eod";
}

function isFreshness(value: unknown): value is NewsCalendarFreshness {
  return (
    value === "live" ||
    value === "stale" ||
    value === "delayed" ||
    value === "cached" ||
    value === "missing"
  );
}

function isUnit(value: unknown): value is MacroUnit {
  return (
    value === "percentage_points" ||
    value === "percent_change" ||
    value === "percent" ||
    value === "percent_funding" ||
    value === "index" ||
    value === "sentiment_index"
  );
}

function isFrequency(value: unknown): value is MacroFrequency {
  return (
    value === "daily" ||
    value === "weekly" ||
    value === "monthly" ||
    value === "quarterly" ||
    value === "intraday" ||
    value === "event"
  );
}

function isOfficialUrl(sourceId: NewsCalendarSourceId, value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2_048) {
    return false;
  }
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.port === "" &&
      ALLOWED_HOSTS[sourceId].includes(url.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

function parseGap(value: unknown): NewsCalendarGap | null {
  if (
    !isRecord(value) ||
    !isString(value.code) ||
    value.code.length > 80 ||
    !(value.sourceId === null || isSourceId(value.sourceId)) ||
    !isNullableString(value.itemId) ||
    !isString(value.message) ||
    value.message.length > 500
  ) {
    return null;
  }
  return {
    code: value.code,
    sourceId: value.sourceId,
    itemId: value.itemId,
    message: value.message,
  };
}

function parseNewsItem(value: unknown): NewsCalendarNewsItem | null {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !/^news:[0-9a-f]{16}$/.test(value.id) ||
    !isString(value.title) ||
    value.title.length > 240 ||
    !isOfficialUrl("fed_rss", value.link) ||
    value.sourceId !== "fed_rss" ||
    !isString(value.sourceLabel) ||
    !isNullableIsoTimestamp(value.publishedAt) ||
    !isIsoTimestamp(value.fetchedAt)
  ) {
    return null;
  }
  return {
    id: value.id,
    title: value.title,
    link: value.link,
    sourceId: "fed_rss",
    sourceLabel: value.sourceLabel,
    publishedAt: value.publishedAt,
    fetchedAt: value.fetchedAt,
  };
}

function parseReleaseItem(value: unknown): NewsCalendarReleaseItem | null {
  if (
    !isRecord(value) ||
    !isReleaseId(value.id) ||
    !isString(value.title) ||
    value.title.length > 160 ||
    !isString(value.details) ||
    value.details.length > 500 ||
    !isReleaseSourceId(value.sourceId) ||
    !isString(value.sourceLabel) ||
    !(value.link === null || isOfficialUrl(value.sourceId, value.link)) ||
    !isNullableString(value.seriesId) ||
    !isUnit(value.unit) ||
    !isFrequency(value.frequency) ||
    !isDelayTier(value.delayTier) ||
    !isNullableIsoDate(value.releaseDate) ||
    !isNullableIsoTimestamp(value.asOf) ||
    !isNullableIsoTimestamp(value.fetchedAt) ||
    !(value.rawValue === null ||
      (typeof value.rawValue === "string" &&
        SIGNED_DECIMAL_PATTERN.test(value.rawValue))) ||
    !isFreshness(value.freshness) ||
    (value.status !== "available" && value.status !== "gap") ||
    !isKeyState(value.keyState) ||
    !isNullableString(value.note) ||
    !isNullableString(value.placeholder) ||
    (value.gap !== null && parseGap(value.gap) === null)
  ) {
    return null;
  }
  const gap = value.gap === null ? null : parseGap(value.gap);
  if (value.status === "available") {
    if (
      value.rawValue === null ||
      value.asOf === null ||
      value.releaseDate === null ||
      value.fetchedAt === null ||
      gap !== null ||
      value.freshness === "missing"
    ) {
      return null;
    }
  } else if (
    value.rawValue !== null ||
    value.asOf !== null ||
    value.releaseDate !== null ||
    value.fetchedAt !== null ||
    gap === null ||
    value.freshness !== "missing"
  ) {
    return null;
  }
  if (gap !== null && (gap.sourceId !== value.sourceId || gap.itemId !== value.id)) {
    return null;
  }
  return {
    id: value.id,
    title: value.title,
    details: value.details,
    sourceId: value.sourceId,
    sourceLabel: value.sourceLabel,
    link: value.link,
    seriesId: value.seriesId,
    unit: value.unit,
    frequency: value.frequency,
    delayTier: value.delayTier,
    releaseDate: value.releaseDate,
    asOf: value.asOf,
    fetchedAt: value.fetchedAt,
    rawValue: value.rawValue,
    freshness: value.freshness,
    status: value.status,
    keyState: value.keyState,
    note: value.note,
    placeholder: value.placeholder,
    gap,
  };
}

function parseSourceStatus(value: unknown): NewsCalendarSourceStatus | null {
  if (
    !isRecord(value) ||
    !isSourceId(value.id) ||
    !isString(value.label) ||
    value.label.length > 120 ||
    (value.category !== "official_news" &&
      value.category !== "macro_release") ||
    !isOfficialUrl(value.id, value.url) ||
    !isSourceStatusState(value.status) ||
    !isKeyState(value.keyState) ||
    !isNullableString(value.placeholder) ||
    !isNullableIsoTimestamp(value.fetchedAt) ||
    typeof value.itemCount !== "number" ||
    !Number.isInteger(value.itemCount) ||
    value.itemCount < 0 ||
    value.itemCount > 100
  ) {
    return null;
  }
  if (
    (value.category === "official_news" && value.id !== "fed_rss") ||
    (value.category === "macro_release" && value.id === "fed_rss")
  ) {
    return null;
  }
  return {
    id: value.id,
    label: value.label,
    category: value.category,
    url: value.url,
    status: value.status,
    keyState: value.keyState,
    placeholder: value.placeholder,
    fetchedAt: value.fetchedAt,
    itemCount: value.itemCount,
  };
}

export function parseNewsCalendarSnapshot(
  value: unknown,
): NewsCalendarSnapshot | null {
  if (
    !isRecord(value) ||
    !isIsoTimestamp(value.generatedAt) ||
    typeof value.snapshotId !== "string" ||
    !/^sha256:[0-9a-f]{64}$/.test(value.snapshotId) ||
    typeof value.snapshotHash !== "string" ||
    !/^[0-9a-f]{64}$/.test(value.snapshotHash) ||
    !Array.isArray(value.news) ||
    value.news.length > 25 ||
    !Array.isArray(value.releases) ||
    value.releases.length > 10 ||
    !Array.isArray(value.sources) ||
    value.sources.length > 10 ||
    !Array.isArray(value.gaps) ||
    value.gaps.length > 64
  ) {
    return null;
  }

  const news: NewsCalendarNewsItem[] = [];
  const newsIds = new Set<string>();
  for (const rawItem of value.news) {
    const item = parseNewsItem(rawItem);
    if (item === null || newsIds.has(item.id)) {
      return null;
    }
    newsIds.add(item.id);
    news.push(item);
  }

  const releases: NewsCalendarReleaseItem[] = [];
  const releaseIds = new Set<string>();
  let lastReleaseIndex = -1;
  for (const rawRelease of value.releases) {
    const release = parseReleaseItem(rawRelease);
    if (release === null || releaseIds.has(release.id)) {
      return null;
    }
    const canonicalIndex = NEWS_CALENDAR_RELEASE_IDS.indexOf(release.id);
    if (canonicalIndex <= lastReleaseIndex) {
      return null;
    }
    lastReleaseIndex = canonicalIndex;
    releaseIds.add(release.id);
    releases.push(release);
  }

  const gaps: NewsCalendarGap[] = [];
  for (const rawGap of value.gaps) {
    const gap = parseGap(rawGap);
    if (gap === null) {
      return null;
    }
    gaps.push(gap);
  }
  const gapKeys = new Set(
    gaps.map(
      (gap) =>
        `${gap.code}:${gap.sourceId ?? ""}:${gap.itemId ?? ""}:${gap.message}`,
    ),
  );
  for (const release of releases) {
    if (
      release.gap !== null &&
      !gapKeys.has(
        `${release.gap.code}:${release.gap.sourceId ?? ""}:${release.gap.itemId ?? ""}:${release.gap.message}`,
      )
    ) {
      return null;
    }
  }

  const sources: NewsCalendarSourceStatus[] = [];
  const sourceIds = new Set<string>();
  for (const rawSource of value.sources) {
    const source = parseSourceStatus(rawSource);
    if (source === null || sourceIds.has(source.id)) {
      return null;
    }
    sourceIds.add(source.id);
    sources.push(source);
  }

  return {
    generatedAt: value.generatedAt,
    snapshotId: value.snapshotId,
    snapshotHash: value.snapshotHash,
    news,
    releases,
    sources,
    gaps,
  };
}
