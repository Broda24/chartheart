import { describe, expect, it } from "vitest";
import {
  DEFAULT_MACRO_ENDPOINTS,
  parseMacroConfig,
} from "../src/macro/config.js";
import {
  BLS_CPI_SERIES_ID,
  BLS_UNEMPLOYMENT_SERIES_ID,
  buildBlsPublicApiRequest,
  parseBlsSeriesResponse,
} from "../src/provider/bls.js";
import {
  buildBeaGdpRequest,
  parseBeaGdpResponse,
} from "../src/provider/bea.js";
import {
  parseFedH10BroadDollarCsv,
  buildFedH10CsvUrl,
} from "../src/provider/fed-h10.js";
import { parseFearGreedPayload } from "../src/provider/fear-greed.js";
import {
  buildDeribitDvolRequest,
  buildDeribitFundingUrl,
  parseDeribitFundingResponse,
} from "../src/provider/deribit.js";
import {
  buildTreasuryYieldCurveUrl,
  parseTreasuryYieldCurveCsv,
} from "../src/provider/treasury.js";
import {
  MACRO_BEA_FIXTURE,
  MACRO_BLS_FIXTURE,
  MACRO_FED_H10_CSV_FIXTURE,
  MACRO_TREASURY_CSV_FIXTURE,
} from "./support/macro-fixtures.js";

describe("official macro source normalization", () => {
  it("parses the Treasury daily par yield curve strictly and computes the 2s10s spread", () => {
    const parsed = parseTreasuryYieldCurveCsv(MACRO_TREASURY_CSV_FIXTURE);
    expect(parsed).toEqual({
      date: "2026-12-24",
      twoYear: "3.76",
      tenYear: "4.18",
      spread2s10y: "0.42",
    });
    expect(buildTreasuryYieldCurveUrl(2026, "https://fixture.test/")).toBe(
      "https://fixture.test/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/2026/all?type=daily_treasury_yield_curve&field_tdr_date_value=2026&page=&_format=csv",
    );
    expect(parseTreasuryYieldCurveCsv("")).toBeNull();
    expect(
      parseTreasuryYieldCurveCsv(
        'Date,"2 Yr","10 Yr"\n12/24/2026,not-a-yield,4.18',
      ),
    ).toBeNull();
    expect(
      parseTreasuryYieldCurveCsv(
        'Date,"2 Yr","10 Yr"\n13/40/2026,3.76,4.18',
      ),
    ).toBeNull();
    expect(
      parseTreasuryYieldCurveCsv('Date,"1 Mo"\n12/24/2026,4.35'),
    ).toBeNull();
  });

  it("parses Fed H.10 broad dollar observations and 1-day percent change", () => {
    expect(parseFedH10BroadDollarCsv(MACRO_FED_H10_CSV_FIXTURE)).toEqual({
      date: "2026-12-24",
      indexValue: "103.11",
      previousDate: "2026-12-23",
      previousValue: "103.43",
      changePercent1d: "-0.31",
    });
    expect(buildFedH10CsvUrl("https://fixture.test")).toBe(
      "https://fixture.test/datadownload/Output.aspx?rel=H10&filetype=csv&label=include&layout=seriescolumn&lastobs=5",
    );
    expect(parseFedH10BroadDollarCsv("")).toBeNull();
    expect(
      parseFedH10BroadDollarCsv(
        '"Date","DTWEXBGS"\n"2026-12-24","103.11"',
      ),
    ).toBeNull();
    expect(
      parseFedH10BroadDollarCsv(
        '"Date","Other"\n"2026-12-24","1"\n"2026-12-23","2"',
      ),
    ).toBeNull();
  });

  it("parses BLS CPI and unemployment series, skipping unavailable periods", () => {
    const parsed = parseBlsSeriesResponse(MACRO_BLS_FIXTURE, [
      BLS_CPI_SERIES_ID,
      BLS_UNEMPLOYMENT_SERIES_ID,
    ]);
    expect(parsed).toEqual({
      ok: true,
      observations: [
        {
          seriesId: "CUUR0000SA0",
          value: "324.054",
          asOf: "2026-11-30T00:00:00.000Z",
          periodName: "November",
        },
        {
          seriesId: "LNS14000000",
          value: "4.2",
          asOf: "2026-11-30T00:00:00.000Z",
          periodName: "November",
        },
      ],
      missingSeriesIds: [],
    });
    expect(
      parseBlsSeriesResponse(
        {
          status: "REQUEST_NOT_PROCESSED",
          message: ["Invalid registrationkey synthetic-secret"],
        },
        [BLS_CPI_SERIES_ID],
      ),
    ).toEqual({ ok: false, reason: "invalid_credentials" });
    expect(parseBlsSeriesResponse({ status: "REQUEST_SUCCEEDED" })).toEqual({
      ok: false,
      reason: "invalid_response",
    });
    const keyless = buildBlsPublicApiRequest({
      seriesIds: [BLS_UNEMPLOYMENT_SERIES_ID],
      startYear: 2025,
      endYear: 2026,
    });
    expect(keyless.url).toBe(
      "https://api.bls.gov/publicAPI/v1/timeseries/data/",
    );
    expect(keyless.body).not.toContain("registrationkey");
    const keyed = buildBlsPublicApiRequest({
      seriesIds: [BLS_UNEMPLOYMENT_SERIES_ID],
      startYear: 2025,
      endYear: 2026,
      apiKey: "synthetic-key",
      baseUrl: "http://macro-fixture:8080",
    });
    expect(keyed.url).toBe(
      "http://macro-fixture:8080/publicAPI/v2/timeseries/data/",
    );
    expect(JSON.parse(keyed.body)).toMatchObject({
      registrationkey: "synthetic-key",
    });
  });

  it("parses BEA GDP data, rejects API errors and builds keyed requests", () => {
    expect(parseBeaGdpResponse(MACRO_BEA_FIXTURE)).toEqual({
      timePeriod: "2026Q3",
      value: "2.4",
      asOf: "2026-09-30T00:00:00.000Z",
      lineDescription: "Gross domestic product",
    });
    expect(
      parseBeaGdpResponse({ BEAAPI: { Error: { APIErrorDescription: "bad" } } }),
    ).toBeNull();
    expect(parseBeaGdpResponse({ BEAAPI: { Results: { Data: [] } } })).toBeNull();
    const beaKey = ["synthetic", "bea", "key"].join("-");
    const url = buildBeaGdpRequest({
      apiKey: beaKey,
      year: 2026,
      baseUrl: "http://macro-fixture:8080",
    });
    const parsed = new URL(url);
    expect(parsed.origin).toBe("http://macro-fixture:8080");
    expect(parsed.pathname).toBe("/api/data/");
    expect(parsed.searchParams.get("UserID")).toBe("synthetic-bea-key");
    expect(parsed.searchParams.get("TableName")).toBe("T10101");
  });

  it("parses sentiment payloads and builds configurable official URLs", () => {
    expect(
      parseFearGreedPayload({
        data: [
          {
            value: "57",
            value_classification: "Greed",
            timestamp: "1798070400",
          },
        ],
      }),
    ).toEqual({
      source: "fear_greed",
      value: 57,
      classification: "Greed",
      timestamp: "2026-12-24T00:00:00.000Z",
    });
    expect(parseFearGreedPayload({ data: [] })).toBeNull();
    expect(
      parseDeribitFundingResponse({
        jsonrpc: "2.0",
        result: {
          instrument_name: "BTC-PERPETUAL",
          funding_8h: 0.0000125,
          timestamp: 1_798_070_400_000,
        },
      }),
    ).toMatchObject({
      instrumentName: "BTC-PERPETUAL",
      funding8h: "0.0000125",
    });
    expect(buildDeribitFundingUrl("http://fixture.test/")).toBe(
      "http://fixture.test/api/v2/public/ticker?instrument_name=BTC-PERPETUAL",
    );
    expect(
      buildDeribitDvolRequest({
        startTimestampMs: 1,
        endTimestampMs: 2,
        baseUrl: "http://fixture.test",
      }),
    ).toBe(
      "http://fixture.test/api/v2/public/get_volatility_index_data?currency=BTC&start_timestamp=1&end_timestamp=2&resolution=3600",
    );
  });
});

