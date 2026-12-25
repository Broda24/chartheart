import { describe, expect, it } from "vitest";
import {
  NEWS_CALENDAR_PATH,
  createLogger,
  newsCalendarSnapshotSchema,
} from "@chartheart/shared";
import { parseMacroConfig } from "../src/macro/config.js";
import { MacroRegimeService } from "../src/macro/service.js";
import { createMacroFixtureTransport } from "./support/macro-fixtures.js";
import type {
  ProviderHttpRequest,
  ProviderHttpResponse,
  ProviderTransport,
} from "../src/provider/transport.js";

const NOW = new Date("2026-12-24T10:00:00.000Z");
const silentLogger = createLogger({ level: "silent" });

function serviceWithTransport(
  transport: ProviderTransport,
  loadSecrets?: () => Promise<{
    readonly bls: { readonly apiKey: string | null; readonly note: string | null };
    readonly bea: { readonly apiKey: string | null; readonly note: string | null };
  }>,
): MacroRegimeService {
  return new MacroRegimeService({
    transport,
    endpoints: parseMacroConfig({}).endpoints,
    clock: () => NOW,
    logger: silentLogger,
    ...(loadSecrets === undefined ? {} : { loadSecrets }),
  });
}

describe("official news and macro release calendar assembly", () => {
  it("assembles validated news, release details, sources and explicit BLS/BEA key placeholders from official fixtures", async () => {
    const fixture = createMacroFixtureTransport();
    const service = serviceWithTransport(fixture.transport);
    const calendar = await service.getNewsCalendar();

    expect(newsCalendarSnapshotSchema.parse(calendar)).toEqual(calendar);
    expect(calendar.generatedAt).toBe(NOW.toISOString());
    expect(calendar.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(calendar.snapshotHash).toMatch(/^[0-9a-f]{64}$/);

    expect(calendar.news).toHaveLength(1);
    const news = calendar.news[0];
    expect(news).toMatchObject({
      title: "Federal Reserve issues FOMC statement & projections",
      link: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm",
      sourceId: "fed_rss",
      sourceLabel: "Federal Reserve RSS",
      publishedAt: "2026-12-18T19:00:00.000Z",
      fetchedAt: NOW.toISOString(),
    });
    expect(news?.id).toMatch(/^news:[0-9a-f]{16}$/);

    const releases = Object.fromEntries(
      calendar.releases.map((release) => [release.id, release]),
    );
    expect(releases.treasury_10y).toMatchObject({
      status: "available",
      sourceId: "treasury",
      sourceLabel: "US Treasury",
      rawValue: "4.18",
      unit: "percent",
      frequency: "daily",
      releaseDate: "2026-12-24",
      asOf: "2026-12-24T00:00:00.000Z",
      fetchedAt: NOW.toISOString(),
      freshness: "delayed",
      keyState: "not_required",
      gap: null,
    });
    expect(releases.fed_h10_broad_dollar).toMatchObject({
      status: "available",
      sourceId: "fed_h10",
      rawValue: "103.11",
      unit: "index",
      releaseDate: "2026-12-24",
      freshness: "delayed",
    });
    expect(releases.bls_cpi).toMatchObject({
      status: "available",
      sourceId: "bls",
      rawValue: "324.054",
      unit: "index",
      releaseDate: "2026-11-30",
      keyState: "optional_key_missing",
      gap: null,
    });
    expect(releases.bls_cpi?.placeholder).toContain(
      "BLS optional API key is not configured",
    );
    expect(releases.bls_unemployment).toMatchObject({
      status: "available",
      rawValue: "4.2",
      unit: "percent",
      keyState: "optional_key_missing",
    });
    expect(releases.bea_gdp).toMatchObject({
      status: "gap",
      sourceId: "bea",
      rawValue: null,
      asOf: null,
      releaseDate: null,
      fetchedAt: null,
      freshness: "missing",
      keyState: "key_missing",
    });
    expect(releases.bea_gdp?.gap?.code).toBe("missing_credentials");
    expect(releases.bea_gdp?.gap?.message).toContain(
      "BEA API UserID is not configured",
    );
    expect(releases.bea_gdp?.placeholder).toContain(
      "BEA API UserID is not configured",
    );

    const sources = Object.fromEntries(
      calendar.sources.map((source) => [source.id, source]),
    );
    expect(Object.keys(sources)).toEqual([
      "fed_rss",
      "treasury",
      "fed_h10",
      "bls",
      "bea",
    ]);
    expect(sources.fed_rss).toMatchObject({
      status: "available",
      keyState: "not_required",
      itemCount: 1,
      fetchedAt: NOW.toISOString(),
    });
    expect(sources.bls).toMatchObject({
      status: "available",
      keyState: "optional_key_missing",
      itemCount: 2,
    });
    expect(sources.bls?.placeholder).toContain(
      "BLS optional API key is not configured",
    );
    expect(sources.bea).toMatchObject({
      status: "key_missing",
      keyState: "key_missing",
      itemCount: 1,
    });
    expect(sources.bea?.placeholder).toContain("BEA API UserID is not configured");

    expect(
      calendar.gaps.some(
        (gap) =>
          gap.code === "optional_key_unconfigured" && gap.sourceId === "bls",
      ),
    ).toBe(true);
    expect(
      calendar.gaps.some(
        (gap) =>
          gap.code === "missing_credentials" &&
          gap.sourceId === "bea" &&
          gap.itemId === "bea_gdp",
      ),
    ).toBe(true);
    for (const link of [
      ...calendar.news.map((item) => item.link),
      ...calendar.releases.flatMap((release) =>
        release.link === null ? [] : [release.link],
      ),
      ...calendar.sources.map((source) => source.url),
    ]) {
      expect(link.startsWith("https://")).toBe(true);
    }
  });

  it("marks BLS/BEA configured keys and exposes validated BEA GDP without key gaps", async () => {
    const fixture = createMacroFixtureTransport();
    const blsKey = "synthetic-bls-calendar-key";
    const beaKey = "synthetic-bea-calendar-key";
    const service = serviceWithTransport(fixture.transport, () =>
      Promise.resolve({
        bls: { apiKey: blsKey, note: null },
        bea: { apiKey: beaKey, note: null },
      }),
    );
    const calendar = await service.getNewsCalendar();
    expect(newsCalendarSnapshotSchema.parse(calendar)).toEqual(calendar);
    const releases = Object.fromEntries(
      calendar.releases.map((release) => [release.id, release]),
    );
    expect(releases.bls_cpi).toMatchObject({
      status: "available",
      keyState: "configured",
      placeholder: null,
      rawValue: "324.054",
    });
    expect(releases.bea_gdp).toMatchObject({
      status: "available",
      keyState: "configured",
      placeholder: null,
      rawValue: "2.4",
      unit: "percent",
      frequency: "quarterly",
      releaseDate: "2026-09-30",
      freshness: "stale",
      gap: null,
    });
    const sources = Object.fromEntries(
      calendar.sources.map((source) => [source.id, source]),
    );
    expect(sources.bls).toMatchObject({
      status: "available",
      keyState: "configured",
      placeholder: null,
    });
    expect(sources.bea).toMatchObject({
      status: "available",
      keyState: "configured",
      placeholder: null,
    });
    expect(
      calendar.gaps.some((gap) => gap.sourceId === "bls"),
    ).toBe(false);
    expect(
      calendar.gaps.some(
        (gap) => gap.sourceId === "bea" && gap.itemId === null,
      ),
    ).toBe(false);
    expect(JSON.stringify(calendar)).not.toContain(blsKey);
    expect(JSON.stringify(calendar)).not.toContain(beaKey);
  });

  it("rejects non-official RSS links and never renders them", async () => {
    const baseFixture = createMacroFixtureTransport();
    const maliciousLink = "https://evil.example.test/fake-release";
    const transport: ProviderTransport = {
      request(input: ProviderHttpRequest): Promise<ProviderHttpResponse> {
        if (input.url.endsWith("/feeds/press_all.xml")) {
          return Promise.resolve({
            status: 200,
            body: `<?xml version="1.0"?><rss version="2.0"><channel><title>Fixture</title><item><title>Spoofed official release</title><link>${maliciousLink}</link><pubDate>Sun, 20 Dec 2026 10:00:00 GMT</pubDate></item><item><title>Legitimate official release</title><link>https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm</link><pubDate>Fri, 18 Dec 2026 19:00:00 GMT</pubDate></item></channel></rss>`,
          });
        }
        return baseFixture.transport.request(input);
      },
    };
    const calendar = await serviceWithTransport(transport).getNewsCalendar();
    expect(calendar.news.map((item) => item.title)).toEqual([
      "Legitimate official release",
    ]);
    expect(JSON.stringify(calendar)).not.toContain("evil.example.test");
    expect(JSON.stringify(calendar)).not.toContain("Spoofed official release");
    expect(
      calendar.gaps.some(
        (gap) =>
          gap.code === "invalid_response" &&
          gap.sourceId === "fed_rss" &&
          gap.message.includes("non-official link"),
      ),
    ).toBe(true);
  });

  it("keeps explicit gaps and placeholders when every official source fails", async () => {
    const transport: ProviderTransport = {
      request(): Promise<ProviderHttpResponse> {
        return Promise.resolve({ status: 503, body: "" });
      },
    };
    const calendar = await serviceWithTransport(transport).getNewsCalendar();
    expect(newsCalendarSnapshotSchema.parse(calendar)).toEqual(calendar);
    expect(calendar.news).toEqual([]);
    expect(calendar.releases.every((release) => release.status === "gap")).toBe(
      true,
    );
    expect(
      calendar.releases.every(
        (release) =>
          release.rawValue === null &&
          release.releaseDate === null &&
          release.asOf === null &&
          release.fetchedAt === null,
      ),
    ).toBe(true);
    const sources = Object.fromEntries(
      calendar.sources.map((source) => [source.id, source]),
    );
    for (const sourceId of ["fed_rss", "treasury", "fed_h10", "bls"] as const) {
      expect(sources[sourceId]?.status).toBe("unavailable");
      expect(sources[sourceId]?.placeholder).toContain(
        "provider returned an unexpected error response",
      );
    }
    expect(sources.bea?.status).toBe("key_missing");
    expect(sources.bea?.placeholder).toContain(
      "BEA API UserID is not configured",
    );
    expect(calendar.gaps.length).toBeGreaterThan(5);
    expect(
      calendar.gaps.some(
        (gap) => gap.code === "optional_key_unconfigured" && gap.sourceId === "bls",
      ),
    ).toBe(true);
  });

  it("defines the authenticated news calendar route path", () => {
    expect(NEWS_CALENDAR_PATH).toBe("/api/news/calendar");
  });
});
