import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuantPanel, QuantAssistantMessage } from "../src/quant/QuantPanel";
import { streamQuantChat } from "../src/quant/quant-api";
import {
  parseQuantChartAnnotations,
  parseQuantChatBootstrap,
  parseQuantChartContext,
  parseQuantMessage,
  parseQuantPlanCard,
  parseQuantSseData,
  parseQuantStreamChunk,
  parseQuantToolReceipt,
  parseSelectionKey,
  quantMessageChartAnnotations,
  quantMessagePlanCard,
  quantMessageProviderMeta,
  quantMessageText,
  quantMessageToolReceipts,
  selectionKey,
  type QuantMessage,
} from "../src/quant/quant-types";

const ASSISTANT_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const THREAD_ID = "33333333-3333-4333-8333-333333333333";
const RUN_ID = "44444444-4444-4444-8444-444444444444";

function sampleCitation() {
  return {
    sourceId: "coinbase",
    sourceLabel: "Coinbase",
    url: null,
    asOf: "2026-12-26T10:00:00.000Z",
    freshness: "live",
    gap: null,
  };
}

function sampleReceipt() {
  return {
    schemaVersion: 1 as const,
    runId: RUN_ID,
    step: 0,
    toolCallId: "call_1",
    toolName: "chart_context",
    toolClass: "auto" as const,
    status: "success" as const,
    argsHash: "a".repeat(64),
    argsSummary: "{}",
    durationMs: 12,
    sources: [sampleCitation()],
    gaps: [],
    error: null,
  };
}

function sampleAnnotationDocument() {
  return {
    schemaVersion: 1 as const,
    generatedAt: "2026-12-26T10:00:00.000Z",
    symbol: "BTC-USD",
    timeframe: "1h" as const,
    rangePreset: "1M" as const,
    precision: 2,
    currency: "USD",
    preset: "structure" as const,
    barCount: 15,
    annotations: [
      {
        id: "qann-range_high-0123456789ab",
        kind: "range_high" as const,
        label: "Range high 120.00",
        direction: null,
        points: [{ timestampMs: 1_798_000_000_000, price: "120.00" }],
        zone: null,
        style: {
          color: "#ef5350",
          lineWidth: 1,
          lineStyle: "dashed" as const,
          fillColor: null,
          fillOpacity: null,
        },
        facts: [
          {
            label: "Bar high",
            value: "120.00",
            barTimestampMs: 1_798_000_000_000,
          },
        ],
        source: {
          sourceId: "coinbase",
          sourceLabel: "Coinbase",
          asOf: "2026-12-26T10:00:00.000Z",
          freshness: "live",
        },
      },
    ],
    limits: { maxAnnotations: 10 as const, maxPointsPerAnnotation: 4 as const },
  };
}

function samplePlanCard() {
  return {
    schemaVersion: 1 as const,
    runId: RUN_ID,
    planId: `plan-${RUN_ID}`,
    title: "Read-only research plan",
    summary: "1 tool call: 1 succeeded, 0 blocked, 0 failed.",
    status: "completed" as const,
    steps: [
      {
        id: "step-1",
        title: "chart_context (auto)",
        toolName: "chart_context",
        status: "completed" as const,
        detail: "1 source, 12 ms",
      },
    ],
    sources: [sampleCitation()],
    createdAt: "2026-12-26T10:00:00.000Z",
  };
}

function assistantMessage(
  overrides: Partial<QuantMessage> = {},
): QuantMessage {
  return {
    id: ASSISTANT_ID,
    role: "assistant",
    metadata: {
      createdAt: "2026-12-26T10:00:00.000Z",
      completedAt: "2026-12-26T10:00:01.000Z",
      status: "complete",
      provider: "deepseek",
      providerLabel: "DeepSeek",
      model: "deepseek-flash",
      mode: "auto",
      local: false,
      error: null,
      finishReason: "stop",
      usage: { inputTokens: 5, outputTokens: 7 },
    },
    parts: [
      {
        type: "data-quant-provider",
        id: `quant-provider-${ASSISTANT_ID}`,
        data: {
          provider: "deepseek",
          providerLabel: "DeepSeek",
          model: "deepseek-flash",
          mode: "auto",
          local: false,
        },
      },
      { type: "text", text: "Persisted Quant answer." },
    ],
    ...overrides,
  };
}

