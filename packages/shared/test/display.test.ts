import { describe, expect, it } from "vitest";
import {
  TABULAR_NUMBERS_CLASS,
  addDecimalStrings,
  formatDelayTierLabel,
  formatFreshnessLabel,
  formatInstrumentPrice,
  formatMacroFrequency,
  formatMacroUnit,
  formatMacroValue,
  formatPercentChange,
  formatPrice,
  formatPriceForSpec,
  formatQuantity,
  formatQuotePrice,
  formatStaleThreshold,
  formatTimestampInTimeZone,
  formatUtcTimestamp,
  normalizeDecimalString,
  roundDecimalString,
  tabularNumberClassName,
} from "@chartheart/shared";

describe("price formatting helpers", () => {
  it("formats USD and other currencies with per-symbol precision and grouping", () => {
    expect(formatQuotePrice("96123.45", 2, "USD")).toBe("$96,123.45");
    expect(formatQuotePrice("0.5", 2, "USD")).toBe("$0.50");
    expect(formatQuotePrice("1", 2, "USD")).toBe("$1.00");
    expect(formatQuotePrice("123456789012345678.9", 2, "USD")).toBe(
      "$123,456,789,012,345,678.90",
    );
    expect(formatQuotePrice("100.15", 2, "EUR")).toBe("100.15 EUR");
    expect(formatQuotePrice("-1", 2, "USD")).toBe("-1");
    expect(formatQuotePrice("96123.45", 2, "JPY")).toBe("96,123.45 JPY");

    expect(formatInstrumentPrice("BTC-USD", "96123.4")).toBe("$96,123.40");
    expect(formatInstrumentPrice("ETH-USD", "3456.789")).toBe("$3,456.79");
    expect(formatInstrumentPrice("UNKNOWN", "12.345")).toBe("12.345");
    expect(formatPriceForSpec("1234.565", { precision: 2, currency: "USD" })).toBe(
      "$1,234.57",
    );
    expect(formatPrice("-1234.565", 2, "USD")).toBe("-$1,234.57");
    expect(formatPrice("1234.5", 0, "USD")).toBe("$1,235");
  });

  it("rounds half-up (away from zero) at precision boundaries", () => {
    expect(formatQuotePrice("1234.567", 2, "USD")).toBe("$1,234.57");
    expect(formatQuotePrice("999.995", 2, "USD")).toBe("$1,000.00");
    expect(formatQuotePrice("0.005", 2, "USD")).toBe("$0.01");
    expect(formatQuotePrice("0.004", 2, "USD")).toBe("$0.00");
    expect(formatQuotePrice("1234.5", 0, "USD")).toBe("$1,235");
    expect(formatQuotePrice("1234.4", 0, "USD")).toBe("$1,234");
    expect(roundDecimalString("999.995", 2)).toBe("1000.00");
    expect(roundDecimalString("0.005", 2)).toBe("0.01");
    expect(roundDecimalString("-0.005", 2)).toBe("-0.01");
    expect(roundDecimalString("-1.235", 2)).toBe("-1.24");
    expect(roundDecimalString("-0.004", 2)).toBe("0.00");
    expect(roundDecimalString("not-a-number", 2)).toBeNull();
    expect(roundDecimalString("1.2", 19)).toBeNull();
  });

  it("formats quantities, signed percentages and tabular-number classes", () => {
    expect(formatQuantity("1234.5678")).toBe("1,234.5678");
    expect(formatQuantity("1234.5678", 2)).toBe("1,234.57");
    expect(formatQuantity("-0.500")).toBe("-0.5");
    expect(formatPercentChange("1.2345")).toBe("+1.23%");
    expect(formatPercentChange("-0.5")).toBe("-0.50%");
    expect(formatPercentChange("0.004")).toBe("0.00%");
    expect(formatPercentChange("not-a-number")).toBe("not-a-number");
    expect(tabularNumberClassName()).toBe(TABULAR_NUMBERS_CLASS);
    expect(tabularNumberClassName("market-price mono")).toBe(
      "market-price mono tabular-nums",
    );
    expect(tabularNumberClassName("market-price tabular-nums")).toBe(
      "market-price tabular-nums",
    );
  });

  it("property: seeded decimal rounding and formatting keep precision and grouping invariants", () => {
    let seed = 987_654_321;
    const next = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed;
    };
    for (let index = 0; index < 250; index += 1) {
      const integerDigits = 1 + (next() % 12);
      let integer = String(1 + (next() % 9));
      for (let digit = 1; digit < integerDigits; digit += 1) {
        integer += String(next() % 10);
      }
      const fractionLength = 1 + (next() % 6);
      let fraction = "";
      for (let digit = 0; digit < fractionLength; digit += 1) {
        fraction += String(next() % 10);
      }
      const precision = next() % 4;
      const value = `${integer}.${fraction}`;
      const rounded = roundDecimalString(value, precision);
      expect(rounded).not.toBeNull();
      const roundedValue = rounded ?? "";
      expect(roundedValue).toMatch(
        precision === 0
          ? /^\d+$/
          : new RegExp(`^\\d+\\.\\d{${precision}}$`),
      );
      const difference = Math.abs(Number(roundedValue) - Number(value));
      expect(difference).toBeLessThanOrEqual(0.5 * 10 ** -precision + 1e-9);
      expect(roundDecimalString(roundedValue, precision)).toBe(roundedValue);

      const formatted = formatQuotePrice(value, precision, "USD");
      expect(formatted.startsWith("$")).toBe(true);
      expect(formatted).not.toContain("NaN");
      const unformatted = formatted.slice(1).replaceAll(",", "");
      expect(unformatted).toBe(roundedValue);
      expect(formatPriceForSpec(value, { precision, currency: "USD" })).toBe(
        formatted,
      );
    }

    expect(addDecimalStrings("0.1", "0.2")).toBe("0.3");
    expect(addDecimalStrings("-1.25", "0.5")).toBe("-0.75");
    expect(addDecimalStrings("999999999999999999.99", "0.01")).toBe(
      "1000000000000000000",
    );
    expect(normalizeDecimalString("-0001.2300")).toBeNull();
    expect(normalizeDecimalString("-1.2300")).toBe("-1.23");
  });
});

