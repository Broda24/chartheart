import {
  isValidPositiveDecimalString,
  normalizeDecimalString,
  trimTrailingSlashes,
} from "@chartheart/shared";
import { parseCsvLine } from "./csv.js";
import {
  httpFailureForResponse,
  invalidResponseResult,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const FED_H10_CONNECTION_TEST_URL =
  "https://www.federalreserve.gov/datadownload/Output.aspx?rel=H10&filetype=csv&label=include&layout=seriescolumn&lastobs=5";
export const FED_H10_BASE_URL = "https://www.federalreserve.gov";
export const FED_H10_BROAD_DOLLAR_SERIES_ID = "DTWEXBGS";

export function buildFedH10CsvUrl(
  baseUrl: string = FED_H10_BASE_URL,
): string {
  return `${trimTrailingSlashes(baseUrl)}/datadownload/Output.aspx?rel=H10&filetype=csv&label=include&layout=seriescolumn&lastobs=5`;
}

export interface FedH10BroadDollarObservation {
  readonly date: string;
  readonly indexValue: string;
  readonly previousDate: string;
  readonly previousValue: string;
  readonly changePercent1d: string;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function formatSignedChangePercent(
  latest: string,
  previous: string,
): string | null {
  const latestNumber = Number(latest);
  const previousNumber = Number(previous);
  if (
    !Number.isFinite(latestNumber) ||
    !Number.isFinite(previousNumber) ||
    previousNumber <= 0
  ) {
    return null;
  }
  const change = ((latestNumber - previousNumber) / previousNumber) * 100;
  if (!Number.isFinite(change)) {
    return null;
  }
  return normalizeDecimalString(change.toFixed(2));
}

/**
 * Parses the Federal Reserve H.10 Data Download Program CSV and extracts the
 * Nominal Broad U.S. Dollar Index (DTWEXBGS) latest observation and 1-day
 * percent change. Payloads without the broad dollar column or with fewer than
 * two valid observations are rejected.
 */
export function parseFedH10BroadDollarCsv(
  text: string,
): FedH10BroadDollarObservation | null {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 3) {
    return null;
  }
  let headerIndex = -1;
  let valueIndex = -1;
  for (const [index, line] of lines.entries()) {
    const cells = parseCsvLine(line);
    if (cells.length < 2 || (cells[0] ?? "").toLowerCase() !== "date") {
      continue;
    }
    const candidate = cells.findIndex((cell) => {
      const normalized = cell.toLowerCase();
      return (
        normalized.includes("dtwexbgs") ||
        normalized.includes("broad") ||
        normalized.includes("nominal broad")
      );
    });
    if (candidate > 0) {
      headerIndex = index;
      valueIndex = candidate;
      break;
    }
  }
  if (headerIndex === -1) {
    return null;
  }
  const observations: Array<{ date: string; value: string }> = [];
  for (const line of lines.slice(headerIndex + 1)) {
    const cells = parseCsvLine(line);
    const date = cells[0] ?? "";
    if (!isIsoDate(date)) {
      continue;
    }
    if (cells.length <= valueIndex) {
      return null;
    }
    const raw = normalizeDecimalString(cells[valueIndex] ?? "");
    if (raw === null || !isValidPositiveDecimalString(raw)) {
      return null;
    }
    observations.push({ date, value: raw });
  }
  if (observations.length < 2) {
    return null;
  }
  observations.sort((left, right) => right.date.localeCompare(left.date));
  const latest = observations[0];
  const previous = observations[1];
  if (latest === undefined || previous === undefined) {
    return null;
  }
  const changePercent1d = formatSignedChangePercent(
    latest.value,
    previous.value,
  );
  if (changePercent1d === null) {
    return null;
  }
  return {
    date: latest.date,
    indexValue: latest.value,
    previousDate: previous.date,
    previousValue: previous.value,
    changePercent1d,
  };
}

export interface FedH10ProbeData {
  readonly source: "fed_h10";
  readonly header: string;
  readonly rowCount: number;
}

export const fedH10Adapter: ProviderAdapter<FedH10ProbeData> = {
  provider: "fed_h10",
  buildConnectionTestRequest() {
    return {
      request: {
        url: FED_H10_CONNECTION_TEST_URL,
        method: "GET",
        headers: {
          accept: "text/csv, text/plain;q=0.9, */*;q=0.1",
        },
        responseFormat: "text",
      },
    };
  },
  parseConnectionTestResponse(response): ProviderAdapterParseResult<FedH10ProbeData> {
    const httpFailure = httpFailureForResponse(response);
    if (httpFailure !== null) {
      return { ok: false, result: httpFailure };
    }
    if (typeof response.body !== "string") {
      return { ok: false, result: invalidResponseResult() };
    }
    const lines = response.body
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim().length > 0);
    const header = lines[0];
    if (
      header === undefined ||
      lines.length < 2 ||
      (!/H\.10/i.test(response.body) &&
        !/foreign exchange/i.test(response.body) &&
        !/"Series Description"/i.test(header))
    ) {
      return { ok: false, result: invalidResponseResult() };
    }
    return {
      ok: true,
      data: {
        source: "fed_h10",
        header,
        rowCount: lines.length - 1,
      },
    };
  },
};
