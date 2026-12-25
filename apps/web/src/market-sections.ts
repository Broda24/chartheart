/**
 * Browser-side parsers for validated market snapshot, watchlist and top movers
 * API responses. The server is authoritative; the SPA rejects malformed
 * payloads instead of rendering guessed or partially typed data.
 */

export type DelayTier = "real-time" | "delayed" | "eod";
export type FreshnessState = "live" | "stale" | "delayed" | "cached" | "missing";
export type SnapshotTileId =
  | "us_indices"
  | "crypto_majors"
  | "us_10y"
  | "dxy_proxy"
  | "realized_volatility"
  | "breadth";
export type SnapshotUnit = "USD" | "percent" | "index";
export type AssetClass = "crypto" | "us_equity" | "us_etf";

export interface SurfaceError {
  readonly code: string;
  readonly reason: string;
  readonly message: string;
  readonly occurredAt: string;
  readonly retryable: boolean;
}

export interface SnapshotComponent {
  readonly symbol: string;
  readonly label: string;
  readonly raw: string;
  readonly precision: number;
  readonly unit: SnapshotUnit;
  readonly currency: string;
  readonly changeAbsolute: string | null;
  readonly changePercent: string | null;
  readonly source: string;
  readonly sourceLabel: string;
  readonly venue: string;
  readonly delayTier: DelayTier;
  readonly freshness: FreshnessState;
  readonly asOf: string;
  readonly fetchedAt: string;
  readonly staleAfterMs: number;
  readonly snapshotId: string;
}

export interface SnapshotTile {
  readonly id: SnapshotTileId;
  readonly label: string;
  readonly state: "ready" | "gap";
  readonly gap: string | null;
  readonly components: readonly SnapshotComponent[];
  readonly detail: string | null;
  readonly source: string | null;
  readonly sourceLabel: string | null;
  readonly venue: string | null;
  readonly delayTier: DelayTier | null;
  readonly freshness: FreshnessState;
  readonly asOf: string | null;
  readonly fetchedAt: string | null;
  readonly staleAfterMs: number | null;
  readonly error: SurfaceError | null;
}

export interface MarketSnapshotResponse {
  readonly generatedAt: string;
  readonly tiles: readonly SnapshotTile[];
}

export interface WatchlistSymbolOption {
  readonly symbol: string;
  readonly name: string;
  readonly assetClass: AssetClass;
  readonly precision: number;
  readonly currency: "USD";
}

export interface WatchlistSparklinePoint {
  readonly timestamp: string;
  readonly close: string;
}

export interface WatchlistItem {
  readonly symbol: string;
  readonly name: string;
  readonly assetClass: AssetClass;
  readonly precision: number;
  readonly currency: "USD";
  readonly tickSize: string;
  readonly status: "ready" | "gap";
  readonly gap: string | null;
  readonly error: SurfaceError | null;
  readonly price: string | null;
  readonly changeAbsolute: string | null;
  readonly changePercent: string | null;
  readonly dayRangeLow: string | null;
  readonly dayRangeHigh: string | null;
  readonly dayRangePositionPercent: string | null;
  readonly sparkline: readonly WatchlistSparklinePoint[];
  readonly source: string | null;
  readonly sourceLabel: string | null;
  readonly venue: string | null;
  readonly delayTier: DelayTier | null;
  readonly freshness: FreshnessState;
  readonly asOf: string | null;
  readonly fetchedAt: string | null;
  readonly staleAfterMs: number | null;
  readonly snapshotId: string | null;
}

export interface WatchlistResponse {
  readonly generatedAt: string;
  readonly items: readonly WatchlistItem[];
  readonly availableSymbols: readonly WatchlistSymbolOption[];
}

export interface TopMoverItem {
  readonly symbol: string;
  readonly name: string;
  readonly assetClass: AssetClass;
  readonly precision: number;
  readonly currency: "USD";
  readonly price: string;
  readonly changeAbsolute: string;
  readonly changePercent: string;
  readonly source: string;
  readonly sourceLabel: string;
  readonly venue: string;
  readonly delayTier: DelayTier;
  readonly freshness: FreshnessState;
  readonly asOf: string;
  readonly fetchedAt: string;
  readonly staleAfterMs: number;
  readonly snapshotId: string;
}

