import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  dailyBriefCurrentResponseSchema,
  dailyBriefGenerateResponseSchema,
  dailyBriefModelOutputSchema,
  dailyBriefSchema,
  type DailyBrief,
  type DailyBriefCitation,
  type DailyBriefModelOutput,
  type DestinationStream,
} from "@chartheart/shared";
import {
  MacroRegimeService,
  MarketDataService,
  QuantDailyBriefService,
  QuantHttpError,
  validateDailyBriefModelOutput,
  type DailyBriefGrounding,
} from "@chartheart/server";
import { parseMacroConfig } from "../src/macro/config.js";
import { ProviderSettingsService } from "../src/settings.js";
import type {
  ProviderHttpResponse,
  ProviderTransport,
} from "../src/providers.js";
import {
  createLogger,
} from "@chartheart/shared";
import {
  createMemoryAuditStore,
  createMemorySecretVaultStore,
  createTestKeyringMaterial,
  keyringReader,
  type MemoryAuditStore,
} from "./support/settings-fixtures.js";
import {
  createDailyBriefModelStub,
  createMemoryQuantDailyBriefStore,
  type DailyBriefModelStub,
  type DailyBriefStubResponse,
  type MemoryQuantDailyBriefStore,
} from "./support/daily-brief-fixtures.js";
import { createMacroFixtureTransport } from "./support/macro-fixtures.js";
import { createMarketFixtureTransport } from "./support/market-data-fixtures.js";

const NOW = "2026-12-25T10:00:00.000Z";
const ADMIN_ACTOR = "admin:operator-daily-brief@example.test";
const CLOUD_SECRET = "synthetic-daily-brief-unit-key-5b7e";
const GOLDEN_RUN_ID = "00000000-0000-4000-8000-000000000000";

const golden = JSON.parse(
  readFileSync(
    new URL("./fixtures/daily-brief-golden.json", import.meta.url),
    "utf8",
  ),
) as DailyBrief;

const goldenModelOutput: DailyBriefModelOutput = {
  title: golden.title,
  markdown: golden.markdown,
  citationIds: golden.citations.map((citation) => citation.id),
};

function goldenText(output: DailyBriefModelOutput = goldenModelOutput): string {
  return JSON.stringify(output);
}

function createModelListTransport(): ProviderTransport {
  return {
    request(input): Promise<ProviderHttpResponse> {
      if (input.url.endsWith("/models")) {
        return Promise.resolve({
          status: 200,
          body: {
            object: "list",
            data: [{ id: "chartheart-cloud-model", object: "model" }],
          },
        });
      }
      return Promise.resolve({
        status: 404,
        body: { error: { message: "not found" } },
      });
    },
  };
}

interface ServiceHarnessOptions {
  readonly responses?: readonly DailyBriefStubResponse[];
  readonly configureProvider?: boolean;
  readonly withServices?: boolean;
  readonly lockedVault?: boolean;
  readonly marketTransport?: ProviderTransport;
  readonly clock?: () => Date;
}

interface ServiceHarness {
  readonly service: QuantDailyBriefService;
  readonly store: MemoryQuantDailyBriefStore;
  readonly auditStore: MemoryAuditStore;
  readonly stub: DailyBriefModelStub;
  readonly logs: string[];
  readonly settingsService: ProviderSettingsService;
}

async function createServiceHarness(
  options: ServiceHarnessOptions = {},
): Promise<ServiceHarness> {
  const logs: string[] = [];
  const destination: DestinationStream = {
    write(line: string): void {
      logs.push(line);
    },
  };
  const logger = createLogger({ level: "info", destination });
  const auditStore = createMemoryAuditStore();
  const store = createMemoryQuantDailyBriefStore();
  const vaultStore = createMemorySecretVaultStore();
  const keyringJson = createTestKeyringMaterial(1, [1]).json;
  const clock = options.clock ?? (() => new Date(NOW));
  const settingsService = new ProviderSettingsService({
    vaultStore,
    auditStore,
    clock,
    vaultKeyFile: "/run/secrets/test_keyring",
    readKeyFile: (path: string) => {
      if (options.lockedVault === true) {
        throw new Error("missing keyring fixture");
      }
      keyringReader(keyringJson)(path);
      return keyringJson;
    },
    transport: createModelListTransport(),
  });
  const stub = createDailyBriefModelStub(
    options.responses ?? [{ text: goldenText() }],
  );
  const marketDataService =
    options.withServices === false
      ? undefined
      : new MarketDataService({
          clock,
          logger,
          transport:
            options.marketTransport ??
            createMarketFixtureTransport().transport,
          vaultStore,
          vaultKeyFile: "/run/secrets/test_keyring",
          readKeyFile: keyringReader(keyringJson),
        });
  const macroRegimeService =
    options.withServices === false
      ? undefined
      : new MacroRegimeService({
          transport: createMacroFixtureTransport().transport,
          endpoints: parseMacroConfig({}).endpoints,
          clock,
          logger,
        });
  const service = new QuantDailyBriefService({
    store,
    settingsService,
    auditStore,
    clock,
    logger,
    modelFactory: stub.factory,
    ...(marketDataService === undefined ? {} : { marketDataService }),
    ...(macroRegimeService === undefined ? {} : { macroRegimeService }),
  });
  const harness: ServiceHarness = {
    service,
    store,
    auditStore,
    stub,
    logs,
    settingsService,
  };
  if (options.configureProvider === true && options.lockedVault !== true) {
    await configureProvider(harness);
  }
  return harness;
}

