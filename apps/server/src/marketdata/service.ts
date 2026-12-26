import type { SecretVaultStore } from "@chartheart/db";
import {
  PROVIDER_DISABLED_CODE,
  ALPACA_CHART_TIMEFRAMES,
  DEFAULT_CHART_RANGE_PRESET,
  MAX_CHART_HISTORY_BARS,
  ProviderDataError,
  SNAPSHOT_TILE_LABELS,
  alpacaMarketInstruments,
  catalogInstrumentFor,
  chartHistoryResponseSchema,
  chartSymbolSearchResponseSchema,
  chartTimeframesForSource,
  compareDecimalStrings,
  createSnapshotIdentity,
  isAlpacaChartTimeframe,
  isChartHistoryTimeframe,
  isChartRangePreset,
  normalizeCatalogSymbol,
  type CanonicalBarSnapshot,
  type ChartAggregationMetadata,
  type ChartHistoryResponse,
  type ChartHistoryTimeframe,
  type ChartRangePreset,
  type ChartSymbol,
  type ChartSymbolProviderStatus,
  type ChartSymbolSearchResponse,
  type DataFreshnessState,
  type FreshnessAssessment,
  type Logger,
  type MarketInstrumentDefinition,
  type MarketSnapshotResponse,
  type ControlStore,
  type MarketSurfaceError,
  type ProviderId,
  type SnapshotComponent,
  type SnapshotTile,
  type SnapshotTileId,
  type TopMoverGroup,
  type TopMoverItem,
  type TopMoversResponse,
  type WatchlistItem,
  type WatchlistResponse,
  cryptoMajorInstruments,
  evaluateFreshness,
  marketSnapshotResponseSchema,
  maxDecimalString,
  minDecimalString,
  percentChangeDecimalString,
  rangePositionPercentDecimalString,
  ratioPercentDecimalString,
  realizedVolatilityPercent,
  staleAfterMsForBar,
  staleAfterMsForQuote,
  subtractDecimalStrings,
  topMoversResponseSchema,
  usIndexProxyInstruments,
  usLargeCapInstruments,
  watchlistInstruments,
  watchlistResponseSchema,
} from "@chartheart/shared";
import { MarketProviderError, toMarketSurfaceError } from "./errors.js";
import {
  alpacaChartAggregationMetadata,
  alpacaFeedLabel,
  fetchAlpacaBars,
  fetchAlpacaChartHistory,
  fetchAlpacaSnapshots,
  type AlpacaChartHistoryResult,
  type AlpacaValidatedSnapshot,
} from "./alpaca.js";
import {
  coinbaseAggregationMetadata,
  coinbaseProductToInstrument,
  fetchCoinbaseCandles,
  fetchCoinbaseChartHistory,
  fetchCoinbaseProducts,
  type CoinbaseChartHistoryResult,
  type CoinbaseProduct,
} from "./coinbase.js";
import {
  readAlpacaCredentials,
  type AlpacaCredentials,
} from "./credentials.js";
import {
  DEFAULT_ALPACA_FEED,
  DEFAULT_MARKET_DATA_ENDPOINTS,
  type AlpacaFeed,
  type MarketDataEndpoints,
} from "./config.js";
import { fetchFedH10BroadDollar, type FedH10BroadDollarValue } from "./fed-h10.js";
import { fetchTreasuryYield10Y, type TreasuryYieldValue } from "./treasury.js";
import type { ProviderTransport } from "../provider/transport.js";

export interface MarketDataServiceOptions {
  readonly clock: () => Date;
  readonly logger: Logger;
  readonly transport: ProviderTransport;
  readonly vaultStore: SecretVaultStore;
  readonly vaultKeyFile?: string;
  readonly readKeyFile?: (path: string) => string;
  readonly endpoints?: Partial<MarketDataEndpoints>;
  readonly alpacaFeed?: AlpacaFeed;
  readonly controlStore?: Pick<ControlStore, "isProviderDisabled">;
}

interface CachedResource<T> {
  readonly value: T;
  readonly fetchedAtMs: number;
}

type CachedLookup<T> =
  | {
      readonly ok: true;
      readonly value: T;
      readonly fetchedAtMs: number;
      readonly refreshError: MarketProviderError | null;
      readonly occurredAt: string;
    }
  | {
      readonly ok: false;
      readonly error: MarketProviderError;
      readonly occurredAt: string;
    };

interface SeriesSummary {
  readonly price: string;
  readonly asOfMs: number;
  readonly changeAbsolute: string | null;
  readonly changePercent: string | null;
  readonly dayLow: string;
  readonly dayHigh: string;
  readonly dayRangePositionPercent: string | null;
  readonly sparkline: readonly {
    readonly timestampMs: number;
    readonly close: string;
  }[];
}

const FRESHNESS_RANK: Readonly<Record<DataFreshnessState, number>> = {
  live: 0,
  delayed: 1,
  cached: 2,
  stale: 3,
  missing: 4,
};

