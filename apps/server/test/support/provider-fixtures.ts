/**
 * Deterministic provider adapter fixture payloads for offline contract tests.
 * These fixtures are synthetic and never used in production data paths.
 */

export const COINBASE_PROBE_FIXTURE = {
  data: {
    amount: "96123.45",
    base: "BTC",
    currency: "USD",
  },
} as const;

export const ALPACA_PROBE_FIXTURE = {
  bars: [
    {
      t: "2026-12-24T05:00:00Z",
      o: 210.1,
      h: 212.2,
      l: 209.8,
      c: 211.5,
      v: 1000,
    },
  ],
  symbol: "AAPL",
  next_page_token: null,
} as const;

export const TREASURY_PROBE_FIXTURE = {
  data: [
    {
      record_date: "2026-12-24",
      security_desc: "Treasury Bonds",
      avg_interest_rate_amt: "4.750",
    },
  ],
  meta: {
    count: 1,
    labels: {
      record_date: "Record Date",
      security_desc: "Security Description",
      avg_interest_rate_amt: "Average Interest Rate Amount",
    },
  },
} as const;

export const FED_H10_CSV_FIXTURE = [
  '"Series Description","H.10 Foreign Exchange Rates"',
  '"Unit","Currency"',
  '"2026-12-18","1.0512"',
  "",
].join("\n");

export const BLS_PROBE_FIXTURE = {
  status: "REQUEST_SUCCEEDED",
  responseTime: 42,
  message: [],
  Results: {
    series: [
      {
        seriesID: "LNS14000000",
        data: [
          {
            year: "2026",
            period: "M11",
            periodName: "November",
            value: "4.2",
            footnotes: [{}],
          },
        ],
      },
    ],
  },
} as const;

export const BEA_PROBE_FIXTURE = {
  BEAAPI: {
    Request: {
      RequestParam: [
        { ParameterName: "Method", ParameterValue: "GetParameterValues" },
      ],
    },
    Results: {
      Parameter: [
        { Key: "A", Desc: "Annual" },
        { Key: "Q", Desc: "Quarterly" },
      ],
    },
  },
} as const;

export const RSS_FEED_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Federal Reserve Press Releases</title>
    <item>
      <title>Federal Reserve issues FOMC statement &amp; projections</title>
      <link>https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm</link>
      <pubDate>Thu, 18 Dec 2026 19:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;

export const FEAR_GREED_PROBE_FIXTURE = {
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

export const DERIBIT_TICKER_FIXTURE = {
  jsonrpc: "2.0",
  result: {
    instrument_name: "BTC-PERPETUAL",
    funding_8h: 0.0000125,
    index_price: 96123.45,
    timestamp: 1798070400000,
  },
  id: 1,
} as const;

export const DERIBIT_DVOL_FIXTURE = {
  jsonrpc: "2.0",
  result: {
    data: [
      [1798066800000, 51.2, 52.1, 50.8, 51.5],
      [1798070400000, 51.5, 53.4, 51.1, 52.75],
    ],
  },
  id: 2,
} as const;
