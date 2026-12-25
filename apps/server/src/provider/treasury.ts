import {
  httpFailureForResponse,
  invalidResponseResult,
  isRecord,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const TREASURY_CONNECTION_TEST_URL =
  "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?sort=-record_date&page[size]=1";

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
