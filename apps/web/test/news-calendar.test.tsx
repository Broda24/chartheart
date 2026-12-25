import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarketPulse } from "../src/MarketPulse";
import { NewsCalendarPanel } from "../src/NewsCalendar";
import {
  parseNewsCalendarSnapshot,
  type NewsCalendarSnapshot,
} from "../src/news-calendar";

const NOW = "2026-12-24T10:00:00.000Z";

function calendarFixture(): NewsCalendarSnapshot {
  return {
    generatedAt: NOW,
    snapshotId: `sha256:${"a".repeat(64)}`,
    snapshotHash: "b".repeat(64),
    news: [
      {
        id: "news:0123456789abcdef",
        title: "Federal Reserve issues FOMC statement & projections",
        link: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm",
        sourceId: "fed_rss",
        sourceLabel: "Federal Reserve RSS",
        publishedAt: "2026-12-18T19:00:00.000Z",
        fetchedAt: NOW,
      },
    ],
    releases: [
      {
        id: "treasury_10y",
        title: "US 10-year Treasury yield",
        details: "Daily Treasury Par Yield Curve Rates.",
        sourceId: "treasury",
        sourceLabel: "US Treasury",
        link: "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve",
        seriesId: "10Y",
        unit: "percent",
        frequency: "daily",
        delayTier: "eod",
        releaseDate: "2026-12-24",
        asOf: "2026-12-24T00:00:00.000Z",
        fetchedAt: NOW,
        rawValue: "4.18",
        freshness: "delayed",
        status: "available",
        keyState: "not_required",
        note: "Daily Treasury Par Yield Curve Rates (10-year constant maturity).",
        placeholder: null,
        gap: null,
      },
      {
        id: "fed_h10_broad_dollar",
        title: "Broad US dollar index (H.10)",
        details: "Nominal Broad U.S. Dollar Index (DTWEXBGS).",
        sourceId: "fed_h10",
        sourceLabel: "Fed H.10",
        link: "https://www.federalreserve.gov/releases/h10/current/",
        seriesId: "DTWEXBGS",
        unit: "index",
        frequency: "daily",
        delayTier: "eod",
        releaseDate: "2026-12-24",
        asOf: "2026-12-24T00:00:00.000Z",
        fetchedAt: NOW,
        rawValue: "103.11",
        freshness: "delayed",
        status: "available",
        keyState: "not_required",
        note: null,
        placeholder: null,
        gap: null,
      },
      {
        id: "bls_cpi",
        title: "US CPI (CPI-U)",
        details: "Consumer Price Index for All Urban Consumers.",
        sourceId: "bls",
        sourceLabel: "BLS",
        link: "https://www.bls.gov/cpi/",
        seriesId: "CUUR0000SA0",
        unit: "index",
        frequency: "monthly",
        delayTier: "eod",
        releaseDate: "2026-11-30",
        asOf: "2026-11-30T00:00:00.000Z",
        fetchedAt: NOW,
        rawValue: "324.054",
        freshness: "stale",
        status: "available",
        keyState: "optional_key_missing",
        note: "CPI for All Urban Consumers (CPI-U); BLS public API v1 keyless.",
        placeholder:
          "BLS optional API key is not configured; keyless BLS public API v1 access is used with lower limits.",
        gap: null,
      },
      {
        id: "bls_unemployment",
        title: "US unemployment rate",
        details: "Unemployment rate, seasonally adjusted (LNS14000000).",
        sourceId: "bls",
        sourceLabel: "BLS",
        link: "https://www.bls.gov/cps/",
        seriesId: "LNS14000000",
        unit: "percent",
        frequency: "monthly",
        delayTier: "eod",
        releaseDate: "2026-11-30",
        asOf: "2026-11-30T00:00:00.000Z",
        fetchedAt: NOW,
        rawValue: "4.2",
        freshness: "stale",
        status: "available",
        keyState: "optional_key_missing",
        note: "Unemployment rate; BLS public API v1 keyless.",
        placeholder:
          "BLS optional API key is not configured; keyless BLS public API v1 access is used with lower limits.",
        gap: null,
      },
      {
        id: "bea_gdp",
        title: "US real GDP growth",
        details: "Real GDP percent change from preceding period.",
        sourceId: "bea",
        sourceLabel: "BEA",
        link: "https://www.bea.gov/data/gdp/gross-domestic-product",
        seriesId: "NIPA:T10101:1",
        unit: "percent",
        frequency: "quarterly",
        delayTier: "eod",
        releaseDate: null,
        asOf: null,
        fetchedAt: null,
        rawValue: null,
        freshness: "missing",
        status: "gap",
        keyState: "key_missing",
        note: null,
        placeholder:
          "BEA API UserID is not configured; BEA national accounts are unavailable.",
        gap: {
          code: "missing_credentials",
          sourceId: "bea",
          itemId: "bea_gdp",
          message:
            "BEA unavailable: BEA API UserID is not configured; BEA national accounts are unavailable.",
        },
      },
    ],
    sources: [
      {
        id: "fed_rss",
        label: "Federal Reserve RSS",
        category: "official_news",
        url: "https://www.federalreserve.gov/feeds/press_all.xml",
        status: "available",
        keyState: "not_required",
        placeholder: null,
        fetchedAt: NOW,
        itemCount: 1,
      },
      {
        id: "treasury",
        label: "US Treasury",
        category: "macro_release",
        url: "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve",
        status: "available",
        keyState: "not_required",
        placeholder: null,
        fetchedAt: NOW,
        itemCount: 1,
      },
      {
        id: "fed_h10",
        label: "Fed H.10",
        category: "macro_release",
        url: "https://www.federalreserve.gov/releases/h10/current/",
        status: "available",
        keyState: "not_required",
        placeholder: null,
        fetchedAt: NOW,
        itemCount: 1,
      },
      {
        id: "bls",
        label: "BLS",
        category: "macro_release",
        url: "https://www.bls.gov/",
        status: "available",
        keyState: "optional_key_missing",
        placeholder:
          "BLS optional API key is not configured; keyless BLS public API v1 access is used with lower limits.",
        fetchedAt: NOW,
        itemCount: 2,
      },
      {
        id: "bea",
        label: "BEA",
        category: "macro_release",
        url: "https://www.bea.gov/",
        status: "key_missing",
        keyState: "key_missing",
        placeholder:
          "BEA API UserID is not configured; BEA national accounts are unavailable.",
        fetchedAt: NOW,
        itemCount: 1,
      },
    ],
    gaps: [
      {
        code: "missing_credentials",
        sourceId: "bea",
        itemId: "bea_gdp",
        message:
          "BEA unavailable: BEA API UserID is not configured; BEA national accounts are unavailable.",
      },
      {
        code: "optional_key_unconfigured",
        sourceId: "bls",
        itemId: null,
        message:
          "BLS optional API key is not configured; keyless BLS public API v1 access is used with lower limits.",
      },
    ],
  };
}