export interface TopMoverGroup {
  readonly id: "crypto" | "us_large_caps";
  readonly label: string;
  readonly state: "ready" | "gap";
  readonly gap: string | null;
  readonly items: readonly TopMoverItem[];
  readonly covered: number;
  readonly universe: number;
  readonly missingSymbols: readonly string[];
  readonly detail: string | null;
  readonly source: string | null;
  readonly sourceLabel: string | null;
  readonly venue: string | null;
  readonly delayTier: DelayTier | null;
  readonly freshness: FreshnessState;
  readonly asOf: string | null;
  readonly fetchedAt: string | null;
  readonly staleAfterMs: number | null;
  readonly error: SurfaceError | null;
}

export interface TopMoversResponse {
  readonly generatedAt: string;
  readonly crypto: TopMoverGroup;
  readonly usLargeCaps: TopMoverGroup;
}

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
const SIGNED_DECIMAL_PATTERN = /^-?(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/;
const POSITIVE_DECIMAL_PATTERN = /^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/;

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

function isSignedDecimal(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 40 &&
    SIGNED_DECIMAL_PATTERN.test(value)
  );
}

function isNullableSignedDecimal(value: unknown): value is string | null {
  return value === null || isSignedDecimal(value);
}

function isPositiveDecimal(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 40 &&
    POSITIVE_DECIMAL_PATTERN.test(value) &&
    /[1-9]/.test(value)
  );
}

function isNullablePositiveDecimal(value: unknown): value is string | null {
  return value === null || isPositiveDecimal(value);
}

