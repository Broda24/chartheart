import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import Fastify from "fastify";
import type { FastifyBaseLogger, FastifyError, FastifyInstance } from "fastify";
import type {
  AuthStore,
  ChartLayoutStore,
  ChartWorkspaceStore,
  QuantChatStore,
  QuantDailyBriefStore,
  QuantStrategyStore,
  SecretVaultStore,
  WatchlistStore,
} from "@chartheart/db";
import {
  APP_NAME,
  createLogger,
  healthResponseSchema,
  type AuditQueryStore,
  type AuditStore,
  type AuthRuntimeConfig,
  type CancelledBacktestRecord,
  type ControlStore,
  type HealthResponse,
  type Logger,
} from "@chartheart/shared";
import { registerAuditRoutes } from "./audit-routes.js";
import { registerAuth } from "./auth.js";
import {
  ControlService,
  createInMemoryControlStore,
  registerControlRoutes,
} from "./control.js";
import type { MarketQuoteFeed } from "./market/feed.js";
import { registerMarketRoutes } from "./market/routes.js";
import { registerMacroRoutes } from "./macro/routes.js";
import type { MacroRegimeService } from "./macro/service.js";
import { registerChartWorkspaceRoutes } from "./chart-workspace/routes.js";
import { registerChartLayoutRoutes } from "./chart-layouts/routes.js";
import { registerMarketDataRoutes } from "./marketdata/routes.js";
import type { MarketDataService } from "./marketdata/service.js";
import { isPinetsProxyPath, registerPinetsRoutes } from "./pinets/routes.js";
import type { ProviderTransport } from "./providers.js";
import { registerQuantRoutes } from "./quant/routes.js";
import { QuantChatService } from "./quant/service.js";
import { QuantDailyBriefService } from "./quant/daily-brief-service.js";
import { registerQuantDailyBriefRoutes } from "./quant/daily-brief-routes.js";
import type { QuantModelFactory } from "./quant/models.js";
import {
  QuantStrategyService,
  type QuantBacktestJobEnqueuer,
} from "./quant/strategy.js";
import { registerQuantStrategyRoutes } from "./quant/strategy-routes.js";
import { ProviderSettingsService, registerSettingsRoutes } from "./settings.js";

export const SERVER_SERVICE_ID = "app" as const;

export {
  ControlService,
  createInMemoryControlStore,
  registerControlRoutes,
  type ControlRoutesOptions,
  type ControlServiceOptions,
  type KillSwitchUpdateResult,
  type RunControl,
} from "./control.js";
export {
  registerAuditRoutes,
  type AuditRoutesOptions,
} from "./audit-routes.js";

