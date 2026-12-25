/**
 * Exact decimal-string helpers for market values.
 *
 * Prices and volumes stay as decimal strings at trust boundaries so no binary
 * floating-point rounding leaks into validation, normalization, aggregation or
 * display formatting.
 */

const POSITIVE_DECIMAL_PATTERN = /^(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/;
const SIGNED_DECIMAL_PATTERN = /^-?(?:0|[1-9]\d{0,17})(?:\.\d{1,18})?$/;

export function isValidPositiveDecimalString(value: string): boolean {
  return POSITIVE_DECIMAL_PATTERN.test(value) && /[1-9]/.test(value);
}

export function isZeroDecimalString(value: string): boolean {
  return /^(?:0+(?:\.0+)?|\.0+)$/.test(value);
}

export function isSignedDecimalString(value: string): boolean {
  return SIGNED_DECIMAL_PATTERN.test(value);
}

interface DecimalParts {
  readonly negative: boolean;
  readonly integer: string;
  readonly fraction: string;
}

function parseDecimalParts(value: string): DecimalParts {
  const negativeRaw = value.startsWith("-");
  const unsigned = negativeRaw ? value.slice(1) : value;
  const dotIndex = unsigned.indexOf(".");
  const integerRaw = dotIndex === -1 ? unsigned : unsigned.slice(0, dotIndex);
  const fractionRaw = dotIndex === -1 ? "" : unsigned.slice(dotIndex + 1);
  const integer = integerRaw.replace(/^0+(?=\d)/, "") || "0";
  const fraction = fractionRaw.replace(/0+$/, "");
  const isZero = integer === "0" && fraction.length === 0;
  return { negative: negativeRaw && !isZero, integer, fraction };
}

function assertSignedDecimal(value: string): void {
  if (!isSignedDecimalString(value)) {
    throw new RangeError(`Not a decimal string: ${value}`);
  }
}

/** Canonical decimal string without redundant zeros; "-0" becomes "0". */
export function normalizeDecimalString(value: string): string | null {
  if (!isSignedDecimalString(value)) {
    return null;
  }
  const parts = parseDecimalParts(value);
  const sign = parts.negative ? "-" : "";
  return `${sign}${parts.integer}${parts.fraction.length > 0 ? `.${parts.fraction}` : ""}`;
}

/** Number of significant fractional digits after trimming trailing zeros. */
export function decimalPlaces(value: string): number | null {
  if (!isSignedDecimalString(value)) {
    return null;
  }
  return parseDecimalParts(value).fraction.length;
}

/** Exact comparison of two valid decimal strings. */
export function compareDecimalStrings(left: string, right: string): -1 | 0 | 1 {
  assertSignedDecimal(left);
  assertSignedDecimal(right);
  const a = parseDecimalParts(left);
  const b = parseDecimalParts(right);

  if (a.negative !== b.negative) {
    return a.negative ? -1 : 1;
  }

  const sign = a.negative ? -1 : 1;
  let magnitude: -1 | 0 | 1;
  if (a.integer.length !== b.integer.length) {
    magnitude = a.integer.length < b.integer.length ? -1 : 1;
  } else if (a.integer !== b.integer) {
    magnitude = a.integer < b.integer ? -1 : 1;
  } else {
    const width = Math.max(a.fraction.length, b.fraction.length);
    const aFraction = a.fraction.padEnd(width, "0");
    const bFraction = b.fraction.padEnd(width, "0");
    magnitude = aFraction === bFraction ? 0 : aFraction < bFraction ? -1 : 1;
  }
  if (magnitude === 0) {
    return 0;
  }
  return (magnitude * sign) as -1 | 1;
}

export function maxDecimalString(left: string, right: string): string {
  return compareDecimalStrings(left, right) >= 0 ? left : right;
}

export function minDecimalString(left: string, right: string): string {
  return compareDecimalStrings(left, right) <= 0 ? left : right;
}

/** Exact decimal addition returning a canonical string. */
export function addDecimalStrings(left: string, right: string): string {
  assertSignedDecimal(left);
  assertSignedDecimal(right);
  const a = parseDecimalParts(left);
  const b = parseDecimalParts(right);
  const scale = Math.max(a.fraction.length, b.fraction.length);
  const toScaledBigInt = (parts: DecimalParts): bigint => {
    const digits = `${parts.integer}${parts.fraction.padEnd(scale, "0")}`;
    const magnitude = BigInt(digits);
    return parts.negative ? -magnitude : magnitude;
  };
  const sum = toScaledBigInt(a) + toScaledBigInt(b);
  const negative = sum < 0n;
  const digits = (negative ? -sum : sum).toString();
  if (scale === 0) {
    return `${negative ? "-" : ""}${digits}`;
  }
  const padded = digits.length <= scale ? digits.padStart(scale + 1, "0") : digits;
  const integerPart = padded.slice(0, padded.length - scale);
  const fractionPart = padded.slice(padded.length - scale).replace(/0+$/, "");
  const sign = negative && !(integerPart === "0" && fractionPart.length === 0) ? "-" : "";
  return `${sign}${integerPart}${fractionPart.length > 0 ? `.${fractionPart}` : ""}`;
}

export function subtractDecimalStrings(left: string, right: string): string {
  assertSignedDecimal(left);
  assertSignedDecimal(right);
  const normalizedRight = normalizeDecimalString(right);
  if (normalizedRight === null) {
    throw new RangeError(`Not a decimal string: ${right}`);
  }
  const zero = compareDecimalStrings(normalizedRight, "0") === 0;
  const negated =
    zero
      ? normalizedRight
      : normalizedRight.startsWith("-")
        ? normalizedRight.slice(1)
        : `-${normalizedRight}`;
  return addDecimalStrings(left, negated);
}

function incrementDigits(digits: string): string {
  const result = digits.split("");
  let index = result.length - 1;
  while (index >= 0) {
    const digit = result[index] ?? "0";
    if (digit === "9") {
      result[index] = "0";
      index -= 1;
    } else {
      result[index] = String(Number(digit) + 1);
      return result.join("");
    }
  }
  return `1${result.join("")}`;
}

/**
 * Half-up (away from zero) rounding to a fixed number of decimal places.
 * Returns null for invalid input or precision.
 */
export function roundDecimalString(value: string, precision: number): string | null {
  if (
    !isSignedDecimalString(value) ||
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 18
  ) {
    return null;
  }
  const parts = parseDecimalParts(value);
  const unsigned = value.startsWith("-") ? value.slice(1) : value;
  const [integerRaw = "0", fractionRaw = ""] = unsigned.split(".");
  const keptFraction = fractionRaw.slice(0, precision).padEnd(precision, "0");
  const nextDigit = fractionRaw[precision];
  let digits = `${integerRaw}${keptFraction}`;
  if (nextDigit !== undefined && nextDigit >= "5") {
    digits = incrementDigits(digits);
  }
  const integerLength = digits.length - precision;
  const integerPart = (
    integerLength > 0 ? digits.slice(0, integerLength) : "0"
  ).replace(/^0+(?=\d)/, "");
  const fractionPart = precision > 0 ? digits.slice(digits.length - precision) : "";
  const isZero = /^0+$/.test(integerPart) && /^0*$/.test(fractionPart);
  const sign = parts.negative && !isZero ? "-" : "";
  return `${sign}${integerPart}${precision > 0 ? `.${fractionPart}` : ""}`;
}
