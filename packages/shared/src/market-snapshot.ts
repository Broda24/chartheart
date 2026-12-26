import { z } from "zod";
import { DATA_FRESHNESS_STATES } from "./freshness.js";
import {
  isSignedDecimalString,
  isValidPositiveDecimalString,
} from "./decimal.js";
import { QUOTE_DELAY_TIERS } from "./market.js";

const isoDateTimeSchema = z.iso.datetime();

const signedDecimalStringSchema = z
  .string()
  .min(1)
  .max(40)
  .refine(isSignedDecimalString, "Expected a signed decimal string");

const positiveDecimalStringSchema = z
  .string()
  .min(1)
  .max(40)
  .refine(isValidPositiveDecimalString, "Expected a positive decimal string");

export const MARKET_SURFACE_ERROR_CODES = [
  "provider_http_error",
  "rate_limited",
  "timeout",
  "network_error",
  "invalid_payload",
  "duplicate_timestamp",
  "non_monotonic_timestamp",
  "invalid_credentials",
  "missing_credentials",
  "vault_locked",
  "provider_disabled",
  "unsupported_timeframe",
  "unsupported_range",
] as const;
export type MarketSurfaceErrorCode = (typeof MARKET_SURFACE_ERROR_CODES)[number];

export const marketSurfaceErrorSchema = z
  .object({
    code: z.enum(MARKET_SURFACE_ERROR_CODES),
    reason: z.string().min(1).max(64),
    message: z.string().min(1).max(240),
    occurredAt: isoDateTimeSchema,
    retryable: z.boolean(),
  })
  .strict();
export type MarketSurfaceError = z.infer<typeof marketSurfaceErrorSchema>;

export const SNAPSHOT_TILE_IDS = [
  "us_indices",
  "crypto_majors",
  "us_10y",
  "dxy_proxy",
  "realized_volatility",
  "breadth",
] as const;
export type SnapshotTileId = (typeof SNAPSHOT_TILE_IDS)[number];

export const SNAPSHOT_TILE_LABELS: Readonly<Record<SnapshotTileId, string>> = {
  us_indices: "US indices",
  crypto_majors: "Crypto majors",
  us_10y: "US 10Y yield",
  dxy_proxy: "DXY proxy",
  realized_volatility: "Realized volatility",
  breadth: "Market breadth",
};

export const SNAPSHOT_VALUE_UNITS = ["USD", "percent", "index"] as const;
export type SnapshotValueUnit = (typeof SNAPSHOT_VALUE_UNITS)[number];

export const snapshotComponentSchema = z
  .object({
    symbol: z.string().min(1).max(32),
    label: z.string().min(1).max(80),
    raw: signedDecimalStringSchema,
    precision: z.number().int().min(0).max(18),
    unit: z.enum(SNAPSHOT_VALUE_UNITS),
    currency: z.string().min(1).max(16),
    changeAbsolute: signedDecimalStringSchema.nullable(),
    changePercent: signedDecimalStringSchema.nullable(),
    source: z.string().min(1).max(32),
    sourceLabel: z.string().min(1).max(80),
    venue: z.string().min(1).max(80),
    delayTier: z.enum(QUOTE_DELAY_TIERS),
    freshness: z.enum(DATA_FRESHNESS_STATES),
    asOf: isoDateTimeSchema,
    fetchedAt: isoDateTimeSchema,
    staleAfterMs: z.number().int().positive(),
    snapshotId: z.string().min(1).max(160),
  })
  .strict();
export type SnapshotComponent = z.infer<typeof snapshotComponentSchema>;