describe("macro config env parsing", () => {
  it("uses official endpoints by default and accepts explicit fixture overrides", () => {
    expect(parseMacroConfig({})).toEqual({
      endpoints: DEFAULT_MACRO_ENDPOINTS,
      refreshMs: 300_000,
      timeoutMs: 5_000,
    });
    const parsed = parseMacroConfig({
      CHARTHEART_TREASURY_BASE_URL: " http://macro-fixture:8080/ ",
      CHARTHEART_FED_H10_BASE_URL: "http://macro-fixture:8080",
      CHARTHEART_BLS_BASE_URL: "http://macro-fixture:8080",
      CHARTHEART_BEA_BASE_URL: "http://macro-fixture:8080",
      CHARTHEART_RSS_BASE_URL: "http://macro-fixture:8080",
      CHARTHEART_FEAR_GREED_BASE_URL: "http://macro-fixture:8080",
      CHARTHEART_DERIBIT_BASE_URL: "http://macro-fixture:8080",
      CHARTHEART_MACRO_REFRESH_MS: "60000",
      CHARTHEART_MACRO_TIMEOUT_MS: "1500",
    });
    expect(parsed.refreshMs).toBe(60_000);
    expect(parsed.timeoutMs).toBe(1500);
    expect(parsed.endpoints.treasuryBaseUrl).toBe("http://macro-fixture:8080");
    for (const raw of [
      "ftp://fixture.test",
      "https://user:pass@fixture.test",
      "http://fixture.test/?x=1",
      "http://fixture.test/#frag",
      "not a url",
    ]) {
      expect(() =>
        parseMacroConfig({ CHARTHEART_TREASURY_BASE_URL: raw }),
      ).toThrow(/CHARTHEART_TREASURY_BASE_URL/);
    }
    expect(() =>
      parseMacroConfig({ CHARTHEART_MACRO_REFRESH_MS: "10" }),
    ).toThrow(/CHARTHEART_MACRO_REFRESH_MS/);
    expect(() =>
      parseMacroConfig({ CHARTHEART_MACRO_TIMEOUT_MS: "1.5" }),
    ).toThrow(/CHARTHEART_MACRO_TIMEOUT_MS/);
  });
});
