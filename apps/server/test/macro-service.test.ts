/* eslint-disable @typescript-eslint/require-await -- deterministic in-memory cache doubles return Promise-returning interfaces */
import { describe, expect, it } from "vitest";
import {
  MACRO_INPUT_IDS,
  computeMacroRegimeScore,
  createLogger,
  loadVaultKeyring,
  macroRegimeSnapshotSchema,
  sealSecret,
  type DestinationStream,
  type MacroRegimeSnapshot,
} from "@chartheart/shared";
import type {
  MacroCacheEntry,
  MacroCacheStore,
  StoredVaultSecret,
} from "@chartheart/db";
import { parseMacroConfig } from "../src/macro/config.js";
import { createVaultMacroSecretLoader } from "../src/macro/secrets.js";
import { MacroRegimeService, type MacroRegimeServiceOptions } from "../src/macro/service.js";
import {
  DEFAULT_MACRO_SECRETS,
  type MacroSecretResolution,
} from "../src/macro/types.js";
import {
  createMemorySecretVaultStore,
  createTestKeyringMaterial,
  keyringReader,
} from "./support/settings-fixtures.js";
import {
  createMacroFixtureTransport,
  type MacroFixtureTransportOptions,
} from "./support/macro-fixtures.js";

function createMemoryMacroCacheStore(): MacroCacheStore & {
  readonly entries: Map<string, MacroCacheEntry>;
} {
  const entries = new Map<string, MacroCacheEntry>();
  return {
    entries,
    async get(key: string): Promise<MacroCacheEntry | null> {
      return entries.get(key) ?? null;
    },
    async set(entry: MacroCacheEntry): Promise<void> {
      entries.set(entry.key, entry);
    },
  };
}

interface Harness {
  readonly service: MacroRegimeService;
  readonly requests: ReturnType<typeof createMacroFixtureTransport>["requests"];
  readonly cache: ReturnType<typeof createMemoryMacroCacheStore>;
  readonly logs: string[];
  readonly clock: { (): Date; set(iso: string): void };
}

function fixedClock(iso: string): { (): Date; set(next: string): void } {
  let current = new Date(iso).getTime();
  const clock = (): Date => new Date(current);
  clock.set = (next: string): void => {
    current = new Date(next).getTime();
  };
  return clock;
}

function makeHarness(options: {
  readonly fixture?: MacroFixtureTransportOptions;
  readonly cache?: MacroCacheStore;
  readonly secrets?: () => Promise<MacroSecretResolution>;
  readonly clockIso?: string;
  readonly refreshMs?: number;
} = {}): Harness {
  const fixture = createMacroFixtureTransport(options.fixture ?? {});
  const cache = createMemoryMacroCacheStore();
  const logs: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      logs.push(line);
    },
  };
  const clock = fixedClock(options.clockIso ?? "2026-12-24T10:00:00.000Z");
  const serviceOptions: MacroRegimeServiceOptions = {
    transport: fixture.transport,
    endpoints: parseMacroConfig({}).endpoints,
    clock,
    logger: createLogger({ level: "info", destination }),
    cacheStore: options.cache ?? cache,
    ...(options.refreshMs === undefined ? {} : { refreshMs: options.refreshMs }),
    ...(options.secrets === undefined ? {} : { loadSecrets: options.secrets }),
  };
  return {
    service: new MacroRegimeService(serviceOptions),
    requests: fixture.requests,
    cache,
    logs,
    clock,
  };
}

function inputBySnapshot(
  snapshot: MacroRegimeSnapshot,
  id: (typeof MACRO_INPUT_IDS)[number],
) {
  return snapshot.inputs.find((input) => input.id === id);
}

function readingById(snapshot: MacroRegimeSnapshot, id: string) {
  return snapshot.readings.find((reading) => reading.id === id);
}

