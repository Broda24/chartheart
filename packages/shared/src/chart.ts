import { z } from "zod";
import { compareDecimalStrings, isSignedDecimalString } from "./decimal.js";
import { DATA_FRESHNESS_STATES } from "./freshness.js";
import { QUOTE_DELAY_TIERS } from "./market.js";
import { DATA_ORIGINS } from "./market-data-policy.js";
import { marketSurfaceErrorSchema } from "./market-snapshot.js";
import { MAX_PROVIDER_BARS } from "./market-validation.js";

/**
 * Chart history contract shared by the server history route and the browser
 * Vela provider adapter. Bars are validated canonical records; raw vendor
 * payloads never cross this boundary.
 */
export const CHART_HISTORY_SUPPORTED_TIMEFRAMES = ["1h"] as const;
export type ChartHistoryTimeframe =
  (typeof CHART_HISTORY_SUPPORTED_TIMEFRAMES)[number];

export function isChartHistoryTimeframe(
  value: string,
): value is ChartHistoryTimeframe {
  return (CHART_HISTORY_SUPPORTED_TIMEFRAMES as readonly string[]).includes(
    value,
  );
}

const isoDateTimeSchema = z.iso.datetime();

const positiveDecimalStringSchema = z
  .string()
  .min(1)
  .max(40)
  .refine(
    (value) =>
      isSignedDecimalString(value) && compareDecimalStrings(value, "0") > 0,
    "Expected a positive decimal string",
  );

const nonNegativeDecimalStringSchema = z
  .string()
  .min(1)
  .max(40)
  .refine(
    (value) =>
      isSignedDecimalString(value) && compareDecimalStrings(value, "0") >= 0,
    "Expected a non-negative decimal string",
  );

export const chartBarSchema = z
  .object({
    timestampMs: z.number().int().min(0).max(8_640_000_000_000_000),
    open: positiveDecimalStringSchema,
    high: positiveDecimalStringSchema,
    low: positiveDecimalStringSchema,
    close: positiveDecimalStringSchema,
    volume: nonNegativeDecimalStringSchema,
  })
  .strict();
export type ChartBar = z.infer<typeof chartBarSchema>;

export const chartHistoryResponseSchema = z
  .object({
    status: z.enum(["ready", "empty"]),
    generatedAt: isoDateTimeSchema,
    symbol: z.string().min(1).max(32),
    name: z.string().min(1).max(80),
    assetClass: z.enum(["crypto", "us_equity", "us_etf"]),
    precision: z.number().int().min(0).max(18),
    currency: z.string().min(1).max(16),
    tickSize: positiveDecimalStringSchema,
    timeframe: z.enum(CHART_HISTORY_SUPPORTED_TIMEFRAMES),
    source: z.string().min(1).max(32),
    sourceLabel: z.string().min(1).max(80),
    venue: z.string().min(1).max(80),
    delayTier: z.enum(QUOTE_DELAY_TIERS),
    freshness: z.enum(DATA_FRESHNESS_STATES),
    asOf: isoDateTimeSchema.nullable(),
    fetchedAt: isoDateTimeSchema.nullable(),
    staleAfterMs: z.number().int().positive(),
    snapshotId: z.string().min(1).max(160).nullable(),
    snapshotHash: z.string().min(1).max(160).nullable(),
    dataOrigin: z.enum(DATA_ORIGINS),
    demoLabel: z.string().min(1).max(160).nullable(),
    bars: z.array(chartBarSchema).max(MAX_PROVIDER_BARS),
    error: marketSurfaceErrorSchema.nullable(),
  })
  .strict()
  .superRefine((response, context) => {
    const issue = (message: string, path: string): void => {
      context.addIssue({ code: "custom", message, path: [path] });
    };
    if (response.status === "empty") {
      if (response.bars.length > 0) {
        issue("Empty chart history must not carry bars", "bars");
      }
      if (
        response.asOf !== null ||
        response.snapshotId !== null ||
        response.snapshotHash !== null
      ) {
        issue(
          "Empty chart history must not carry bar freshness metadata",
          "asOf",
        );
      }
      if (response.freshness !== "missing") {
        issue("Empty chart history freshness must be missing", "freshness");
      }
      return;
    }
    if (response.bars.length === 0) {
      issue("Ready chart history requires at least one validated bar", "bars");
    }
    if (
      response.asOf === null ||
      response.fetchedAt === null ||
      response.snapshotId === null ||
      response.snapshotHash === null
    ) {
      issue(
        "Ready chart history requires asOf, fetchedAt and snapshot identity",
        "asOf",
      );
    }
    if (response.freshness === "missing") {
      issue("Ready chart history cannot be missing", "freshness");
    }
  });
export type ChartHistoryResponse = z.infer<typeof chartHistoryResponseSchema>;
