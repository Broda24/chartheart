import { describe, expect, it } from "vitest";
import { trimTrailingSlashes } from "@chartheart/shared";

describe("trimTrailingSlashes", () => {
  it("removes only trailing slashes and preserves other content", () => {
    expect(trimTrailingSlashes("")).toBe("");
    expect(trimTrailingSlashes("https://api.coinbase.com")).toBe(
      "https://api.coinbase.com",
    );
    expect(trimTrailingSlashes("https://api.coinbase.com/")).toBe(
      "https://api.coinbase.com",
    );
    expect(trimTrailingSlashes("https://api.coinbase.com///v1///")).toBe(
      "https://api.coinbase.com///v1",
    );
    expect(trimTrailingSlashes("////")).toBe("");
  });

  it("handles very long trailing-slash runs in linear time", () => {
    const base = "http://coinbase-fixture:8080";
    expect(trimTrailingSlashes(`${base}${"/".repeat(200_000)}`)).toBe(base);
  });
});