export const snapshotTileSchema = z
  .object({
    id: z.enum(SNAPSHOT_TILE_IDS),
    label: z.string().min(1).max(80),
    state: z.enum(["ready", "gap"]),
    gap: z.string().min(1).max(280).nullable(),
    components: z.array(snapshotComponentSchema).max(8),
    detail: z.string().min(1).max(280).nullable(),
    source: z.string().min(1).max(32).nullable(),
    sourceLabel: z.string().min(1).max(80).nullable(),
    venue: z.string().min(1).max(80).nullable(),
    delayTier: z.enum(QUOTE_DELAY_TIERS).nullable(),
    freshness: z.enum(DATA_FRESHNESS_STATES),
    asOf: isoDateTimeSchema.nullable(),
    fetchedAt: isoDateTimeSchema.nullable(),
    staleAfterMs: z.number().int().positive().nullable(),
    error: marketSurfaceErrorSchema.nullable(),
  })
  .strict()
  .superRefine((tile, context) => {
    const issue = (message: string, path: string): void => {
      context.addIssue({ code: "custom", message, path: [path] });
    };
    if (tile.state === "gap") {
      if (tile.gap === null) {
        issue("Gap tile requires an explicit gap message", "gap");
      }
      if (tile.components.length > 0) {
        issue("Gap tile must not carry fabricated values", "components");
      }
      if (tile.source !== null || tile.sourceLabel !== null || tile.venue !== null) {
        issue("Gap tile must not carry a source", "source");
      }
      if (tile.delayTier !== null) {
        issue("Gap tile must not carry a delay tier", "delayTier");
      }
      if (tile.asOf !== null || tile.fetchedAt !== null || tile.staleAfterMs !== null) {
        issue("Gap tile must not carry freshness timestamps", "asOf");
      }
      if (tile.freshness !== "missing") {
        issue("Gap tile freshness must be missing", "freshness");
      }
      return;
    }
    if (tile.components.length === 0) {
      issue("Ready tile requires at least one validated component", "components");
    }
    if (tile.gap !== null) {
      issue("Ready tile must not carry a gap message", "gap");
    }
    if (
      tile.source === null ||
      tile.sourceLabel === null ||
      tile.venue === null ||
      tile.delayTier === null ||
      tile.asOf === null ||
      tile.fetchedAt === null ||
      tile.staleAfterMs === null
    ) {
      issue("Ready tile requires source, delay and freshness metadata", "source");
    }
    if (tile.freshness === "missing") {
      issue("Ready tile cannot be missing", "freshness");
    }
  });
export type SnapshotTile = z.infer<typeof snapshotTileSchema>;

export const marketSnapshotResponseSchema = z
  .object({
    generatedAt: isoDateTimeSchema,
    tiles: z.array(snapshotTileSchema).max(SNAPSHOT_TILE_IDS.length),
  })
  .strict();
export type MarketSnapshotResponse = z.infer<typeof marketSnapshotResponseSchema>;

export const WATCHLIST_ASSET_CLASSES = ["crypto", "us_equity", "us_etf"] as const;
export type WatchlistAssetClass = (typeof WATCHLIST_ASSET_CLASSES)[number];

export const watchlistSymbolOptionSchema = z
  .object({
    symbol: z.string().min(1).max(32),
    name: z.string().min(1).max(80),
    assetClass: z.enum(WATCHLIST_ASSET_CLASSES),
    precision: z.number().int().min(0).max(18),
    currency: z.literal("USD"),
  })
  .strict();
export type WatchlistSymbolOption = z.infer<typeof watchlistSymbolOptionSchema>;

export const watchlistSparklinePointSchema = z
  .object({
    timestamp: isoDateTimeSchema,
    close: positiveDecimalStringSchema,
  })
  .strict();
export type WatchlistSparklinePoint = z.infer<typeof watchlistSparklinePointSchema>;