export { CoinbaseQuoteError, createCoinbaseQuoteAdapter } from "./market/coinbase.js";
export type {
  CoinbaseQuoteAdapter,
  CoinbaseQuoteAdapterOptions,
  CoinbaseQuoteData,
  CoinbaseQuoteErrorOptions,
  CoinbaseQuoteFetchOptions,
} from "./market/coinbase.js";
export { MarketQuoteFeed } from "./market/feed.js";
export type { MarketQuoteFeedOptions } from "./market/feed.js";
export { MARKET_STREAM_PATH } from "./market/routes.js";
export { providerAdapterFor } from "./provider/index.js";
export { assembleMacroRegimeSnapshot } from "./macro/assemble.js";
export { assembleNewsCalendarSnapshot } from "./macro/news-calendar.js";
export {
  DEFAULT_MACRO_ENDPOINTS,
  parseMacroConfig,
  type MacroConfig,
  type MacroEndpoints,
} from "./macro/config.js";
export { MacroRegimeService } from "./macro/service.js";
export type { MacroRegimeServiceOptions } from "./macro/service.js";
export { createVaultMacroSecretLoader } from "./macro/secrets.js";
export type { MacroSourceId } from "./macro/types.js";
export { fetchMacroSource } from "./macro/sources.js";
export type {
  ProviderAdapter,
  ProviderAdapterConnectionInput,
  ProviderAdapterParseResult,
  ProviderAdapterRequest,
  ProviderConnectionTestResult,
} from "./provider/index.js";
export { MarketDataService } from "./marketdata/service.js";
export {
  QUANT_CHAT_SYSTEM_PROMPT,
  QuantChatService,
  buildQuantPlanCard,
  type QuantChatServiceOptions,
  type QuantStreamResult,
  type QuantUiMessage,
} from "./quant/service.js";
export {
  QUANT_APPROVAL_TOOL_NAMES,
  QUANT_AUTO_TOOL_NAMES,
  QUANT_FORBIDDEN_TOOL_NAMES,
  QUANT_POLICY_DEFINITIONS,
  QUANT_POLICY_GUARD_TOOL_NAME,
  QUANT_TOOL_MAX_STEPS,
  QuantToolRegistry,
  buildDefaultQuantToolRegistry,
  chartAnnotateToolInputSchema,
  chartAnnotateToolOutputSchema,
  chartContextToolDataSchema,
  chartContextToolInputSchema,
  chartContextToolOutputSchema,
  classifyQuantToolName,
  createQuantToolRegistry,
  macroRegimeToolDataSchema,
  macroRegimeToolInputSchema,
  macroRegimeToolOutputSchema,
  marketSnapshotToolDataSchema,
  marketSnapshotToolInputSchema,
  marketSnapshotToolOutputSchema,
  newsCalendarToolDataSchema,
  newsCalendarToolInputSchema,
  newsCalendarToolOutputSchema,
  sanitizeQuantToolCallId,
  sanitizeQuantToolName,
  watchlistGetToolInputSchema,
  watchlistToolDataSchema,
  watchlistToolOutputSchema,
  type QuantChartAnnotationsEvent,
  type QuantToolDefinition,
  type QuantToolEnvelope,
  type QuantToolRuntimeContext,
  type QuantToolSession,
  type QuantToolSessionRuntime,
} from "./quant/tools.js";
export {
  MAX_CHART_ANNOTATION_BARS,
  MIN_CHART_ANNOTATION_BARS,
  buildChartAnnotationDocument,
  computeChartAnnotations,
  type ChartAnnotationComputationResult,
} from "./quant/annotations.js";
export {
  QuantModelSetupError,
  buildQuantModelCatalog,
  createAiSdkModelFactory,
  resolveQuantModelSelection,
  type QuantModelFactory,
  type QuantModelFactoryInput,
  type ResolvedQuantModelSelection,
} from "./quant/models.js";
export {
  QuantHttpError,
  sanitizeQuantProviderError,
  type QuantProviderErrorCode,
  type SanitizedQuantProviderError,
} from "./quant/errors.js";
export {
  DAILY_BRIEF_SYSTEM_PROMPT,
  QuantDailyBriefService,
  type QuantDailyBriefServiceOptions,
} from "./quant/daily-brief-service.js";
export {
  DEFAULT_STRATEGY_COST_MODEL,
  DEFAULT_STRATEGY_INITIAL_CAPITAL,
  QuantStrategyService,
  createQuantStrategyAuditMessage,
  hashApprovalSession,
  type QuantBacktestJobEnqueuer,
  type QuantStrategyDraftResult,
  type QuantStrategyServiceOptions,
} from "./quant/strategy.js";
export {
  registerQuantStrategyRoutes,
  type QuantStrategyRoutesOptions,
} from "./quant/strategy-routes.js";
export {
  QUANT_APPROVAL_DRAFT_TOOL_NAMES,
  pineDraftToolInputSchema,
  pineDraftToolOutputSchema,
} from "./quant/tools.js";
export {
  registerQuantDailyBriefRoutes,
  type QuantDailyBriefRoutesOptions,
} from "./quant/daily-brief-routes.js";
export {
  collectAllowedNumericTokens,
  extractNumericTokens,
  validateDailyBriefModelOutput,
  type DailyBriefGrounding,
  type DailyBriefMacroData,
  type DailyBriefMarketData,
  type DailyBriefValidationResult,
} from "./quant/daily-brief-validation.js";
export type {
  ChartHistoryLookup,
  ChartHistoryRequestOptions,
  ChartInstrumentLookup,
  ChartLatestSnapshot,
  ChartSymbolSearchLookup,
  MarketDataServiceOptions,
} from "./marketdata/service.js";
export {
  ALPACA_FEEDS,
  DEFAULT_ALPACA_BASE_URL,
  DEFAULT_ALPACA_FEED,
  DEFAULT_FED_H10_BASE_URL,
  DEFAULT_MARKET_DATA_ENDPOINTS,
  DEFAULT_TREASURY_YIELD_BASE_URL,
  parseAlpacaFeed,
  parseMarketDataEndpointOverrides,
  resolveMarketDataEndpoints,
  type AlpacaFeed,
  type MarketDataEndpointOverrides,
  type MarketDataEndpoints,
} from "./marketdata/config.js";
export {
  PINETS_ADDON_LICENSE,
  PINETS_ADDON_SOURCE_URL,
  PINETS_ADDON_VERSION,
  PINETS_PREVIEW_CSP,
  PINETS_PREVIEW_PATH,
  PINETS_PROXY_PREFIX,
  PINETS_STATUS_PATH,
  PINETS_WORKER_CSP,
  PINETS_WORKER_PATH,
  isPinetsProxyPath,
  pinetsCspForPath,
} from "./pinets/routes.js";