describe("timestamp and label formatting helpers", () => {
  it("formats UTC timestamps with explicit timezone and stable golden output", () => {
    expect(formatUtcTimestamp("2026-12-25T10:00:00.000Z")).toBe(
      "2026-12-25 10:00:00 UTC",
    );
    expect(formatUtcTimestamp("2026-12-25T11:00:00+01:00")).toBe(
      "2026-12-25 10:00:00 UTC",
    );
    expect(formatUtcTimestamp(Date.parse("2026-12-25T10:00:00.000Z"))).toBe(
      "2026-12-25 10:00:00 UTC",
    );
    expect(formatUtcTimestamp("not-a-date")).toBe("not-a-date");

    expect(formatTimestampInTimeZone("2026-12-25T10:00:00.000Z", "UTC")).toBe(
      "2026-12-25 10:00:00 UTC",
    );
    expect(
      formatTimestampInTimeZone("2026-12-25T10:00:00.000Z", "Europe/Berlin"),
    ).toMatch(/^2026-12-25 11:00:00 (CET|GMT\+1)$/);
    expect(
      formatTimestampInTimeZone("2026-07-01T10:00:00.000Z", "Europe/Berlin"),
    ).toMatch(/^2026-07-01 12:00:00 (CEST|GMT\+2)$/);
    expect(formatTimestampInTimeZone("not-a-date", "UTC")).toBe("not-a-date");
  });

  it("formats stale thresholds, delay tiers and freshness labels consistently", () => {
    expect(formatStaleThreshold(30_000)).toBe("30 s");
    expect(formatStaleThreshold(1_500)).toBe("1500 ms");
    expect(formatDelayTierLabel("real-time")).toBe("Real-time");
    expect(formatDelayTierLabel("delayed")).toBe("Delayed");
    expect(formatDelayTierLabel("eod")).toBe("End of day");
    expect(formatFreshnessLabel("live")).toBe("Live");
    expect(formatFreshnessLabel("stale")).toBe("Stale");
    expect(formatFreshnessLabel("delayed")).toBe("Delayed");
    expect(formatFreshnessLabel("cached")).toBe("Cached");
    expect(formatFreshnessLabel("missing")).toBe("Missing");
  });

  it("formats validated macro values, units and frequencies consistently", () => {
    expect(formatMacroValue("0.42", "percentage_points")).toBe("+0.42 pp");
    expect(formatMacroValue("-1.005", "percentage_points")).toBe("-1.01 pp");
    expect(formatMacroValue("0", "percentage_points")).toBe("0.00 pp");
    expect(formatMacroValue("-0.31", "percent_change")).toBe("-0.31%");
    expect(formatMacroValue("0.31", "percent_change")).toBe("+0.31%");
    expect(formatMacroValue("14.8", "percent")).toBe("14.80%");
    expect(formatMacroValue("4.2", "percent")).toBe("4.20%");
    expect(formatMacroValue("0.00125", "percent_funding")).toBe("0.00125%");
    expect(formatMacroValue("103.11", "index")).toBe("103.11");
    expect(formatMacroValue("57", "sentiment_index")).toBe("57 / 100");
    expect(formatMacroValue("not-a-number", "percent")).toBe("not-a-number");
    expect(formatMacroUnit("percentage_points")).toBe("Percentage points (pp)");
    expect(formatMacroUnit("percent_change")).toBe("Percent change (%)");
    expect(formatMacroUnit("percent")).toBe("Percent (%)");
    expect(formatMacroUnit("percent_funding")).toBe(
      "Percent (8h funding rate)",
    );
    expect(formatMacroUnit("index")).toBe("Index");
    expect(formatMacroUnit("sentiment_index")).toBe(
      "Fear & Greed index (0–100)",
    );
    expect(formatMacroFrequency("daily")).toBe("Daily");
    expect(formatMacroFrequency("weekly")).toBe("Weekly");
    expect(formatMacroFrequency("monthly")).toBe("Monthly");
    expect(formatMacroFrequency("quarterly")).toBe("Quarterly");
    expect(formatMacroFrequency("intraday")).toBe("Intraday");
    expect(formatMacroFrequency("event")).toBe("Event");
  });
});
