import {
  macroObservedValueSchema,
  macroReleaseItemSchema,
  normalizeDecimalString,
  trimTrailingSlashes,
  type MacroObservedValue,
  type MacroReleaseItem,
} from "@chartheart/shared";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "../provider/transport.js";
import {
  httpFailureForResponse,
  type ProviderConnectionTestResult,
} from "../provider/types.js";
import {
  BEA_BASE_URL,
  buildBeaGdpRequest,
  parseBeaGdpResponse,
} from "../provider/bea.js";
import {
  BLS_CPI_SERIES_ID,
  BLS_UNEMPLOYMENT_SERIES_ID,
  buildBlsPublicApiRequest,
  parseBlsSeriesResponse,
} from "../provider/bls.js";
import {
  DERIBIT_BASE_URL,
  buildDeribitDvolRequest,
  buildDeribitFundingUrl,
  parseDeribitDvolResponse,
  parseDeribitFundingResponse,
} from "../provider/deribit.js";
import { parseFearGreedPayload } from "../provider/fear-greed.js";
import {
  FED_H10_BASE_URL,
  FED_H10_BROAD_DOLLAR_SERIES_ID,
  buildFedH10CsvUrl,
  parseFedH10BroadDollarCsv,
} from "../provider/fed-h10.js";
import {
  OFFICIAL_RSS_FEED_URL,
  parseOfficialRssFeed,
} from "../provider/rss.js";
import {
  TREASURY_YIELD_CURVE_BASE_URL,
  buildTreasuryYieldCurveUrl,
  parseTreasuryYieldCurveCsv,
} from "../provider/treasury.js";
import type {
  MacroEndpoints,
} from "./config.js";
import {
  MACRO_VALUE_KEYS,
  type MacroSecretResolution,
  type MacroSourceFailure,
  type MacroSourceFailureReason,
  type MacroSourceFetchResult,
  type MacroSourceId,
  type MacroSourcePayload,
} from "./types.js";

export interface MacroSourcesContext {
  readonly transport: ProviderTransport;
  readonly endpoints: MacroEndpoints;
  readonly clock: () => Date;
  readonly secrets: MacroSecretResolution;
}

function failure(
  reason: MacroSourceFailureReason,
  message: string,
  options: {
    readonly retryAfterSeconds?: number | null;
  } = {},
): MacroSourceFailure {
  const retryable =
    reason === "rate_limited" ||
    reason === "provider_unavailable" ||
    reason === "network_error" ||
    reason === "timeout";
  const retryAfterSeconds =
    reason === "rate_limited" ? (options.retryAfterSeconds ?? null) : null;
  return {
    reason,
    message,
    retryable,
    retryAfterSeconds,
  };
}

function safeTransportFailure(reason: "network_error" | "timeout"): MacroSourceFailure {
  return failure(
    reason,
    reason === "timeout"
      ? "The provider request timed out."
      : "The provider could not be reached.",
  );
}

function httpFailureToSourceFailure(
  result: ProviderConnectionTestResult,
): MacroSourceFailure {
  const reason: MacroSourceFailureReason =
    result.reason === "missing_configuration"
      ? "provider_unavailable"
      : (result.reason ?? "provider_unavailable");
  return failure(reason, result.message, {
    retryAfterSeconds: result.retryAfterSeconds,
  });
}

async function requestSource(
  context: MacroSourcesContext,
  request: ProviderHttpRequest,
): Promise<ProviderHttpResponse | MacroSourceFailure> {
  let response: ProviderHttpResponse;
  try {
    response = await context.transport.request(request);
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return safeTransportFailure(
      name === "TimeoutError" || name === "AbortError"
        ? "timeout"
        : "network_error",
    );
  }
  const httpFailure = httpFailureForResponse(response);
  if (httpFailure !== null) {
    return httpFailureToSourceFailure(httpFailure);
  }
  return response;
}

function isSourceFailure(
  value: ProviderHttpResponse | MacroSourceFailure,
): value is MacroSourceFailure {
  return "reason" in value;
}

