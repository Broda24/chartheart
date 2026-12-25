import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarketPulse } from "../src/MarketPulse";
import {
  parseMacroRegimeSnapshot,
  type MacroRegimeSnapshot,
} from "../src/macro";
import { RegimeCardPanel } from "../src/RegimeCard";

const COMPUTED_AT = "2026-12-24T10:00:00.000Z";
const SNAPSHOT_ID = `sha256:${"a".repeat(64)}`;
const SNAPSHOT_HASH = "b".repeat(64);

function partialSnapshot(): MacroRegimeSnapshot {
  return {
    ruleSet: {
      id: "macro-regime-score",
      version: "1.0.0",
      weights: {
        yield_curve_2s10s: 25,
        broad_dollar: 20,
        realized_volatility: 20,
        market_breadth: 20,
        crypto_sentiment: 15,
      },
      bands: [
        { id: "risk_off", label: "Risk-off", minScore: 0, maxScore: 39 },
        { id: "neutral", label: "Neutral", minScore: 40, maxScore: 59 },
        { id: "risk_on", label: "Risk-on", minScore: 60, maxScore: 100 },
      ],
    },
    status: "partial",
    score: 60,
    label: "Risk-on",
    labelId: "risk_on",
    coverage: {
      availableWeight: 60,
      totalWeight: 100,
      availableInputs: 3,
      totalInputs: 5,
      complete: false,
    },
    inputs: [
      {
        id: "yield_curve_2s10s",
        label: "Yield curve 2s10y",
        weight: 25,
        perInputScore: 57,
        ruleNote: "10Y minus 2Y par yield spread thresholds.",
        sourceId: "treasury",
        sourceLabel: "US Treasury",
        seriesId: "2Y-10Y",
        rawValue: "0.42",
        unit: "percentage_points",
        frequency: "daily",
        asOf: "2026-12-24T00:00:00.000Z",
        releaseDate: "2026-12-24",
        delayTier: "eod",
        note: "10Y 4.18% minus 2Y 3.76%.",
        status: "available",
        freshness: "delayed",
        fetchedAt: COMPUTED_AT,
        gap: null,
      },
      {
        id: "broad_dollar",
        label: "US Dollar (broad H.10)",
        weight: 20,
        perInputScore: 66,
        ruleNote: "1-day percent change thresholds.",
        sourceId: "fed_h10",
        sourceLabel: "Fed H.10",
        seriesId: "DTWEXBGS",
        rawValue: "-0.31",
        unit: "percent_change",
        frequency: "daily",
        asOf: "2026-12-24T00:00:00.000Z",
        releaseDate: "2026-12-24",
        delayTier: "eod",
        note: "Broad dollar index 103.11.",
        status: "available",
        freshness: "delayed",
        fetchedAt: COMPUTED_AT,
        gap: null,
      },
      {
        id: "realized_volatility",
        label: "Realized volatility (20D)",
        weight: 20,
        perInputScore: null,
        ruleNote: "Annualised realized volatility thresholds.",
        sourceId: "us_equity_market_data",
        sourceLabel: "US equity/ETF daily bars",
        seriesId: null,
        rawValue: null,
        unit: "percent",
        frequency: "daily",
        asOf: null,
        releaseDate: null,
        delayTier: "eod",
        note: null,
        status: "gap",
        freshness: "missing",
        fetchedAt: null,
        gap: {
          code: "source_unavailable",
          sourceId: "us_equity_market_data",
          inputId: "realized_volatility",
          message:
            "Realized volatility is unavailable: no validated US equity/ETF price history source is configured yet; the input is excluded from the weighted score.",
        },
      },
      {
        id: "market_breadth",
        label: "Market breadth",
        weight: 20,
        perInputScore: null,
        ruleNote: "Breadth percentage thresholds.",
        sourceId: "us_equity_breadth",
        sourceLabel: "US equity breadth calculation",
        seriesId: null,
        rawValue: null,
        unit: "percent",
        frequency: "daily",
        asOf: null,
        releaseDate: null,
        delayTier: "eod",
        note: null,
        status: "gap",
        freshness: "missing",
        fetchedAt: null,
        gap: {
          code: "source_unavailable",
          sourceId: "us_equity_breadth",
          inputId: "market_breadth",
          message:
            "Market breadth is unavailable: no validated US equity constituent price history source is configured yet; the input is excluded from the weighted score.",
        },
      },
      {
        id: "crypto_sentiment",
        label: "Crypto sentiment (Fear & Greed)",
        weight: 15,
        perInputScore: 57,
        ruleNote: "Fear & Greed index 0-100 equals score.",
        sourceId: "fear_greed",
        sourceLabel: "Alternative.me Fear & Greed",
        seriesId: "fng",
        rawValue: "57",
        unit: "sentiment_index",
        frequency: "daily",
        asOf: "2026-12-24T00:00:00.000Z",
        releaseDate: "2026-12-24",
        delayTier: "eod",
        note: "Crypto Fear & Greed index: Greed.",
        status: "available",
        freshness: "delayed",
        fetchedAt: COMPUTED_AT,
        gap: null,
      },
    ],
    readings: [
      {
        id: "bea_gdp",
        label: "US real GDP growth",
        sourceId: "bea",
        sourceLabel: "BEA",
        seriesId: "NIPA:T10101:1",
        rawValue: null,
        unit: "percent",
        frequency: "quarterly",
        asOf: null,
        releaseDate: null,
        delayTier: "eod",
        note: null,
        status: "gap",
        freshness: "missing",
        fetchedAt: null,
        gap: {
          code: "missing_credentials",
          sourceId: "bea",
          inputId: null,
          message:
            "BEA unavailable: BEA API UserID is not configured; BEA national accounts are unavailable.",
        },
      },
      {
        id: "bls_cpi",
        label: "US CPI (CPI-U)",
        sourceId: "bls",
        sourceLabel: "BLS",
        seriesId: "CUUR0000SA0",
        rawValue: "324.054",
        unit: "index",
        frequency: "monthly",
        asOf: "2026-11-30T00:00:00.000Z",
        releaseDate: "2026-11-30",
        delayTier: "eod",
        note: "CPI for All Urban Consumers (CPI-U); BLS public API v1 keyless.",
        status: "available",
        freshness: "stale",
        fetchedAt: COMPUTED_AT,
        gap: null,
      },
      {
        id: "treasury_10y",
        label: "US 10-year Treasury yield",
        sourceId: "treasury",
        sourceLabel: "US Treasury",
        seriesId: "10Y",
        rawValue: "4.18",
        unit: "percent",
        frequency: "daily",
        asOf: "2026-12-24T00:00:00.000Z",
        releaseDate: "2026-12-24",
        delayTier: "eod",
        note: "Daily Treasury Par Yield Curve Rates.",
        status: "available",
        freshness: "delayed",
        fetchedAt: COMPUTED_AT,
        gap: null,
      },
    ],
    releases: [
      {
        title: "Federal Reserve issues FOMC statement & projections",
        link: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm",
        publishedAt: "2026-12-18T19:00:00.000Z",
        sourceId: "rss",
        sourceLabel: "Federal Reserve RSS",
        fetchedAt: COMPUTED_AT,
      },
    ],
    gaps: [
      {
        code: "source_unavailable",
        sourceId: "us_equity_market_data",
        inputId: "realized_volatility",
        message:
          "Realized volatility is unavailable: no validated US equity/ETF price history source is configured yet; the input is excluded from the weighted score.",
      },
      {
        code: "source_unavailable",
        sourceId: "us_equity_breadth",
        inputId: "market_breadth",
        message:
          "Market breadth is unavailable: no validated US equity constituent price history source is configured yet; the input is excluded from the weighted score.",
      },
      {
        code: "missing_credentials",
        sourceId: "bea",
        inputId: null,
        message:
          "BEA unavailable: BEA API UserID is not configured; BEA national accounts are unavailable.",
      },
      {
        code: "optional_key_unconfigured",
        sourceId: "bls",
        inputId: null,
        message:
          "BLS optional API key is not configured; keyless BLS public API v1 access is used with lower limits.",
      },
    ],
    computedAt: COMPUTED_AT,
    snapshotId: SNAPSHOT_ID,
    snapshotHash: SNAPSHOT_HASH,
  };
}

