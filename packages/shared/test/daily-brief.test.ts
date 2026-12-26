import { describe, expect, it } from "vitest";
import {
  AUDIT_ACTIONS,
  auditEventInputSchema,
  containsRawHtml,
  containsUnsafeMarkdownLink,
  dailyBriefCurrentResponseSchema,
  dailyBriefGenerateRequestSchema,
  dailyBriefGenerateResponseSchema,
  dailyBriefModelOutputSchema,
  dailyBriefSchema,
  dailyBriefSnapshotSchema,
} from "@chartheart/shared";

const SNAPSHOT_HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);

function snapshot(hash = SNAPSHOT_HASH) {
  return {
    snapshotHash: hash,
    snapshotId: `sha256:${hash}`,
    macroSnapshotId: `sha256:${SNAPSHOT_HASH}`,
    macroSnapshotHash: SNAPSHOT_HASH,
    macroComputedAt: "2026-12-25T10:00:00.000Z",
    macroRuleSetVersion: "1.0.0",
    macroStatus: "partial" as const,
    macroScore: 60,
    macroLabel: "Risk-on" as const,
    marketSnapshotHash: OTHER_HASH,
    marketTileCount: 6,
    marketReadyTileCount: 3,
    marketGapTileCount: 3,
  };
}

function citation() {
  return {
    id: "C1",
    sourceId: "treasury",
    sourceLabel: "US Treasury",
    url: null,
    asOf: "2026-12-24T00:00:00.000Z",
    freshness: "stale" as const,
    gap: null,
  };
}

function brief() {
  return {
    schemaVersion: 1 as const,
    snapshot: snapshot(),
    revision: 1,
    status: "ready" as const,
    title: "Market Pulse Daily Brief: Risk-on 60",
    markdown:
      "# AI Daily Brief\n\nMacro-Regime-Score **60 (Risk-on)** [C1].\n\n## Explicit data gaps\n\n- Realized volatility is a gap.",
    citations: [citation()],
    gaps: [
      {
        code: "source_unavailable",
        sourceId: "us_equity_market_data",
        message: "Realized volatility is unavailable.",
      },
    ],
    run: {
      runId: "11111111-1111-4111-8111-111111111111",
      provider: "openai_compatible" as const,
      providerLabel: "OpenAI-compatible",
      model: "chartheart-cloud-model",
      mode: "auto" as const,
      local: false,
      durationMs: 42,
      usage: { inputTokens: 12, outputTokens: 8 },
      toolCalls: [
        {
          toolName: "macro_regime" as const,
          status: "success" as const,
          durationMs: 5,
          citationCount: 3,
          gapCount: 2,
        },
        {
          toolName: "market_snapshot" as const,
          status: "success" as const,
          durationMs: 7,
          citationCount: 2,
          gapCount: 1,
        },
      ],
    },
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:00:00.000Z",
    replacedAt: null,
  };
}

