import {
  httpFailureForResponse,
  invalidResponseResult,
  type ProviderAdapter,
  type ProviderAdapterParseResult,
} from "./types.js";

export const FED_H10_CONNECTION_TEST_URL =
  "https://www.federalreserve.gov/datadownload/Output.aspx?rel=H10&filetype=csv&label=include&layout=seriescolumn&lastobs=5";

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