function unavailableSnapshot(): MacroRegimeSnapshot {
  const base = partialSnapshot();
  const gapInputs = base.inputs.map((input) => ({
    ...input,
    rawValue: null,
    perInputScore: null,
    status: "gap" as const,
    freshness: "missing" as const,
    fetchedAt: null,
    asOf: null,
    releaseDate: null,
    gap: {
      code: "provider_unavailable",
      sourceId: input.sourceId,
      inputId: input.id,
      message: `${input.sourceLabel} unavailable: The provider returned an unavailable/error response.`,
    },
  }));
  return {
    ...base,
    status: "unavailable",
    score: null,
    label: null,
    labelId: null,
    coverage: {
      availableWeight: 0,
      totalWeight: 100,
      availableInputs: 0,
      totalInputs: 5,
      complete: false,
    },
    inputs: gapInputs,
    readings: base.readings.map((reading) => ({
      ...reading,
      status: "gap",
      rawValue: null,
      asOf: null,
      fetchedAt: null,
      freshness: "missing",
      gap: {
        code: "provider_unavailable",
        sourceId: reading.sourceId,
        inputId: null,
        message: `${reading.sourceLabel} unavailable: The provider returned an unavailable/error response.`,
      },
    })),
    releases: [],
    gaps: [
      ...gapInputs.map((input) => ({ ...input.gap })),
      {
        code: "missing_release_feed",
        sourceId: "rss",
        inputId: null,
        message: "Federal Reserve RSS returned no validated release items.",
      },
    ],
  };
}