function isPrecision(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 18;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isNullablePositiveInt(value: unknown): value is number | null {
  return value === null || isPositiveInt(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isDelayTier(value: unknown): value is DelayTier {
  return value === "real-time" || value === "delayed" || value === "eod";
}

function isNullableDelayTier(value: unknown): value is DelayTier | null {
  return value === null || isDelayTier(value);
}

function isFreshness(value: unknown): value is FreshnessState {
  return (
    value === "live" ||
    value === "stale" ||
    value === "delayed" ||
    value === "cached" ||
    value === "missing"
  );
}

function isAssetClass(value: unknown): value is AssetClass {
  return value === "crypto" || value === "us_equity" || value === "us_etf";
}

function isSnapshotUnit(value: unknown): value is SnapshotUnit {
  return value === "USD" || value === "percent" || value === "index";
}

function isSnapshotTileId(value: unknown): value is SnapshotTileId {
  return (
    value === "us_indices" ||
    value === "crypto_majors" ||
    value === "us_10y" ||
    value === "dxy_proxy" ||
    value === "realized_volatility" ||
    value === "breadth"
  );
}

function parseSurfaceError(value: unknown): SurfaceError | null {
  if (value === null) {
    return null;
  }
  if (
    !isRecord(value) ||
    !isString(value.code) ||
    !isString(value.reason) ||
    !isString(value.message) ||
    !isIsoTimestamp(value.occurredAt) ||
    typeof value.retryable !== "boolean"
  ) {
    return null;
  }
  return {
    code: value.code,
    reason: value.reason,
    message: value.message,
    occurredAt: value.occurredAt,
    retryable: value.retryable,
  };
}

function parseSnapshotComponent(value: unknown): SnapshotComponent | null {
  if (
    !isRecord(value) ||
    !isString(value.symbol) ||
    !isString(value.label) ||
    !isSignedDecimal(value.raw) ||
    !isPrecision(value.precision) ||
    !isSnapshotUnit(value.unit) ||
    !isString(value.currency) ||
    !isNullableSignedDecimal(value.changeAbsolute) ||
    !isNullableSignedDecimal(value.changePercent) ||
    !isString(value.source) ||
    !isString(value.sourceLabel) ||
    !isString(value.venue) ||
    !isDelayTier(value.delayTier) ||
    !isFreshness(value.freshness) ||
    !isIsoTimestamp(value.asOf) ||
    !isIsoTimestamp(value.fetchedAt) ||
    !isPositiveInt(value.staleAfterMs) ||
    !isString(value.snapshotId)
  ) {
    return null;
  }
  return {
    symbol: value.symbol,
    label: value.label,
    raw: value.raw,
    precision: value.precision,
    unit: value.unit,
    currency: value.currency,
    changeAbsolute: value.changeAbsolute,
    changePercent: value.changePercent,
    source: value.source,
    sourceLabel: value.sourceLabel,
    venue: value.venue,
    delayTier: value.delayTier,
    freshness: value.freshness,
    asOf: value.asOf,
    fetchedAt: value.fetchedAt,
    staleAfterMs: value.staleAfterMs,
    snapshotId: value.snapshotId,
  };
}

function parseSnapshotTile(value: unknown): SnapshotTile | null {
  if (
    !isRecord(value) ||
    !isSnapshotTileId(value.id) ||
    !isString(value.label) ||
    (value.state !== "ready" && value.state !== "gap") ||
    !isNullableString(value.gap) ||
    !Array.isArray(value.components)
  ) {
    return null;
  }
  const components: SnapshotComponent[] = [];
  for (const rawComponent of value.components) {
    const component = parseSnapshotComponent(rawComponent);
    if (component === null) {
      return null;
    }
    components.push(component);
  }
  if (
    !isNullableString(value.detail) ||
    !isNullableString(value.source) ||
    !isNullableString(value.sourceLabel) ||
    !isNullableString(value.venue) ||
    !isNullableDelayTier(value.delayTier) ||
    !isFreshness(value.freshness) ||
    !isNullableIsoTimestamp(value.asOf) ||
    !isNullableIsoTimestamp(value.fetchedAt) ||
    !isNullablePositiveInt(value.staleAfterMs) ||
    !isNullableString(value.gap)
  ) {
    return null;
  }
  const error = parseSurfaceError(value.error);
  if (value.error !== null && error === null) {
    return null;
  }
  if (value.state === "gap") {
    if (
      value.gap === null ||
      components.length > 0 ||
      value.source !== null ||
      value.sourceLabel !== null ||
      value.venue !== null ||
      value.delayTier !== null ||
      value.asOf !== null ||
      value.fetchedAt !== null ||
      value.staleAfterMs !== null ||
      value.freshness !== "missing"
    ) {
      return null;
    }
  } else {
    if (
      value.gap !== null ||
      components.length === 0 ||
      value.source === null ||
      value.sourceLabel === null ||
      value.venue === null ||
      value.delayTier === null ||
      value.asOf === null ||
      value.fetchedAt === null ||
      value.staleAfterMs === null ||
      value.freshness === "missing"
    ) {
      return null;
    }
  }
  return {
    id: value.id,
    label: value.label,
    state: value.state,
    gap: value.gap,
    components,
    detail: value.detail,
    source: value.source,
    sourceLabel: value.sourceLabel,
    venue: value.venue,
    delayTier: value.delayTier,
    freshness: value.freshness,
    asOf: value.asOf,
    fetchedAt: value.fetchedAt,
    staleAfterMs: value.staleAfterMs,
    error,
  };
}

export function parseMarketSnapshotResponse(
  value: unknown,
): MarketSnapshotResponse | null {
  if (
    !isRecord(value) ||
    !isIsoTimestamp(value.generatedAt) ||
    !Array.isArray(value.tiles) ||
    value.tiles.length > 6
  ) {
    return null;
  }
  const tiles: SnapshotTile[] = [];
  for (const rawTile of value.tiles) {
    const tile = parseSnapshotTile(rawTile);
    if (tile === null) {
      return null;
    }
    tiles.push(tile);
  }
  return { generatedAt: value.generatedAt, tiles };
}

function parseWatchlistSymbolOption(value: unknown): WatchlistSymbolOption | null {
  if (
    !isRecord(value) ||
    !isString(value.symbol) ||
    !isString(value.name) ||
    !isAssetClass(value.assetClass) ||
    !isPrecision(value.precision) ||
    value.currency !== "USD"
  ) {
    return null;
  }
  return {
    symbol: value.symbol,
    name: value.name,
    assetClass: value.assetClass,
    precision: value.precision,
    currency: "USD",
  };
}

function parseSparklinePoint(value: unknown): WatchlistSparklinePoint | null {
  if (
    !isRecord(value) ||
    !isIsoTimestamp(value.timestamp) ||
    !isPositiveDecimal(value.close)
  ) {
    return null;
  }
  return { timestamp: value.timestamp, close: value.close };
}

function parseWatchlistItem(value: unknown): WatchlistItem | null {
  if (
    !isRecord(value) ||
    !isString(value.symbol) ||
    !isString(value.name) ||
    !isAssetClass(value.assetClass) ||
    !isPrecision(value.precision) ||
    value.currency !== "USD" ||
    !isPositiveDecimal(value.tickSize) ||
    (value.status !== "ready" && value.status !== "gap") ||
    !isNullableString(value.gap) ||
    !isNullablePositiveDecimal(value.price) ||
    !isNullableSignedDecimal(value.changeAbsolute) ||
    !isNullableSignedDecimal(value.changePercent) ||
    !isNullablePositiveDecimal(value.dayRangeLow) ||
    !isNullablePositiveDecimal(value.dayRangeHigh) ||
    !isNullableSignedDecimal(value.dayRangePositionPercent) ||
    !Array.isArray(value.sparkline) ||
    value.sparkline.length > 64 ||
    !isNullableString(value.source) ||
    !isNullableString(value.sourceLabel) ||
    !isNullableString(value.venue) ||
    !isNullableDelayTier(value.delayTier) ||
    !isFreshness(value.freshness) ||
    !isNullableIsoTimestamp(value.asOf) ||
    !isNullableIsoTimestamp(value.fetchedAt) ||
    !isNullablePositiveInt(value.staleAfterMs) ||
    !isNullableString(value.snapshotId)
  ) {
    return null;
  }
  const sparkline: WatchlistSparklinePoint[] = [];
  for (const rawPoint of value.sparkline) {
    const point = parseSparklinePoint(rawPoint);
    if (point === null) {
      return null;
    }
    sparkline.push(point);
  }
  const error = parseSurfaceError(value.error);
  if (value.error !== null && error === null) {
    return null;
  }
  if (value.status === "gap") {
    if (
      value.gap === null ||
      value.price !== null ||
      value.changeAbsolute !== null ||
      value.changePercent !== null ||
      value.dayRangeLow !== null ||
      value.dayRangeHigh !== null ||
      value.dayRangePositionPercent !== null ||
      sparkline.length > 0 ||
      value.source !== null ||
      value.sourceLabel !== null ||
      value.venue !== null ||
      value.delayTier !== null ||
      value.freshness !== "missing" ||
      value.asOf !== null ||
      value.fetchedAt !== null ||
      value.staleAfterMs !== null ||
      value.snapshotId !== null
    ) {
      return null;
    }
  } else {
    if (
      value.gap !== null ||
      value.price === null ||
      value.dayRangeLow === null ||
      value.dayRangeHigh === null ||
      sparkline.length === 0 ||
      value.source === null ||
      value.sourceLabel === null ||
      value.venue === null ||
      value.delayTier === null ||
      value.freshness === "missing" ||
      value.asOf === null ||
      value.fetchedAt === null ||
      value.staleAfterMs === null ||
      value.snapshotId === null ||
      (value.changePercent !== null && value.changeAbsolute === null)
    ) {
      return null;
    }
  }
  return {
    symbol: value.symbol,
    name: value.name,
    assetClass: value.assetClass,
    precision: value.precision,
    currency: "USD",
    tickSize: value.tickSize,
    status: value.status,
    gap: value.gap,
    error,
    price: value.price,
    changeAbsolute: value.changeAbsolute,
    changePercent: value.changePercent,
    dayRangeLow: value.dayRangeLow,
    dayRangeHigh: value.dayRangeHigh,
    dayRangePositionPercent: value.dayRangePositionPercent,
    sparkline,
    source: value.source,
    sourceLabel: value.sourceLabel,
    venue: value.venue,
    delayTier: value.delayTier,
    freshness: value.freshness,
    asOf: value.asOf,
    fetchedAt: value.fetchedAt,
    staleAfterMs: value.staleAfterMs,
    snapshotId: value.snapshotId,
  };
}

export function parseWatchlistResponse(value: unknown): WatchlistResponse | null {
  if (
    !isRecord(value) ||
    !isIsoTimestamp(value.generatedAt) ||
    !Array.isArray(value.items) ||
    value.items.length > 100 ||
    !Array.isArray(value.availableSymbols) ||
    value.availableSymbols.length > 100
  ) {
    return null;
  }
  const items: WatchlistItem[] = [];
  for (const rawItem of value.items) {
    const item = parseWatchlistItem(rawItem);
    if (item === null) {
      return null;
    }
    items.push(item);
  }
  const availableSymbols: WatchlistSymbolOption[] = [];
  for (const rawOption of value.availableSymbols) {
    const option = parseWatchlistSymbolOption(rawOption);
    if (option === null) {
      return null;
    }
    availableSymbols.push(option);
  }
  return {
    generatedAt: value.generatedAt,
    items,
    availableSymbols,
  };
}

function parseTopMoverItem(value: unknown): TopMoverItem | null {
  if (
    !isRecord(value) ||
    !isString(value.symbol) ||
    !isString(value.name) ||
    !isAssetClass(value.assetClass) ||
    !isPrecision(value.precision) ||
    value.currency !== "USD" ||
    !isPositiveDecimal(value.price) ||
    !isSignedDecimal(value.changeAbsolute) ||
    !isSignedDecimal(value.changePercent) ||
    !isString(value.source) ||
    !isString(value.sourceLabel) ||
    !isString(value.venue) ||
    !isDelayTier(value.delayTier) ||
    !isFreshness(value.freshness) ||
    !isIsoTimestamp(value.asOf) ||
    !isIsoTimestamp(value.fetchedAt) ||
    !isPositiveInt(value.staleAfterMs) ||
    !isString(value.snapshotId)
  ) {
    return null;
  }
  return {
    symbol: value.symbol,
    name: value.name,
    assetClass: value.assetClass,
    precision: value.precision,
    currency: "USD",
    price: value.price,
    changeAbsolute: value.changeAbsolute,
    changePercent: value.changePercent,
    source: value.source,
    sourceLabel: value.sourceLabel,
    venue: value.venue,
    delayTier: value.delayTier,
    freshness: value.freshness,
    asOf: value.asOf,
    fetchedAt: value.fetchedAt,
    staleAfterMs: value.staleAfterMs,
    snapshotId: value.snapshotId,
  };
}

function parseTopMoverGroup(
  value: unknown,
  expectedId: "crypto" | "us_large_caps",
): TopMoverGroup | null {
  if (
    !isRecord(value) ||
    value.id !== expectedId ||
    !isString(value.label) ||
    (value.state !== "ready" && value.state !== "gap") ||
    !isNullableString(value.gap) ||
    !Array.isArray(value.items) ||
    value.items.length > 5 ||
    !isNonNegativeInt(value.covered) ||
    !isPositiveInt(value.universe) ||
    !Array.isArray(value.missingSymbols) ||
    !value.missingSymbols.every((entry) => typeof entry === "string") ||
    !isNullableString(value.detail) ||
    !isNullableString(value.source) ||
    !isNullableString(value.sourceLabel) ||
    !isNullableString(value.venue) ||
    !isNullableDelayTier(value.delayTier) ||
    !isFreshness(value.freshness) ||
    !isNullableIsoTimestamp(value.asOf) ||
    !isNullableIsoTimestamp(value.fetchedAt) ||
    !isNullablePositiveInt(value.staleAfterMs)
  ) {
    return null;
  }
  const items: TopMoverItem[] = [];
  for (const rawItem of value.items) {
    const item = parseTopMoverItem(rawItem);
    if (item === null) {
      return null;
    }
    items.push(item);
  }
  const error = parseSurfaceError(value.error);
  if (value.error !== null && error === null) {
    return null;
  }
  if (value.state === "gap") {
    if (
      value.gap === null ||
      items.length > 0 ||
      value.covered !== 0 ||
      value.source !== null ||
      value.sourceLabel !== null ||
      value.venue !== null ||
      value.delayTier !== null ||
      value.asOf !== null ||
      value.fetchedAt !== null ||
      value.staleAfterMs !== null ||
      value.freshness !== "missing"
    ) {
      return null;
    }
  } else {
    if (
      value.gap !== null ||
      items.length === 0 ||
      value.covered === 0 ||
      value.covered > value.universe ||
      value.source === null ||
      value.sourceLabel === null ||
      value.venue === null ||
      value.delayTier === null ||
      value.asOf === null ||
      value.fetchedAt === null ||
      value.staleAfterMs === null ||
      value.freshness === "missing"
    ) {
      return null;
    }
  }
  return {
    id: expectedId,
    label: value.label,
    state: value.state,
    gap: value.gap,
    items,
    covered: value.covered,
    universe: value.universe,
    missingSymbols: [...value.missingSymbols],
    detail: value.detail,
    source: value.source,
    sourceLabel: value.sourceLabel,
    venue: value.venue,
    delayTier: value.delayTier,
    freshness: value.freshness,
    asOf: value.asOf,
    fetchedAt: value.fetchedAt,
    staleAfterMs: value.staleAfterMs,
    error,
  };
}

export function parseTopMoversResponse(value: unknown): TopMoversResponse | null {
  if (!isRecord(value) || !isIsoTimestamp(value.generatedAt)) {
    return null;
  }
  const crypto = parseTopMoverGroup(value.crypto, "crypto");
  const usLargeCaps = parseTopMoverGroup(value.usLargeCaps, "us_large_caps");
  if (crypto === null || usLargeCaps === null) {
    return null;
  }
  return { generatedAt: value.generatedAt, crypto, usLargeCaps };
}
