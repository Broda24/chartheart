import { z } from "zod";
import {
  PROVIDER_DISABLED_CODE,
  macroObservedValueSchema,
  macroReleaseItemSchema,
  type ControlStore,
  type Logger,
  type MacroRegimeSnapshot,
  type NewsCalendarSnapshot,
  type ProviderId,
} from "@chartheart/shared";
import type { MacroCacheStore } from "@chartheart/db";
import {
  createFetchProviderTransport,
  type ProviderTransport,
} from "../providers.js";
import {
  assembleMacroRegimeSnapshot,
} from "./assemble.js";
import {
  assembleNewsCalendarSnapshot,
} from "./news-calendar.js";
import {
  DEFAULT_MACRO_REFRESH_MS,
  type MacroEndpoints,
} from "./config.js";
import {
  fetchMacroSource,
  macroSourceLabel,
  type MacroSourcesContext,
} from "./sources.js";
import {
  DEFAULT_MACRO_SECRETS,
  MACRO_SOURCE_IDS,
  type MacroSecretResolution,
  type MacroSourceFailure,
  type MacroSourceFetchResult,
  type MacroSourceId,
  type MacroSourceOutcome,
  type MacroSourcePayload,
} from "./types.js";

const cachedSourcePayloadSchema = z
  .object({
    values: z.record(z.string(), macroObservedValueSchema),
    releases: z.array(macroReleaseItemSchema),
  })
  .strict();

export interface MacroRegimeServiceOptions {
  readonly transport?: ProviderTransport;
  readonly endpoints: MacroEndpoints;
  readonly clock?: () => Date;
  readonly logger: Logger;
  readonly cacheStore?: MacroCacheStore;
  readonly refreshMs?: number;
  readonly loadSecrets?: () => Promise<MacroSecretResolution>;
  readonly controlStore?: Pick<ControlStore, "isProviderDisabled">;
}

const MACRO_SOURCE_PROVIDERS: Readonly<Record<MacroSourceId, ProviderId>> = {
  treasury: "treasury",
  fed_h10: "fed_h10",
  bls: "bls",
  bea: "bea",
  rss: "rss",
  fear_greed: "fear_greed",
  deribit: "deribit",
};

function safeFallbackFailure(error: unknown): MacroSourceFailure {
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError" || name === "AbortError") {
    return {
      reason: "timeout",
      message: "The provider request timed out.",
      retryable: true,
      retryAfterSeconds: null,
    };
  }
  return {
    reason: "network_error",
    message: "The provider could not be reached.",
    retryable: true,
    retryAfterSeconds: null,
  };
}

/**
 * Orchestrates real official macro/RSS source fetches, validates cached
 * payloads, and assembles the deterministic Macro-Regime-Score snapshot.
 * Provider keys are resolved in-process per refresh and never logged.
 */
export class MacroRegimeService {
  readonly #transport: ProviderTransport;
  readonly #endpoints: MacroEndpoints;
  readonly #clock: () => Date;
  readonly #logger: Logger;
  readonly #cacheStore: MacroCacheStore | undefined;
  readonly #refreshMs: number;
  readonly #loadSecrets: () => Promise<MacroSecretResolution>;
  readonly #controlStore: Pick<ControlStore, "isProviderDisabled"> | undefined;
  #snapshot: MacroRegimeSnapshot | null = null;
  #calendar: NewsCalendarSnapshot | null = null;
  #snapshotAtMs: number | null = null;
  #inFlight: Promise<MacroRegimeSnapshot> | null = null;
  #timer: NodeJS.Timeout | null = null;
  #started = false;

  constructor(options: MacroRegimeServiceOptions) {
    this.#transport =
      options.transport ?? createFetchProviderTransport();
    this.#endpoints = options.endpoints;
    this.#clock = options.clock ?? (() => new Date());
    this.#logger = options.logger;
    this.#cacheStore = options.cacheStore;
    this.#refreshMs = options.refreshMs ?? DEFAULT_MACRO_REFRESH_MS;
    this.#loadSecrets =
      options.loadSecrets ?? (() => Promise.resolve(DEFAULT_MACRO_SECRETS));
    this.#controlStore = options.controlStore;
  }

  get refreshMs(): number {
    return this.#refreshMs;
  }