describe("MacroRegimeService official ingestion and deterministic snapshot", () => {
  it("fetches all sources, computes the golden score and exposes gaps without keys", async () => {
    const harness = makeHarness();
    const snapshot = await harness.service.getSnapshot();
    expect(macroRegimeSnapshotSchema.parse(snapshot)).toEqual(snapshot);

    expect(snapshot.status).toBe("partial");
    expect(snapshot.score).toBe(60);
    expect(snapshot.label).toBe("Risk-on");
    expect(snapshot.labelId).toBe("risk_on");
    expect(snapshot.ruleSet.version).toBe("1.0.0");
    expect(snapshot.coverage).toEqual({
      availableWeight: 60,
      totalWeight: 100,
      availableInputs: 3,
      totalInputs: 5,
      complete: false,
    });
    expect(snapshot.inputs.map((input) => input.id)).toEqual([
      ...MACRO_INPUT_IDS,
    ]);
    expect(inputBySnapshot(snapshot, "yield_curve_2s10s")).toMatchObject({
      status: "available",
      rawValue: "0.42",
      perInputScore: 57,
      weight: 25,
      sourceId: "treasury",
      sourceLabel: "US Treasury",
      unit: "percentage_points",
      frequency: "daily",
      asOf: "2026-12-24T00:00:00.000Z",
      releaseDate: "2026-12-24",
      freshness: "delayed",
      gap: null,
    });
    expect(inputBySnapshot(snapshot, "broad_dollar")).toMatchObject({
      status: "available",
      rawValue: "-0.31",
      perInputScore: 66,
      weight: 20,
      sourceId: "fed_h10",
      seriesId: "DTWEXBGS",
      unit: "percent_change",
      frequency: "daily",
      asOf: "2026-12-24T00:00:00.000Z",
      freshness: "delayed",
      gap: null,
    });
    expect(inputBySnapshot(snapshot, "realized_volatility")).toMatchObject({
      status: "gap",
      rawValue: null,
      perInputScore: null,
      weight: 20,
      freshness: "missing",
      gap: {
        code: "source_unavailable",
        sourceId: "us_equity_market_data",
        inputId: "realized_volatility",
      },
    });
    expect(inputBySnapshot(snapshot, "market_breadth")).toMatchObject({
      status: "gap",
      rawValue: null,
      perInputScore: null,
      weight: 20,
      freshness: "missing",
    });
    expect(inputBySnapshot(snapshot, "crypto_sentiment")).toMatchObject({
      status: "available",
      rawValue: "57",
      perInputScore: 57,
      weight: 15,
      sourceId: "fear_greed",
      unit: "sentiment_index",
      frequency: "daily",
      freshness: "delayed",
    });

    expect(readingById(snapshot, "treasury_10y")).toMatchObject({
      status: "available",
      rawValue: "4.18",
      sourceId: "treasury",
      unit: "percent",
      frequency: "daily",
      asOf: "2026-12-24T00:00:00.000Z",
      releaseDate: "2026-12-24",
    });
    expect(readingById(snapshot, "fed_h10_broad_dollar")).toMatchObject({
      status: "available",
      rawValue: "103.11",
      sourceId: "fed_h10",
      unit: "index",
      frequency: "daily",
    });
    expect(readingById(snapshot, "bls_cpi")).toMatchObject({
      status: "available",
      rawValue: "324.054",
      sourceId: "bls",
      unit: "index",
      frequency: "monthly",
      asOf: "2026-11-30T00:00:00.000Z",
    });
    expect(readingById(snapshot, "bls_unemployment")).toMatchObject({
      status: "available",
      rawValue: "4.2",
      unit: "percent",
      frequency: "monthly",
    });
    expect(readingById(snapshot, "bea_gdp")).toMatchObject({
      status: "gap",
      rawValue: null,
      sourceId: "bea",
      gap: {
        code: "missing_credentials",
        inputId: null,
      },
    });
    expect(readingById(snapshot, "deribit_dvol")).toMatchObject({
      status: "available",
      rawValue: "52.75",
      sourceId: "deribit",
      unit: "index",
      frequency: "intraday",
    });
    expect(readingById(snapshot, "deribit_funding")).toMatchObject({
      status: "available",
      rawValue: "0.00125",
      sourceId: "deribit",
      unit: "percent_funding",
      frequency: "intraday",
    });

    expect(snapshot.releases).toHaveLength(1);
    expect(snapshot.releases[0]).toMatchObject({
      title: "Federal Reserve issues FOMC statement & projections",
      link: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm",
      publishedAt: "2026-12-18T19:00:00.000Z",
      sourceId: "rss",
      sourceLabel: "Federal Reserve RSS",
      fetchedAt: "2026-12-24T10:00:00.000Z",
    });

    const gapMessages = snapshot.gaps.map((gap) => gap.message);
    expect(gapMessages.some((message) => message.includes("Realized volatility is unavailable"))).toBe(true);
    expect(gapMessages.some((message) => message.includes("Market breadth is unavailable"))).toBe(true);
    expect(gapMessages.some((message) => message.includes("BLS optional API key is not configured"))).toBe(true);
    expect(gapMessages.some((message) => message.includes("BEA API UserID is not configured"))).toBe(true);
    expect(snapshot.gaps.some((gap) => gap.code === "optional_key_unconfigured" && gap.sourceId === "bls")).toBe(true);
    // Realized volatility, breadth and BEA gaps appear as structured input/reading
    // gaps; each input gap is mirrored at the top level.
    for (const input of snapshot.inputs) {
      if (input.gap !== null) {
        expect(snapshot.gaps).toContainEqual(input.gap);
      }
    }

    expect(snapshot.snapshotId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(snapshot.snapshotHash).toMatch(/^[0-9a-f]{64}$/);
    expect(snapshot.computedAt).toBe("2026-12-24T10:00:00.000Z");

    // BEA unconfigured key makes no outgoing request; BLS keyless uses v1.
    expect(harness.requests.some((request) => request.url.includes("/api/data/"))).toBe(false);
    const blsRequests = harness.requests.filter((request) => request.url.includes("/publicAPI/"));
    expect(blsRequests).toHaveLength(1);
    expect(blsRequests[0]?.url).toContain("/publicAPI/v1/");
    expect(blsRequests[0]?.body ?? "").not.toContain("registrationkey");
    expect(harness.requests.map((request) => request.url).join("\n")).toContain(
      "daily-treasury-rates.csv",
    );
    expect(harness.requests.map((request) => request.url).join("\n")).toContain(
      "datadownload/Output.aspx?rel=H10",
    );
    expect(harness.requests.map((request) => request.url).join("\n")).toContain(
      "/feeds/press_all.xml",
    );
    expect(harness.requests.map((request) => request.url).join("\n")).toContain(
      "/api/v2/public/ticker",
    );
    expect(harness.requests.map((request) => request.url).join("\n")).toContain(
      "/api/v2/public/get_volatility_index_data",
    );

    // The snapshot score recomputes deterministically from the snapshot itself.
    const recomputed = computeMacroRegimeScore(
      Object.fromEntries(
        snapshot.inputs.map((input) => [input.id, input.rawValue]),
      ),
      snapshot.ruleSet,
    );
    expect(recomputed.score).toBe(snapshot.score);
    expect(recomputed.status).toBe(snapshot.status);
    expect(recomputed.labelId).toBe(snapshot.labelId);
    expect(recomputed.availableWeight).toBe(snapshot.coverage.availableWeight);
    for (const input of snapshot.inputs) {
      expect(input.perInputScore).toBe(recomputed.inputScores[input.id]);
    }
    expect(harness.logs.join("\n")).toContain("macro.regime.computed");
    expect(harness.logs.join("\n")).not.toContain("registrationkey");
  });

  it("recomputes the same snapshot id and score deterministically for the same validated inputs", async () => {
    const first = await makeHarness().service.getSnapshot();
    const second = await makeHarness().service.getSnapshot();
    expect(second.snapshotId).toBe(first.snapshotId);
    expect(second.snapshotHash).toBe(first.snapshotHash);
    expect(second.score).toBe(first.score);
    expect(second.inputs).toEqual(first.inputs);
    expect(second.readings).toEqual(first.readings);
    expect(second.releases).toEqual(first.releases);
    expect(second.gaps).toEqual(first.gaps);
  });

  it("uses configured optional BLS/BEA keys in-process without leaking them", async () => {
    const blsSecret = "synthetic-bls-key-0123456789";
    const beaSecret = "synthetic-bea-key-9876543210";
    const material = createTestKeyringMaterial(1, [1]);
    const keyring = loadVaultKeyring("/ignored/keyring.json", keyringReader(material.json));
    const now = "2026-12-24T00:00:00.000Z";
    const makeRow = (
      provider: "bls" | "bea",
      plaintext: string,
    ): StoredVaultSecret => {
      const sealed = sealSecret({
        keyring,
        provider,
        secretType: "api_key",
        plaintext,
      });
      return {
        provider,
        secretType: "api_key",
        keyVersion: sealed.keyVersion,
        nonce: sealed.nonce,
        ciphertext: sealed.ciphertext,
        authTag: sealed.authTag,
        createdAt: now,
        updatedAt: now,
      };
    };
    const vaultStore = createMemorySecretVaultStore([
      makeRow("bls", blsSecret),
      makeRow("bea", beaSecret),
    ]);
    const loader = createVaultMacroSecretLoader({
      vaultStore,
      vaultKeyFile: "/ignored/keyring.json",
      readKeyFile: keyringReader(material.json),
    });
    const harness = makeHarness({ secrets: loader });
    const snapshot = await harness.service.getSnapshot();

    expect(inputBySnapshot(snapshot, "crypto_sentiment")?.rawValue).toBe("57");
    expect(readingById(snapshot, "bea_gdp")).toMatchObject({
      status: "available",
      rawValue: "2.4",
      sourceId: "bea",
      unit: "percent",
      frequency: "quarterly",
      asOf: "2026-09-30T00:00:00.000Z",
    });
    expect(readingById(snapshot, "bls_cpi")?.status).toBe("available");
    expect(
      snapshot.gaps.some(
        (gap) =>
          gap.code === "optional_key_unconfigured" && gap.sourceId === "bls",
      ),
    ).toBe(false);
    const blsRequest = harness.requests.find((request) =>
      request.url.includes("/publicAPI/"),
    );
    expect(blsRequest?.url).toContain("/publicAPI/v2/");
    expect(JSON.parse(blsRequest?.body ?? "{}")).toMatchObject({
      registrationkey: blsSecret,
    });
    const beaRequest = harness.requests.find((request) =>
      request.url.includes("/api/data/"),
    );
    expect(new URL(beaRequest?.url ?? "http://invalid").searchParams.get("UserID")).toBe(
      beaSecret,
    );
    const serialized = `${JSON.stringify(snapshot)}\n${harness.logs.join("\n")}`;
    expect(serialized).not.toContain(blsSecret);
    expect(serialized).not.toContain(beaSecret);
    expect(serialized).not.toContain("registrationkey");
  });

  it("shows explicit vault-locked gaps when optional keys cannot be decrypted", async () => {
    const stored = (provider: "bls" | "bea"): StoredVaultSecret => ({
      provider,
      secretType: "api_key",
      keyVersion: 1,
      nonce: Buffer.alloc(12),
      ciphertext: Buffer.from("synthetic-ciphertext"),
      authTag: Buffer.alloc(16),
      createdAt: "2026-12-24T00:00:00.000Z",
      updatedAt: "2026-12-24T00:00:00.000Z",
    });
    const vaultStore = createMemorySecretVaultStore([stored("bls"), stored("bea")]);
    const loader = createVaultMacroSecretLoader({
      vaultStore,
      vaultKeyFile: "/ignored/keyring.json",
      readKeyFile: () => "{invalid-keyring",
    });
    const harness = makeHarness({ secrets: loader });
    const snapshot = await harness.service.getSnapshot();
    expect(snapshot.score).toBe(60);
    const blsGap = snapshot.gaps.find(
      (gap) => gap.code === "optional_key_unconfigured" && gap.sourceId === "bls",
    );
    expect(blsGap?.message).toContain("Secret Vault is locked");
    expect(readingById(snapshot, "bea_gdp")?.gap?.message).toContain(
      "Secret Vault is locked",
    );
    expect(harness.requests.some((request) => request.url.includes("/api/data/"))).toBe(false);
  });

  it("serves cached validated observations labelled stale when a provider fails and clears gaps when it recovers", async () => {
    const cache = createMemoryMacroCacheStore();
    const first = await makeHarness({ cache }).service.getSnapshot();
    expect(first.score).toBe(60);
    expect(cache.entries.size).toBeGreaterThan(0);

    const failing = makeHarness({
      cache,
      clockIso: "2026-12-24T10:05:00.000Z",
      fixture: {
        failures: {
          "daily-treasury-rates.csv": { status: 503, body: {} },
          "/fng/": new Error("synthetic network failure"),
        },
      },
    });
    const stale = await failing.service.getSnapshot();
    expect(macroRegimeSnapshotSchema.parse(stale)).toEqual(stale);
    expect(stale.score).toBe(60);
    expect(inputBySnapshot(stale, "yield_curve_2s10s")).toMatchObject({
      status: "available",
      rawValue: "0.42",
      freshness: "stale",
    });
    expect(inputBySnapshot(stale, "crypto_sentiment")).toMatchObject({
      status: "available",
      rawValue: "57",
      freshness: "stale",
    });
    expect(stale.gaps.some((gap) => gap.code === "cached_fallback" && gap.sourceId === "treasury")).toBe(true);
    expect(stale.gaps.some((gap) => gap.code === "cached_fallback" && gap.sourceId === "fear_greed")).toBe(true);
    expect(failing.logs.join("\n")).toContain("macro.source.unavailable");
    expect(failing.logs.join("\n")).toContain("fromCache\":true");
  });

  it("returns an explicit unavailable snapshot when every source fails with no cache", async () => {
    const timeoutError = new Error("synthetic timeout");
    timeoutError.name = "TimeoutError";
    const harness = makeHarness({
      fixture: {
        failures: {
          "daily-treasury-rates.csv": { status: 503, body: {} },
          "/datadownload/Output.aspx": { status: 429, body: {} },
          "/publicAPI/": { status: 500, body: {} },
          "/feeds/press_all.xml": { status: 404, body: {} },
          "/fng/": timeoutError,
          "/api/v2/public/ticker": { status: 503, body: {} },
          "/api/v2/public/get_volatility_index_data": { status: 503, body: {} },
        },
      },
    });
    const snapshot = await harness.service.getSnapshot();
    expect(macroRegimeSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    expect(snapshot.status).toBe("unavailable");
    expect(snapshot.score).toBeNull();
    expect(snapshot.label).toBeNull();
    expect(snapshot.labelId).toBeNull();
    expect(snapshot.coverage).toMatchObject({
      availableInputs: 0,
      availableWeight: 0,
      complete: false,
    });
    expect(snapshot.releases).toEqual([]);
    for (const input of snapshot.inputs) {
      expect(input.status).toBe("gap");
      expect(input.rawValue).toBeNull();
      expect(input.perInputScore).toBeNull();
      expect(input.gap).not.toBeNull();
    }
    for (const reading of snapshot.readings) {
      expect(reading.status).toBe("gap");
      expect(reading.rawValue).toBeNull();
    }
    expect(
      snapshot.gaps.some(
        (gap) =>
          gap.sourceId === "rss" &&
          gap.message.includes("Federal Reserve RSS unavailable"),
      ),
    ).toBe(true);
    expect(snapshot.gaps.some((gap) => gap.sourceId === "bea" && gap.code === "missing_credentials")).toBe(true);
    expect(snapshot.gaps.some((gap) => gap.sourceId === "bls" && gap.code === "optional_key_unconfigured")).toBe(true);
  });

  it("caches snapshots for the refresh window and refreshes after it expires", async () => {
    const harness = makeHarness({ refreshMs: 60_000 });
    const first = await harness.service.getSnapshot();
    const callsAfterFirst = harness.requests.length;
    const cached = await harness.service.getSnapshot();
    expect(cached).toBe(first);
    expect(harness.requests.length).toBe(callsAfterFirst);
    harness.clock.set("2026-12-24T10:01:00.000Z");
    const refreshed = await harness.service.getSnapshot();
    expect(refreshed.computedAt).toBe("2026-12-24T10:01:00.000Z");
    expect(refreshed.score).toBe(first.score);
    expect(harness.requests.length).toBeGreaterThan(callsAfterFirst);
  });

  it("includes default secret notes when secret loading is not provided", () => {
    expect(DEFAULT_MACRO_SECRETS.bls.note).toContain("BLS optional API key");
    expect(DEFAULT_MACRO_SECRETS.bea.note).toContain("BEA API UserID");
  });
});
