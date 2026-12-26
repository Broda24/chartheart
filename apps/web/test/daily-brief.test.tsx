import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DailyBriefPanel, type DailyBriefPanelState } from "../src/DailyBriefCard";
import {
  parseDailyBriefCurrentResponse,
  parseDailyBriefGenerateResponse,
} from "../src/daily-brief";
import { SafeMarkdown, sanitizeMarkdownLinkUrl } from "../src/SafeMarkdown";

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

function brief() {
  return {
    schemaVersion: 1 as const,
    snapshot: snapshot(),
    revision: 2,
    status: "ready" as const,
    title: "Market Pulse Daily Brief: Risk-on 60",
    markdown:
      "# AI Daily Brief\n\n## Macro-Regime-Score\n\nScore **60 (Risk-on)** [C1].\n\n| Metric | Value |\n| --- | --- |\n| Yield | 0.42 |\n\n- One item\n- Two item\n\n> Gap note.\n\n[Official source](https://www.federalreserve.gov)",
    citations: [
      {
        id: "C1",
        sourceId: "treasury",
        sourceLabel: "US Treasury",
        url: "https://home.treasury.gov",
        asOf: "2026-12-24T00:00:00.000Z",
        freshness: "stale" as const,
        gap: null,
      },
    ],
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
          citationCount: 1,
          gapCount: 1,
        },
        {
          toolName: "market_snapshot" as const,
          status: "success" as const,
          durationMs: 6,
          citationCount: 1,
          gapCount: 1,
        },
      ],
    },
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:05:00.000Z",
    replacedAt: "2026-12-25T10:05:00.000Z",
  };
}

