import { isSignedDecimalString, isValidPositiveDecimalString } from "./decimal.js";

/**
 * Deterministic realised volatility from validated daily closes.
 * Returns the annualised sample standard deviation of close-to-close log
 * returns in percent, rounded half-up to the requested precision. Null is
 * returned for insufficient or invalid inputs; no value is fabricated.
 */
export function realizedVolatilityPercent(
  closes: readonly string[],
  options: { readonly periodsPerYear?: number; readonly precision?: number } = {},
): string | null {
  const periodsPerYear = options.periodsPerYear ?? 252;
  const precision = options.precision ?? 2;
  if (
    closes.length < 3 ||
    !Number.isFinite(periodsPerYear) ||
    periodsPerYear <= 0 ||
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 18
  ) {
    return null;
  }
  const numeric: number[] = [];
  for (const close of closes) {
    if (!isValidPositiveDecimalString(close)) {
      return null;
    }
    const value = Number(close);
    if (!Number.isFinite(value) || value <= 0) {
      return null;
    }
    numeric.push(value);
  }
  const returns: number[] = [];
  for (let index = 1; index < numeric.length; index += 1) {
    const previous = numeric[index - 1];
    const current = numeric[index];
    if (previous === undefined || current === undefined) {
      return null;
    }
    returns.push(Math.log(current / previous));
  }
  if (returns.length < 2) {
    return null;
  }
  const mean =
    returns.reduce((total, entry) => total + entry, 0) / returns.length;
  const squared = returns.reduce(
    (total, entry) => total + (entry - mean) ** 2,
    0,
  );
  const variance = squared / (returns.length - 1);
  const annualized = Math.sqrt(variance) * Math.sqrt(periodsPerYear) * 100;
  if (!Number.isFinite(annualized) || annualized < 0) {
    return null;
  }
  const fixed = annualized.toFixed(Math.min(precision + 6, 18));
  if (!isSignedDecimalString(fixed)) {
    return null;
  }
  const factor = 10 ** precision;
  const scaled = Math.floor(Number(fixed) * factor + 0.5);
  if (!Number.isFinite(scaled) || scaled < 0) {
    return null;
  }
  const digits = String(scaled).padStart(precision + 1, "0");
  const split = digits.length - precision;
  return precision === 0
    ? digits
    : `${digits.slice(0, split)}.${digits.slice(split)}`;
}