function normalizePayload(
  values: Record<string, unknown>,
  releases: readonly unknown[] = [],
): MacroSourcePayload | null {
  const validatedValues: Record<string, MacroObservedValue> = {};
  for (const [key, value] of Object.entries(values)) {
    const parsed = macroObservedValueSchema.safeParse(value);
    if (!parsed.success) {
      return null;
    }
    validatedValues[key] = parsed.data;
  }
  const validatedReleases: MacroReleaseItem[] = [];
  for (const release of releases) {
    const parsed = macroReleaseItemSchema.safeParse(release);
    if (!parsed.success) {
      return null;
    }
    validatedReleases.push(parsed.data);
  }
  return { values: validatedValues, releases: validatedReleases };
}

function asIsoMidnight(date: string): string {
  return `${date}T00:00:00.000Z`;
}

function sourceFailure(
  failureValue: MacroSourceFailure,
): MacroSourceFetchResult {
  return { ok: false, failure: failureValue };
}

function invalidResponse(): MacroSourceFetchResult {
  return sourceFailure(
    failure(
      "invalid_response",
      "The provider response failed validation and was rejected.",
    ),
  );
}

async function fetchTreasury(
  context: MacroSourcesContext,
): Promise<MacroSourceFetchResult> {
  const year = context.clock().getUTCFullYear();
  const url = buildTreasuryYieldCurveUrl(
    year,
    context.endpoints.treasuryBaseUrl || TREASURY_YIELD_CURVE_BASE_URL,
  );
  const response = await requestSource(context, {
    url,
    method: "GET",
    headers: {
      accept: "text/csv, text/plain;q=0.9, */*;q=0.1",
    },
    responseFormat: "text",
  });
  if (isSourceFailure(response)) {
    return sourceFailure(response);
  }
  if (typeof response.body !== "string") {
    return invalidResponse();
  }
  const parsed = parseTreasuryYieldCurveCsv(response.body);
  if (parsed === null) {
    return invalidResponse();
  }
  const asOf = asIsoMidnight(parsed.date);
  const payload = normalizePayload({
    [MACRO_VALUE_KEYS.yieldCurve2s10s]: {
      sourceId: "treasury",
      sourceLabel: "US Treasury",
      seriesId: "2Y-10Y",
      rawValue: parsed.spread2s10y,
      unit: "percentage_points",
      frequency: "daily",
      asOf,
      releaseDate: parsed.date,
      delayTier: "eod",
      note: `10Y ${parsed.tenYear}% minus 2Y ${parsed.twoYear}% (Daily Treasury Par Yield Curve Rates).`,
    },
    [MACRO_VALUE_KEYS.treasury10y]: {
      sourceId: "treasury",
      sourceLabel: "US Treasury",
      seriesId: "10Y",
      rawValue: parsed.tenYear,
      unit: "percent",
      frequency: "daily",
      asOf,
      releaseDate: parsed.date,
      delayTier: "eod",
      note: "Daily Treasury Par Yield Curve Rates (10-year constant maturity).",
    },
  });
  if (payload === null) {
    return invalidResponse();
  }
  return { ok: true, payload };
}

async function fetchFedH10(
  context: MacroSourcesContext,
): Promise<MacroSourceFetchResult> {
  const response = await requestSource(context, {
    url: buildFedH10CsvUrl(
      context.endpoints.fedH10BaseUrl || FED_H10_BASE_URL,
    ),
    method: "GET",
    headers: {
      accept: "text/csv, text/plain;q=0.9, */*;q=0.1",
    },
    responseFormat: "text",
  });
  if (isSourceFailure(response)) {
    return sourceFailure(response);
  }
  if (typeof response.body !== "string") {
    return invalidResponse();
  }
  const parsed = parseFedH10BroadDollarCsv(response.body);
  if (parsed === null) {
    return invalidResponse();
  }
  const payload = normalizePayload({
    [MACRO_VALUE_KEYS.broadDollar]: {
      sourceId: "fed_h10",
      sourceLabel: "Fed H.10",
      seriesId: FED_H10_BROAD_DOLLAR_SERIES_ID,
      rawValue: parsed.changePercent1d,
      unit: "percent_change",
      frequency: "daily",
      asOf: asIsoMidnight(parsed.date),
      releaseDate: parsed.date,
      delayTier: "eod",
      note: `Nominal Broad U.S. Dollar Index ${parsed.indexValue} vs ${parsed.previousValue} prior; H.10 weekly release.`,
    },
    [MACRO_VALUE_KEYS.fedH10BroadDollar]: {
      sourceId: "fed_h10",
      sourceLabel: "Fed H.10",
      seriesId: FED_H10_BROAD_DOLLAR_SERIES_ID,
      rawValue: parsed.indexValue,
      unit: "index",
      frequency: "daily",
      asOf: asIsoMidnight(parsed.date),
      releaseDate: parsed.date,
      delayTier: "eod",
      note: "Nominal Broad U.S. Dollar Index (Jan 2006=100); weekly H.10 release.",
    },
  });
  if (payload === null) {
    return invalidResponse();
  }
  return { ok: true, payload };
}