export type DatabaseHealthCheck = () => Promise<boolean>;

export interface BuildServerOptions {
  readonly databaseCheck?: DatabaseHealthCheck;
  readonly webDistDir?: string;
  readonly logger?: Logger;
  readonly clock?: () => Date;
  readonly authStore: AuthStore;
  readonly authConfig: AuthRuntimeConfig;
  readonly vaultStore: SecretVaultStore;
  readonly auditStore: AuditStore;
  readonly auditQueryStore?: AuditQueryStore;
  readonly controlStore?: ControlStore;
  readonly cancelBacktests?: (input: {
    readonly now: string;
    readonly actor: string;
  }) => Promise<readonly CancelledBacktestRecord[]>;
  readonly vaultKeyFile?: string;
  readonly readKeyFile?: (path: string) => string;
  readonly providerTransport?: ProviderTransport;
  readonly marketFeed?: MarketQuoteFeed;
  readonly marketHeartbeatIntervalMs?: number;
  readonly chartStreamPollIntervalMs?: number;
  readonly chartStreamLookaheadMs?: number;
  readonly macroRegimeService?: MacroRegimeService;
  readonly watchlistStore?: WatchlistStore;
  readonly chartWorkspaceStore?: ChartWorkspaceStore;
  readonly chartLayoutStore?: ChartLayoutStore;
  readonly quantChatStore?: QuantChatStore;
  readonly quantDailyBriefStore?: QuantDailyBriefStore;
  readonly quantStrategyStore?: QuantStrategyStore;
  readonly enqueueBacktestJob?: QuantBacktestJobEnqueuer;
  readonly quantModelFactory?: QuantModelFactory;
  readonly marketDataService?: MarketDataService;
  readonly pinetsAddonUrl?: string;
  readonly pinetsAddonTimeoutMs?: number;
  readonly pinetsAddonMaxBytes?: number;
}

function errorCodeOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") {
      return code;
    }
  }
  return "unknown";
}

