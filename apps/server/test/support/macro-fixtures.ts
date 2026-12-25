import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "../../src/provider/transport.js";

export const MACRO_TREASURY_CSV_FIXTURE = [
  'Date,"1 Mo","2 Mo","3 Mo","6 Mo","1 Yr","2 Yr","3 Yr","5 Yr","7 Yr","10 Yr","20 Yr","30 Yr"',
  '12/24/2026,4.35,4.48,4.46,4.66,4.77,3.76,3.85,3.86,3.93,4.18,5.46,5.43',
  '12/23/2026,4.35,4.46,4.46,4.66,4.75,3.74,3.84,3.87,3.93,4.16,5.45,5.42',
].join("\n");

export const MACRO_FED_H10_CSV_FIXTURE = [
  '"Series Description","Nominal Broad U.S. Dollar Index"',
  '"Unit","Index Jan 2006=100"',
  '"Unique Identifier","DTWEXBGS"',
  '"Date","DTWEXBGS"',
  '"2026-12-24","103.11"',
  '"2026-12-23","103.43"',
].join("\n");

export const MACRO_BLS_FIXTURE = {
  status: "REQUEST_SUCCEEDED",
  responseTime: 12,
  message: [],
  Results: {
    series: [
      {
        seriesID: "CUUR0000SA0",
        data: [
          {
            year: "2026",
            period: "M11",
            periodName: "November",
            value: "324.054",
          },
          {
            year: "2026",
            period: "M10",
            periodName: "October",
            value: "-",
          },
        ],
      },
      {
        seriesID: "LNS14000000",
        data: [
          {
            year: "2026",
            period: "M11",
            periodName: "November",
            value: "4.2",
          },
        ],
      },
    ],
  },
} as const;

export const MACRO_BEA_FIXTURE = {
  BEAAPI: {
    Request: {
      RequestParam: [
        { ParameterName: "Method", ParameterValue: "GetData" },
        { ParameterName: "DatasetName", ParameterValue: "NIPA" },
        { ParameterName: "TableName", ParameterValue: "T10101" },
      ],
    },
    Results: {
      Statistic: "Gross Domestic Product",
      UnitOfMeasure: "Percent change from preceding period",
      Data: [
        {
          TableName: "T10101",
          Frequency: "Q",
          Year: "2026",
          Quarter: "Q3",
          TimePeriod: "2026Q3",
          LineNumber: "1",
          LineDescription: "Gross domestic product",
          DataValue: "2.4",
        },
      ],
    },
  },
} as const;

export const MACRO_RSS_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Federal Reserve Press Releases</title>
    <item>
      <title>Federal Reserve issues FOMC statement &amp; projections</title>
      <link>https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm</link>
      <pubDate>Fri, 18 Dec 2026 19:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;

export const MACRO_FEAR_GREED_FIXTURE = {
  name: "Fear and Greed Index",
  data: [
    {
      value: "57",
      value_classification: "Greed",
      timestamp: "1798070400",
      time_until_update: "3600",
    },
  ],
  metadata: { error: null },
} as const;

export const MACRO_DERIBIT_FUNDING_FIXTURE = {
  jsonrpc: "2.0",
  result: {
    instrument_name: "BTC-PERPETUAL",
    funding_8h: 0.0000125,
    index_price: 96123.45,
    timestamp: 1798070400000,
  },
  id: 1,
} as const;

export const MACRO_DERIBIT_DVOL_FIXTURE = {
  jsonrpc: "2.0",
  result: {
    data: [
      [1798066800000, 51.2, 52.1, 50.8, 51.5],
      [1798070400000, 51.5, 53.4, 51.1, 52.75],
    ],
  },
  id: 2,
} as const;

export interface MacroFixtureTransportOptions {
  readonly failures?: Partial<Record<string, ProviderHttpResponse | Error>>;
}

export interface MacroFixtureTransport {
  readonly transport: ProviderTransport;
  readonly requests: ProviderHttpRequest[];
}

function isFailureResponse(
  url: string,
  failures: MacroFixtureTransportOptions["failures"],
): ProviderHttpResponse | Error | null {
  if (failures === undefined) {
    return null;
  }
  for (const [key, value] of Object.entries(failures)) {
    if (url.includes(key)) {
      return value ?? null;
    }
  }
  return null;
}

export function createMacroFixtureTransport(
  options: MacroFixtureTransportOptions = {},
): MacroFixtureTransport {
  const requests: ProviderHttpRequest[] = [];
  const transport: ProviderTransport = {
    request(input: ProviderHttpRequest): Promise<ProviderHttpResponse> {
      requests.push(input);
      const failure = isFailureResponse(input.url, options.failures);
      if (failure instanceof Error) {
        return Promise.reject(failure);
      }
      if (failure !== null) {
        return Promise.resolve(failure);
      }
      const url = new URL(input.url);
      if (url.pathname.includes("daily-treasury-rates.csv")) {
        return Promise.resolve({
          status: 200,
          body: MACRO_TREASURY_CSV_FIXTURE,
        });
      }
      if (url.pathname.includes("/datadownload/Output.aspx")) {
        return Promise.resolve({ status: 200, body: MACRO_FED_H10_CSV_FIXTURE });
      }
      if (url.pathname.includes("/publicAPI/")) {
        return Promise.resolve({ status: 200, body: MACRO_BLS_FIXTURE });
      }
      if (url.pathname.includes("/api/data/")) {
        return Promise.resolve({ status: 200, body: MACRO_BEA_FIXTURE });
      }
      if (url.pathname.endsWith("/feeds/press_all.xml")) {
        return Promise.resolve({ status: 200, body: MACRO_RSS_FIXTURE });
      }
      if (url.pathname.includes("/fng/")) {
        return Promise.resolve({
          status: 200,
          body: MACRO_FEAR_GREED_FIXTURE,
        });
      }
      if (url.pathname.includes("/ticker")) {
        return Promise.resolve({
          status: 200,
          body: MACRO_DERIBIT_FUNDING_FIXTURE,
        });
      }
      if (url.pathname.includes("/get_volatility_index_data")) {
        return Promise.resolve({
          status: 200,
          body: MACRO_DERIBIT_DVOL_FIXTURE,
        });
      }
      return Promise.resolve({
        status: 404,
        body: { error: "unexpected fixture request" },
      });
    },
  };
  return { transport, requests };
}