async function configureProvider(harness: ServiceHarness): Promise<void> {
  await harness.settingsService.saveCredentials(
    ADMIN_ACTOR,
    "openai_compatible",
    {
      credentials: { api_key: CLOUD_SECRET },
      config: { base_url: "http://provider.test/v1" },
    },
  );
  const tested = await harness.settingsService.testConnection(
    ADMIN_ACTOR,
    "openai_compatible",
  );
  expect(tested.result.outcome).toBe("success");
}


function extractPromptText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(extractPromptText).join("\n");
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value as Record<string, unknown>)
      .map(extractPromptText)
      .join("\n");
  }
  return "";
}

describe("AI Daily Brief deterministic validation and service", () => {
  it("validates brief contracts strictly and rejects raw HTML, unsafe links and unknown fields", () => {
    expect(dailyBriefSchema.parse(golden)).toEqual(golden);
    expect(dailyBriefModelOutputSchema.safeParse(goldenModelOutput).success).toBe(
      true,
    );
    const valid = goldenModelOutput;
    for (const invalid of [
      { ...valid, extra: "unknown" },
      { ...valid, title: "<b>unsafe</b>" },
      { ...valid, markdown: `${valid.markdown}\n<script>alert(1)</script>` },
      { ...valid, markdown: `${valid.markdown}\n[x](javascript:alert(1))` },
      { ...valid, markdown: `${valid.markdown}\n[x](data:text/html,hi)` },
      { ...valid, citationIds: ["C1", "C1"] },
      { ...valid, markdown: "x".repeat(16_001) },
    ]) {
      expect(dailyBriefModelOutputSchema.safeParse(invalid).success).toBe(
        false,
      );
    }
    expect(
      dailyBriefModelOutputSchema.safeParse({
        ...valid,
        markdown: `${valid.markdown}\n[Official Fed](https://www.federalreserve.gov)`,
      }).success,
    ).toBe(true);
  });

  it("returns an explicit unavailable state without a provider, leaving the store untouched", async () => {
    const harness = await createServiceHarness({ configureProvider: false });
    const current = dailyBriefCurrentResponseSchema.parse(
      await harness.service.getCurrent(),
    );
    expect(current).toEqual({
      schemaVersion: 1,
      status: "unavailable",
      reason: expect.stringContaining("No AI provider is configured") as string,
      snapshot: null,
      brief: null,
    });
    expect(current.reason).toContain("Settings");
    expect(harness.store.saveCount()).toBe(0);
    await expect(
      harness.service.generateBrief({
        actor: ADMIN_ACTOR,
        request: { action: "generate" },
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "ai_provider_unavailable",
    });
    expect(harness.store.saveCount()).toBe(0);
    expect(harness.auditStore.snapshotEvents()).toContainEqual(
      expect.objectContaining({
        action: "quant.daily_brief.unavailable",
        outcome: "denied",
        provider: null,
      }),
    );
  });

  it("locally enforces the configured provider and reports Local-only unavailable instead of falling back", async () => {
    const harness = await createServiceHarness({ configureProvider: true });
    await expect(
      harness.service.generateBrief({
        actor: ADMIN_ACTOR,
        request: { action: "generate", selection: { mode: "local_only" } },
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "local_provider_unavailable",
    });
    expect(harness.stub.calls).toHaveLength(0);
    expect(harness.store.saveCount()).toBe(0);
  });

  it("generates, persists, returns the current brief, and replaces deterministically with audit metadata only", async () => {
    const harness = await createServiceHarness({ configureProvider: true });
    const empty = dailyBriefCurrentResponseSchema.parse(
      await harness.service.getCurrent(),
    );
    expect(empty.status).toBe("empty");
    if (empty.status !== "empty") {
      throw new Error("expected empty brief state");
    }
    expect(empty.brief).toBeNull();
    expect(empty.snapshot.snapshotHash).toBe(golden.snapshot.snapshotHash);
    const emptyAgain = dailyBriefCurrentResponseSchema.parse(
      await harness.service.getCurrent(),
    );
    expect(emptyAgain.status).toBe("empty");
    if (emptyAgain.status === "empty") {
      expect(emptyAgain.snapshot.snapshotHash).toBe(
        empty.snapshot.snapshotHash,
      );
    }

    const created = dailyBriefGenerateResponseSchema.parse(
      await harness.service.generateBrief({
        actor: ADMIN_ACTOR,
        request: { action: "generate" },
      }),
    );
    expect(created.outcome).toBe("created");
    expect(created.brief.run.runId).not.toBe(GOLDEN_RUN_ID);
    expect({
      ...created.brief,
      run: { ...created.brief.run, runId: GOLDEN_RUN_ID },
    }).toEqual(golden);
    expect(created.brief.snapshot.snapshotHash).toBe(
      empty.snapshot.snapshotHash,
    );
    expect(harness.store.saveCount()).toBe(1);

    const current = dailyBriefCurrentResponseSchema.parse(
      await harness.service.getCurrent(),
    );
    expect(current).toMatchObject({
      status: "ready",
      brief: { revision: 1, run: { runId: created.brief.run.runId } },
    });

    const existing = dailyBriefGenerateResponseSchema.parse(
      await harness.service.generateBrief({
        actor: ADMIN_ACTOR,
        request: { action: "generate" },
      }),
    );
    expect(existing.outcome).toBe("existing");
    expect(existing.brief.run.runId).toBe(created.brief.run.runId);
    expect(harness.stub.calls).toHaveLength(1);
    expect(harness.store.saveCount()).toBe(1);

    const replaced = dailyBriefGenerateResponseSchema.parse(
      await harness.service.generateBrief({
        actor: ADMIN_ACTOR,
        request: { action: "regenerate" },
      }),
    );
    expect(replaced.outcome).toBe("replaced");
    expect(replaced.brief.revision).toBe(2);
    expect(replaced.brief.createdAt).toBe(created.brief.createdAt);
    expect(replaced.brief.replacedAt).toBe(replaced.brief.updatedAt);
    expect(replaced.brief.run.runId).not.toBe(created.brief.run.runId);
    expect(harness.stub.calls).toHaveLength(2);
    expect(harness.store.saveCount()).toBe(2);
    expect(harness.store.snapshotRecords()).toHaveLength(1);

    const completed = harness.auditStore
      .snapshotEvents()
      .filter((event) => event.action === "quant.daily_brief.completed");
    expect(completed.map((event) => event.outcome)).toEqual([
      "created",
      "replaced",
    ]);
    for (const event of completed) {
      expect(event.metadata).toMatchObject({
        snapshotHash: created.snapshot.snapshotHash,
        model: "chartheart-cloud-model",
        mode: "auto",
        status: "completed",
        citationCount: golden.citations.length,
        gapCount: golden.gaps.length,
        markdownChars: golden.markdown.length,
      });
      expect(event.metadata.runId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
    }
    const auditText = JSON.stringify(harness.auditStore.snapshotEvents());
    expect(auditText).not.toContain(CLOUD_SECRET);
    expect(auditText).not.toContain(golden.title);
    expect(auditText).not.toContain("Macro-Regime-Score is");
    expect(harness.logs.join("\n")).not.toContain(CLOUD_SECRET);

    const prompts = JSON.stringify(harness.stub.calls[0]?.prompts ?? []);
    expect(prompts).toContain(golden.snapshot.snapshotHash);
    expect(prompts).toContain("96123.45");
    expect(prompts).toContain("yield_curve_2s10s");
    expect(prompts).not.toContain(CLOUD_SECRET);
    expect(prompts).not.toContain("audit_events");
    expect(prompts).not.toContain("/api/settings");
    expect(harness.stub.calls[0]?.input.apiKey).toBe(CLOUD_SECRET);
  });

  it("repairs one invalid model output, rejects fabricated values and never fills or overwrites gaps", async () => {
    const fabricated = {
      ...goldenModelOutput,
      markdown: golden.markdown.replace(
        "Realized volatility is unavailable: no validated US equity/ETF price history source is configured yet; the input is excluded from the weighted score.",
        "Realized volatility is 18.75% and projected to stay low.",
      ),
    };
    const harness = await createServiceHarness({
      configureProvider: true,
      responses: [{ text: goldenText(fabricated) }, { text: goldenText() }],
    });
    const repaired = dailyBriefGenerateResponseSchema.parse(
      await harness.service.generateBrief({
        actor: ADMIN_ACTOR,
        request: { action: "generate" },
      }),
    );
    expect(harness.stub.calls).toHaveLength(1);
    expect(
      (harness.stub.calls[0]?.prompts.length ?? 0) >= 2,
    ).toBe(true);
    expect(repaired.brief.markdown).toBe(golden.markdown);
    expect(repaired.brief.gaps).toEqual(golden.gaps);
    expect(repaired.brief.citations).toEqual(golden.citations);

    const rejectedHarness = await createServiceHarness({
      configureProvider: true,
      responses: [{ text: goldenText(fabricated) }, { text: goldenText(fabricated) }],
    });
    await expect(
      rejectedHarness.service.generateBrief({
        actor: ADMIN_ACTOR,
        request: { action: "generate" },
      }),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: "brief_output_rejected",
    });
    expect(rejectedHarness.store.saveCount()).toBe(0);
    expect(
      rejectedHarness.auditStore
        .snapshotEvents()
        .some(
          (event) =>
            event.action === "quant.daily_brief.failed" &&
            event.metadata.failureCode === "validation_rejected",
        ),
    ).toBe(true);
    expect(rejectedHarness.logs.join("\n")).not.toContain("18.75");
    expect(rejectedHarness.logs.join("\n")).not.toContain(CLOUD_SECRET);
  });

  it("rejects raw HTML, forecast language, unknown citations and missing gap descriptions", async () => {
    const harness = await createServiceHarness({ configureProvider: true });
    const response = dailyBriefGenerateResponseSchema.parse(
      await harness.service.generateBrief({
        actor: ADMIN_ACTOR,
        request: { action: "generate" },
      }),
    );
    expect(response.outcome).toBe("created");
    const promptText = extractPromptText(
      harness.stub.calls[0]?.prompts[0],
    );
    const start = promptText.indexOf(
      "===CHARTHEART_DAILY_BRIEF_SNAPSHOT_V1===",
    );
    const end = promptText.indexOf(
      "===END_CHARTHEART_DAILY_BRIEF_SNAPSHOT_V1===",
    );
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const payload = JSON.parse(
      promptText.slice(
        start + "===CHARTHEART_DAILY_BRIEF_SNAPSHOT_V1===".length,
        end,
      ),
    ) as {
      readonly snapshot: DailyBriefGrounding["identity"];
      readonly macro: Omit<
        DailyBriefGrounding["macro"],
        "snapshotId" | "computedAt"
      >;
      readonly market: DailyBriefGrounding["market"];
      readonly citations: readonly DailyBriefCitation[];
      readonly gaps: DailyBriefGrounding["gaps"];
    };
    const grounding: DailyBriefGrounding = {
      identity: payload.snapshot,
      macro: {
        ...payload.macro,
        snapshotId: payload.snapshot.macroSnapshotId,
        computedAt: payload.snapshot.macroComputedAt,
      },
      market: payload.market,
      citations: payload.citations,
      gaps: payload.gaps,
    };
    expect(
      validateDailyBriefModelOutput(goldenModelOutput, grounding).ok,
    ).toBe(true);
    const cases: readonly DailyBriefModelOutput[] = [
      {
        ...goldenModelOutput,
        markdown: `${golden.markdown}\n<script>alert(1)</script>`,
      },
      {
        ...goldenModelOutput,
        markdown: `${golden.markdown}\nPrice forecast: the market will rise.`,
      },
      {
        ...goldenModelOutput,
        markdown: `${golden.markdown}\nInvented value 43210.99.`,
      },
      {
        ...goldenModelOutput,
        citationIds: [...goldenModelOutput.citationIds, "C99"],
      },
      {
        ...goldenModelOutput,
        markdown: `${golden.markdown}\nUnknown marker [C99].`,
      },
      {
        ...goldenModelOutput,
        markdown: goldenModelOutput.markdown
          .replaceAll("Gap", "Value")
          .replaceAll("gaps", "values")
          .replaceAll("gap", "value")
          .replaceAll("missing", "shown")
          .replaceAll("unavailable", "shown")
          .replaceAll("excluded", "included")
          .replaceAll("not configured", "configured")
          .replaceAll("no validated", "validated"),
      },
      {
        ...goldenModelOutput,
        markdown: goldenModelOutput.markdown.replaceAll("60", "61"),
      },
    ];
    for (const [caseIndex, candidate] of cases.entries()) {
      const result = validateDailyBriefModelOutput(candidate, grounding);
      expect(result.ok, `case ${String(caseIndex)}`).toBe(false);
    }
  });

  it("keeps the snapshot hash and persisted brief stable when only provider quote timestamps and request times advance", async () => {
    const baseTransport = createMarketFixtureTransport().transport;
    let quoteTick = 0;
    let clockTick = 0;
    const advancingQuoteTransport: ProviderTransport = {
      async request(input) {
        const response = await baseTransport.request(input);
        if (input.url.includes("/v2/stocks/snapshots")) {
          quoteTick += 1;
          const body = structuredClone(response.body) as Record<
            string,
            { latestTrade?: { t?: string } }
          >;
          for (const entry of Object.values(body)) {
            if (entry.latestTrade !== undefined) {
              entry.latestTrade.t = new Date(
                Date.parse(NOW) + quoteTick * 1_000,
              ).toISOString();
            }
          }
          return { ...response, body };
        }
        return response;
      },
    };
    const harness = await createServiceHarness({
      configureProvider: true,
      marketTransport: advancingQuoteTransport,
      clock: () => {
        clockTick += 1;
        return new Date(Date.parse(NOW) + clockTick * 10);
      },
    });
    const initial = dailyBriefCurrentResponseSchema.parse(
      await harness.service.getCurrent(),
    );
    expect(initial.status).toBe("empty");
    if (initial.status !== "empty") {
      throw new Error("expected empty brief state");
    }
    const generated = dailyBriefGenerateResponseSchema.parse(
      await harness.service.generateBrief({
        actor: ADMIN_ACTOR,
        request: { action: "generate" },
      }),
    );
    expect(generated.brief.snapshot.snapshotHash).toBe(
      initial.snapshot.snapshotHash,
    );
    const current = dailyBriefCurrentResponseSchema.parse(
      await harness.service.getCurrent(),
    );
    expect(current.status).toBe("ready");
    if (current.status === "ready") {
      expect(current.snapshot.snapshotHash).toBe(
        initial.snapshot.snapshotHash,
      );
      expect(current.brief.run.runId).toBe(generated.brief.run.runId);
      expect(current.brief.revision).toBe(1);
    }
  });

  it("guards concurrent generation for the same snapshot and validates pending state", async () => {
    const harness = await createServiceHarness({
      configureProvider: true,
      responses: [{ delayMs: 80, text: goldenText() }],
    });
    const first = harness.service.generateBrief({
      actor: ADMIN_ACTOR,
      request: { action: "generate" },
    });
    const second = harness.service.generateBrief({
      actor: ADMIN_ACTOR,
      request: { action: "regenerate" },
    });
    const results = await Promise.allSettled([first, second]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      1,
    );
    const rejected = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    expect(rejected?.reason).toBeInstanceOf(QuantHttpError);
    expect(rejected?.reason).toMatchObject({
      statusCode: 409,
      code: "brief_generation_in_progress",
    });
    expect(harness.store.saveCount()).toBe(1);
  });

  it("reports locked vaults and unavailable snapshot services without inventing data", async () => {
    const locked = await createServiceHarness({
      configureProvider: true,
      lockedVault: true,
    });
    const current = dailyBriefCurrentResponseSchema.parse(
      await locked.service.getCurrent(),
    );
    expect(current).toMatchObject({
      status: "unavailable",
      snapshot: null,
      brief: null,
    });
    await expect(
      locked.service.generateBrief({
        actor: ADMIN_ACTOR,
        request: { action: "generate" },
      }),
    ).rejects.toMatchObject({
      statusCode: 423,
      code: "vault_locked",
    });
    expect(locked.store.saveCount()).toBe(0);

    const noServices = await createServiceHarness({
      configureProvider: true,
      withServices: false,
    });
    await expect(
      noServices.service.generateBrief({
        actor: ADMIN_ACTOR,
        request: { action: "generate" },
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: "snapshot_unavailable",
    });
    expect(noServices.store.saveCount()).toBe(0);
    expect(
      noServices.auditStore
        .snapshotEvents()
        .some(
          (event) =>
            event.action === "quant.daily_brief.failed" &&
            event.metadata.failureCode === "snapshot_unavailable",
        ),
    ).toBe(true);
  });
});
