import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  MACRO_REGIME_PATH,
  NEWS_CALENDAR_PATH,
  createLogger,
  macroRegimeSnapshotSchema,
  newsCalendarSnapshotSchema,
} from "@chartheart/shared";
import { buildServer, MacroRegimeService } from "@chartheart/server";
import { parseMacroConfig } from "../src/macro/config.js";
import {
  createMemoryAuthStore,
  TEST_ORIGIN,
  testAuthConfig,
} from "./support/auth-fixtures.js";
import {
  createMemoryAuditStore,
  createMemorySecretVaultStore,
} from "./support/settings-fixtures.js";
import { createMacroFixtureTransport } from "./support/macro-fixtures.js";

const ADMIN_EMAIL = "macro-route-operator@example.test";
const ADMIN_PASSWORD = "correct-horse-battery";

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function makeApp(): Promise<{
  readonly app: FastifyInstance;
  readonly cookie: string;
  readonly logs: string[];
}> {
  const logs: string[] = [];
  const fixture = createMacroFixtureTransport();
  const macroService = new MacroRegimeService({
    transport: fixture.transport,
    endpoints: parseMacroConfig({}).endpoints,
    clock: () => new Date("2026-12-24T10:00:00.000Z"),
    logger: createLogger({
      level: "info",
      destination: {
        write(line: string): void {
          logs.push(line);
        },
      },
    }),
  });
  const instance = buildServer({
    authStore: createMemoryAuthStore(),
    authConfig: testAuthConfig(),
    vaultStore: createMemorySecretVaultStore(),
    auditStore: createMemoryAuditStore(),
    databaseCheck: () => Promise.resolve(true),
    logger: createLogger({
      level: "info",
      destination: {
        write(line: string): void {
          logs.push(line);
        },
      },
    }),
    macroRegimeService: macroService,
  });
  app = instance;
  const mutationHeaders = {
    origin: TEST_ORIGIN,
    "sec-fetch-site": "same-origin",
  };
  const setup = await instance.inject({
    method: "POST",
    url: "/api/auth/setup",
    headers: mutationHeaders,
    payload: {
      setupToken: "test-setup-token-0123456789",
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
    },
  });
  expect(setup.statusCode).toBe(201);
  const login = await instance.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: mutationHeaders,
    payload: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(login.statusCode).toBe(200);
  const setCookie = login.headers["set-cookie"];
  const rawCookie = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (rawCookie === undefined) {
    throw new Error("Login did not set a session cookie");
  }
  return { app: instance, cookie: rawCookie.split(";")[0] ?? "", logs };
}

describe("GET /api/macro/regime route", () => {
  it("requires the Admin session and returns the validated snapshot to authenticated callers", async () => {
    const harness = await makeApp();

    const unauthenticated = await harness.app.inject({
      method: "GET",
      url: MACRO_REGIME_PATH,
    });
    expect(unauthenticated.statusCode).toBe(401);
    expect(unauthenticated.json()).toEqual({
      error: {
        code: "unauthenticated",
        message: "Authentication required",
      },
    });

    const response = await harness.app.inject({
      method: "GET",
      url: MACRO_REGIME_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const snapshot = macroRegimeSnapshotSchema.parse(response.json());
    expect(snapshot.status).toBe("partial");
    expect(snapshot.score).toBe(60);
    expect(snapshot.label).toBe("Risk-on");
    expect(snapshot.ruleSet.version).toBe("1.0.0");
    expect(snapshot.inputs.map((input) => input.id)).toEqual([
      "yield_curve_2s10s",
      "broad_dollar",
      "realized_volatility",
      "market_breadth",
      "crypto_sentiment",
    ]);
    const responseText = response.body;
    expect(responseText).not.toContain("synthetic-bls-key");
    expect(responseText).not.toContain("synthetic-bea-key");
    expect(responseText).not.toContain("registrationkey");
    expect(harness.logs.join("\n")).not.toContain("registrationkey");
  });

  it("serves the validated official news and macro-release calendar only to the authenticated Admin", async () => {
    const harness = await makeApp();

    const unauthenticated = await harness.app.inject({
      method: "GET",
      url: NEWS_CALENDAR_PATH,
    });
    expect(unauthenticated.statusCode).toBe(401);

    const response = await harness.app.inject({
      method: "GET",
      url: NEWS_CALENDAR_PATH,
      headers: { cookie: harness.cookie },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const calendar = newsCalendarSnapshotSchema.parse(response.json());
    expect(calendar.generatedAt).toBe("2026-12-24T10:00:00.000Z");
    expect(calendar.news[0]).toMatchObject({
      title: "Federal Reserve issues FOMC statement & projections",
      link: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261218a.htm",
      sourceId: "fed_rss",
      sourceLabel: "Federal Reserve RSS",
      publishedAt: "2026-12-18T19:00:00.000Z",
    });
    expect(
      calendar.releases.map((release) => release.id),
    ).toEqual([
      "treasury_10y",
      "fed_h10_broad_dollar",
      "bls_cpi",
      "bls_unemployment",
      "bea_gdp",
    ]);
    const releases = Object.fromEntries(
      calendar.releases.map((release) => [release.id, release]),
    );
    expect(releases.bls_cpi).toMatchObject({
      status: "available",
      keyState: "optional_key_missing",
      rawValue: "324.054",
    });
    expect(releases.bea_gdp).toMatchObject({
      status: "gap",
      keyState: "key_missing",
      rawValue: null,
    });
    expect(response.body).not.toContain("synthetic-bls-key");
    expect(response.body).not.toContain("synthetic-bea-key");
  });

  it("rejects wrong origin for mutating methods but keeps GET read-only auth-only", async () => {
    const harness = await makeApp();
    const response = await harness.app.inject({
      method: "GET",
      url: MACRO_REGIME_PATH,
      headers: { cookie: harness.cookie, origin: "https://evil.example.test" },
    });
    expect(response.statusCode).toBe(200);
    const mutation = await harness.app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie: harness.cookie, origin: "https://evil.example.test" },
      payload: {},
    });
    expect(mutation.statusCode).toBe(403);
    expect(mutation.json()).toMatchObject({
      error: { code: "forbidden_origin" },
    });
  });
});
