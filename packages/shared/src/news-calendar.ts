import { z } from "zod";
import { DATA_FRESHNESS_STATES } from "./freshness.js";
import { QUOTE_DELAY_TIERS } from "./market.js";
import {
  macroFrequencySchema,
  macroUnitSchema,
  type MacroFrequency,
  type MacroUnit,
} from "./macro.js";

export const NEWS_CALENDAR_PATH = "/api/news/calendar";

export const NEWS_CALENDAR_SOURCE_IDS = [
  "fed_rss",
  "treasury",
  "fed_h10",
  "bls",
  "bea",
] as const;

export type NewsCalendarSourceId = (typeof NEWS_CALENDAR_SOURCE_IDS)[number];

export const NEWS_CALENDAR_SOURCE_CATEGORIES = [
  "official_news",
  "macro_release",
] as const;
export type NewsCalendarSourceCategory =
  (typeof NEWS_CALENDAR_SOURCE_CATEGORIES)[number];

export const NEWS_CALENDAR_SOURCE_STATUSES = [
  "available",
  "stale",
  "key_missing",
  "unavailable",
] as const;
export type NewsCalendarSourceState =
  (typeof NEWS_CALENDAR_SOURCE_STATUSES)[number];

export const NEWS_CALENDAR_KEY_STATES = [
  "not_required",
  "configured",
  "optional_key_missing",
  "key_missing",
] as const;
export type NewsCalendarKeyState = (typeof NEWS_CALENDAR_KEY_STATES)[number];

export const NEWS_CALENDAR_RELEASE_IDS = [
  "treasury_10y",
  "fed_h10_broad_dollar",
  "bls_cpi",
  "bls_unemployment",
  "bea_gdp",
] as const;
export type NewsCalendarReleaseId = (typeof NEWS_CALENDAR_RELEASE_IDS)[number];

export const NEWS_CALENDAR_RELEASE_SOURCE_IDS = [
  "treasury",
  "fed_h10",
  "bls",
  "bea",
] as const;
export type NewsCalendarReleaseSourceId =
  (typeof NEWS_CALENDAR_RELEASE_SOURCE_IDS)[number];

/**
 * Official host allowlist for rendered news and macro release links. The
 * allowlist is enforced both by the server snapshot schema and the browser
 * parser so no third-party or crafted URL can be rendered as official.
 */
export const NEWS_CALENDAR_ALLOWED_HOSTS: Readonly<
  Record<NewsCalendarSourceId, readonly string[]>
> = Object.freeze({
  fed_rss: ["www.federalreserve.gov"],
  treasury: ["home.treasury.gov"],
  fed_h10: ["www.federalreserve.gov"],
  bls: ["www.bls.gov"],
  bea: ["www.bea.gov"],
});