describe("AI Daily Brief web contracts and safe Markdown", () => {
  it("parses strict current and generate responses and rejects mismatched snapshots", () => {
    const ready = {
      schemaVersion: 1,
      status: "ready",
      reason: null,
      snapshot: snapshot(),
      brief: brief(),
    };
    expect(parseDailyBriefCurrentResponse(ready)).toEqual(ready);
    expect(
      parseDailyBriefCurrentResponse({
        schemaVersion: 1,
        status: "unavailable",
        reason: "No AI provider is configured. Add one in Settings.",
        snapshot: null,
        brief: null,
      }),
    ).toMatchObject({ status: "unavailable" });
    expect(
      parseDailyBriefCurrentResponse({
        schemaVersion: 1,
        status: "empty",
        reason: null,
        snapshot: snapshot(),
        brief: null,
      }),
    ).toMatchObject({ status: "empty" });
    expect(
      parseDailyBriefCurrentResponse({
        ...ready,
        brief: { ...brief(), snapshot: snapshot(OTHER_HASH) },
      }),
    ).toBeNull();
    expect(
      parseDailyBriefCurrentResponse({ ...ready, brief: { ...brief(), markdown: "<script>x</script>" } }),
    ).toBeNull();
    expect(
      parseDailyBriefGenerateResponse({
        schemaVersion: 1,
        status: "ready",
        outcome: "replaced",
        snapshot: snapshot(),
        brief: brief(),
      }),
    ).toMatchObject({ outcome: "replaced" });
    expect(parseDailyBriefGenerateResponse({ status: "ready" })).toBeNull();
  });

  it("sanitizes Markdown links to http(s) only", () => {
    expect(sanitizeMarkdownLinkUrl("https://www.federalreserve.gov/path")).toBe(
      "https://www.federalreserve.gov/path",
    );
    expect(sanitizeMarkdownLinkUrl("http://example.test")).toBe(
      "http://example.test/",
    );
    for (const unsafe of [
      "javascript:alert(1)",
      "data:text/html,hi",
      "vbscript:msgbox(1)",
      "/relative/path",
      "https://user:pass@example.test",
      "file:///etc/passwd",
      "",
      "x".repeat(2_049),
    ]) {
      expect(sanitizeMarkdownLinkUrl(unsafe)).toBeNull();
    }
  });

  it("renders safe Markdown without raw HTML, preserves headings/tables/lists/links and bounds size", () => {
    const html = renderToStaticMarkup(
      <SafeMarkdown
        markdown={
          "# Brief title\n\nParagraph with **bold** and *italic* and `code` [C1].\n\n## Table\n\n| Metric | Value |\n| --- | --- |\n| Yield | 0.42 |\n\n- One\n- Two\n\n1. First\n2. Second\n\n> Gap note\n\n```\ncode block\n```\n\n[Safe](https://example.test/path)\n\n[Unsafe](javascript:alert(1))\n\n<script>alert(1)</script>\n\n![alt](data:image/png;base64,abc)"
        }
      />,
    );
    expect(html).toContain("<h2>Brief title</h2>");
    expect(html).toContain("<h3>Table</h3>");
    expect(html).toContain("<table>");
    expect(html).toContain(">Metric</th>");
    expect(html).toContain("<td>0.42</td>");
    expect(html).toContain("<ul>");
    expect(html).toContain("<ol>");
    expect(html).toContain("<blockquote>");
    expect(html).toContain("<pre");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain('data-citation-id="C1"');
    expect(html).toContain('href="https://example.test/path"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("Unsafe</p>");
    const bounded = renderToStaticMarkup(
      <SafeMarkdown markdown={`# Start\n\n${"x".repeat(20_000)}`} />,
    );
    expect(bounded.length).toBeLessThan(17_000);
  });

  it("renders loading, unavailable, empty, error, generating and ready brief states accessibly", () => {
    const handlers = {
      onRetry: () => undefined,
      onGenerate: () => undefined,
    };
    const render = (
      state: DailyBriefPanelState,
      overrides: Partial<Parameters<typeof DailyBriefPanel>[0]> = {},
    ) =>
      renderToStaticMarkup(
        <DailyBriefPanel
          state={state}
          generating={false}
          actionError={null}
          notice={null}
          lastOutcome={null}
          {...handlers}
          {...overrides}
        />,
      );

    const loading = render({ kind: "loading" });
    expect(loading).toContain('data-testid="daily-brief"');
    expect(loading).toContain('data-state="loading"');
    expect(loading).toContain("Loading AI Daily Brief");

    const unavailable = render({
      kind: "unavailable",
      reason: "No AI provider is configured. Add a BYOK provider in Settings.",
    });
    expect(unavailable).toContain('data-state="unavailable"');
    expect(unavailable).toContain("No AI provider is configured");
    expect(unavailable).toContain('href="/settings"');
    expect(unavailable).toContain('data-testid="daily-brief-settings-link"');
    expect(unavailable).toContain("Market Pulse");

    const empty = render({ kind: "empty", snapshot: snapshot() });
    expect(empty).toContain('data-state="empty"');
    expect(empty).toContain('data-testid="daily-brief-generate"');
    expect(empty).toContain("Generate AI Daily Brief");

    const paused = render(
      { kind: "empty", snapshot: snapshot() },
      { killSwitchPaused: true },
    );
    expect(paused).toContain('data-testid="daily-brief-kill-switch"');
    expect(paused).toContain("global Kill Switch is active");
    expect(paused).toContain('data-testid="daily-brief-generate"');
    expect(
      paused.match(/<button[^>]*data-testid="daily-brief-generate"[^>]*>/)?.[0],
    ).toContain("disabled");

    const generatingEmpty = render(
      { kind: "empty", snapshot: snapshot() },
      { generating: true },
    );
    expect(generatingEmpty).toContain('data-generating="true"');
    expect(generatingEmpty).toContain('data-testid="daily-brief-generating"');
    expect(generatingEmpty).toContain("Generating AI Daily Brief");

    const error = render({ kind: "error", message: "Fixture failure" });
    expect(error).toContain('data-state="error"');
    expect(error).toContain('role="alert"');
    expect(error).toContain('data-testid="daily-brief-retry"');
    expect(error).toContain("Fixture failure");

    const ready = render(
      { kind: "ready", snapshot: snapshot(), brief: brief() },
      {
        notice: "AI Daily Brief replaced for the current snapshot.",
        lastOutcome: "replaced",
        actionError: "Replacement rejected.",
      },
    );
    expect(ready).toContain('data-state="ready"');
    expect(ready).toContain('data-last-outcome="replaced"');
    expect(ready).toContain('data-testid="daily-brief-headline"');
    expect(ready).toContain("Market Pulse Daily Brief: Risk-on 60");
    expect(ready).toContain('data-provider="openai_compatible"');
    expect(ready).toContain('data-model="chartheart-cloud-model"');
    expect(ready).toContain('data-revision="2"');
    expect(ready).toContain("Revision 2");
    expect(ready).toContain("replaced 2026-12-25 10:05:00 UTC");
    expect(ready).toContain("Macro-Regime-Score");
    expect(ready).toContain("<table>");
    expect(ready).toContain('data-testid="daily-brief-citations"');
    expect(ready).toContain('data-source-id="treasury"');
    expect(ready).toContain("US Treasury");
    expect(ready).toContain('data-testid="daily-brief-gaps"');
    expect(ready).toContain('data-gap-code="source_unavailable"');
    expect(ready).toContain("Realized volatility is unavailable.");
    expect(ready).toContain('data-testid="daily-brief-regenerate"');
    expect(ready).toContain("Replacement rejected.");
    expect(ready).toContain("AI Daily Brief replaced for the current snapshot.");
    expect(ready).not.toContain("dangerouslySetInnerHTML");
  });
});