export const watchlistItemSchema = z
  .object({
    symbol: z.string().min(1).max(32),
    name: z.string().min(1).max(80),
    assetClass: z.enum(WATCHLIST_ASSET_CLASSES),
    precision: z.number().int().min(0).max(18),
    currency: z.literal("USD"),
    tickSize: positiveDecimalStringSchema,
    status: z.enum(["ready", "gap"]),
    gap: z.string().min(1).max(280).nullable(),
    error: marketSurfaceErrorSchema.nullable(),
    price: positiveDecimalStringSchema.nullable(),
    changeAbsolute: signedDecimalStringSchema.nullable(),
    changePercent: signedDecimalStringSchema.nullable(),
    dayRangeLow: positiveDecimalStringSchema.nullable(),
    dayRangeHigh: positiveDecimalStringSchema.nullable(),
    dayRangePositionPercent: signedDecimalStringSchema.nullable(),
    sparkline: z.array(watchlistSparklinePointSchema).max(64),
    source: z.string().min(1).max(32).nullable(),
    sourceLabel: z.string().min(1).max(80).nullable(),
    venue: z.string().min(1).max(80).nullable(),
    delayTier: z.enum(QUOTE_DELAY_TIERS).nullable(),
    freshness: z.enum(DATA_FRESHNESS_STATES),
    asOf: isoDateTimeSchema.nullable(),
    fetchedAt: isoDateTimeSchema.nullable(),
    staleAfterMs: z.number().int().positive().nullable(),
    snapshotId: z.string().min(1).max(160).nullable(),
  })
  .strict()
  .superRefine((item, context) => {
    const issue = (message: string, path: string): void => {
      context.addIssue({ code: "custom", message, path: [path] });
    };
    if (item.status === "gap") {
      if (item.gap === null) {
        issue("Gap watchlist item requires an explicit gap message", "gap");
      }
      if (
        item.price !== null ||
        item.changeAbsolute !== null ||
        item.changePercent !== null ||
        item.dayRangeLow !== null ||
        item.dayRangeHigh !== null ||
        item.dayRangePositionPercent !== null ||
        item.sparkline.length > 0
      ) {
        issue("Gap watchlist item must not carry fabricated values", "price");
      }
      if (item.source !== null || item.sourceLabel !== null || item.venue !== null) {
        issue("Gap watchlist item must not carry a source", "source");
      }
      if (item.delayTier !== null) {
        issue("Gap watchlist item must not carry a delay tier", "delayTier");
      }
      if (
        item.asOf !== null ||
        item.fetchedAt !== null ||
        item.staleAfterMs !== null ||
        item.snapshotId !== null
      ) {
        issue("Gap watchlist item must not carry freshness metadata", "asOf");
      }
      if (item.freshness !== "missing") {
        issue("Gap watchlist item freshness must be missing", "freshness");
      }
      return;
    }
    if (item.gap !== null) {
      issue("Ready watchlist item must not carry a gap message", "gap");
    }
    if (item.price === null) {
      issue("Ready watchlist item requires a validated price", "price");
    }
    if (item.sparkline.length === 0) {
      issue("Ready watchlist item requires a validated sparkline series", "sparkline");
    }
    if (
      item.dayRangeLow === null ||
      item.dayRangeHigh === null
    ) {
      issue("Ready watchlist item requires a validated day range", "dayRangeLow");
    }
    if (
      item.source === null ||
      item.sourceLabel === null ||
      item.venue === null ||
      item.delayTier === null ||
      item.asOf === null ||
      item.fetchedAt === null ||
      item.staleAfterMs === null ||
      item.snapshotId === null
    ) {
      issue("Ready watchlist item requires source, delay and freshness metadata", "source");
    }
    if (item.freshness === "missing") {
      issue("Ready watchlist item cannot be missing", "freshness");
    }
    if (item.changePercent !== null && item.changeAbsolute === null) {
      issue("Watchlist change percent requires an absolute change", "changePercent");
    }
  });
export type WatchlistItem = z.infer<typeof watchlistItemSchema>;

export const watchlistResponseSchema = z
  .object({
    generatedAt: isoDateTimeSchema,
    items: z.array(watchlistItemSchema).max(100),
    availableSymbols: z.array(watchlistSymbolOptionSchema).max(100),
  })
  .strict();
export type WatchlistResponse = z.infer<typeof watchlistResponseSchema>;

export const TOP_MOVER_GROUP_IDS = ["crypto", "us_large_caps"] as const;
export type TopMoverGroupId = (typeof TOP_MOVER_GROUP_IDS)[number];