async function fetchBls(
  context: MacroSourcesContext,
): Promise<MacroSourceFetchResult> {
  const year = context.clock().getUTCFullYear();
  const apiKey = context.secrets.bls.apiKey;
  const request = buildBlsPublicApiRequest({
    seriesIds: [BLS_CPI_SERIES_ID, BLS_UNEMPLOYMENT_SERIES_ID],
    startYear: year - 1,
    endYear: year,
    baseUrl: context.endpoints.blsBaseUrl,
    ...(apiKey === null ? {} : { apiKey }),
  });
  const response = await requestSource(context, {
    url: request.url,
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
    },
    body: request.body,
  });
  if (isSourceFailure(response)) {
    return sourceFailure(response);
  }
  const parsed = parseBlsSeriesResponse(response.body, [
    BLS_CPI_SERIES_ID,
    BLS_UNEMPLOYMENT_SERIES_ID,
  ]);
  if (!parsed.ok) {
    if (parsed.reason === "invalid_credentials") {
      return sourceFailure(
        failure(
          "invalid_credentials",
          "BLS rejected the supplied optional API key.",
        ),
      );
    }
    if (parsed.reason === "provider_unavailable") {
      return sourceFailure(
        failure(
          "provider_unavailable",
          "BLS returned an error response.",
        ),
      );
    }
    return invalidResponse();
  }
  const accessMode = apiKey === null ? "v1 keyless" : "v2 keyed";
  const values: Record<string, unknown> = {};
  for (const observation of parsed.observations) {
    if (observation.seriesId === BLS_CPI_SERIES_ID) {
      values[MACRO_VALUE_KEYS.blsCpi] = {
        sourceId: "bls",
        sourceLabel: "BLS",
        seriesId: BLS_CPI_SERIES_ID,
        rawValue: observation.value,
        unit: "index",
        frequency: "monthly",
        asOf: observation.asOf,
        releaseDate: observation.asOf.slice(0, 10),
        delayTier: "eod",
        note: `CPI for All Urban Consumers (CPI-U); BLS public API ${accessMode}.`,
      };
    } else if (observation.seriesId === BLS_UNEMPLOYMENT_SERIES_ID) {
      values[MACRO_VALUE_KEYS.blsUnemployment] = {
        sourceId: "bls",
        sourceLabel: "BLS",
        seriesId: BLS_UNEMPLOYMENT_SERIES_ID,
        rawValue: observation.value,
        unit: "percent",
        frequency: "monthly",
        asOf: observation.asOf,
        releaseDate: observation.asOf.slice(0, 10),
        delayTier: "eod",
        note: `Unemployment rate (seasonally adjusted); BLS public API ${accessMode}.`,
      };
    }
  }
  if (Object.keys(values).length === 0) {
    return invalidResponse();
  }
  const payload = normalizePayload(values);
  if (payload === null) {
    return invalidResponse();
  }
  return { ok: true, payload };
}