export function isOfficialNewsCalendarUrl(
  sourceId: NewsCalendarSourceId,
  value: string,
): boolean {
  const allowed = NEWS_CALENDAR_ALLOWED_HOSTS[sourceId];
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      url.port === "" &&
      allowed.includes(url.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

export const NEWS_CALENDAR_OFFICIAL_URLS: Readonly<
  Record<NewsCalendarSourceId, string>
> = Object.freeze({
  fed_rss: "https://www.federalreserve.gov/feeds/press_all.xml",
  treasury:
    "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve",
  fed_h10: "https://www.federalreserve.gov/releases/h10/current/",
  bls: "https://www.bls.gov/",
  bea: "https://www.bea.gov/",
});

const NEWS_ITEM_ID_PATTERN = /^news:[0-9a-f]{16}$/;
const releaseIdSchema = z.enum(NEWS_CALENDAR_RELEASE_IDS);
const releaseSourceIdSchema = z.enum(NEWS_CALENDAR_RELEASE_SOURCE_IDS);
const sourceIdSchema = z.enum(NEWS_CALENDAR_SOURCE_IDS);

const isoTimestampSchema = z.iso.datetime();
const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
  .refine((value) => {
    const ms = Date.parse(`${value}T00:00:00.000Z`);
    return (
      Number.isFinite(ms) &&
      new Date(ms).toISOString().slice(0, 10) === value
    );
  }, "Expected a valid calendar date");
const signedDecimalSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^-?(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/, {
    message: "Expected a signed decimal string",
  });

function urlRefinement(
  sourceId: NewsCalendarSourceId,
): (value: string) => boolean {
  return (value) => isOfficialNewsCalendarUrl(sourceId, value);
}

export const newsCalendarGapSchema = z
  .object({
    code: z.string().min(1).max(80),
    sourceId: sourceIdSchema.nullable(),
    itemId: z.string().min(1).max(180).nullable(),
    message: z.string().min(1).max(500),
  })
  .strict();

export type NewsCalendarGap = z.infer<typeof newsCalendarGapSchema>;

export const newsCalendarNewsItemSchema = z
  .object({
    id: z.string().regex(NEWS_ITEM_ID_PATTERN),
    title: z.string().min(1).max(240),
    link: z
      .string()
      .min(1)
      .max(2_048)
      .refine(urlRefinement("fed_rss"), "Link must be an official Federal Reserve URL"),
    sourceId: z.literal("fed_rss"),
    sourceLabel: z.string().min(1).max(120),
    publishedAt: isoTimestampSchema.nullable(),
    fetchedAt: isoTimestampSchema,
  })
  .strict();

export type NewsCalendarNewsItem = z.infer<typeof newsCalendarNewsItemSchema>;

export const newsCalendarReleaseItemSchema = z
  .object({
    id: releaseIdSchema,
    title: z.string().min(1).max(160),
    details: z.string().min(1).max(500),
    sourceId: releaseSourceIdSchema,
    sourceLabel: z.string().min(1).max(120),
    link: z
      .string()
      .min(1)
      .max(2_048)
      .nullable(),
    seriesId: z.string().min(1).max(120).nullable(),
    unit: macroUnitSchema,
    frequency: macroFrequencySchema,
    delayTier: z.enum(QUOTE_DELAY_TIERS),
    releaseDate: isoDateSchema.nullable(),
    asOf: isoTimestampSchema.nullable(),
    fetchedAt: isoTimestampSchema.nullable(),
    rawValue: signedDecimalSchema.nullable(),
    freshness: z.enum(DATA_FRESHNESS_STATES),
    status: z.enum(["available", "gap"]),
    keyState: z.enum(NEWS_CALENDAR_KEY_STATES),
    note: z.string().min(1).max(500).nullable(),
    placeholder: z.string().min(1).max(500).nullable(),
    gap: newsCalendarGapSchema.nullable(),
  })
  .strict()
  .superRefine((item, context) => {
    if (item.link !== null && !isOfficialNewsCalendarUrl(item.sourceId, item.link)) {
      context.addIssue({
        code: "custom",
        path: ["link"],
        message: "Release link must be an official source URL",
      });
    }
    if (item.status === "available") {
      if (
        item.rawValue === null ||
        item.asOf === null ||
        item.releaseDate === null ||
        item.fetchedAt === null ||
        item.gap !== null ||
        item.freshness === "missing"
      ) {
        context.addIssue({
          code: "custom",
          path: ["status"],
          message:
            "Available release items require a value, release date, as-of and fetched timestamp, non-missing freshness and no gap",
        });
      }
    } else if (
      item.rawValue !== null ||
      item.asOf !== null ||
      item.releaseDate !== null ||
      item.fetchedAt !== null ||
      item.gap === null ||
      item.freshness !== "missing"
    ) {
      context.addIssue({
        code: "custom",
        path: ["gap"],
        message:
          "Gap release items require an explicit gap and no value, release date, as-of or fetched timestamp",
      });
    }
    if (item.gap !== null && item.gap.sourceId !== item.sourceId) {
      context.addIssue({
        code: "custom",
        path: ["gap", "sourceId"],
        message: "Release gap must reference the item source",
      });
    }
    if (item.gap !== null && item.gap.itemId !== item.id) {
      context.addIssue({
        code: "custom",
        path: ["gap", "itemId"],
        message: "Release gap must reference the release item",
      });
    }
  });

export type NewsCalendarReleaseItem = z.infer<
  typeof newsCalendarReleaseItemSchema
>;

export const newsCalendarSourceStatusSchema = z
  .object({
    id: sourceIdSchema,
    label: z.string().min(1).max(120),
    category: z.enum(NEWS_CALENDAR_SOURCE_CATEGORIES),
    url: z.string().min(1).max(2_048),
    status: z.enum(NEWS_CALENDAR_SOURCE_STATUSES),
    keyState: z.enum(NEWS_CALENDAR_KEY_STATES),
    placeholder: z.string().min(1).max(500).nullable(),
    fetchedAt: isoTimestampSchema.nullable(),
    itemCount: z.number().int().min(0).max(100),
  })
  .strict()
  .superRefine((source, context) => {
    if (!isOfficialNewsCalendarUrl(source.id, source.url)) {
      context.addIssue({
        code: "custom",
        path: ["url"],
        message: "Source URL must be an official source URL",
      });
    }
    if (
      source.category === "official_news" &&
      source.id !== "fed_rss"
    ) {
      context.addIssue({
        code: "custom",
        path: ["category"],
        message: "Only the official RSS source is a news source",
      });
    }
    if (
      source.category === "macro_release" &&
      source.id === "fed_rss"
    ) {
      context.addIssue({
        code: "custom",
        path: ["category"],
        message: "The RSS source must be an official_news source",
      });
    }
  });

export type NewsCalendarSourceStatus = z.infer<
  typeof newsCalendarSourceStatusSchema
>;

export const newsCalendarSnapshotSchema = z
  .object({
    generatedAt: isoTimestampSchema,
    snapshotId: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    snapshotHash: z.string().regex(/^[0-9a-f]{64}$/),
    news: z.array(newsCalendarNewsItemSchema).max(25),
    releases: z.array(newsCalendarReleaseItemSchema).max(10),
    sources: z.array(newsCalendarSourceStatusSchema).max(10),
    gaps: z.array(newsCalendarGapSchema).max(64),
  })
  .strict()
  .superRefine((snapshot, context) => {
    const newsIds = new Set<string>();
    for (const item of snapshot.news) {
      if (newsIds.has(item.id)) {
        context.addIssue({
          code: "custom",
          path: ["news"],
          message: "News item ids must be unique",
        });
      }
      newsIds.add(item.id);
    }
    const releaseIds = new Set<string>();
    let lastReleaseIndex = -1;
    for (const release of snapshot.releases) {
      if (releaseIds.has(release.id)) {
        context.addIssue({
          code: "custom",
          path: ["releases"],
          message: "Release item ids must be unique",
        });
      }
      releaseIds.add(release.id);
      const canonicalIndex = NEWS_CALENDAR_RELEASE_IDS.indexOf(release.id);
      if (canonicalIndex <= lastReleaseIndex) {
        context.addIssue({
          code: "custom",
          path: ["releases"],
          message: "Release items must be in canonical order",
        });
      }
      lastReleaseIndex = canonicalIndex;
      const itemGapKey =
        release.gap === null
          ? null
          : `${release.gap.code}:${release.gap.sourceId ?? ""}:${release.gap.itemId ?? ""}:${release.gap.message}`;
      if (
        release.gap !== null &&
        !snapshot.gaps.some(
          (gap) =>
            `${gap.code}:${gap.sourceId ?? ""}:${gap.itemId ?? ""}:${gap.message}` ===
            itemGapKey,
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["releases"],
          message: `Release gap for ${release.id} must also appear in the top-level gaps list`,
        });
      }
    }
    const sourceIds = new Set<string>();
    for (const source of snapshot.sources) {
      if (sourceIds.has(source.id)) {
        context.addIssue({
          code: "custom",
          path: ["sources"],
          message: "Source status ids must be unique",
        });
      }
      sourceIds.add(source.id);
    }
  });

export type NewsCalendarSnapshot = z.infer<typeof newsCalendarSnapshotSchema>;

export interface NewsCalendarDisplayLabels {
  readonly sourceStatus: Readonly<Record<NewsCalendarSourceState, string>>;
  readonly keyState: Readonly<Record<NewsCalendarKeyState, string>>;
}

export const NEWS_CALENDAR_DISPLAY_LABELS: NewsCalendarDisplayLabels =
  Object.freeze({
    sourceStatus: Object.freeze({
      available: "Available",
      stale: "Stale / cached",
      key_missing: "Key missing",
      unavailable: "Unavailable",
    }),
    keyState: Object.freeze({
      not_required: "No key required",
      configured: "Key configured",
      optional_key_missing: "Optional key missing",
      key_missing: "Key missing",
    }),
  });

export type NewsCalendarReleaseUnit = MacroUnit;
export type NewsCalendarReleaseFrequency = MacroFrequency;