export const topMoverItemSchema = z
  .object({
    symbol: z.string().min(1).max(32),
    name: z.string().min(1).max(80),
    assetClass: z.enum(WATCHLIST_ASSET_CLASSES),
    precision: z.number().int().min(0).max(18),
    currency: z.literal("USD"),
    price: positiveDecimalStringSchema,
    changeAbsolute: signedDecimalStringSchema,
    changePercent: signedDecimalStringSchema,
    source: z.string().min(1).max(32),
    sourceLabel: z.string().min(1).max(80),
    venue: z.string().min(1).max(80),
    delayTier: z.enum(QUOTE_DELAY_TIERS),
    freshness: z.enum(DATA_FRESHNESS_STATES),
    asOf: isoDateTimeSchema,
    fetchedAt: isoDateTimeSchema,
    staleAfterMs: z.number().int().positive(),
    snapshotId: z.string().min(1).max(160),
  })
  .strict();
export type TopMoverItem = z.infer<typeof topMoverItemSchema>;

export const topMoverGroupSchema = z
  .object({
    id: z.enum(TOP_MOVER_GROUP_IDS),
    label: z.string().min(1).max(80),
    state: z.enum(["ready", "gap"]),
    gap: z.string().min(1).max(280).nullable(),
    items: z.array(topMoverItemSchema).max(5),
    covered: z.number().int().min(0).max(200),
    universe: z.number().int().min(1).max(200),
    missingSymbols: z.array(z.string().min(1).max(32)).max(64),
    detail: z.string().min(1).max(280).nullable(),
    source: z.string().min(1).max(32).nullable(),
    sourceLabel: z.string().min(1).max(80).nullable(),
    venue: z.string().min(1).max(80).nullable(),
    delayTier: z.enum(QUOTE_DELAY_TIERS).nullable(),
    freshness: z.enum(DATA_FRESHNESS_STATES),
    asOf: isoDateTimeSchema.nullable(),
    fetchedAt: isoDateTimeSchema.nullable(),
    staleAfterMs: z.number().int().positive().nullable(),
    error: marketSurfaceErrorSchema.nullable(),
  })
  .strict()
  .superRefine((group, context) => {
    const issue = (message: string, path: string): void => {
      context.addIssue({ code: "custom", message, path: [path] });
    };
    if (group.state === "gap") {
      if (group.gap === null) {
        issue("Gap movers group requires an explicit gap message", "gap");
      }
      if (group.items.length > 0) {
        issue("Gap movers group must not carry fabricated movers", "items");
      }
      if (group.covered !== 0) {
        issue("Gap movers group must have zero covered symbols", "covered");
      }
      if (
        group.source !== null ||
        group.sourceLabel !== null ||
        group.venue !== null ||
        group.delayTier !== null ||
        group.asOf !== null ||
        group.fetchedAt !== null ||
        group.staleAfterMs !== null
      ) {
        issue("Gap movers group must not carry source or freshness metadata", "source");
      }
      if (group.freshness !== "missing") {
        issue("Gap movers group freshness must be missing", "freshness");
      }
      return;
    }
    if (group.gap !== null) {
      issue("Ready movers group must not carry a gap message", "gap");
    }
    if (group.items.length === 0) {
      issue("Ready movers group requires at least one validated mover", "items");
    }
    if (group.covered === 0) {
      issue("Ready movers group requires covered symbols", "covered");
    }
    if (group.covered > group.universe) {
      issue("Covered symbols cannot exceed the universe", "covered");
    }
    if (
      group.source === null ||
      group.sourceLabel === null ||
      group.venue === null ||
      group.delayTier === null ||
      group.asOf === null ||
      group.fetchedAt === null ||
      group.staleAfterMs === null
    ) {
      issue("Ready movers group requires source, delay and freshness metadata", "source");
    }
    if (group.freshness === "missing") {
      issue("Ready movers group cannot be missing", "freshness");
    }
  });
export type TopMoverGroup = z.infer<typeof topMoverGroupSchema>;

export const topMoversResponseSchema = z
  .object({
    generatedAt: isoDateTimeSchema,
    crypto: topMoverGroupSchema,
    usLargeCaps: topMoverGroupSchema,
  })
  .strict();
export type TopMoversResponse = z.infer<typeof topMoversResponseSchema>;

export const watchlistAddRequestSchema = z
  .object({
    symbol: z.string().trim().min(1).max(32),
  })
  .strict();
export type WatchlistAddRequest = z.infer<typeof watchlistAddRequestSchema>;