async function fetchBea(
  context: MacroSourcesContext,
): Promise<MacroSourceFetchResult> {
  const apiKey = context.secrets.bea.apiKey;
  if (apiKey === null) {
    return sourceFailure(
      failure(
        "missing_credentials",
        context.secrets.bea.note ??
          "BEA API UserID is not configured; BEA national accounts are unavailable.",
      ),
    );
  }
  const year = context.clock().getUTCFullYear();
  const url = buildBeaGdpRequest({
    apiKey,
    year,
    baseUrl: context.endpoints.beaBaseUrl || BEA_BASE_URL,
  });
  const response = await requestSource(context, {
    url,
    method: "GET",
    headers: { accept: "application/json" },
  });
  if (isSourceFailure(response)) {
    return sourceFailure(response);
  }
  if (
    typeof response.body === "object" &&
    response.body !== null &&
    !Array.isArray(response.body)
  ) {
    const beaApi = (response.body as Record<string, unknown>).BEAAPI;
    if (
      typeof beaApi === "object" &&
      beaApi !== null &&
      ("Error" in beaApi || "APIError" in beaApi)
    ) {
      const details = JSON.stringify(beaApi);
      if (/key|userid|user id|registration/i.test(details)) {
        return sourceFailure(
          failure(
            "invalid_credentials",
            "BEA rejected the supplied API UserID.",
          ),
        );
      }
      return sourceFailure(
        failure("provider_unavailable", "BEA returned an error response."),
      );
    }
  }
  const parsed = parseBeaGdpResponse(response.body);
  if (parsed === null) {
    return invalidResponse();
  }
  const payload = normalizePayload({
    [MACRO_VALUE_KEYS.beaGdp]: {
      sourceId: "bea",
      sourceLabel: "BEA",
      seriesId: "NIPA:T10101:1",
      rawValue: parsed.value,
      unit: "percent",
      frequency: "quarterly",
      asOf: parsed.asOf,
      releaseDate: parsed.asOf.slice(0, 10),
      delayTier: "eod",
      note: `Real GDP percent change from preceding period (BEA NIPA T10101 line 1, ${parsed.timePeriod}).`,
    },
  });
  if (payload === null) {
    return invalidResponse();
  }
  return { ok: true, payload };
}

async function fetchRss(
  context: MacroSourcesContext,
): Promise<MacroSourceFetchResult> {
  const base = trimTrailingSlashes(context.endpoints.rssBaseUrl);
  const url =
    context.endpoints.rssBaseUrl === "https://www.federalreserve.gov"
      ? OFFICIAL_RSS_FEED_URL
      : `${base}/feeds/press_all.xml`;
  const response = await requestSource(context, {
    url,
    method: "GET",
    headers: {
      accept:
        "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9",
    },
    responseFormat: "text",
  });
  if (isSourceFailure(response)) {
    return sourceFailure(response);
  }
  if (typeof response.body !== "string") {
    return invalidResponse();
  }
  const items = parseOfficialRssFeed(response.body);
  if (items === null) {
    return invalidResponse();
  }
  const fetchedAt = context.clock().toISOString();
  const releases = items.slice(0, 10).map((item) => ({
    title: item.title,
    link: item.link,
    publishedAt: item.publishedAt,
    sourceId: "rss",
    sourceLabel: "Federal Reserve RSS",
    fetchedAt,
  }));
  const payload = normalizePayload({}, releases);
  if (payload === null) {
    return invalidResponse();
  }
  return { ok: true, payload };
}

async function fetchFearGreed(
  context: MacroSourcesContext,
): Promise<MacroSourceFetchResult> {
  const base = trimTrailingSlashes(context.endpoints.fearGreedBaseUrl);
  const response = await requestSource(context, {
    url: `${base}/fng/?limit=1&format=json`,
    method: "GET",
    headers: { accept: "application/json" },
  });
  if (isSourceFailure(response)) {
    return sourceFailure(response);
  }
  const parsed = parseFearGreedPayload(response.body);
  if (parsed === null) {
    return invalidResponse();
  }
  const payload = normalizePayload({
    [MACRO_VALUE_KEYS.crypto_sentiment]: {
      sourceId: "fear_greed",
      sourceLabel: "Alternative.me Fear & Greed",
      seriesId: "fng",
      rawValue: normalizeDecimalString(String(parsed.value)),
      unit: "sentiment_index",
      frequency: "daily",
      asOf: parsed.timestamp,
      releaseDate: parsed.timestamp.slice(0, 10),
      delayTier: "eod",
      note: `Crypto Fear & Greed index: ${parsed.classification} (Alternative.me).`,
    },
  });
  if (payload === null) {
    return invalidResponse();
  }
  return { ok: true, payload };
}

function fundingPercent(rawFunding: string): string | null {
  const numeric = Number(rawFunding);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  return normalizeDecimalString((numeric * 100).toFixed(8));
}