describe("RegimeCard display and states", () => {
  it("renders gauge, label, score, inputs, weights, sources, gaps and releases from the snapshot", () => {
    const snapshot = partialSnapshot();
    const html = renderToStaticMarkup(
      <RegimeCardPanel
        state={{ kind: "ready", snapshot }}
        onRetry={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="regime-card"');
    expect(html).toContain('data-status="partial"');
    expect(html).toContain('data-score="60"');
    expect(html).toContain('data-label-id="risk_on"');
    expect(html).toContain("Rule set v1.0.0");
    expect(html).toContain('role="img"');
    expect(html).toContain(
      'aria-label="Macro regime score 60 out of 100: Risk-on"',
    );
    expect(html).toContain('data-testid="regime-score"');
    expect(html).toContain(">60<");
    expect(html).toContain('data-testid="regime-label"');
    expect(html).toContain("Risk-on");
    expect(html).toContain("3 / 5 inputs");
    expect(html).toContain("60% weight");
    expect(html).toContain("Weight 25%");
    expect(html).toContain("Weight 20%");
    expect(html).toContain("Weight 15%");
    expect(html).toContain("+0.42 pp");
    expect(html).toContain("-0.31%");
    expect(html).toContain("57 / 100");
    expect(html).toContain("Score 57");
    expect(html).toContain("Score 66");
    expect(html).toContain("No score (gap)");
    expect(html).toContain("US Treasury");
    expect(html).toContain("2Y-10Y");
    expect(html).toContain("Fed H.10");
    expect(html).toContain("DTWEXBGS");
    expect(html).toContain("Alternative.me Fear &amp; Greed");
    expect(html).toContain("Percentage points (pp)");
    expect(html).toContain("Percent change (%)");
    expect(html).toContain("Fear &amp; Greed index (0–100)");
    expect(html).toContain("Daily");
    expect(html).toContain("2026-12-24 00:00:00 UTC");
    expect(html).toContain("Release 2026-12-24");
    expect(html).toContain("Delayed");
    expect(html).toContain("Realized volatility is unavailable");
    expect(html).toContain("Market breadth is unavailable");
    expect(html).toContain("BEA API UserID is not configured");
    expect(html).toContain("BLS optional API key is not configured");
    expect(html).toContain("Data gaps");
    expect(html).toContain("4.18%");
    expect(html).toContain("324.054");
    expect(html).toContain("Federal Reserve issues FOMC statement");
    expect(html).toContain(
      'href="https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm"',
    );
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html).toContain("Computed 2026-12-24 10:00:00 UTC");
    expect(html).toContain("Deterministic");
    expect(html).not.toContain("Not configured");
  });

  it("renders accessible loading and error states without inventing scores", () => {
    const loading = renderToStaticMarkup(
      <RegimeCardPanel state={{ kind: "loading" }} onRetry={() => undefined} />,
    );
    expect(loading).toContain('data-testid="regime-loading"');
    expect(loading).toContain('role="status"');
    expect(loading).toContain("Loading macro-regime inputs");
    expect(loading).toContain("Dependency: Chartheart API /api/macro/regime");
    expect(loading).not.toContain('data-testid="regime-score"');
    expect(loading).not.toContain('data-testid="regime-gauge"');

    const error = renderToStaticMarkup(
      <RegimeCardPanel
        state={{
          kind: "load_error",
          message: "Cannot reach the Chartheart API.",
        }}
        onRetry={() => undefined}
      />,
    );
    expect(error).toContain('data-testid="regime-error"');
    expect(error).toContain('role="alert"');
    expect(error).toContain("Macro regime unavailable");
    expect(error).toContain("Cannot reach the Chartheart API.");
    expect(error).toContain('data-testid="regime-retry"');
    expect(error).not.toContain('data-testid="regime-score"');
  });

  it("renders the unavailable empty state with named dependency gaps and no score", () => {
    const html = renderToStaticMarkup(
      <RegimeCardPanel
        state={{ kind: "ready", snapshot: unavailableSnapshot() }}
        onRetry={() => undefined}
      />,
    );
    expect(html).toContain('data-status="unavailable"');
    expect(html).toContain('data-testid="regime-empty"');
    expect(html).toContain("No validated macro-regime inputs available");
    expect(html).toContain("0 / 5 inputs");
    expect(html).toContain("Data gaps");
    expect(html).toContain("Federal Reserve RSS returned no validated release items");
    expect(html).toContain("No validated official releases are available");
    expect(html).not.toContain('data-testid="regime-score"');
    expect(html).not.toContain('data-testid="regime-gauge"');
    expect(html).not.toContain("out of 100");
  });
});

describe("Macro regime client snapshot parser", () => {
  it("accepts a validated partial snapshot and rejects inconsistent shapes", () => {
    const snapshot = partialSnapshot();
    expect(parseMacroRegimeSnapshot(snapshot)).toEqual(snapshot);
    expect(
      parseMacroRegimeSnapshot({ ...snapshot, score: 61 }),
    ).not.toBeNull(); // client only checks shape; server validates score consistency
    expect(parseMacroRegimeSnapshot({ ...snapshot, score: 101 })).toBeNull();
    expect(parseMacroRegimeSnapshot({ ...snapshot, score: null })).not.toBeNull();
    expect(parseMacroRegimeSnapshot({ ...snapshot, inputs: [] })).toBeNull();
    expect(
      parseMacroRegimeSnapshot({ ...snapshot, snapshotId: "not-a-hash" }),
    ).toBeNull();
    expect(
      parseMacroRegimeSnapshot({
        ...snapshot,
        inputs: snapshot.inputs.map((input, index) =>
          index === 0 ? { ...input, weight: 99 } : input,
        ),
      }),
    ).toBeNull();
  });

  it("renders the regime card shell inside Market Pulse without an LLM", () => {
    const html = renderToStaticMarkup(
      <MarketPulse onRefreshSession={() => Promise.resolve()} />,
    );
    expect(html).toContain("Macro-Regime Score");
    expect(html).toContain('data-testid="regime-card"');
    expect(html).toContain("Loading macro-regime inputs");
    expect(html).toContain("Rule set pending");
  });
});
