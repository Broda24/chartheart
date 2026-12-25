/**
 * Pure display helpers shared by the server, chart and UI views.
 * This module has no Node-specific imports so it can be bundled for the SPA.
 */
import {
  compareDecimalStrings,
  isSignedDecimalString,
  isValidPositiveDecimalString,
  roundDecimalString,
} from "./decimal.js";
import { instrumentSpecFor, type InstrumentSpec } from "./instruments.js";
import type { QuoteDelayTier } from "./market.js";
import type { MacroFrequency, MacroUnit } from "./macro.js";

export const TABULAR_NUMBERS_CLASS = "tabular-nums" as const;

export function tabularNumberClassName(baseClassName = ""): string {
  const tokens = baseClassName
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (!tokens.includes(TABULAR_NUMBERS_CLASS)) {
    tokens.push(TABULAR_NUMBERS_CLASS);
  }
  return tokens.join(" ");
}

function groupIntegerDigits(integerDigits: string): string {
  return integerDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatRoundedDecimal(
  rounded: string,
  precision: number,
  currency: string,
): string {
  const negative = rounded.startsWith("-");
  const unsigned = negative ? rounded.slice(1) : rounded;
  const [integerPart = "0", fractionPart = ""] = unsigned.split(".");
  const grouped =
    groupIntegerDigits(integerPart) +
    (precision > 0 ? `.${fractionPart}` : "");
  const sign = negative ? "-" : "";
  if (currency === "USD") {
    return `${sign}$${grouped}`;
  }
  if (currency.length > 0) {
    return `${sign}${grouped} ${currency}`;
  }
  return `${sign}${grouped}`;
}

/**
 * Formats a positive price with per-symbol precision and currency.
 * Invalid input is returned unchanged so callers never render a fabricated
 * number; existing Market Pulse behaviour is preserved.
 */
export function formatQuotePrice(
  price: string,
  precision: number,
  currency: string,
): string {
  if (
    !isValidPositiveDecimalString(price) ||
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 18
  ) {
    return price;
  }
  const rounded = roundDecimalString(price, precision);
  return rounded === null
    ? price
    : formatRoundedDecimal(rounded, precision, currency);
}

/** Formats a signed decimal price using the same grouping and currency rules. */
export function formatPrice(
  value: string,
  precision: number,
  currency: string,
): string {
  if (
    !isSignedDecimalString(value) ||
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 18
  ) {
    return value;
  }
  const rounded = roundDecimalString(value, precision);
  return rounded === null
    ? value
    : formatRoundedDecimal(rounded, precision, currency);
}

export interface DisplayPriceSpec {
  readonly precision: number;
  readonly currency: string;
}

export function formatPriceForSpec(value: string, spec: DisplayPriceSpec): string {
  return formatPrice(value, spec.precision, spec.currency);
}

export function formatInstrumentPrice(
  symbol: string,
  value: string,
  spec?: InstrumentSpec,
): string {
  const resolved = spec ?? instrumentSpecFor(symbol);
  if (resolved === null || resolved === undefined) {
    return value;
  }
  return formatPrice(value, resolved.precision, resolved.currency);
}

/** Formats a quantity/volume with optional fixed precision and grouping. */
export function formatQuantity(value: string, precision?: number): string {
  if (!isSignedDecimalString(value)) {
    return value;
  }
  if (precision !== undefined) {
    const rounded = roundDecimalString(value, precision);
    if (rounded === null) {
      return value;
    }
    return formatRoundedDecimal(rounded, precision, "");
  }
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const [integerRaw = "0", fractionRaw = ""] = unsigned.split(".");
  const fraction = fractionRaw.replace(/0+$/, "");
  const sign = negative && /[1-9]/.test(`${integerRaw}${fraction}`) ? "-" : "";
  return `${sign}${groupIntegerDigits(integerRaw.replace(/^0+(?=\d)/, "") || "0")}${
    fraction.length > 0 ? `.${fraction}` : ""
  }`;
}

/** Formats a percentage-point string with explicit sign, e.g. "+1.23%". */
export function formatPercentChange(value: string, precision = 2): string {
  if (!isSignedDecimalString(value)) {
    return value;
  }
  const rounded = roundDecimalString(value, precision);
  if (rounded === null) {
    return value;
  }
  if (compareDecimalStrings(rounded, "0") === 0) {
    const magnitude = rounded.startsWith("-") ? rounded.slice(1) : rounded;
    return `${groupIntegerDigits(magnitude)}%`;
  }
  const unsigned = rounded.startsWith("-") ? rounded.slice(1) : rounded;
  const [integerPart = "0", fractionPart = ""] = unsigned.split(".");
  const formatted =
    groupIntegerDigits(integerPart) +
    (precision > 0 ? `.${fractionPart}` : "");
  return `${rounded.startsWith("-") ? "-" : "+"}${formatted}%`;
}

function parseTimestampInput(value: string | number): Date | null {
  const ms = typeof value === "number"
    ? value
    : /\d{4}-\d{2}-\d{2}T/.test(value)
      ? Date.parse(value)
      : Number.NaN;
  if (!Number.isFinite(ms) || Math.abs(ms) > 8_640_000_000_000_000) {
    return null;
  }
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date : null;
}

/** Formats an ISO or epoch-ms timestamp explicitly in UTC, second precision. */
export function formatUtcTimestamp(value: string | number): string {
  const date = parseTimestampInput(value);
  if (date === null) {
    return typeof value === "string" ? value : String(value);
  }
  return `${date
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, "")} UTC`;
}

/** Formats a timestamp in an explicit IANA time zone including its zone label. */
export function formatTimestampInTimeZone(
  value: string | number,
  timeZone: string,
): string {
  const date = parseTimestampInput(value);
  if (date === null) {
    return typeof value === "string" ? value : String(value);
  }
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZoneName: "short",
    });
    const parts = formatter.formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes): string =>
      parts.find((entry) => entry.type === type)?.value ?? "";
    const zone = part("timeZoneName");
    return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")}${
      zone.length > 0 ? ` ${zone}` : ""
    }`;
  } catch {
    return typeof value === "string" ? value : String(value);
  }
}

/** Formats a signed percentage level without a leading plus sign, e.g. "4.15%". */
export function formatPercent(value: string, precision = 2): string {
  if (
    !isSignedDecimalString(value) ||
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 18
  ) {
    return value;
  }
  const rounded = roundDecimalString(value, precision);
  if (rounded === null) {
    return value;
  }
  return `${formatPrice(rounded, precision, "")}%`;
}

export type LevelValueUnit = "USD" | "percent" | "index";

/** Formats a validated snapshot level using per-tile precision and units. */
export function formatLevelValue(
  value: string,
  precision: number,
  unit: LevelValueUnit,
): string {
  if (unit === "percent") {
    return formatPercent(value, precision);
  }
  return formatPrice(value, precision, unit === "USD" ? "USD" : "");
}

export function formatStaleThreshold(staleAfterMs: number): string {
  if (staleAfterMs >= 1_000 && staleAfterMs % 1_000 === 0) {
    const seconds = staleAfterMs / 1_000;
    return `${seconds} s`;
  }
  return `${staleAfterMs} ms`;
}

export function formatDelayTierLabel(delayTier: QuoteDelayTier): string {
  switch (delayTier) {
    case "real-time":
      return "Real-time";
    case "delayed":
      return "Delayed";
    case "eod":
      return "End of day";
  }
}

export function formatFreshnessLabel(
  state: "live" | "stale" | "delayed" | "cached" | "missing",
): string {
  switch (state) {
    case "live":
      return "Live";
    case "stale":
      return "Stale";
    case "delayed":
      return "Delayed";
    case "cached":
      return "Cached";
    case "missing":
      return "Missing";
  }
}

export function formatMacroUnit(unit: MacroUnit): string {
  switch (unit) {
    case "percentage_points":
      return "Percentage points (pp)";
    case "percent_change":
      return "Percent change (%)";
    case "percent":
      return "Percent (%)";
    case "percent_funding":
      return "Percent (8h funding rate)";
    case "index":
      return "Index";
    case "sentiment_index":
      return "Fear & Greed index (0–100)";
  }
}

export function formatMacroFrequency(frequency: MacroFrequency): string {
  switch (frequency) {
    case "daily":
      return "Daily";
    case "weekly":
      return "Weekly";
    case "monthly":
      return "Monthly";
    case "quarterly":
      return "Quarterly";
    case "intraday":
      return "Intraday";
    case "event":
      return "Event";
  }
}

function formatSignedFixed(value: string, precision: number): string | null {
  if (!isSignedDecimalString(value)) {
    return null;
  }
  const rounded = roundDecimalString(value, precision);
  if (rounded === null) {
    return null;
  }
  if (compareDecimalStrings(rounded, "0") === 0) {
    return `${(0).toFixed(precision)}`;
  }
  const magnitude = rounded.startsWith("-") ? rounded.slice(1) : rounded;
  return `${rounded.startsWith("-") ? "-" : "+"}${formatRoundedDecimal(
    magnitude,
    precision,
    "",
  )}`;
}

/**
 * Formats a validated macro value according to its unit. Invalid values are
 * returned unchanged so callers never display a fabricated number.
 */
export function formatMacroValue(value: string, unit: MacroUnit): string {
  if (!isSignedDecimalString(value)) {
    return value;
  }
  switch (unit) {
    case "percentage_points": {
      const formatted = formatSignedFixed(value, 2);
      return formatted === null ? value : `${formatted} pp`;
    }
    case "percent_change": {
      const formatted = formatSignedFixed(value, 2);
      return formatted === null ? value : `${formatted}%`;
    }
    case "percent": {
      const rounded = roundDecimalString(value, 2);
      if (rounded === null) {
        return value;
      }
      const unsigned = rounded.startsWith("-") ? rounded.slice(1) : rounded;
      const sign = rounded.startsWith("-") && compareDecimalStrings(rounded, "0") !== 0 ? "-" : "";
      return `${sign}${formatRoundedDecimal(unsigned, 2, "")}%`;
    }
    case "percent_funding": {
      const rounded = roundDecimalString(value, 5);
      if (rounded === null) {
        return value;
      }
      const unsigned = rounded.startsWith("-") ? rounded.slice(1) : rounded;
      const sign = rounded.startsWith("-") && compareDecimalStrings(rounded, "0") !== 0 ? "-" : "";
      return `${sign}${formatRoundedDecimal(unsigned, 5, "")}%`;
    }
    case "index": {
      const rounded = roundDecimalString(value, 2);
      return rounded === null
        ? value
        : formatRoundedDecimal(rounded.startsWith("-") ? rounded.slice(1) : rounded, 2, "");
    }
    case "sentiment_index": {
      const rounded = roundDecimalString(value, 0);
      return rounded === null ? value : `${rounded} / 100`;
    }
  }
}