async function fetchDeribit(
  context: MacroSourcesContext,
): Promise<MacroSourceFetchResult> {
  const nowMs = context.clock().getTime();
  const fundingUrl = buildDeribitFundingUrl(
    context.endpoints.deribitBaseUrl || DERIBIT_BASE_URL,
  );
  const dvolUrl = buildDeribitDvolRequest({
    startTimestampMs: nowMs - 2 * 3_600_000,
    endTimestampMs: nowMs,
    baseUrl: context.endpoints.deribitBaseUrl || DERIBIT_BASE_URL,
  });
  const [fundingResponse, dvolResponse] = await Promise.all([
    requestSource(context, {
      url: fundingUrl,
      method: "GET",
      headers: { accept: "application/json" },
    }),
    requestSource(context, {
      url: dvolUrl,
      method: "GET",
      headers: { accept: "application/json" },
    }),
  ]);
  const values: Record<string, unknown> = {};
  let lastFailure: MacroSourceFailure | null = null;
  if (isSourceFailure(fundingResponse)) {
    lastFailure = fundingResponse;
  } else {
    const funding = parseDeribitFundingResponse(fundingResponse.body);
    const percent =
      funding === null ? null : fundingPercent(funding.funding8h);
    if (funding !== null && percent !== null) {
      values[MACRO_VALUE_KEYS.deribitFunding] = {
        sourceId: "deribit",
        sourceLabel: "Deribit",
        seriesId: "BTC-PERPETUAL:funding_8h",
        rawValue: percent,
        unit: "percent_funding",
        frequency: "intraday",
        asOf:
          funding.timestampMs === null
            ? context.clock().toISOString()
            : new Date(funding.timestampMs).toISOString(),
        releaseDate: null,
        delayTier: "real-time",
        note:
          funding.indexPrice === null
            ? "BTC-PERPETUAL 8-hour perpetual funding rate."
            : `BTC-PERPETUAL 8-hour perpetual funding rate (index ${funding.indexPrice}).`,
      };
    } else {
      lastFailure = failure(
        "invalid_response",
        "The provider response failed validation and was rejected.",
      );
    }
  }
  if (isSourceFailure(dvolResponse)) {
    lastFailure ??= dvolResponse;
  } else {
    const dvol = parseDeribitDvolResponse(dvolResponse.body);
    if (dvol === null) {
      lastFailure ??= failure(
        "invalid_response",
        "The provider response failed validation and was rejected.",
      );
    } else {
      values[MACRO_VALUE_KEYS.deribitDvol] = {
        sourceId: "deribit",
        sourceLabel: "Deribit",
        seriesId: "DVOL",
        rawValue: dvol.close,
        unit: "index",
        frequency: "intraday",
        asOf: new Date(dvol.timestampMs).toISOString(),
        releaseDate: null,
        delayTier: "real-time",
        note: "Deribit BTC volatility index (DVOL, hourly).",
      };
    }
  }
  if (Object.keys(values).length === 0) {
    return sourceFailure(
      lastFailure ??
        failure(
          "invalid_response",
          "The provider response failed validation and was rejected.",
        ),
    );
  }
  const payload = normalizePayload(values);
  if (payload === null) {
    return invalidResponse();
  }
  return { ok: true, payload };
}

export async function fetchMacroSource(
  sourceId: MacroSourceId,
  context: MacroSourcesContext,
): Promise<MacroSourceFetchResult> {
  switch (sourceId) {
    case "treasury":
      return fetchTreasury(context);
    case "fed_h10":
      return fetchFedH10(context);
    case "bls":
      return fetchBls(context);
    case "bea":
      return fetchBea(context);
    case "rss":
      return fetchRss(context);
    case "fear_greed":
      return fetchFearGreed(context);
    case "deribit":
      return fetchDeribit(context);
  }
}

export function macroSourceLabel(sourceId: MacroSourceId): string {
  switch (sourceId) {
    case "treasury":
      return "US Treasury";
    case "fed_h10":
      return "Fed H.10";
    case "bls":
      return "BLS";
    case "bea":
      return "BEA";
    case "rss":
      return "Federal Reserve RSS";
    case "fear_greed":
      return "Alternative.me Fear & Greed";
    case "deribit":
      return "Deribit";
  }
}