describe("AI Daily Brief shared contracts", () => {
  it("validates strict snapshot, citation, brief and run metadata schemas", () => {
    expect(dailyBriefSnapshotSchema.parse(snapshot())).toEqual(snapshot());
    expect(dailyBriefSchema.parse(brief())).toEqual(brief());

    for (const invalid of [
      { ...snapshot(), extra: true },
      { ...snapshot(), snapshotId: `sha256:${OTHER_HASH}` },
      { ...snapshot(), macroSnapshotId: `sha256:${OTHER_HASH}` },
      { ...snapshot(), marketTileCount: 5 },
      { ...brief(), extra: "unknown" },
      { ...brief(), revision: 0 },
      { ...brief(), citations: [citation(), citation()] },
      { ...brief(), markdown: "# Brief\n\n<script>alert(1)</script>" },
      { ...brief(), markdown: "# Brief\n\n[x](javascript:alert(1))" },
      { ...brief(), markdown: "# Brief\n\n[x](data:text/html,hi)" },
      { ...brief(), title: "<b>unsafe</b>" },
      {
        ...brief(),
        run: {
          ...brief().run,
          toolCalls: [{ toolName: "secrets_read" }],
        },
      },
      {
        ...brief(),
        run: { ...brief().run, extra: "unknown" },
      },
    ]) {
      expect(dailyBriefSchema.safeParse(invalid).success).toBe(false);
    }
    expect(containsRawHtml("<img src=x onerror=alert(1)>")).toBe(true);
    expect(containsRawHtml("score < 40 and > 0")).toBe(false);
    expect(containsUnsafeMarkdownLink("[x](javascript:alert(1))")).toBe(true);
    expect(containsUnsafeMarkdownLink("[x](https://example.test)")).toBe(false);
  });

  it("validates strict model output, generate requests and current/generate responses", () => {
    const output = {
      title: "Daily Brief",
      markdown: "# Brief\n\nScore 60 [C1].",
      citationIds: ["C1"],
    };
    expect(dailyBriefModelOutputSchema.parse(output)).toEqual(output);
    for (const invalid of [
      { ...output, extra: 1 },
      { ...output, citationIds: ["C1", "C1"] },
      { ...output, citationIds: ["X1"] },
      { ...output, markdown: "<b>raw</b>" },
    ]) {
      expect(dailyBriefModelOutputSchema.safeParse(invalid).success).toBe(false);
    }

    expect(dailyBriefGenerateRequestSchema.parse({})).toEqual({});
    expect(
      dailyBriefGenerateRequestSchema.parse({
        action: "regenerate",
        selection: { mode: "local_only" },
      }),
    ).toEqual({
      action: "regenerate",
      selection: { mode: "local_only" },
    });
    expect(
      dailyBriefGenerateRequestSchema.safeParse({ action: "replace" }).success,
    ).toBe(false);

    const unavailable = {
      schemaVersion: 1,
      status: "unavailable",
      reason: "No AI provider is configured. Add one in Settings.",
      snapshot: null,
      brief: null,
    };
    expect(dailyBriefCurrentResponseSchema.parse(unavailable)).toEqual(
      unavailable,
    );
    const empty = {
      schemaVersion: 1,
      status: "empty",
      reason: null,
      snapshot: snapshot(),
      brief: null,
    };
    expect(dailyBriefCurrentResponseSchema.parse(empty)).toEqual(empty);
    const ready = {
      schemaVersion: 1,
      status: "ready",
      reason: null,
      snapshot: snapshot(),
      brief: brief(),
    };
    expect(dailyBriefCurrentResponseSchema.parse(ready)).toEqual(ready);
    expect(
      dailyBriefCurrentResponseSchema.safeParse({
        ...ready,
        snapshot: snapshot(OTHER_HASH),
      }).success,
    ).toBe(false);
    const generated = {
      schemaVersion: 1,
      status: "ready",
      outcome: "created",
      snapshot: snapshot(),
      brief: brief(),
    };
    expect(dailyBriefGenerateResponseSchema.parse(generated)).toEqual(
      generated,
    );
    expect(
      dailyBriefGenerateResponseSchema.safeParse({
        ...generated,
        brief: { ...brief(), snapshot: snapshot(OTHER_HASH) },
      }).success,
    ).toBe(false);
  });

  it("registers Daily Brief audit actions and fixed-shape metadata without content fields", () => {
    expect(AUDIT_ACTIONS).toContain("quant.daily_brief.completed");
    expect(AUDIT_ACTIONS).toContain("quant.daily_brief.failed");
    expect(AUDIT_ACTIONS).toContain("quant.daily_brief.unavailable");
    const event = {
      actor: "admin:operator@example.test",
      action: "quant.daily_brief.completed" as const,
      provider: "openai_compatible" as const,
      outcome: "created" as const,
      occurredAt: "2026-12-25T10:00:00.000Z",
      metadata: {
        runId: "11111111-1111-4111-8111-111111111111",
        snapshotHash: SNAPSHOT_HASH,
        revision: 1,
        model: "chartheart-cloud-model",
        mode: "auto" as const,
        status: "completed" as const,
        citationCount: 1,
        gapCount: 1,
        markdownChars: 120,
        failureCode: "validation_rejected",
      },
    };
    expect(auditEventInputSchema.parse(event)).toEqual(event);
    expect(
      auditEventInputSchema.safeParse({
        ...event,
        metadata: { ...event.metadata, markdown: "# secret prompt" },
      }).success,
    ).toBe(false);
    expect(
      auditEventInputSchema.safeParse({
        ...event,
        metadata: { ...event.metadata, snapshotHash: "not-a-hash" },
      }).success,
    ).toBe(false);
  });
});
