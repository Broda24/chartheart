import {
  isValidPositiveDecimalString,
  normalizeDecimalString,
  subtractDecimalStrings,
  trimTrailingSlashes,
} from "@chartheart/shared";
import { parseCsvLine } from "./csv.js";
import {
  httpFailureForResponse,
  invalidResponseResult,
  isRecord,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const TREASURY_CONNECTION_TEST_URL =
  "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?sort=-record_date&page[size]=1";
export const TREASURY_YIELD_CURVE_BASE_URL = "https://home.treasury.gov";

export function buildTreasuryYieldCurveUrl(
  year: number,
  baseUrl: string = TREASURY_YIELD_CURVE_BASE_URL,
): string {
  if (!Number.isInteger(year) || year < 1990 || year > 2100) {
    throw new RangeError("Treasury yield curve year is out of range");
  }
  const origin = trimTrailingSlashes(baseUrl);
  const params = new URLSearchParams({
    type: "daily_treasury_yield_curve",
    field_tdr_date_value: String(year),
    page: "",
    _format: "csv",
  });
  return `${origin}/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${String(year)}/all?${params.toString()}`;
}

export interface TreasuryYieldCurveObservation {
  readonly date: string;
  readonly twoYear: string;
  readonly tenYear: string;
  readonly spread2s10y: string;
}

function treasuryDateToIso(value: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (match === null) {
    return null;
  }
  const month = match[1] ?? "";
  const day = match[2] ?? "";
  const year = match[3] ?? "";
  const iso = `${year}-${month}-${day}`;
  const ms = Date.parse(`${iso}T00:00:00.000Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== iso) {
    return null;
  }
  return iso;
}

/**
 * Strictly parses the official Treasury Daily Treasury Par Yield Curve CSV.
 * Rows missing a valid 2Y/10Y yield or malformed dates reject the payload.
 */
export function parseTreasuryYieldCurveCsv(
  text: string,
): TreasuryYieldCurveObservation | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 2) {
    return null;
  }
  const header = parseCsvLine(lines[0] ?? "");
  if (header.length < 3 || header[0]?.toLowerCase() !== "date") {
    return null;
  }
  const twoYearIndex = header.findIndex((cell) => /^2\s*yr$/i.test(cell));
  const tenYearIndex = header.findIndex((cell) => /^10\s*yr$/i.test(cell));
  if (twoYearIndex < 1 || tenYearIndex < 1) {
    return null;
  }
  const observations: TreasuryYieldCurveObservation[] = [];
  for (const line of lines.slice(1)) {
    const cells = parseCsvLine(line);
    if (cells.length <= Math.max(twoYearIndex, tenYearIndex)) {
      return null;
    }
    const date = treasuryDateToIso(cells[0] ?? "");
    const twoYearRaw = normalizeDecimalString(cells[twoYearIndex] ?? "");
    const tenYearRaw = normalizeDecimalString(cells[tenYearIndex] ?? "");
    if (
      date === null ||
      twoYearRaw === null ||
      tenYearRaw === null ||
      !isValidPositiveDecimalString(twoYearRaw) ||
      !isValidPositiveDecimalString(tenYearRaw)
    ) {
      return null;
    }
    observations.push({
      date,
      twoYear: twoYearRaw,
      tenYear: tenYearRaw,
      spread2s10y: subtractDecimalStrings(tenYearRaw, twoYearRaw),
    });
  }
  if (observations.length === 0) {
    return null;
  }
  observations.sort((left, right) => right.date.localeCompare(left.date));
  return observations[0] ?? null;
}

export interface TreasuryProbeData {
  readonly source: "treasury";
  readonly recordDate: string;
  readonly securityDescription: string;
  readonly averageInterestRate: string;
}

function parseNumericText(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value)) {
    return value;
  }
  return null;
}

export const treasuryAdapter: ProviderAdapter<TreasuryProbeData> = {
  provider: "treasury",
  buildConnectionTestRequest() {
    return {
      request: {
        url: TREASURY_CONNECTION_TEST_URL,
        method: "GET",
        headers: { accept: "application/json" },
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<TreasuryProbeData> {
    const httpFailure = httpFailureForResponse(response);
    if (httpFailure !== null) {
      return { ok: false, result: httpFailure };
    }
    if (!isRecord(response.body)) {
      return { ok: false, result: invalidResponseResult() };
    }
    const rawData: unknown = response.body.data;
    if (!Array.isArray(rawData) || rawData.length === 0) {
      return { ok: false, result: invalidResponseResult() };
    }
    const record: unknown = (rawData as readonly unknown[])[0];
    if (
      !isRecord(record) ||
      typeof record.record_date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(record.record_date) ||
      typeof record.security_desc !== "string" ||
      record.security_desc.length === 0
    ) {
      return { ok: false, result: invalidResponseResult() };
    }
    const averageInterestRate = parseNumericText(record.avg_interest_rate_amt);
    if (averageInterestRate === null) {
      return { ok: false, result: invalidResponseResult() };
    }
    return {
      ok: true,
      data: {
        source: "treasury",
        recordDate: record.record_date,
        securityDescription: record.security_desc,
        averageInterestRate,
      },
    };
  },
};