  start(): void {
    if (this.#started) {
      return;
    }
    this.#started = true;
    this.#timer = setInterval(() => {
      void this.refresh().catch((error: unknown) => {
        this.#logger.error(
          {
            service: "app",
            event: "macro.regime.refresh_error",
            errorName: error instanceof Error ? error.name : "Error",
          },
          "macro regime background refresh failed",
        );
      });
    }, this.#refreshMs);
    this.#timer.unref?.();
    void this.refresh().catch((error: unknown) => {
      this.#logger.error(
        {
          service: "app",
          event: "macro.regime.refresh_error",
          errorName: error instanceof Error ? error.name : "Error",
        },
        "initial macro regime refresh failed",
      );
    });
  }

  stop(): void {
    this.#started = false;
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  async #resolveSecrets(): Promise<MacroSecretResolution> {
    try {
      return await this.#loadSecrets();
    } catch (error) {
      this.#logger.warn(
        {
          service: "app",
          event: "macro.secrets.unavailable",
          errorName: error instanceof Error ? error.name : "Error",
        },
        "macro provider secret resolution failed; using keyless gaps",
      );
      return {
        bls: {
          apiKey: null,
          note: "Secret Vault secret resolution failed; BLS optional API key is unavailable and keyless public API v1 access is used.",
        },
        bea: {
          apiKey: null,
          note: "Secret Vault secret resolution failed; BEA API UserID is unavailable and BEA national accounts are unavailable.",
        },
      };
    }
  }

  async #loadCachedPayload(
    sourceId: MacroSourceId,
  ): Promise<{ readonly payload: MacroSourcePayload; readonly fetchedAt: string } | null> {
    if (this.#cacheStore === undefined) {
      return null;
    }
    try {
      const entry = await this.#cacheStore.get(sourceId);
      if (entry === null) {
        return null;
      }
      const parsed = cachedSourcePayloadSchema.safeParse(entry.payload);
      if (!parsed.success) {
        this.#logger.warn(
          {
            service: "app",
            event: "macro.cache.invalid",
            sourceId,
          },
          "cached macro payload failed validation and was ignored",
        );
        return null;
      }
      return { payload: parsed.data, fetchedAt: entry.fetchedAt };
    } catch (error) {
      this.#logger.warn(
        {
          service: "app",
          event: "macro.cache.read_error",
          sourceId,
          errorName: error instanceof Error ? error.name : "Error",
        },
        "macro cache read failed",
      );
      return null;
    }
  }

  async #storeCachedPayload(
    sourceId: MacroSourceId,
    payload: MacroSourcePayload,
    fetchedAt: string,
  ): Promise<void> {
    if (this.#cacheStore === undefined) {
      return;
    }
    try {
      await this.#cacheStore.set({
        key: sourceId,
        payload,
        fetchedAt,
      });
    } catch (error) {
      this.#logger.warn(
        {
          service: "app",
          event: "macro.cache.write_error",
          sourceId,
          errorName: error instanceof Error ? error.name : "Error",
        },
        "macro cache write failed",
      );
    }
  }

  async #toOutcome(
    sourceId: MacroSourceId,
    result: MacroSourceFetchResult,
    fetchedAt: string,
  ): Promise<MacroSourceOutcome> {
    if (result.ok) {
      const validated = cachedSourcePayloadSchema.safeParse(result.payload);
      if (!validated.success) {
        return {
          sourceId,
          payload: null,
          fetchedAt: null,
          failure: {
            reason: "invalid_response",
            message:
              "The provider response failed validation and was rejected.",
            retryable: false,
            retryAfterSeconds: null,
          },
          fromCache: false,
        };
      }
      await this.#storeCachedPayload(sourceId, validated.data, fetchedAt);
      return {
        sourceId,
        payload: validated.data,
        fetchedAt,
        failure: null,
        fromCache: false,
      };
    }
    const cached =
      result.failure.reason === "provider_disabled"
        ? null
        : await this.#loadCachedPayload(sourceId);
    if (cached !== null) {
      return {
        sourceId,
        payload: cached.payload,
        fetchedAt: cached.fetchedAt,
        failure: result.failure,
        fromCache: true,
      };
    }
    return {
      sourceId,
      payload: null,
      fetchedAt: null,
      failure: result.failure,
      fromCache: false,
    };
  }

  async refresh(): Promise<MacroRegimeSnapshot> {
    if (this.#inFlight !== null) {
      return this.#inFlight;
    }
    const promise = this.#doRefresh();
    this.#inFlight = promise;
    try {
      return await promise;
    } finally {
      if (this.#inFlight === promise) {
        this.#inFlight = null;
      }
    }
  }

  async #doRefresh(): Promise<MacroRegimeSnapshot> {
    const startedMs = this.#clock().getTime();
    const secrets = await this.#resolveSecrets();
    const context: MacroSourcesContext = {
      transport: this.#transport,
      endpoints: this.#endpoints,
      clock: this.#clock,
      secrets,
    };
    const fetched = await Promise.all(
      MACRO_SOURCE_IDS.map(async (sourceId) => {
        const sourceStartedMs = this.#clock().getTime();
        try {
          if (
            this.#controlStore !== undefined &&
            (await this.#controlStore.isProviderDisabled(
              MACRO_SOURCE_PROVIDERS[sourceId],
            ))
          ) {
            return {
              sourceId,
              result: {
                ok: false as const,
                failure: {
                  reason: PROVIDER_DISABLED_CODE,
                  message: `${macroSourceLabel(sourceId)} is disabled in Settings. Re-enable it to use this provider.`,
                  retryable: false,
                  retryAfterSeconds: null,
                },
              },
              durationMs: 0,
            };
          }
          const result = await fetchMacroSource(sourceId, context);
          const durationMs =
            Number.isFinite(sourceStartedMs) && Number.isFinite(this.#clock().getTime())
              ? Math.max(0, Math.trunc(this.#clock().getTime() - sourceStartedMs))
              : null;
          return { sourceId, result, durationMs };
        } catch (error) {
          const durationMs =
            Number.isFinite(sourceStartedMs) && Number.isFinite(this.#clock().getTime())
              ? Math.max(0, Math.trunc(this.#clock().getTime() - sourceStartedMs))
              : null;
          return {
            sourceId,
            result: {
              ok: false as const,
              failure: safeFallbackFailure(error),
            },
            durationMs,
          };
        }
      }),
    );
    const completedAt = this.#clock();
    const fetchedAt = Number.isFinite(completedAt.getTime())
      ? completedAt.toISOString()
      : new Date(0).toISOString();
    const outcomes = {} as Record<MacroSourceId, MacroSourceOutcome>;
    for (const entry of fetched) {
      const outcome = await this.#toOutcome(
        entry.sourceId,
        entry.result,
        fetchedAt,
      );
      outcomes[entry.sourceId] = outcome;
      if (outcome.failure !== null) {
        this.#logger.warn(
          {
            service: "app",
            event: "macro.source.unavailable",
            sourceId: entry.sourceId,
            reason: outcome.failure.reason,
            retryable: outcome.failure.retryable,
            fromCache: outcome.fromCache,
            durationMs: entry.durationMs,
          },
          "macro source unavailable",
        );
      }
    }
    const snapshot = assembleMacroRegimeSnapshot({
      sources: outcomes,
      secrets,
      now: completedAt,
    });
    const calendar = assembleNewsCalendarSnapshot({
      sources: outcomes,
      secrets,
      now: completedAt,
    });
    this.#snapshot = snapshot;
    this.#calendar = calendar;
    this.#snapshotAtMs = completedAt.getTime();
    this.#logger.info(
      {
        service: "app",
        event: "news.calendar.computed",
        newsCount: calendar.news.length,
        releaseCount: calendar.releases.length,
        gaps: calendar.gaps.length,
        snapshotId: calendar.snapshotId,
      },
      "news and macro release calendar snapshot computed",
    );
    this.#logger.info(
      {
        service: "app",
        event: "macro.regime.computed",
        status: snapshot.status,
        score: snapshot.score,
        ruleSetVersion: snapshot.ruleSet.version,
        availableInputs: snapshot.coverage.availableInputs,
        gaps: snapshot.gaps.length,
        snapshotId: snapshot.snapshotId,
        durationMs:
          Number.isFinite(startedMs) && Number.isFinite(completedAt.getTime())
            ? Math.max(0, Math.trunc(completedAt.getTime() - startedMs))
            : null,
      },
      "macro regime snapshot computed",
    );
    return snapshot;
  }

  async getSnapshot(): Promise<MacroRegimeSnapshot> {
    const nowMs = this.#clock().getTime();
    if (
      this.#snapshot !== null &&
      this.#snapshotAtMs !== null &&
      Number.isFinite(nowMs) &&
      nowMs >= this.#snapshotAtMs &&
      nowMs - this.#snapshotAtMs < this.#refreshMs
    ) {
      return this.#snapshot;
    }
    return this.refresh();
  }

  async getNewsCalendar(): Promise<NewsCalendarSnapshot> {
    const nowMs = this.#clock().getTime();
    if (
      this.#calendar !== null &&
      this.#snapshotAtMs !== null &&
      Number.isFinite(nowMs) &&
      nowMs >= this.#snapshotAtMs &&
      nowMs - this.#snapshotAtMs < this.#refreshMs
    ) {
      return this.#calendar;
    }
    await this.refresh();
    if (this.#calendar === null) {
      throw new Error("News calendar snapshot is unavailable after refresh");
    }
    return this.#calendar;
  }
}

// Re-exported for tests that need deterministic cache payloads.
export { cachedSourcePayloadSchema };
export type { MacroSourcePayload };