function safeDate(clock: () => Date): Date {
  const now = clock();
  const ms = now.getTime();
  return Number.isFinite(ms) ? now : new Date(0);
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function truncateGap(message: string): string {
  return message.length > 280 ? message.slice(0, 277) + "..." : message;
}

function worstFreshness(states: readonly DataFreshnessState[]): DataFreshnessState {
  let worst: DataFreshnessState = "live";
  for (const state of states) {
    if (FRESHNESS_RANK[state] > FRESHNESS_RANK[worst]) {
      worst = state;
    }
  }
  return worst;
}

const MARKET_PROVIDER_LABELS: Readonly<Record<ProviderId, string>> = {
  coinbase: "Coinbase",
  alpaca: "Alpaca",
  treasury: "US Treasury",
  fed_h10: "Fed H.10",
  bls: "BLS",
  bea: "BEA",
  rss: "Official RSS",
  fear_greed: "Alternative.me Fear & Greed",
  deribit: "Deribit",
  deepseek: "DeepSeek",
  opencode_go: "OpenCode Go",
  openai_compatible: "OpenAI-compatible",
  ollama: "Ollama",
  vllm: "vLLM",
};

export function providerDisabledMarketError(provider: ProviderId): MarketProviderError {
  const label = MARKET_PROVIDER_LABELS[provider] ?? provider;
  return new MarketProviderError({
    code: PROVIDER_DISABLED_CODE,
    reason: PROVIDER_DISABLED_CODE,
    message: `${label} is disabled in Settings. Re-enable it to use this provider.`,
    retryable: false,
  });
}

function normalizeProviderError(error: unknown): MarketProviderError {
  if (error instanceof MarketProviderError) {
    return error;
  }
  if (error instanceof ProviderDataError) {
    return new MarketProviderError({
      code: "invalid_payload",
      reason: error.reason,
      message: error.message,
      retryable: error.retryable,
    });
  }
  return new MarketProviderError({
    code: "provider_http_error",
    reason: "unknown_error",
    message: "The market data provider failed unexpectedly.",
    retryable: false,
  });
}

function summarizeBars(snapshot: CanonicalBarSnapshot): SeriesSummary {
  const bars = snapshot.bars;
  const latest = bars[bars.length - 1];
  const earliest = bars[0];
  if (latest === undefined || earliest === undefined) {
    throw new Error("Validated bar snapshot unexpectedly has no bars");
  }
  let dayLow = latest.low;
  let dayHigh = latest.high;
  for (const bar of bars) {
    dayLow = minDecimalString(dayLow, bar.low);
    dayHigh = maxDecimalString(dayHigh, bar.high);
  }
  const price = latest.close;
  const hasChange = bars.length >= 2;
  const changeAbsolute = hasChange
    ? subtractDecimalStrings(price, earliest.close)
    : null;
  const changePercent = hasChange
    ? percentChangeDecimalString(earliest.close, price, 2)
    : null;
  return {
    price,
    asOfMs: latest.timestampMs,
    changeAbsolute,
    changePercent,
    dayLow,
    dayHigh,
    dayRangePositionPercent: rangePositionPercentDecimalString(
      dayLow,
      dayHigh,
      price,
      1,
    ),
    sparkline: bars.map((bar) => ({
      timestampMs: bar.timestampMs,
      close: bar.close,
    })),
  };
}

function gapTile(
  id: SnapshotTileId,
  gap: string,
  error: MarketSurfaceError | null,
): SnapshotTile {
  return {
    id,
    label: SNAPSHOT_TILE_LABELS[id],
    state: "gap",
    gap: truncateGap(gap),
    components: [],
    detail: null,
    source: null,
    sourceLabel: null,
    venue: null,
    delayTier: null,
    freshness: "missing",
    asOf: null,
    fetchedAt: null,
    staleAfterMs: null,
    error,
  };
}

function readyTile(
  id: SnapshotTileId,
  components: readonly SnapshotComponent[],
  detail: string | null,
  error: MarketSurfaceError | null,
): SnapshotTile {
  const primary = components[0];
  if (primary === undefined) {
    return gapTile(id, `${SNAPSHOT_TILE_LABELS[id]} has no validated data.`, error);
  }
  const asOfMs = Math.max(
    ...components.map((component) => Date.parse(component.asOf)),
  );
  const fetchedAtMs = Math.max(
    ...components.map((component) => Date.parse(component.fetchedAt)),
  );
  return {
    id,
    label: SNAPSHOT_TILE_LABELS[id],
    state: "ready",
    gap: null,
    components: [...components],
    detail: detail === null ? null : truncateGap(detail),
    source: primary.source,
    sourceLabel: primary.sourceLabel,
    venue: primary.venue,
    delayTier: primary.delayTier,
    freshness: worstFreshness(components.map((component) => component.freshness)),
    asOf: iso(asOfMs),
    fetchedAt: iso(fetchedAtMs),
    staleAfterMs: primary.staleAfterMs,
    error,
  };
}

function gapWatchlistItem(
  instrument: MarketInstrumentDefinition,
  gap: string,
  error: MarketSurfaceError | null,
): WatchlistItem {
  return {
    symbol: instrument.symbol,
    name: instrument.name,
    assetClass: instrument.assetClass,
    precision: instrument.precision,
    currency: instrument.currency,
    tickSize: instrument.tickSize,
    status: "gap",
    gap: truncateGap(gap),
    error,
    price: null,
    changeAbsolute: null,
    changePercent: null,
    dayRangeLow: null,
    dayRangeHigh: null,
    dayRangePositionPercent: null,
    sparkline: [],
    source: null,
    sourceLabel: null,
    venue: null,
    delayTier: null,
    freshness: "missing",
    asOf: null,
    fetchedAt: null,
    staleAfterMs: null,
    snapshotId: null,
  };
}

function gapMoverGroup(
  id: "crypto" | "us_large_caps",
  label: string,
  gap: string,
  error: MarketSurfaceError | null,
  universe: number,
): TopMoverGroup {
  return {
    id,
    label,
    state: "gap",
    gap: truncateGap(gap),
    items: [],
    covered: 0,
    universe,
    missingSymbols: [],
    detail: null,
    source: null,
    sourceLabel: null,
    venue: null,
    delayTier: null,
    freshness: "missing",
    asOf: null,
    fetchedAt: null,
    staleAfterMs: null,
    error,
  };
}

export type ChartHistoryLookup =
  | {
      readonly ok: true;
      readonly history: ChartHistoryResponse;
    }
  | {
      readonly ok: false;
      readonly error: MarketProviderError;
      readonly occurredAt: string;
    };

export type ChartInstrumentLookup =
  | {
      readonly ok: true;
      readonly instrument: MarketInstrumentDefinition;
    }
  | {
      readonly ok: false;
      readonly error: MarketProviderError;
      readonly occurredAt: string;
    };

export type ChartSymbolSearchLookup =
  | {
      readonly ok: true;
      readonly result: ChartSymbolSearchResponse;
    }
  | {
      readonly ok: false;
      readonly error: MarketProviderError;
      readonly occurredAt: string;
    };

export interface ChartHistoryRequestOptions {
  readonly rangePreset?: ChartRangePreset;
  readonly limit?: number;
}

export interface ChartLatestSnapshot {
  readonly snapshot: CanonicalBarSnapshot;
  readonly aggregation: ChartAggregationMetadata;
  readonly fetchedAtMs: number;
}

export class MarketDataService {
  readonly #clock: () => Date;
  readonly #logger: Logger;
  readonly #transport: ProviderTransport;
  readonly #vaultStore: SecretVaultStore;
  readonly #vaultKeyFile: string | undefined;
  readonly #readKeyFile: ((path: string) => string) | undefined;
  readonly #endpoints: MarketDataEndpoints;
  readonly #alpacaFeed: AlpacaFeed;
  readonly #controlStore: Pick<ControlStore, "isProviderDisabled"> | undefined;

  readonly #coinbaseCache = new Map<string, CachedResource<CanonicalBarSnapshot>>();
  readonly #coinbaseChartCache = new Map<
    string,
    CachedResource<CoinbaseChartHistoryResult>
  >();
  readonly #coinbaseProductsCache = new Map<
    string,
    CachedResource<readonly CoinbaseProduct[]>
  >();
  readonly #alpacaChartCache = new Map<
    string,
    CachedResource<AlpacaChartHistoryResult>
  >();
  readonly #alpacaSnapshotsCache = new Map<
    string,
    CachedResource<{
      readonly snapshots: ReadonlyMap<string, AlpacaValidatedSnapshot>;
      readonly missingSymbols: readonly string[];
    }>
  >();
  readonly #alpacaBarsCache = new Map<
    string,
    CachedResource<CanonicalBarSnapshot>
  >();
  readonly #treasuryCache = new Map<string, CachedResource<TreasuryYieldValue>>();
  readonly #fedH10Cache = new Map<string, CachedResource<FedH10BroadDollarValue>>();

  constructor(options: MarketDataServiceOptions) {
    this.#clock = options.clock;
    this.#logger = options.logger;
    this.#transport = options.transport;
    this.#vaultStore = options.vaultStore;
    this.#vaultKeyFile = options.vaultKeyFile;
    this.#readKeyFile = options.readKeyFile;
    this.#endpoints = {
      ...DEFAULT_MARKET_DATA_ENDPOINTS,
      ...(options.endpoints ?? {}),
    };
    this.#alpacaFeed = options.alpacaFeed ?? DEFAULT_ALPACA_FEED;
    this.#controlStore = options.controlStore;
  }

  async #isProviderDisabled(provider: ProviderId): Promise<boolean> {
    if (this.#controlStore === undefined) {
      return false;
    }
    return this.#controlStore.isProviderDisabled(provider);
  }

  async #loadCached<T>(
    cache: Map<string, CachedResource<T>>,
    key: string,
    provider: string,
    resource: string,
    fetcher: (fetchedAtMs: number) => Promise<T>,
  ): Promise<CachedLookup<T>> {
    const now = safeDate(this.#clock);
    const nowMs = now.getTime();
    const occurredAt = now.toISOString();
    if (await this.#isProviderDisabled(provider as ProviderId)) {
      return {
        ok: false,
        error: providerDisabledMarketError(provider as ProviderId),
        occurredAt,
      };
    }
    try {
      const value = await fetcher(nowMs);
      cache.set(key, { value, fetchedAtMs: nowMs });
      return {
        ok: true,
        value,
        fetchedAtMs: nowMs,
        refreshError: null,
        occurredAt,
      };
    } catch (error) {
      const normalized = normalizeProviderError(error);
      const cached = cache.get(key);
      this.#logger.warn(
        {
          service: "app",
          event: "marketdata.provider_error",
          provider,
          resource,
          code: normalized.code,
          reason: normalized.reason,
          retryable: normalized.retryable,
          hasCachedFallback: cached !== undefined,
        },
        "market data provider request failed",
      );
      if (cached !== undefined) {
        return {
          ok: true,
          value: cached.value,
          fetchedAtMs: cached.fetchedAtMs,
          refreshError: normalized,
          occurredAt,
        };
      }
      return { ok: false, error: normalized, occurredAt };
    }
  }

  async #readAlpaca(): Promise<
    | { readonly ok: true; readonly credentials: AlpacaCredentials }
    | {
        readonly ok: false;
        readonly error: MarketProviderError;
        readonly occurredAt: string;
      }
  > {
    const occurredAt = safeDate(this.#clock).toISOString();
    if (await this.#isProviderDisabled("alpaca")) {
      return {
        ok: false,
        error: providerDisabledMarketError("alpaca"),
        occurredAt,
      };
    }
    try {
      const credentials = await readAlpacaCredentials({
        vaultStore: this.#vaultStore,
        ...(this.#vaultKeyFile === undefined
          ? {}
          : { vaultKeyFile: this.#vaultKeyFile }),
        ...(this.#readKeyFile === undefined
          ? {}
          : { readKeyFile: this.#readKeyFile }),
      });
      return { ok: true, credentials };
    } catch (error) {
      const normalized = normalizeProviderError(error);
      this.#logger.warn(
        {
          service: "app",
          event: "marketdata.provider_unavailable",
          provider: "alpaca",
          code: normalized.code,
          reason: normalized.reason,
          retryable: normalized.retryable,
        },
        "Alpaca credentials are unavailable for market data",
      );
      return { ok: false, error: normalized, occurredAt };
    }
  }

  async #loadCoinbase(
    instrument: MarketInstrumentDefinition,
  ): Promise<CachedLookup<CanonicalBarSnapshot>> {
    return this.#loadCached(
      this.#coinbaseCache,
      instrument.symbol,
      "coinbase",
      `${instrument.symbol} candles`,
      (fetchedAtMs) =>
        fetchCoinbaseCandles({
          transport: this.#transport,
          baseUrl: this.#endpoints.coinbaseBaseUrl,
          instrument,
          fetchedAtMs,
        }),
    );
  }

  async #loadCoinbaseChartHistory(
    instrument: MarketInstrumentDefinition,
    timeframe: ChartHistoryTimeframe,
    rangePreset: ChartRangePreset,
    limit: number | undefined,
  ): Promise<CachedLookup<CoinbaseChartHistoryResult>> {
    const key = `${instrument.symbol}:${timeframe}:${rangePreset}:${
      limit === undefined ? "range" : String(limit)
    }`;
    return this.#loadCached(
      this.#coinbaseChartCache,
      key,
      "coinbase",
      `${instrument.symbol} ${timeframe} chart history`,
      (fetchedAtMs) =>
        fetchCoinbaseChartHistory({
          transport: this.#transport,
          baseUrl: this.#endpoints.coinbaseBaseUrl,
          instrument,
          timeframe,
          rangePreset,
          ...(limit === undefined ? {} : { limit }),
          fetchedAtMs,
        }),
    );
  }

  async #loadCoinbaseProducts(): Promise<
    CachedLookup<readonly CoinbaseProduct[]>
  > {
    return this.#loadCached(
      this.#coinbaseProductsCache,
      "usd",
      "coinbase",
      "products",
      () =>
        fetchCoinbaseProducts({
          transport: this.#transport,
          baseUrl: this.#endpoints.coinbaseBaseUrl,
        }),
    );
  }

  async #loadAlpacaSnapshots(): Promise<
    CachedLookup<{
      readonly snapshots: ReadonlyMap<string, AlpacaValidatedSnapshot>;
      readonly missingSymbols: readonly string[];
    }>
  > {
    const credentials = await this.#readAlpaca();
    if (!credentials.ok) {
      return credentials;
    }
    const instruments = [...usIndexProxyInstruments(), ...usLargeCapInstruments()];
    return this.#loadCached(
      this.#alpacaSnapshotsCache,
      "all",
      "alpaca",
      "US snapshots",
      (fetchedAtMs) =>
        fetchAlpacaSnapshots({
          transport: this.#transport,
          baseUrl: this.#endpoints.alpacaBaseUrl,
          credentials: credentials.credentials,
          instruments,
          fetchedAtMs,
          feed: this.#alpacaFeed,
        }),
    );
  }

  async #loadAlpacaBars(
    instrument: MarketInstrumentDefinition,
    timeframe: "1h" | "1d",
    limit: number,
  ): Promise<CachedLookup<CanonicalBarSnapshot>> {
    const credentials = await this.#readAlpaca();
    if (!credentials.ok) {
      return credentials;
    }
    const key = `${instrument.symbol}:${timeframe}:${String(limit)}`;
    return this.#loadCached(
      this.#alpacaBarsCache,
      key,
      "alpaca",
      `${instrument.symbol} ${timeframe} bars`,
      (fetchedAtMs) =>
        fetchAlpacaBars({
          transport: this.#transport,
          baseUrl: this.#endpoints.alpacaBaseUrl,
          credentials: credentials.credentials,
          instrument,
          timeframe,
          limit,
          fetchedAtMs,
          feed: this.#alpacaFeed,
        }),
    );
  }

  async #loadAlpacaChartHistory(
    instrument: MarketInstrumentDefinition,
    timeframe: ChartHistoryTimeframe,
    rangePreset: ChartRangePreset,
    limit: number | undefined,
  ): Promise<CachedLookup<AlpacaChartHistoryResult>> {
    const credentials = await this.#readAlpaca();
    if (!credentials.ok) {
      return credentials;
    }
    const key = `${instrument.symbol}:${timeframe}:${rangePreset}:${
      limit === undefined ? "range" : String(limit)
    }`;
    return this.#loadCached(
      this.#alpacaChartCache,
      key,
      "alpaca",
      `${instrument.symbol} ${timeframe} chart history`,
      (fetchedAtMs) =>
        fetchAlpacaChartHistory({
          transport: this.#transport,
          baseUrl: this.#endpoints.alpacaBaseUrl,
          credentials: credentials.credentials,
          instrument,
          timeframe,
          rangePreset,
          ...(limit === undefined ? {} : { limit }),
          fetchedAtMs,
          feed: this.#alpacaFeed,
        }),
    );
  }

  async #loadTreasury10Y(): Promise<CachedLookup<TreasuryYieldValue>> {
    return this.#loadCached(
      this.#treasuryCache,
      "10y",
      "treasury",
      "10-year yield",
      (fetchedAtMs) =>
        fetchTreasuryYield10Y({
          transport: this.#transport,
          baseUrl: this.#endpoints.treasuryYieldBaseUrl,
          fetchedAtMs,
        }),
    );
  }

  async #loadFedH10(): Promise<CachedLookup<FedH10BroadDollarValue>> {
    return this.#loadCached(
      this.#fedH10Cache,
      "broad",
      "fed_h10",
      "broad dollar index",
      () =>
        fetchFedH10BroadDollar({
          transport: this.#transport,
          baseUrl: this.#endpoints.fedH10BaseUrl,
        }),
    );
  }

  #assessment(
    asOfMs: number,
    staleAfterMs: number,
    delayTier: MarketInstrumentDefinition["delayTier"],
    providerError: boolean,
  ): FreshnessAssessment {
    const now = safeDate(this.#clock);
    return evaluateFreshness({
      asOfMs,
      nowMs: now.getTime(),
      staleAfterMs,
      delayTier,
      providerError,
    });
  }

  #seriesComponent(
    instrument: MarketInstrumentDefinition,
    snapshot: CanonicalBarSnapshot,
    fetchedAtMs: number,
    refreshError: MarketProviderError | null,
  ): {
    readonly component: SnapshotComponent;
    readonly summary: SeriesSummary;
    readonly assessment: FreshnessAssessment;
  } {
    const summary = summarizeBars(snapshot);
    const staleAfterMs = staleAfterMsForBar(snapshot.source, snapshot.timeframe);
    const assessment = this.#assessment(
      summary.asOfMs,
      staleAfterMs,
      snapshot.delayTier,
      refreshError !== null,
    );
    return {
      summary,
      assessment,
      component: {
        symbol: instrument.symbol,
        label: instrument.name,
        raw: summary.price,
        precision: instrument.precision,
        unit: "USD",
        currency: instrument.currency,
        changeAbsolute: summary.changeAbsolute,
        changePercent: summary.changePercent,
        source: snapshot.source,
        sourceLabel: instrument.sourceLabel,
        venue: snapshot.venue,
        delayTier: snapshot.delayTier,
        freshness: assessment.state,
        asOf: iso(summary.asOfMs),
        fetchedAt: iso(fetchedAtMs),
        staleAfterMs,
        snapshotId: snapshot.snapshotId,
      },
    };
  }

  #seriesWatchlistItem(
    instrument: MarketInstrumentDefinition,
    snapshot: CanonicalBarSnapshot,
    fetchedAtMs: number,
    refreshError: MarketProviderError | null,
    occurredAt: string,
  ): WatchlistItem {
    const { summary, assessment } = this.#seriesComponent(
      instrument,
      snapshot,
      fetchedAtMs,
      refreshError,
    );
    return {
      symbol: instrument.symbol,
      name: instrument.name,
      assetClass: instrument.assetClass,
      precision: instrument.precision,
      currency: instrument.currency,
      tickSize: instrument.tickSize,
      status: "ready",
      gap: null,
      error:
        refreshError === null
          ? null
          : toMarketSurfaceError(refreshError, occurredAt),
      price: summary.price,
      changeAbsolute: summary.changeAbsolute,
      changePercent: summary.changePercent,
      dayRangeLow: summary.dayLow,
      dayRangeHigh: summary.dayHigh,
      dayRangePositionPercent: summary.dayRangePositionPercent,
      sparkline: summary.sparkline.map((point) => ({
        timestamp: iso(point.timestampMs),
        close: point.close,
      })),
      source: snapshot.source,
      sourceLabel: instrument.sourceLabel,
      venue: snapshot.venue,
      delayTier: snapshot.delayTier,
      freshness: assessment.state,
      asOf: iso(summary.asOfMs),
      fetchedAt: iso(fetchedAtMs),
      staleAfterMs: staleAfterMsForBar(snapshot.source, snapshot.timeframe),
      snapshotId: snapshot.snapshotId,
    };
  }

  #alpacaSnapshotComponent(
    snapshot: AlpacaValidatedSnapshot,
    fetchedAtMs: number,
    refreshError: MarketProviderError | null,
  ): SnapshotComponent {
    const staleAfterMs = staleAfterMsForQuote(snapshot.quote.source);
    const assessment = this.#assessment(
      snapshot.asOfMs,
      staleAfterMs,
      snapshot.instrument.delayTier,
      refreshError !== null,
    );
    return {
      symbol: snapshot.instrument.symbol,
      label: snapshot.instrument.name,
      raw: snapshot.quote.price,
      precision: snapshot.instrument.precision,
      unit: "USD",
      currency: snapshot.instrument.currency,
      changeAbsolute: snapshot.changeAbsolute,
      changePercent: snapshot.changePercent,
      source: snapshot.quote.source,
      sourceLabel: snapshot.instrument.sourceLabel,
      venue: snapshot.quote.venue,
      delayTier: snapshot.instrument.delayTier,
      freshness: assessment.state,
      asOf: iso(snapshot.asOfMs),
      fetchedAt: iso(fetchedAtMs),
      staleAfterMs,
      snapshotId: snapshot.snapshotId,
    };
  }

  async #buildUsIndicesTile(): Promise<SnapshotTile> {
    const lookup = await this.#loadAlpacaSnapshots();
    if (!lookup.ok) {
      return gapTile(
        "us_indices",
        `Alpaca US index data unavailable: ${lookup.error.message}`,
        toMarketSurfaceError(lookup.error, lookup.occurredAt),
      );
    }
    const instruments = usIndexProxyInstruments();
    const components: SnapshotComponent[] = [];
    const missing: string[] = [];
    const error =
      lookup.refreshError === null
        ? null
        : toMarketSurfaceError(lookup.refreshError, lookup.occurredAt);
    for (const instrument of instruments) {
      const snapshot = lookup.value.snapshots.get(instrument.symbol);
      if (snapshot === undefined) {
        missing.push(instrument.symbol);
        continue;
      }
      components.push(
        this.#alpacaSnapshotComponent(
          snapshot,
          lookup.fetchedAtMs,
          lookup.refreshError,
        ),
      );
    }
    if (components.length === 0) {
      return gapTile(
        "us_indices",
        "Alpaca returned no validated US index proxy snapshots (SPY, QQQ, DIA); no values are shown.",
        error,
      );
    }
    return readyTile(
      "us_indices",
      components,
      missing.length > 0
        ? `Partial coverage: missing ${missing.join(", ")}.`
        : "SPY, QQQ and DIA 1D change vs previous close.",
      error,
    );
  }

  async #buildCryptoMajorsTile(): Promise<SnapshotTile> {
    const instruments = cryptoMajorInstruments();
    const lookups = await Promise.all(
      instruments.map((instrument) => this.#loadCoinbase(instrument)),
    );
    const components: SnapshotComponent[] = [];
    const missing: string[] = [];
    let firstError: MarketSurfaceError | null = null;
    for (const [index, lookup] of lookups.entries()) {
      const instrument = instruments[index];
      if (instrument === undefined) {
        continue;
      }
      if (!lookup.ok) {
        missing.push(instrument.symbol);
        if (firstError === null) {
          firstError = toMarketSurfaceError(lookup.error, lookup.occurredAt);
        }
        continue;
      }
      if (lookup.refreshError !== null && firstError === null) {
        firstError = toMarketSurfaceError(
          lookup.refreshError,
          lookup.occurredAt,
        );
      }
      components.push(
        this.#seriesComponent(
          instrument,
          lookup.value,
          lookup.fetchedAtMs,
          lookup.refreshError,
        ).component,
      );
    }
    if (components.length === 0) {
      return gapTile(
        "crypto_majors",
        `Coinbase crypto major candles unavailable: ${
          firstError?.message ?? "no validated candles returned."
        }`,
        firstError,
      );
    }
    return readyTile(
      "crypto_majors",
      components,
      missing.length > 0
        ? `Partial coverage: missing ${missing.join(", ")}.`
        : "24h change, day range and sparkline from validated hourly Coinbase candles.",
      firstError,
    );
  }

  async #buildUs10yTile(): Promise<SnapshotTile> {
    const lookup = await this.#loadTreasury10Y();
    if (!lookup.ok) {
      return gapTile(
        "us_10y",
        `US 10Y yield unavailable: ${lookup.error.message}`,
        toMarketSurfaceError(lookup.error, lookup.occurredAt),
      );
    }
    const value = lookup.value;
    const staleAfterMs = staleAfterMsForBar("treasury", "1d");
    const assessment = this.#assessment(
      value.asOfMs,
      staleAfterMs,
      "eod",
      lookup.refreshError !== null,
    );
    const component: SnapshotComponent = {
      symbol: "US10Y",
      label: "US 10Y Treasury yield",
      raw: value.raw,
      precision: 2,
      unit: "percent",
      currency: "USD",
      changeAbsolute: null,
      changePercent: null,
      source: "treasury",
      sourceLabel: "US Treasury",
      venue: "US Treasury",
      delayTier: "eod",
      freshness: assessment.state,
      asOf: iso(value.asOfMs),
      fetchedAt: iso(lookup.fetchedAtMs),
      staleAfterMs,
      snapshotId: value.snapshotId,
    };
    return readyTile(
      "us_10y",
      [component],
      `US Treasury Daily Treasury Par Yield Curve · record date ${value.recordDate}.`,
      lookup.refreshError === null
        ? null
        : toMarketSurfaceError(lookup.refreshError, lookup.occurredAt),
    );
  }

  async #buildDxyProxyTile(): Promise<SnapshotTile> {
    const lookup = await this.#loadFedH10();
    if (!lookup.ok) {
      return gapTile(
        "dxy_proxy",
        `DXY proxy unavailable: ${lookup.error.message}`,
        toMarketSurfaceError(lookup.error, lookup.occurredAt),
      );
    }
    const value = lookup.value;
    const staleAfterMs = staleAfterMsForBar("fed_h10", "1d");
    const assessment = this.#assessment(
      value.asOfMs,
      staleAfterMs,
      "eod",
      lookup.refreshError !== null,
    );
    const component: SnapshotComponent = {
      symbol: "DXY_PROXY",
      label: "Broad dollar index",
      raw: value.raw,
      precision: 2,
      unit: "index",
      currency: "USD",
      changeAbsolute: null,
      changePercent: null,
      source: "fed_h10",
      sourceLabel: "Federal Reserve H.10",
      venue: "Federal Reserve",
      delayTier: "eod",
      freshness: assessment.state,
      asOf: iso(value.asOfMs),
      fetchedAt: iso(lookup.fetchedAtMs),
      staleAfterMs,
      snapshotId: value.snapshotId,
    };
    return readyTile(
      "dxy_proxy",
      [component],
      `Federal Reserve H.10 ${value.seriesLabel} · record date ${value.recordDate}.`,
      lookup.refreshError === null
        ? null
        : toMarketSurfaceError(lookup.refreshError, lookup.occurredAt),
    );
  }

  async #buildRealizedVolatilityTile(): Promise<SnapshotTile> {
    const spy = usIndexProxyInstruments().find(
      (instrument) => instrument.symbol === "SPY",
    );
    if (spy === undefined) {
      return gapTile(
        "realized_volatility",
        "Realized volatility unavailable: SPY index proxy metadata is missing.",
        null,
      );
    }
    const lookup = await this.#loadAlpacaBars(spy, "1d", 21);
    if (!lookup.ok) {
      return gapTile(
        "realized_volatility",
        `Realized volatility unavailable: ${lookup.error.message}`,
        toMarketSurfaceError(lookup.error, lookup.occurredAt),
      );
    }
    const snapshot = lookup.value;
    const closes = snapshot.bars.map((bar) => bar.close);
    const raw = realizedVolatilityPercent(closes, {
      periodsPerYear: 252,
      precision: 2,
    });
    if (raw === null) {
      return gapTile(
        "realized_volatility",
        "Realized volatility unavailable: at least 3 validated daily closes are required.",
        lookup.refreshError === null
          ? null
          : toMarketSurfaceError(lookup.refreshError, lookup.occurredAt),
      );
    }
    const lastBar = snapshot.bars[snapshot.bars.length - 1];
    if (lastBar === undefined) {
      return gapTile(
        "realized_volatility",
        "Realized volatility unavailable: Alpaca returned no validated daily bars.",
        lookup.refreshError === null
          ? null
          : toMarketSurfaceError(lookup.refreshError, lookup.occurredAt),
      );
    }
    const staleAfterMs = staleAfterMsForBar(snapshot.source, "1d");
    const assessment = this.#assessment(
      lastBar.timestampMs,
      staleAfterMs,
      "eod",
      lookup.refreshError !== null,
    );
    const identity = createSnapshotIdentity({
      kind: "realized_volatility" as const,
      inputSnapshotId: snapshot.snapshotId,
      periodsPerYear: 252,
      raw,
    });
    const component: SnapshotComponent = {
      symbol: "SPY_RV",
      label: "SPY 20D realized volatility",
      raw,
      precision: 2,
      unit: "percent",
      currency: "USD",
      changeAbsolute: null,
      changePercent: null,
      source: snapshot.source,
      sourceLabel: spy.sourceLabel,
      venue: snapshot.venue,
      delayTier: "eod",
      freshness: assessment.state,
      asOf: iso(lastBar.timestampMs),
      fetchedAt: iso(lookup.fetchedAtMs),
      staleAfterMs,
      snapshotId: identity.snapshotId,
    };
    return readyTile(
      "realized_volatility",
      [component],
      `Annualized sample standard deviation of daily log returns from ${snapshot.bars.length} validated SPY daily bars (252 trading days).`,
      lookup.refreshError === null
        ? null
        : toMarketSurfaceError(lookup.refreshError, lookup.occurredAt),
    );
  }

  async #buildBreadthTile(): Promise<SnapshotTile> {
    const lookup = await this.#loadAlpacaSnapshots();
    if (!lookup.ok) {
      return gapTile(
        "breadth",
        `Market breadth unavailable: ${lookup.error.message}`,
        toMarketSurfaceError(lookup.error, lookup.occurredAt),
      );
    }
    const instruments = usLargeCapInstruments();
    const snapshots: AlpacaValidatedSnapshot[] = [];
    for (const instrument of instruments) {
      const snapshot = lookup.value.snapshots.get(instrument.symbol);
      if (snapshot !== undefined) {
        snapshots.push(snapshot);
      }
    }
    const covered = snapshots.length;
    if (covered === 0) {
      return gapTile(
        "breadth",
        "Alpaca returned no validated US large-cap snapshots for breadth; no value is shown.",
        lookup.refreshError === null
          ? null
          : toMarketSurfaceError(lookup.refreshError, lookup.occurredAt),
      );
    }
    let advancers = 0;
    let decliners = 0;
    let unchanged = 0;
    let asOfMs = 0;
    for (const snapshot of snapshots) {
      const direction = compareDecimalStrings(snapshot.changeAbsolute, "0");
      if (direction > 0) {
        advancers += 1;
      } else if (direction < 0) {
        decliners += 1;
      } else {
        unchanged += 1;
      }
      asOfMs = Math.max(asOfMs, snapshot.asOfMs);
    }
    const raw = ratioPercentDecimalString(advancers, covered, 2);
    if (raw === null) {
      return gapTile(
        "breadth",
        "Market breadth unavailable: no positive validated symbol count.",
        null,
      );
    }
    const staleAfterMs = staleAfterMsForQuote("alpaca");
    const assessment = this.#assessment(
      asOfMs,
      staleAfterMs,
      "real-time",
      lookup.refreshError !== null,
    );
    const identity = createSnapshotIdentity({
      kind: "breadth" as const,
      scope: "us_large_caps",
      universe: instruments.length,
      covered,
      advancers,
      decliners,
      unchanged,
      raw,
    });
    const detail = `${advancers} advancing / ${decliners} declining / ${unchanged} unchanged of ${instruments.length} US large caps${
      covered < instruments.length ? ` (${covered} validated)` : ""
    }.`;
    const component: SnapshotComponent = {
      symbol: "US_LARGE_CAP_BREADTH",
      label: "US large-cap breadth",
      raw,
      precision: 2,
      unit: "percent",
      currency: "USD",
      changeAbsolute: null,
      changePercent: null,
      source: "alpaca",
      sourceLabel: "Alpaca",
      venue: "Alpaca",
      delayTier: "real-time",
      freshness: assessment.state,
      asOf: iso(asOfMs),
      fetchedAt: iso(lookup.fetchedAtMs),
      staleAfterMs,
      snapshotId: identity.snapshotId,
    };
    return readyTile(
      "breadth",
      [component],
      detail,
      lookup.refreshError === null
        ? null
        : toMarketSurfaceError(lookup.refreshError, lookup.occurredAt),
    );
  }

  async getSnapshot(): Promise<MarketSnapshotResponse> {
    const tiles = await Promise.all([
      this.#buildUsIndicesTile(),
      this.#buildCryptoMajorsTile(),
      this.#buildUs10yTile(),
      this.#buildDxyProxyTile(),
      this.#buildRealizedVolatilityTile(),
      this.#buildBreadthTile(),
    ]);
    return marketSnapshotResponseSchema.parse({
      generatedAt: safeDate(this.#clock).toISOString(),
      tiles,
    });
  }

  async resolveChartInstrument(
    rawSymbol: string,
  ): Promise<ChartInstrumentLookup> {
    const occurredAt = safeDate(this.#clock).toISOString();
    const symbol = normalizeCatalogSymbol(rawSymbol);
    if (symbol === null) {
      return {
        ok: false,
        occurredAt,
        error: new MarketProviderError({
          code: "invalid_payload",
          reason: "unsupported_symbol",
          message: "The requested symbol is not a valid market symbol.",
          retryable: false,
        }),
      };
    }
    const catalog = catalogInstrumentFor(symbol);
    if (catalog !== null) {
      return { ok: true, instrument: catalog };
    }
    if (!symbol.includes("-")) {
      return {
        ok: false,
        occurredAt,
        error: new MarketProviderError({
          code: "invalid_payload",
          reason: "unsupported_symbol",
          message:
            "Chart history is only available for validated catalog US equities/ETFs and Coinbase USD spot products.",
          retryable: false,
        }),
      };
    }
    const lookup = await this.#loadCoinbaseProducts();
    if (!lookup.ok) {
      return { ok: false, error: lookup.error, occurredAt: lookup.occurredAt };
    }
    const product = lookup.value.find((entry) => entry.symbol === symbol);
    const instrument =
      product === undefined ? null : coinbaseProductToInstrument(product);
    if (instrument === null) {
      return {
        ok: false,
        occurredAt: lookup.occurredAt,
        error: new MarketProviderError({
          code: "invalid_payload",
          reason: "unsupported_symbol",
          message: `Coinbase product ${symbol} is not available for USD spot charting.`,
          retryable: false,
        }),
      };
    }
    return { ok: true, instrument };
  }

  async searchChartSymbols(
    rawQuery: string,
    limit: number,
  ): Promise<ChartSymbolSearchLookup> {
    const nowMs = safeDate(this.#clock).getTime();
    const occurredAt = iso(nowMs);
    const query = rawQuery.trim().slice(0, 64);
    const normalizedQuery = query.toUpperCase();
    const lowerQuery = query.toLowerCase();

    const coinbaseLookup = await this.#loadCoinbaseProducts();
    let alpacaError: MarketProviderError | null = null;
    if (await this.#isProviderDisabled("alpaca")) {
      alpacaError = providerDisabledMarketError("alpaca");
    } else {
      try {
        await readAlpacaCredentials({
          vaultStore: this.#vaultStore,
          ...(this.#vaultKeyFile === undefined
            ? {}
            : { vaultKeyFile: this.#vaultKeyFile }),
          ...(this.#readKeyFile === undefined
            ? {}
            : { readKeyFile: this.#readKeyFile }),
        });
      } catch (error) {
        alpacaError = normalizeProviderError(error);
      }
    }

    const candidates: ChartSymbol[] = [];
    const coinbasePriority = new Map<string, number>(
      ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD"].map((symbol, index) => [
        symbol,
        index,
      ]),
    );
    if (coinbaseLookup.ok) {
      for (const product of coinbaseLookup.value) {
        const instrument = coinbaseProductToInstrument(product);
        if (instrument === null) {
          continue;
        }
        candidates.push({
          symbol: instrument.symbol,
          name: product.name,
          base: product.base,
          quote: product.quote,
          assetClass: "crypto",
          precision: instrument.precision,
          currency: instrument.currency,
          tickSize: instrument.tickSize,
          source: "coinbase",
          venue: instrument.venue,
          delayTier: instrument.delayTier,
          supportedTimeframes: [
            ...chartTimeframesForSource("coinbase"),
          ],
          tradable: true,
        });
      }
    }
    for (const instrument of alpacaMarketInstruments()) {
      candidates.push({
        symbol: instrument.symbol,
        name: instrument.name,
        base: instrument.base,
        quote: "USD",
        assetClass: instrument.assetClass,
        precision: instrument.precision,
        currency: instrument.currency,
        tickSize: instrument.tickSize,
        source: "alpaca",
        venue: instrument.venue,
        delayTier: instrument.delayTier,
        supportedTimeframes: [...chartTimeframesForSource("alpaca")],
        tradable: true,
      });
    }

    const searchableText = (entry: ChartSymbol): string =>
      [
        entry.symbol,
        entry.name,
        entry.base,
        entry.venue,
        entry.assetClass,
        entry.assetClass.replace("_", " "),
      ]
        .join(" ")
        .toLowerCase();
    const matches =
      lowerQuery.length === 0
        ? candidates
        : candidates.filter((entry) =>
            searchableText(entry).includes(lowerQuery),
          );
    const score = (entry: ChartSymbol): number => {
      if (entry.symbol === normalizedQuery) {
        return 0;
      }
      if (
        entry.symbol.startsWith(normalizedQuery) ||
        entry.base === normalizedQuery
      ) {
        return 1;
      }
      if (entry.base.startsWith(normalizedQuery)) {
        return 2;
      }
      if (entry.name.toLowerCase().startsWith(lowerQuery)) {
        return 3;
      }
      return 4;
    };
    const priority = (entry: ChartSymbol): number => {
      if (entry.source === "coinbase") {
        return coinbasePriority.get(entry.symbol) ?? 100;
      }
      return 200;
    };
    const ranked = [...matches].sort((left, right) => {
      const byScore = score(left) - score(right);
      if (byScore !== 0) {
        return byScore;
      }
      const byPriority = priority(left) - priority(right);
      if (byPriority !== 0) {
        return byPriority;
      }
      return left.symbol.localeCompare(right.symbol);
    });
    if (!coinbaseLookup.ok && ranked.length === 0) {
      return {
        ok: false,
        error: coinbaseLookup.error,
        occurredAt: coinbaseLookup.occurredAt,
      };
    }
    const selected = ranked.slice(0, limit);
    const coinbaseProvider: ChartSymbolProviderStatus = coinbaseLookup.ok
      ? {
          id: "coinbase",
          venue: "Coinbase",
          state:
            coinbaseLookup.refreshError === null ? "ready" : "gap",
          error:
            coinbaseLookup.refreshError === null
              ? null
              : toMarketSurfaceError(
                  coinbaseLookup.refreshError,
                  coinbaseLookup.occurredAt,
                ),
        }
      : {
          id: "coinbase",
          venue: "Coinbase",
          state: "gap",
          error: toMarketSurfaceError(
            coinbaseLookup.error,
            coinbaseLookup.occurredAt,
          ),
        };
    const alpacaProvider: ChartSymbolProviderStatus =
      alpacaError === null
        ? { id: "alpaca", venue: "Alpaca", state: "ready", error: null }
        : {
            id: "alpaca",
            venue: "Alpaca",
            state: "gap",
            error: toMarketSurfaceError(alpacaError, occurredAt),
          };
    const hasCoinbase = selected.some((entry) => entry.source === "coinbase");
    const hasAlpaca = selected.some((entry) => entry.source === "alpaca");
    const source: ChartSymbolSearchResponse["source"] =
      hasCoinbase && hasAlpaca
        ? "mixed"
        : hasAlpaca
          ? "alpaca"
          : "coinbase";
    const venue =
      source === "mixed"
        ? "Multiple venues"
        : source === "alpaca"
          ? "Alpaca"
          : "Coinbase";
    const error =
      coinbaseLookup.ok && coinbaseLookup.refreshError === null
        ? null
        : coinbaseLookup.ok
          ? toMarketSurfaceError(
              coinbaseLookup.refreshError,
              coinbaseLookup.occurredAt,
            )
          : toMarketSurfaceError(
              coinbaseLookup.error,
              coinbaseLookup.occurredAt,
            );
    const fetchedAt =
      selected.length === 0
        ? null
        : iso(Math.max(nowMs, coinbaseLookup.ok ? coinbaseLookup.fetchedAtMs : 0));
    const result = chartSymbolSearchResponseSchema.parse({
      query,
      source,
      venue,
      fetchedAt,
      symbols: selected,
      providers: [coinbaseProvider, alpacaProvider],
      truncated: ranked.length > selected.length,
      error,
    });
    return { ok: true, result };
  }

  chartAggregationMetadata(
    instrument: MarketInstrumentDefinition,
    timeframe: ChartHistoryTimeframe,
  ): ChartAggregationMetadata {
    if (instrument.source === "alpaca") {
      return alpacaChartAggregationMetadata(timeframe, this.#alpacaFeed);
    }
    return coinbaseAggregationMetadata(timeframe);
  }

  #buildChartHistoryResponse(
    instrument: MarketInstrumentDefinition,
    timeframe: ChartHistoryTimeframe,
    result: Pick<
      CoinbaseChartHistoryResult | AlpacaChartHistoryResult,
      "snapshot" | "rangePreset" | "requestedBars" | "truncated" | "aggregation"
    >,
    fetchedAtMs: number,
    refreshError: MarketProviderError | null,
    occurredAt: string,
    sourceLabel: string,
  ): ChartHistoryLookup {
    const snapshot = result.snapshot;
    if (snapshot.symbol !== instrument.symbol || snapshot.timeframe !== timeframe) {
      return {
        ok: false,
        occurredAt,
        error: new MarketProviderError({
          code: "invalid_payload",
          reason: "timeframe_mismatch",
          message: "The provider returned a different chart series than requested.",
          retryable: false,
        }),
      };
    }
    const generatedAt = safeDate(this.#clock).toISOString();
    const staleAfterMs = staleAfterMsForBar(snapshot.source, snapshot.timeframe);
    const error =
      refreshError === null
        ? null
        : toMarketSurfaceError(refreshError, occurredAt);
    const first = snapshot.bars[0];
    const latest = snapshot.bars[snapshot.bars.length - 1];
    const coverage = {
      rangePreset: result.rangePreset,
      requestedBars: result.requestedBars,
      returnedBars: snapshot.bars.length,
      truncated: result.truncated,
      earliestTimestampMs: first?.timestampMs ?? null,
      latestTimestampMs: latest?.timestampMs ?? null,
    };
    if (snapshot.bars.length === 0 || latest === undefined) {
      const empty: ChartHistoryResponse = chartHistoryResponseSchema.parse({
        status: "empty",
        generatedAt,
        symbol: instrument.symbol,
        name: instrument.name,
        assetClass: instrument.assetClass,
        precision: instrument.precision,
        currency: instrument.currency,
        tickSize: instrument.tickSize,
        timeframe: snapshot.timeframe,
        aggregation: result.aggregation,
        coverage: { ...coverage, returnedBars: 0, earliestTimestampMs: null, latestTimestampMs: null },
        source: snapshot.source,
        sourceLabel,
        venue: snapshot.venue,
        delayTier: snapshot.delayTier,
        freshness: "missing",
        asOf: null,
        fetchedAt: null,
        staleAfterMs,
        snapshotId: null,
        snapshotHash: null,
        dataOrigin: snapshot.dataOrigin,
        demoLabel: snapshot.demoLabel,
        bars: [],
        error,
      });
      return { ok: true, history: empty };
    }
    const bars = snapshot.bars.map((bar) => ({
      timestampMs: bar.timestampMs,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
    }));
    const assessment = this.#assessment(
      latest.timestampMs,
      staleAfterMs,
      snapshot.delayTier,
      refreshError !== null,
    );
    const history = chartHistoryResponseSchema.parse({
      status: "ready",
      generatedAt,
      symbol: instrument.symbol,
      name: instrument.name,
      assetClass: instrument.assetClass,
      precision: instrument.precision,
      currency: instrument.currency,
      tickSize: instrument.tickSize,
      timeframe: snapshot.timeframe,
      aggregation: result.aggregation,
      coverage,
      source: snapshot.source,
      sourceLabel,
      venue: snapshot.venue,
      delayTier: snapshot.delayTier,
      freshness: assessment.state,
      asOf: iso(latest.timestampMs),
      fetchedAt: iso(fetchedAtMs),
      staleAfterMs,
      snapshotId: snapshot.snapshotId,
      snapshotHash: snapshot.snapshotHash,
      dataOrigin: snapshot.dataOrigin,
      demoLabel: snapshot.demoLabel,
      bars,
      error,
    });
    return { ok: true, history };
  }

  async getChartHistory(
    instrument: MarketInstrumentDefinition,
    timeframe: ChartHistoryTimeframe,
    options: ChartHistoryRequestOptions = {},
  ): Promise<ChartHistoryLookup> {
    const occurredAt = safeDate(this.#clock).toISOString();
    if (!isChartHistoryTimeframe(timeframe)) {
      return {
        ok: false,
        occurredAt,
        error: new MarketProviderError({
          code: "unsupported_timeframe",
          reason: "unsupported_timeframe",
          message: "The requested chart history timeframe is not supported.",
          retryable: false,
        }),
      };
    }
    const rangePreset = options.rangePreset ?? DEFAULT_CHART_RANGE_PRESET;
    if (!isChartRangePreset(rangePreset)) {
      return {
        ok: false,
        occurredAt,
        error: new MarketProviderError({
          code: "unsupported_range",
          reason: "unsupported_range",
          message: "The requested chart range preset is not supported.",
          retryable: false,
        }),
      };
    }
    if (
      options.limit !== undefined &&
      (!Number.isInteger(options.limit) ||
        options.limit < 1 ||
        options.limit > MAX_CHART_HISTORY_BARS)
    ) {
      return {
        ok: false,
        occurredAt,
        error: new MarketProviderError({
          code: "invalid_payload",
          reason: "invalid_limit",
          message: `Chart history limit must be an integer between 1 and ${String(MAX_CHART_HISTORY_BARS)}.`,
          retryable: false,
        }),
      };
    }
    if (instrument.source === "alpaca") {
      if (!isAlpacaChartTimeframe(timeframe)) {
        return {
          ok: false,
          occurredAt,
          error: new MarketProviderError({
            code: "unsupported_timeframe",
            reason: "unsupported_timeframe",
            message: `Alpaca US equity and ETF charts support ${ALPACA_CHART_TIMEFRAMES.join(", ")} timeframes; ${timeframe} is not available for ${instrument.symbol}.`,
            retryable: false,
          }),
        };
      }
      const lookup = await this.#loadAlpacaChartHistory(
        instrument,
        timeframe,
        rangePreset,
        options.limit,
      );
      if (!lookup.ok) {
        return {
          ok: false,
          error: lookup.error,
          occurredAt: lookup.occurredAt,
        };
      }
      return this.#buildChartHistoryResponse(
        instrument,
        timeframe,
        lookup.value,
        lookup.fetchedAtMs,
        lookup.refreshError,
        lookup.occurredAt,
        alpacaFeedLabel(this.#alpacaFeed),
      );
    }
    if (instrument.source !== "coinbase") {
      return {
        ok: false,
        occurredAt,
        error: new MarketProviderError({
          code: "invalid_payload",
          reason: "unsupported_symbol",
          message: "The requested chart history provider is not supported.",
          retryable: false,
        }),
      };
    }
    const lookup = await this.#loadCoinbaseChartHistory(
      instrument,
      timeframe,
      rangePreset,
      options.limit,
    );
    if (!lookup.ok) {
      return {
        ok: false,
        error: lookup.error,
        occurredAt: lookup.occurredAt,
      };
    }
    return this.#buildChartHistoryResponse(
      instrument,
      timeframe,
      lookup.value,
      lookup.fetchedAtMs,
      lookup.refreshError,
      lookup.occurredAt,
      instrument.sourceLabel,
    );
  }

  async getChartLatestSnapshot(
    instrument: MarketInstrumentDefinition,
    timeframe: ChartHistoryTimeframe,
    options: { readonly endMs?: number } = {},
  ): Promise<ChartLatestSnapshot> {
    if (!isChartHistoryTimeframe(timeframe)) {
      throw new MarketProviderError({
        code: "unsupported_timeframe",
        reason: "unsupported_timeframe",
        message: "The requested chart stream timeframe is not supported.",
        retryable: false,
      });
    }
    const fetchedAtMs = safeDate(this.#clock).getTime();
    if (await this.#isProviderDisabled(instrument.source)) {
      throw providerDisabledMarketError(instrument.source);
    }
    try {
      if (instrument.source === "alpaca") {
        if (!isAlpacaChartTimeframe(timeframe)) {
          throw new MarketProviderError({
            code: "unsupported_timeframe",
            reason: "unsupported_timeframe",
            message: `Alpaca US equity and ETF charts support ${ALPACA_CHART_TIMEFRAMES.join(", ")} timeframes; ${timeframe} is not available for ${instrument.symbol}.`,
            retryable: false,
          });
        }
        const credentials = await this.#readAlpaca();
        if (!credentials.ok) {
          throw credentials.error;
        }
        const result = await fetchAlpacaChartHistory({
          transport: this.#transport,
          baseUrl: this.#endpoints.alpacaBaseUrl,
          credentials: credentials.credentials,
          instrument,
          timeframe,
          limit: 3,
          ...(options.endMs === undefined ? {} : { endMs: options.endMs }),
          fetchedAtMs,
          feed: this.#alpacaFeed,
        });
        if (result.snapshot.symbol !== instrument.symbol || result.snapshot.timeframe !== timeframe) {
          throw new MarketProviderError({
            code: "invalid_payload",
            reason: "timeframe_mismatch",
            message: "The provider returned a different chart series than requested.",
            retryable: false,
          });
        }
        return {
          snapshot: result.snapshot,
          aggregation: result.aggregation,
          fetchedAtMs,
        };
      }
      if (instrument.source !== "coinbase") {
        throw new MarketProviderError({
          code: "invalid_payload",
          reason: "unsupported_symbol",
          message: "The requested chart stream provider is not supported.",
          retryable: false,
        });
      }
      const result = await fetchCoinbaseChartHistory({
        transport: this.#transport,
        baseUrl: this.#endpoints.coinbaseBaseUrl,
        instrument,
        timeframe,
        limit: 3,
        ...(options.endMs === undefined ? {} : { endMs: options.endMs }),
        fetchedAtMs,
      });
      if (result.snapshot.symbol !== instrument.symbol || result.snapshot.timeframe !== timeframe) {
        throw new MarketProviderError({
          code: "invalid_payload",
          reason: "timeframe_mismatch",
          message: "The provider returned a different chart series than requested.",
          retryable: false,
        });
      }
      return {
        snapshot: result.snapshot,
        aggregation: result.aggregation,
        fetchedAtMs,
      };
    } catch (error) {
      throw normalizeProviderError(error);
    }
  }

  async getWatchlist(symbols: readonly string[]): Promise<WatchlistResponse> {
    const items: WatchlistItem[] = [];
    for (const symbol of symbols) {
      const instrument = catalogInstrumentFor(symbol);
      if (instrument === null || !instrument.watchlist) {
        this.#logger.warn(
          {
            service: "app",
            event: "marketdata.watchlist.unsupported_symbol",
            symbol,
          },
          "watchlist contains an unsupported symbol",
        );
        continue;
      }
      if (instrument.source === "coinbase") {
        const lookup = await this.#loadCoinbase(instrument);
        if (!lookup.ok) {
          items.push(
            gapWatchlistItem(
              instrument,
              `Coinbase ${instrument.symbol} candles unavailable: ${lookup.error.message}`,
              toMarketSurfaceError(lookup.error, lookup.occurredAt),
            ),
          );
          continue;
        }
        items.push(
          this.#seriesWatchlistItem(
            instrument,
            lookup.value,
            lookup.fetchedAtMs,
            lookup.refreshError,
            lookup.occurredAt,
          ),
        );
        continue;
      }
      const lookup = await this.#loadAlpacaBars(instrument, "1h", 25);
      if (!lookup.ok) {
        items.push(
          gapWatchlistItem(
            instrument,
            lookup.error.message,
            toMarketSurfaceError(lookup.error, lookup.occurredAt),
          ),
        );
        continue;
      }
      items.push(
        this.#seriesWatchlistItem(
          instrument,
          lookup.value,
          lookup.fetchedAtMs,
          lookup.refreshError,
          lookup.occurredAt,
        ),
      );
    }
    return watchlistResponseSchema.parse({
      generatedAt: safeDate(this.#clock).toISOString(),
      items,
      availableSymbols: watchlistInstruments().map((instrument) => ({
        symbol: instrument.symbol,
        name: instrument.name,
        assetClass: instrument.assetClass,
        precision: instrument.precision,
        currency: instrument.currency,
      })),
    });
  }

  async #buildCryptoMoversGroup(): Promise<TopMoverGroup> {
    const instruments = cryptoMajorInstruments();
    const lookups = await Promise.all(
      instruments.map((instrument) => this.#loadCoinbase(instrument)),
    );
    interface Candidate {
      readonly instrument: MarketInstrumentDefinition;
      readonly mover: TopMoverItem;
      readonly snapshotId: string;
    }
    const candidates: Candidate[] = [];
    const missingSymbols: string[] = [];
    let firstError: MarketSurfaceError | null = null;
    let worst: DataFreshnessState = "live";
    let latestAsOfMs = 0;
    let latestFetchedAtMs = 0;
    let staleAfterMs = staleAfterMsForBar("coinbase", "1h");
    let source = "coinbase";
    let sourceLabel = "Coinbase";
    let venue = "Coinbase";
    let delayTier: MarketInstrumentDefinition["delayTier"] = "real-time";
    let first = true;

    for (const [index, lookup] of lookups.entries()) {
      const instrument = instruments[index];
      if (instrument === undefined) {
        continue;
      }
      if (!lookup.ok) {
        missingSymbols.push(instrument.symbol);
        if (firstError === null) {
          firstError = toMarketSurfaceError(lookup.error, lookup.occurredAt);
        }
        continue;
      }
      if (lookup.refreshError !== null && firstError === null) {
        firstError = toMarketSurfaceError(
          lookup.refreshError,
          lookup.occurredAt,
        );
      }
      const { component, summary } = this.#seriesComponent(
        instrument,
        lookup.value,
        lookup.fetchedAtMs,
        lookup.refreshError,
      );
      if (summary.changeAbsolute === null || summary.changePercent === null) {
        missingSymbols.push(instrument.symbol);
        continue;
      }
      const mover: TopMoverItem = {
        symbol: instrument.symbol,
        name: instrument.name,
        assetClass: instrument.assetClass,
        precision: instrument.precision,
        currency: instrument.currency,
        price: summary.price,
        changeAbsolute: summary.changeAbsolute,
        changePercent: summary.changePercent,
        source: component.source,
        sourceLabel: component.sourceLabel,
        venue: component.venue,
        delayTier: component.delayTier,
        freshness: component.freshness,
        asOf: component.asOf,
        fetchedAt: component.fetchedAt,
        staleAfterMs: component.staleAfterMs,
        snapshotId: component.snapshotId,
      };
      candidates.push({ instrument, mover, snapshotId: component.snapshotId });
      worst = worstFreshness([worst, component.freshness]);
      latestAsOfMs = Math.max(latestAsOfMs, Date.parse(component.asOf));
      latestFetchedAtMs = Math.max(
        latestFetchedAtMs,
        Date.parse(component.fetchedAt),
      );
      if (first) {
        first = false;
        source = component.source;
        sourceLabel = component.sourceLabel;
        venue = component.venue;
        delayTier = component.delayTier;
        staleAfterMs = component.staleAfterMs;
      }
    }

    if (candidates.length === 0) {
      return gapMoverGroup(
        "crypto",
        "Crypto movers",
        `Coinbase crypto movers unavailable: ${
          firstError?.message ?? "no validated 24h changes returned."
        }`,
        firstError,
        instruments.length,
      );
    }

    candidates.sort((left, right) => {
      const absLeft = left.mover.changePercent.startsWith("-")
        ? left.mover.changePercent.slice(1)
        : left.mover.changePercent;
      const absRight = right.mover.changePercent.startsWith("-")
        ? right.mover.changePercent.slice(1)
        : right.mover.changePercent;
      const byMagnitude = compareDecimalStrings(absRight, absLeft);
      if (byMagnitude !== 0) {
        return byMagnitude;
      }
      return left.mover.symbol.localeCompare(right.mover.symbol);
    });
    const items = candidates.slice(0, 3).map((candidate) => candidate.mover);
    const universe = instruments.length;
    const covered = candidates.length;
    const detail =
      covered < universe
        ? `Partial coverage: ${covered} of ${universe} crypto majors validated${
            missingSymbols.length > 0
              ? `; unavailable ${missingSymbols.join(", ")}`
              : ""
          }.`
        : null;
    return {
      id: "crypto",
      label: "Crypto movers",
      state: "ready",
      gap: null,
      items,
      covered,
      universe,
      missingSymbols,
      detail: detail === null ? null : truncateGap(detail),
      source,
      sourceLabel,
      venue,
      delayTier,
      freshness: worst,
      asOf: iso(latestAsOfMs),
      fetchedAt: iso(latestFetchedAtMs),
      staleAfterMs,
      error: firstError,
    };
  }

  async #buildUsLargeCapMoversGroup(): Promise<TopMoverGroup> {
    const instruments = usLargeCapInstruments();
    const lookup = await this.#loadAlpacaSnapshots();
    if (!lookup.ok) {
      return gapMoverGroup(
        "us_large_caps",
        "US large-cap movers",
        lookup.error.message,
        toMarketSurfaceError(lookup.error, lookup.occurredAt),
        instruments.length,
      );
    }
    const error =
      lookup.refreshError === null
        ? null
        : toMarketSurfaceError(lookup.refreshError, lookup.occurredAt);
    const missingSymbols = lookup.value.missingSymbols.filter((symbol) =>
      instruments.some((instrument) => instrument.symbol === symbol),
    );
    const candidates: AlpacaValidatedSnapshot[] = [];
    for (const instrument of instruments) {
      const snapshot = lookup.value.snapshots.get(instrument.symbol);
      if (snapshot !== undefined) {
        candidates.push(snapshot);
      }
    }
    if (candidates.length === 0) {
      return gapMoverGroup(
        "us_large_caps",
        "US large-cap movers",
        "Alpaca returned no validated US large-cap snapshots; no movers are shown.",
        error,
        instruments.length,
      );
    }
    const staleAfterMs = staleAfterMsForQuote("alpaca");
    const moverItems = candidates.map((snapshot) => {
      const component = this.#alpacaSnapshotComponent(
        snapshot,
        lookup.fetchedAtMs,
        lookup.refreshError,
      );
      const mover: TopMoverItem = {
        symbol: snapshot.instrument.symbol,
        name: snapshot.instrument.name,
        assetClass: snapshot.instrument.assetClass,
        precision: snapshot.instrument.precision,
        currency: snapshot.instrument.currency,
        price: snapshot.quote.price,
        changeAbsolute: snapshot.changeAbsolute,
        changePercent: snapshot.changePercent,
        source: component.source,
        sourceLabel: component.sourceLabel,
        venue: component.venue,
        delayTier: component.delayTier,
        freshness: component.freshness,
        asOf: component.asOf,
        fetchedAt: component.fetchedAt,
        staleAfterMs: component.staleAfterMs,
        snapshotId: component.snapshotId,
      };
      return mover;
    });
    moverItems.sort((left, right) => {
      const absLeft = left.changePercent.startsWith("-")
        ? left.changePercent.slice(1)
        : left.changePercent;
      const absRight = right.changePercent.startsWith("-")
        ? right.changePercent.slice(1)
        : right.changePercent;
      const byMagnitude = compareDecimalStrings(absRight, absLeft);
      if (byMagnitude !== 0) {
        return byMagnitude;
      }
      return left.symbol.localeCompare(right.symbol);
    });
    const covered = candidates.length;
    const universe = instruments.length;
    let worst: DataFreshnessState = "live";
    let asOfMs = 0;
    let fetchedAtMs = lookup.fetchedAtMs;
    for (const candidate of candidates) {
      const assessment = this.#assessment(
        candidate.asOfMs,
        staleAfterMs,
        candidate.instrument.delayTier,
        lookup.refreshError !== null,
      );
      worst = worstFreshness([worst, assessment.state]);
      asOfMs = Math.max(asOfMs, candidate.asOfMs);
      fetchedAtMs = Math.max(fetchedAtMs, lookup.fetchedAtMs);
    }
    const detail =
      covered < universe
        ? `Partial coverage: ${covered} of ${universe} US large caps validated${
            missingSymbols.length > 0
              ? `; unavailable ${missingSymbols.join(", ")}`
              : ""
          }.`
        : null;
    return {
      id: "us_large_caps",
      label: "US large-cap movers",
      state: "ready",
      gap: null,
      items: moverItems.slice(0, 3),
      covered,
      universe,
      missingSymbols,
      detail: detail === null ? null : truncateGap(detail),
      source: "alpaca",
      sourceLabel: "Alpaca",
      venue: "Alpaca",
      delayTier: "real-time",
      freshness: worst,
      asOf: iso(asOfMs),
      fetchedAt: iso(fetchedAtMs),
      staleAfterMs,
      error,
    };
  }

  async getTopMovers(): Promise<TopMoversResponse> {
    const [crypto, usLargeCaps] = await Promise.all([
      this.#buildCryptoMoversGroup(),
      this.#buildUsLargeCapMoversGroup(),
    ]);
    return topMoversResponseSchema.parse({
      generatedAt: safeDate(this.#clock).toISOString(),
      crypto,
      usLargeCaps,
    });
  }

  async getMovers(): Promise<TopMoversResponse> {
    return this.getTopMovers();
  }
}