describe("news and release calendar client parser", () => {
  it("accepts a validated calendar snapshot and rejects unsafe or inconsistent payloads", () => {
    const calendar = calendarFixture();
    expect(parseNewsCalendarSnapshot(calendar)).toEqual(calendar);
    expect(
      parseNewsCalendarSnapshot({
        ...calendar,
        news: [
          {
            ...calendar.news[0],
            link: "https://evil.example.test/phish",
          },
        ],
      }),
    ).toBeNull();
    expect(
      parseNewsCalendarSnapshot({
        ...calendar,
        sources: [
          {
            ...calendar.sources[0],
            url: "https://www.federalreserve.gov.evil.test/feed.xml",
          },
        ],
      }),
    ).toBeNull();
    expect(
      parseNewsCalendarSnapshot({
        ...calendar,
        releases: [...calendar.releases].reverse(),
      }),
    ).toBeNull();
    expect(
      parseNewsCalendarSnapshot({
        ...calendar,
        releases: [
          {
            ...calendar.releases[4],
            rawValue: "2.4",
          },
        ],
      }),
    ).toBeNull();
    expect(
      parseNewsCalendarSnapshot({
        ...calendar,
        gaps: [],
      }),
    ).toBeNull();
  });
});

describe("news and release calendar view", () => {
  it("renders official sources, timestamps, release details, gaps and BLS/BEA key placeholders", () => {
    const calendar = calendarFixture();
    const html = renderToStaticMarkup(
      <NewsCalendarPanel
        state={{ kind: "ready", calendar }}
        onRetry={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="news-calendar"');
    expect(html).toContain('data-state="ready"');
    expect(html).toContain(`data-snapshot-id="${calendar.snapshotId}"`);
    expect(html).toContain("Deterministic · no LLM");
    expect(html).toContain("Federal Reserve RSS (fed_rss)");
    expect(html).toContain("Official news");
    expect(html).toContain("Federal Reserve issues FOMC statement &amp; projections");
    expect(html).toContain(
      'href="https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm"',
    );
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("Published 2026-12-18 19:00:00 UTC");
    expect(html).toContain("Fetched 2026-12-24 10:00:00 UTC");
    expect(html).toContain('data-testid="release-item-treasury_10y"');
    expect(html).toContain('data-raw-value="4.18"');
    expect(html).toContain("4.18%");
    expect(html).toContain("4.18");
    expect(html).toContain("324.054");
    expect(html).toContain("4.20%");
    expect(html).toContain("Release date");
    expect(html).toContain("2026-12-24");
    expect(html).toContain("Monthly");
    expect(html).toContain("Quarterly");
    expect(html).toContain("End of day");
    expect(html).toContain('data-testid="news-source-bls"');
    expect(html).toContain('data-key-state="optional_key_missing"');
    expect(html).toContain("BLS optional API key is not configured");
    expect(html).toContain('data-testid="news-source-bea"');
    expect(html).toContain('data-status="key_missing"');
    expect(html).toContain('data-testid="release-gap-bea_gdp"');
    expect(html).toContain("BEA API UserID is not configured");
    expect(html).not.toContain('data-testid="release-value-bea_gdp"');
    expect(html).toContain('data-testid="news-calendar-gaps"');
    expect(html).toContain('data-gap-code="optional_key_unconfigured"');
  });

  it("renders accessible loading, error and empty states naming dependencies", () => {
    const loading = renderToStaticMarkup(
      <NewsCalendarPanel
        state={{ kind: "loading" }}
        onRetry={() => undefined}
      />,
    );
    expect(loading).toContain('data-testid="news-calendar-loading"');
    expect(loading).toContain('role="status"');
    expect(loading).toContain("Loading official news and macro release calendar");
    expect(loading).toContain("/api/news/calendar");
    expect(loading).not.toContain('data-testid="news-item-0"');

    const error = renderToStaticMarkup(
      <NewsCalendarPanel
        state={{ kind: "error", message: "calendar fixture failure" }}
        onRetry={() => undefined}
      />,
    );
    expect(error).toContain('data-testid="news-calendar-error"');
    expect(error).toContain('role="alert"');
    expect(error).toContain("calendar fixture failure");
    expect(error).toContain("Retry official news");

    const empty = renderToStaticMarkup(
      <NewsCalendarPanel
        state={{
          kind: "ready",
          calendar: {
            ...calendarFixture(),
            news: [],
            releases: [],
            sources: [],
            gaps: [],
          },
        }}
        onRetry={() => undefined}
      />,
    );
    expect(empty).toContain('data-testid="news-sources-empty"');
    expect(empty).toContain("Federal Reserve RSS");
    expect(empty).toContain('data-testid="news-empty"');
    expect(empty).toContain("No validated official news items");
    expect(empty).toContain('data-testid="release-empty"');
    expect(empty).toContain("No validated release calendar entries");
  });

  it("assembles Market Pulse with regime, quote, snapshot, watchlist, movers and news sections", () => {
    const html = renderToStaticMarkup(
      <MarketPulse onRefreshSession={() => Promise.resolve()} />,
    );
    expect(html).toContain('data-testid="market-pulse-page"');
    expect(html).toContain("Deterministic market home");
    expect(html).toContain("Open Charts");
    expect(html).toContain('data-testid="regime-card"');
    expect(html).toContain('data-testid="market-pulse-card"');
    expect(html).toContain('data-testid="snapshot-tiles"');
    expect(html).toContain('data-testid="watchlist"');
    expect(html).toContain('data-testid="top-movers"');
    expect(html).toContain('data-testid="news-calendar"');
    expect(html).toContain("Loading official news and macro release calendar");
  });
});