function resolveWebDistDir(explicit: string | undefined): string | undefined {
  const candidate = explicit ?? process.env.CHARTHEART_WEB_DIST;
  if (candidate !== undefined && candidate.length > 0) {
    return resolve(candidate);
  }
  const adjacent = resolve(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
  return existsSync(adjacent) ? adjacent : undefined;
}

function isSpaRoute(url: string): boolean {
  const path = url.split("?")[0] ?? "/";
  if (path.startsWith("/api/") || path === "/health" || path.startsWith("/health/")) {
    return false;
  }
  if (path.startsWith("/assets/") || isPinetsProxyPath(url)) {
    return false;
  }
  return !/\.[a-z0-9]+$/i.test(path);
}

export function buildServer(options: BuildServerOptions): FastifyInstance {
  const logger = options.logger ?? createLogger();
  const clock = options.clock ?? (() => new Date());
  const databaseCheck: DatabaseHealthCheck =
    options.databaseCheck ?? (() => Promise.resolve(false));
  const webDistDir = resolveWebDistDir(options.webDistDir);

  const fastifyLogger: FastifyBaseLogger = logger;
  const app = Fastify({
    loggerInstance: fastifyLogger,
    bodyLimit: 64 * 1024,
    trustProxy: options.authConfig.trustProxy,
  });

  app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_request, context) => {
      const error = new Error("Too many requests. Try again later.") as Error & {
        statusCode: number;
        code: string;
      };
      error.statusCode = context.statusCode;
      error.code = "rate_limited";
      return error;
    },
  });

  registerAuth(app, {
    store: options.authStore,
    config: options.authConfig,
    clock,
    auditStore: options.auditStore,
  });

  const controlStore = options.controlStore ?? createInMemoryControlStore();
  const controlService = new ControlService({
    controlStore,
    auditStore: options.auditStore,
    clock,
    logger,
    ...(options.cancelBacktests === undefined
      ? {}
      : { cancelBacktests: options.cancelBacktests }),
  });

  const settingsService = new ProviderSettingsService({
    vaultStore: options.vaultStore,
    auditStore: options.auditStore,
    clock,
    controlStore,
    ...(options.vaultKeyFile === undefined ? {} : { vaultKeyFile: options.vaultKeyFile }),
    ...(options.readKeyFile === undefined ? {} : { readKeyFile: options.readKeyFile }),
    ...(options.providerTransport === undefined
      ? {}
      : { transport: options.providerTransport }),
  });
  registerSettingsRoutes(app, settingsService);
  registerControlRoutes(app, { controlService, settingsService, logger });

  if (options.auditQueryStore !== undefined) {
    registerAuditRoutes(app, {
      queryStore: options.auditQueryStore,
      clock,
      logger,
    });
  }

  if (options.marketFeed !== undefined) {
    registerMarketRoutes(app, {
      feed: options.marketFeed,
      authStore: options.authStore,
      authConfig: options.authConfig,
      clock,
      logger,
      ...(options.marketHeartbeatIntervalMs === undefined
        ? {}
        : { heartbeatIntervalMs: options.marketHeartbeatIntervalMs }),
    });
  }

  if (options.macroRegimeService !== undefined) {
    registerMacroRoutes(app, { service: options.macroRegimeService });
  }

  if (options.chartWorkspaceStore !== undefined) {
    registerChartWorkspaceRoutes(app, {
      store: options.chartWorkspaceStore,
      auditStore: options.auditStore,
      clock,
      logger,
    });
  }

  if (options.chartLayoutStore !== undefined) {
    registerChartLayoutRoutes(app, {
      store: options.chartLayoutStore,
      auditStore: options.auditStore,
      clock,
      logger,
    });
  }

  let quantStrategyService: QuantStrategyService | undefined;
  if (options.quantStrategyStore !== undefined) {
    quantStrategyService = new QuantStrategyService({
      store: options.quantStrategyStore,
      auditStore: options.auditStore,
      clock,
      logger,
      ...(options.marketDataService === undefined
        ? {}
        : { marketDataService: options.marketDataService }),
      ...(options.enqueueBacktestJob === undefined
        ? {}
        : { enqueueBacktestJob: options.enqueueBacktestJob }),
      control: controlService,
    });
    registerQuantStrategyRoutes(app, {
      service: quantStrategyService,
      logger,
    });
  }

  if (options.quantChatStore !== undefined) {
    const quantChatService = new QuantChatService({
      store: options.quantChatStore,
      settingsService,
      auditStore: options.auditStore,
      clock,
      logger,
      ...(options.quantModelFactory === undefined
        ? {}
        : { modelFactory: options.quantModelFactory }),
      ...(options.marketDataService === undefined
        ? {}
        : { marketDataService: options.marketDataService }),
      ...(options.macroRegimeService === undefined
        ? {}
        : { macroRegimeService: options.macroRegimeService }),
      ...(options.watchlistStore === undefined
        ? {}
        : { watchlistStore: options.watchlistStore }),
      ...(quantStrategyService === undefined
        ? {}
        : { strategyService: quantStrategyService }),
      control: controlService,
    });
    registerQuantRoutes(app, { service: quantChatService, logger });
  }

  if (options.quantDailyBriefStore !== undefined) {
    const dailyBriefService = new QuantDailyBriefService({
      store: options.quantDailyBriefStore,
      settingsService,
      auditStore: options.auditStore,
      clock,
      logger,
      ...(options.quantModelFactory === undefined
        ? {}
        : { modelFactory: options.quantModelFactory }),
      ...(options.marketDataService === undefined
        ? {}
        : { marketDataService: options.marketDataService }),
      ...(options.macroRegimeService === undefined
        ? {}
        : { macroRegimeService: options.macroRegimeService }),
      control: controlService,
    });
    registerQuantDailyBriefRoutes(app, {
      service: dailyBriefService,
      logger,
    });
  }

  if (options.marketDataService !== undefined && options.watchlistStore !== undefined) {
    registerMarketDataRoutes(app, {
      service: options.marketDataService,
      watchlistStore: options.watchlistStore,
      auditStore: options.auditStore,
      clock,
      logger,
      authConfig: options.authConfig,
      ...(options.chartStreamPollIntervalMs === undefined
        ? {}
        : { chartStreamPollIntervalMs: options.chartStreamPollIntervalMs }),
      ...(options.chartStreamLookaheadMs === undefined
        ? {}
        : { chartStreamLookaheadMs: options.chartStreamLookaheadMs }),
    });
  }

  registerPinetsRoutes(app, {
    authStore: options.authStore,
    authConfig: options.authConfig,
    clock,
    logger,
    ...(options.pinetsAddonUrl === undefined
      ? {}
      : { addonUrl: options.pinetsAddonUrl }),
    ...(options.pinetsAddonTimeoutMs === undefined
      ? {}
      : { timeoutMs: options.pinetsAddonTimeoutMs }),
    ...(options.pinetsAddonMaxBytes === undefined
      ? {}
      : { maxBytes: options.pinetsAddonMaxBytes }),
  });

  if (webDistDir !== undefined) {
    app.register(fastifyStatic, {
      root: webDistDir,
      prefix: "/",
      wildcard: true,
      index: ["index.html"],
    });
  }

  app.get("/health", async (request, reply) => {
    let databaseOk = false;
    try {
      databaseOk = await databaseCheck();
    } catch (error) {
      request.log.error(
        {
          service: SERVER_SERVICE_ID,
          errorName: error instanceof Error ? error.name : "Error",
          errorCode: errorCodeOf(error),
        },
        "database health check failed",
      );
    }

    const response: HealthResponse = healthResponseSchema.parse({
      status: databaseOk ? "ok" : "degraded",
      service: SERVER_SERVICE_ID,
      app: APP_NAME,
      checks: {
        api: "ok",
        database: databaseOk ? "ok" : "unavailable",
      },
      timestamp: clock().toISOString(),
    });

    return reply.code(databaseOk ? 200 : 503).send(response);
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.method === "GET" && webDistDir !== undefined && isSpaRoute(request.url)) {
      return reply.type("text/html; charset=utf-8").sendFile("index.html");
    }
    return reply.code(404).send({
      error: {
        code: "not_found",
        message: "Route not found",
      },
    });
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const statusCode =
      typeof error.statusCode === "number" && error.statusCode >= 400
        ? error.statusCode
        : 500;
    const errorCode = errorCodeOf(error);
    if (statusCode === 429 && errorCode === "rate_limited") {
      request.log.info(
        { service: SERVER_SERVICE_ID, event: "request.rate_limited" },
        "request rate limited",
      );
      return reply.code(429).send({
        error: {
          code: "rate_limited",
          message: "Too many requests. Try again later.",
        },
      });
    }
    request.log.error(
      {
        service: SERVER_SERVICE_ID,
        errorName: error.name,
        errorCode,
        statusCode,
      },
      "request failed",
    );
    if (statusCode >= 500) {
      return reply.code(statusCode).send({
        error: { code: "internal_error", message: "Internal server error" },
      });
    }
    return reply.code(statusCode).send({
      error: { code: "request_error", message: "Request failed" },
    });
  });

  return app;
}