describe("Quant panel markup and client contracts", () => {
  it("renders the loading panel state inside the Quant panel shell", () => {
    const html = renderToStaticMarkup(
      <QuantPanel
        context={{ symbol: "BTC-USD", timeframe: "1h", rangePreset: "1M" }}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain('data-testid="quant-panel"');
    expect(html).toContain('data-state="loading"');
    expect(html).toContain("Loading Quant chat");
    expect(html).toContain('aria-label="Quant chat panel"');
    expect(html).toContain('aria-label="Ask Quant"');
    expect(html).toContain('data-testid="quant-composer"');

    const paused = renderToStaticMarkup(
      <QuantPanel
        context={{ symbol: "BTC-USD", timeframe: "1h", rangePreset: "1M" }}
        onClose={() => undefined}
        killSwitchPaused
      />,
    );
    expect(paused).toContain('data-testid="quant-kill-switch-notice"');
    expect(paused).toContain("Global Kill Switch active");
  });

  it("renders assistant provider/model metadata, local badges, streaming and error states", () => {
    const complete = renderToStaticMarkup(
      <QuantAssistantMessage
        message={assistantMessage()}
        streaming={false}
      />,
    );
    expect(complete).toContain('data-testid="quant-assistant-message"');
    expect(complete).toContain(`data-message-id="${ASSISTANT_ID}"`);
    expect(complete).toContain('data-provider="deepseek"');
    expect(complete).toContain('data-model="deepseek-flash"');
    expect(complete).toContain('data-selection-mode="auto"');
    expect(complete).toContain("DeepSeek");
    expect(complete).toContain("deepseek-flash");
    expect(complete).toContain("Persisted Quant answer.");
    expect(complete).not.toContain('data-testid="quant-streaming"');

    const streaming = renderToStaticMarkup(
      <QuantAssistantMessage
        message={assistantMessage({
          metadata: {
            createdAt: "2026-12-26T10:00:00.000Z",
            status: "streaming",
            provider: "ollama",
            providerLabel: "Ollama",
            model: "local-model",
            mode: "local_only",
            local: true,
          },
          parts: [
            {
              type: "data-quant-provider",
              id: "quant-provider-local",
              data: {
                provider: "ollama",
                providerLabel: "Ollama",
                model: "local-model",
                mode: "local_only",
                local: true,
              },
            },
            { type: "text", text: "Partial " },
          ],
        })}
        streaming
      />,
    );
    expect(streaming).toContain('data-local="true"');
    expect(streaming).toContain("Local-only");
    expect(streaming).toContain("Streaming…");
    expect(streaming).toContain('data-testid="quant-streaming"');

    const failed = renderToStaticMarkup(
      <QuantAssistantMessage
        message={assistantMessage({
          metadata: {
            createdAt: "2026-12-26T10:00:00.000Z",
            status: "error",
            provider: "deepseek",
            providerLabel: "DeepSeek",
            model: "deepseek-flash",
            mode: "explicit",
            local: false,
            error:
              "DeepSeek rejected the API key. Check the key in Settings and try again.",
          },
          parts: [
            {
              type: "data-quant-provider",
              id: "quant-provider-error",
              data: {
                provider: "deepseek",
                providerLabel: "DeepSeek",
                model: "deepseek-flash",
                mode: "explicit",
                local: false,
              },
            },
          ],
        })}
        streaming={false}
      />,
    );
    expect(failed).toContain('data-message-status="error"');
    expect(failed).toContain('role="alert"');
    expect(failed).toContain("DeepSeek rejected the API key");
  });

  it("parses bootstrap messages, model catalog options and stream chunks", () => {
    const bootstrap = parseQuantChatBootstrap({
      schemaVersion: 1,
      thread: {
        id: THREAD_ID,
        title: "BTC chat",
        createdAt: "2026-12-26T10:00:00.000Z",
        updatedAt: "2026-12-26T10:00:01.000Z",
      },
      messages: [
        {
          id: USER_ID,
          role: "user",
          metadata: {
            createdAt: "2026-12-26T10:00:00.000Z",
            status: "complete",
          },
          parts: [{ type: "text", text: "Hello" }],
        },
        assistantMessage(),
      ],
      invalidMessageCount: 0,
      catalog: {
        providers: [
          {
            id: "deepseek",
            name: "DeepSeek",
            local: false,
            state: "configured",
            configured: true,
            available: true,
            models: ["deepseek-flash"],
            gaps: [],
          },
          {
            id: "ollama",
            name: "Ollama",
            local: true,
            state: "available",
            configured: true,
            available: true,
            models: ["local-model"],
            gaps: [],
          },
        ],
        models: [
          {
            key: "deepseek:deepseek-flash",
            provider: "deepseek",
            providerLabel: "DeepSeek",
            model: "deepseek-flash",
            local: false,
            configured: true,
            available: true,
            source: "curated",
          },
          {
            key: "ollama:local-model",
            provider: "ollama",
            providerLabel: "Ollama",
            model: "local-model",
            local: true,
            configured: true,
            available: true,
            source: "discovered",
          },
        ],
        auto: {
          key: "deepseek:deepseek-flash",
          provider: "deepseek",
          providerLabel: "DeepSeek",
          model: "deepseek-flash",
          local: false,
          configured: true,
          available: true,
          source: "curated",
        },
        localOnly: {
          key: "ollama:local-model",
          provider: "ollama",
          providerLabel: "Ollama",
          model: "local-model",
          local: true,
          configured: true,
          available: true,
          source: "discovered",
        },
      },
    });
    expect(bootstrap).not.toBeNull();
    expect(bootstrap?.messages).toHaveLength(2);
    expect(bootstrap?.catalog.models).toHaveLength(2);
    expect(parseQuantChatBootstrap({ schemaVersion: 2 })).toBeNull();
    const message = bootstrap?.messages[1];
    expect(message && quantMessageText(message)).toBe("Persisted Quant answer.");
    expect(message && quantMessageProviderMeta(message)).toMatchObject({
      provider: "deepseek",
      model: "deepseek-flash",
      local: false,
      mode: "auto",
    });

    expect(parseSelectionKey(selectionKey({ mode: "auto" }))).toEqual({
      mode: "auto",
    });
    expect(parseSelectionKey(selectionKey({ mode: "local_only" }))).toEqual({
      mode: "local_only",
    });
    expect(
      parseSelectionKey(
        selectionKey({
          mode: "explicit",
          provider: "openai_compatible",
          model: "org/model:latest",
        }),
      ),
    ).toEqual({
      mode: "explicit",
      provider: "openai_compatible",
      model: "org/model:latest",
    });
    expect(parseSelectionKey("explicit:unknown:model")).toBeNull();

    expect(
      parseQuantStreamChunk({
        type: "start",
        messageId: ASSISTANT_ID,
        messageMetadata: { createdAt: "2026-12-26T10:00:00.000Z" },
      }),
    ).toMatchObject({ type: "start", messageId: ASSISTANT_ID });
    expect(
      parseQuantStreamChunk({
        type: "text-delta",
        id: "text-1",
        delta: "Hello",
      }),
    ).toEqual({ type: "text-delta", id: "text-1", delta: "Hello" });
    expect(
      parseQuantStreamChunk({
        type: "data-quant-provider",
        id: "provider-1",
        data: {
          provider: "ollama",
          providerLabel: "Ollama",
          model: "local-model",
          mode: "local_only",
          local: true,
        },
      }),
    ).toMatchObject({ type: "data-quant-provider" });
    expect(parseQuantStreamChunk({ type: "error", errorText: 42 })).toBeNull();
    expect(
      parseQuantSseData('data: {"type":"text-delta","id":"t","delta":"hi"}'),
    ).toEqual({ type: "text-delta", id: "t", delta: "hi" });
    expect(parseQuantSseData("data: [DONE]")).toBe("done");
    expect(
      parseQuantSseData('data: {"type":"start-step"}'),
    ).toEqual({ type: "start-step" });
    expect(parseQuantSseData(": keep-alive")).toBeNull();
  });

  it("renders tool receipts, plan cards, tokens and citations with strict validation", () => {
    const receipt = sampleReceipt();
    const planCard = samplePlanCard();
    const message = assistantMessage({
      parts: [
        {
          type: "data-quant-provider",
          id: `quant-provider-${ASSISTANT_ID}`,
          data: {
            provider: "deepseek",
            providerLabel: "DeepSeek",
            model: "deepseek-flash",
            mode: "auto",
            local: false,
          },
        },
        {
          type: "data-quant-tool-receipt",
          id: "quant-receipt-1",
          data: receipt,
        },
        {
          type: "data-quant-plan-card",
          id: `quant-plan-${RUN_ID}`,
          data: planCard,
        },
        { type: "text", text: "Grounded answer." },
      ],
    });
    const html = renderToStaticMarkup(
      <QuantAssistantMessage message={message} streaming={false} />,
    );
    expect(html).toContain('data-testid="quant-tool-receipts"');
    expect(html).toContain('data-testid="quant-tool-receipt"');
    expect(html).toContain('data-tool-name="chart_context"');
    expect(html).toContain('data-tool-class="auto"');
    expect(html).toContain('data-tool-status="success"');
    expect(html).toContain('data-duration-ms="12"');
    expect(html).toContain('data-testid="quant-tool-citation"');
    expect(html).toContain('data-testid="quant-plan-card"');
    expect(html).toContain('data-plan-status="completed"');
    expect(html).toContain('data-testid="quant-plan-step"');
    expect(html).toContain("Read-only research plan");
    expect(html).toContain("Coinbase");
    expect(html).toContain("Grounded answer.");
    expect(quantMessageToolReceipts(message)).toHaveLength(1);
    expect(quantMessagePlanCard(message)?.planId).toBe(`plan-${RUN_ID}`);

    const blockedMessage = assistantMessage({
      parts: [
        {
          type: "data-quant-provider",
          id: `quant-provider-${ASSISTANT_ID}`,
          data: {
            provider: "deepseek",
            providerLabel: "DeepSeek",
            model: "deepseek-flash",
            mode: "auto",
            local: false,
          },
        },
        {
          type: "data-quant-tool-receipt",
          id: "quant-receipt-blocked",
          data: {
            ...receipt,
            toolCallId: "call_blocked",
            toolName: "settings_update",
            toolClass: "forbidden",
            status: "blocked",
            sources: [],
            error: {
              code: "forbidden_tool",
              message: "Forbidden tools are blocked by the Quant server policy.",
            },
          },
        },
        { type: "text", text: "Blocked safely." },
      ],
    });
    const blockedHtml = renderToStaticMarkup(
      <QuantAssistantMessage message={blockedMessage} streaming={false} />,
    );
    expect(blockedHtml).toContain('data-tool-status="blocked"');
    expect(blockedHtml).toContain('data-testid="quant-tool-receipt-error"');
    expect(blockedHtml).toContain("forbidden_tool");

    // Strict parser rejects malformed parts/chunks and accepts typed ones.
    expect(parseQuantToolReceipt(receipt)).toEqual(receipt);
    expect(parseQuantToolReceipt({ ...receipt, argsHash: "bad" })).toBeNull();
    expect(parseQuantPlanCard(planCard)).toEqual(planCard);
    expect(parseQuantPlanCard({ ...planCard, extra: true })).toBeNull();
    expect(
      parseQuantMessage({
        id: ASSISTANT_ID,
        role: "assistant",
        parts: [
          { type: "data-quant-tool-receipt", id: "r", data: receipt },
          { type: "data-quant-plan-card", id: "p", data: planCard },
        ],
      }),
    ).not.toBeNull();
    expect(
      parseQuantMessage({
        id: ASSISTANT_ID,
        role: "assistant",
        parts: [
          {
            type: "data-quant-tool-receipt",
            id: "r",
            data: { ...receipt, status: "unknown" },
          },
        ],
      }),
    ).toBeNull();
    expect(
      parseQuantStreamChunk({
        type: "data-quant-tool-receipt",
        id: "quant-receipt-1",
        data: receipt,
      }),
    ).toMatchObject({ type: "data-quant-tool-receipt" });
    expect(
      parseQuantStreamChunk({
        type: "data-quant-plan-card",
        id: `quant-plan-${RUN_ID}`,
        data: planCard,
      }),
    ).toMatchObject({ type: "data-quant-plan-card" });
    expect(
      parseQuantStreamChunk({
        type: "data-quant-tool-receipt",
        id: "x",
        data: { ...receipt, sources: "bad" },
      }),
    ).toBeNull();

    expect(
      parseQuantChartContext({
        symbol: "BTC-USD",
        timeframe: "1h",
        rangePreset: "1M",
      }),
    ).toEqual({ symbol: "BTC-USD", timeframe: "1h", rangePreset: "1M" });
    expect(
      parseQuantChartContext({
        symbol: "BTC-USD",
        timeframe: "3m",
        rangePreset: "1M",
      }),
    ).toBeNull();
  });

  it("parses and renders typed chart annotation data parts and stream chunks strictly", () => {
    const document = sampleAnnotationDocument();
    expect(parseQuantChartAnnotations(document)).toEqual(document);
    expect(
      parseQuantChartAnnotations({ ...document, annotations: "bad" }),
    ).toBeNull();
    expect(
      parseQuantChartAnnotations({
        ...document,
        annotations: [
          { ...document.annotations[0], id: "not-stable" },
        ],
      }),
    ).toBeNull();
    expect(
      parseQuantChartAnnotations({
        ...document,
        annotations: [
          {
            ...document.annotations[0],
            style: {
              ...document.annotations[0]?.style,
              fillColor: "#26a69a",
              fillOpacity: null,
            },
          },
        ],
      }),
    ).toBeNull();

    const part = {
      type: "data-quant-chart-annotations" as const,
      id: "quant-annotations-call_1",
      data: document,
    };
    expect(
      parseQuantStreamChunk({
        ...part,
        transient: true,
      }),
    ).toMatchObject({ type: "data-quant-chart-annotations", id: part.id });
    expect(
      parseQuantStreamChunk({
        ...part,
        data: { ...document, annotations: [{ ...document.annotations[0], label: "" }] },
      }),
    ).toBeNull();
    expect(
      parseQuantSseData(
        `data: ${JSON.stringify({ type: "data-quant-chart-annotations", id: part.id, data: document })}`,
      ),
    ).toMatchObject({ type: "data-quant-chart-annotations" });

    const message = assistantMessage({
      parts: [
        {
          type: "data-quant-provider",
          id: `quant-provider-${ASSISTANT_ID}`,
          data: {
            provider: "deepseek",
            providerLabel: "DeepSeek",
            model: "deepseek-flash",
            mode: "auto",
            local: false,
          },
        },
        part,
        { type: "text", text: "Chart structure answered." },
      ],
    });
    expect(parseQuantMessage(message)).toEqual(message);
    expect(quantMessageChartAnnotations(message)).toEqual([document]);
    const html = renderToStaticMarkup(
      <QuantAssistantMessage message={message} streaming={false} />,
    );
    expect(html).toContain('data-testid="quant-chart-annotations"');
    expect(html).toContain('data-annotation-count="1"');
    expect(html).toContain("Chart overlays (ephemeral)");
    expect(html).toContain("Range high 120.00");
    expect(html).toContain("not saved to the workspace");
    expect(
      parseQuantMessage({
        ...message,
        parts: [
          {
            ...part,
            data: { ...document, schemaVersion: 2 },
          },
        ],
      }),
    ).toBeNull();
  });

  it("sends validated active chart context with the streamed Quant request", async () => {
    const originalFetch = globalThis.fetch;
    const requestedBodies: unknown[] = [];
    globalThis.fetch = (_input: unknown, init?: RequestInit) => {
      requestedBodies.push(
        typeof init?.body === "string" ? JSON.parse(init.body) : null,
      );
      const body = [
        `data: ${JSON.stringify({
          type: "start",
          messageId: ASSISTANT_ID,
          messageMetadata: { createdAt: "2026-12-26T10:00:00.000Z" },
        })}`,
        `data: ${JSON.stringify({
          type: "text-start",
          id: "text-1",
        })}`,
        `data: ${JSON.stringify({
          type: "text-delta",
          id: "text-1",
          delta: "Answer",
        })}`,
        `data: ${JSON.stringify({
          type: "text-end",
          id: "text-1",
        })}`,
        `data: ${JSON.stringify({
          type: "finish",
          finishReason: "stop",
          messageMetadata: {
            createdAt: "2026-12-26T10:00:00.000Z",
            completedAt: "2026-12-26T10:00:01.000Z",
            status: "complete",
          },
        })}`,
        "data: [DONE]",
      ].join("\n\n");
      return Promise.resolve(
        new Response(`${body}\n\n`, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        }),
      );
    };
    try {
      const chunks: unknown[] = [];
      await streamQuantChat({
        csrfToken: "csrf-test",
        threadId: null,
        message: {
          id: USER_ID,
          role: "user",
          parts: [{ type: "text", text: "Explain the active chart" }],
        },
        selection: { mode: "auto" },
        chartContext: {
          symbol: "BTC-USD",
          timeframe: "1h",
          rangePreset: "1M",
        },
        onChunk: (chunk) => chunks.push(chunk),
      });
      expect(requestedBodies[0]).toMatchObject({
        message: {
          id: USER_ID,
          role: "user",
          parts: [{ type: "text", text: "Explain the active chart" }],
        },
        selection: { mode: "auto" },
        chartContext: {
          symbol: "BTC-USD",
          timeframe: "1h",
          rangePreset: "1M",
        },
      });
      expect(requestedBodies[0]).not.toHaveProperty("threadId");
      expect(chunks.length).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
