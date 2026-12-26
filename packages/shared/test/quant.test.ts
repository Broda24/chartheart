import { describe, expect, it } from "vitest";
import {
  AI_LOCAL_PROVIDER_IDS,
  AI_PROVIDER_IDS,
  DEFAULT_AI_BASE_URLS,
  DEFAULT_AI_MODEL_IDS,
  QUANT_MESSAGE_DATA_SCHEMAS,
  QUANT_TOOL_ERROR_CODES,
  MODEL_ID_PATTERN,
  aiProviderLabel,
  defaultAiBaseUrl,
  isAiProviderId,
  isLocalAiProvider,
  normalizeModelIds,
  quantChartAnnotationSchema,
  quantChartAnnotationsSchema,
  quantChatBootstrapSchema,
  quantChatRequestSchema,
  quantChartContextSchema,
  quantMessageMetadataSchema,
  quantMessageSchema,
  quantModelSelectionSchema,
  // TypeScript keeps the discriminated union narrow in tests while the schema
  // boundary accepts unknown input.
  quantPlanCardSchema,
  quantStreamChunkSchema,
  quantToolReceiptSchema,
  type QuantChartAnnotations,
  type QuantMessage,
  type QuantPlanCard,
  type QuantToolCitation,
  type QuantToolReceipt,
} from "@chartheart/shared";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ASSISTANT_ID = "22222222-2222-4222-8222-222222222222";
const THREAD_ID = "33333333-3333-4333-8333-333333333333";

function assistantMessage(): QuantMessage {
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
      mode: "explicit",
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
          mode: "explicit",
          local: false,
        },
      },
      { type: "text", text: "Validated answer." },
    ],
  };
}

describe("Quant provider and model registry contracts", () => {
  it("classifies local-only providers and exposes curated defaults without cloud providers", () => {
    expect(AI_PROVIDER_IDS).toEqual([
      "deepseek",
      "opencode_go",
      "openai_compatible",
      "ollama",
      "vllm",
    ]);
    expect(AI_LOCAL_PROVIDER_IDS).toEqual(["ollama", "vllm"]);
    expect(isAiProviderId("deepseek")).toBe(true);
    expect(isAiProviderId("coinbase")).toBe(false);
    expect(isLocalAiProvider("ollama")).toBe(true);
    expect(isLocalAiProvider("vllm")).toBe(true);
    expect(isLocalAiProvider("deepseek")).toBe(false);
    expect(isLocalAiProvider("openai_compatible")).toBe(false);
    expect(aiProviderLabel("opencode_go")).toBe("OpenCode Go");
    expect(defaultAiBaseUrl("deepseek")).toBe("https://api.deepseek.com");
    expect(defaultAiBaseUrl("opencode_go")).toBe(
      "https://opencode.ai/inference/go/openai/v1",
    );
    expect(DEFAULT_AI_BASE_URLS.ollama).toBeUndefined();
    expect(DEFAULT_AI_MODEL_IDS.deepseek).toEqual([
      "deepseek-flash",
      "deepseek-v4-pro",
    ]);
    expect(DEFAULT_AI_MODEL_IDS.ollama).toEqual([]);
  });

  it("normalizes discovered model IDs strictly and deduplicates", () => {
    expect(MODEL_ID_PATTERN.test("deepseek-flash")).toBe(true);
    expect(
      normalizeModelIds([
        "deepseek-v4.1-flash",
        "deepseek-v4.1-flash",
        "bad model with spaces",
        "",
        "org/model:latest",
        42,
        "model-two",
      ]),
    ).toEqual(["deepseek-v4.1-flash", "org/model:latest", "model-two"]);
  });

  it("validates Auto, Local-only and explicit model selections", () => {
    expect(quantModelSelectionSchema.parse({ mode: "auto" })).toEqual({
      mode: "auto",
    });
    expect(quantModelSelectionSchema.parse({ mode: "local_only" })).toEqual({
      mode: "local_only",
    });
    expect(
      quantModelSelectionSchema.parse({
        mode: "explicit",
        provider: "ollama",
        model: "local-model",
      }),
    ).toEqual({
      mode: "explicit",
      provider: "ollama",
      model: "local-model",
    });
    for (const invalid of [
      { mode: "auto", provider: "deepseek" },
      { mode: "explicit", provider: "unknown", model: "m" },
      { mode: "explicit", provider: "deepseek", model: "bad model" },
      { mode: "cloud" },
    ]) {
      expect(quantModelSelectionSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("validates persisted UIMessage documents with stable IDs and typed data parts", () => {
    const validUser = {
      id: USER_ID,
      role: "user",
      metadata: { createdAt: "2026-12-26T10:00:00.000Z", status: "complete" },
      parts: [{ type: "text", text: "Hello Quant" }],
    };
    expect(quantMessageSchema.parse(validUser)).toEqual(validUser);
    expect(quantMessageSchema.parse(assistantMessage())).toEqual(
      assistantMessage(),
    );
    for (const invalid of [
      { ...validUser, id: "not-uuid" },
      { ...validUser, extra: "field" },
      { ...validUser, parts: [] },
      {
        ...validUser,
        parts: [{ type: "data-quant-provider", id: "x", data: {} }],
      },
      {
        ...assistantMessage(),
        metadata: {
          ...assistantMessage().metadata,
          secret: "should-not-persist",
        },
      },
      {
        ...assistantMessage(),
        metadata: {
          ...assistantMessage().metadata,
          error: "x".repeat(501),
        },
      },
    ]) {
      expect(quantMessageSchema.safeParse(invalid).success).toBe(false);
    }
    expect(
      quantMessageMetadataSchema.safeParse({
        createdAt: "not-a-date",
      }).success,
    ).toBe(false);
  });

  it("validates chat requests, bootstrap responses and streamed chunks", () => {
    const request = {
      threadId: THREAD_ID,
      message: {
        id: USER_ID,
        role: "user",
        parts: [{ type: "text", text: "What is the regime?" }],
      },
      selection: { mode: "local_only" },
    };
    expect(quantChatRequestSchema.parse(request)).toEqual(request);
    for (const invalid of [
      { ...request, threadId: "not-uuid" },
      { ...request, extra: true },
      {
        ...request,
        message: { ...request.message, parts: [] },
      },
      {
        ...request,
        message: {
          ...request.message,
          parts: [{ type: "text", text: "x".repeat(8_001) }],
        },
      },
    ]) {
      expect(quantChatRequestSchema.safeParse(invalid).success).toBe(false);
    }

    const catalog = {
      providers: [
        {
          id: "deepseek",
          name: "DeepSeek",
          local: false,
          state: "configured",
          configured: true,
          disabled: false,
          available: true,
          models: ["deepseek-flash"],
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
      localOnly: null,
    };
    expect(
      quantChatBootstrapSchema.parse({
        schemaVersion: 1,
        thread: {
          id: THREAD_ID,
          title: "Regime chat",
          createdAt: "2026-12-26T10:00:00.000Z",
          updatedAt: "2026-12-26T10:00:01.000Z",
        },
        messages: [assistantMessage()],
        invalidMessageCount: 0,
        catalog,
      }),
    ).toMatchObject({
      schemaVersion: 1,
      messages: [assistantMessage()],
    });

    for (const chunk of [
      {
        type: "start",
        messageId: ASSISTANT_ID,
        messageMetadata: { createdAt: "2026-12-26T10:00:00.000Z" },
      },
      { type: "start-step" },
      { type: "text-start", id: "text-1" },
      { type: "text-delta", id: "text-1", delta: "Hi" },
      { type: "text-end", id: "text-1" },
      {
        type: "data-quant-provider",
        id: "quant-provider-1",
        data: {
          provider: "ollama",
          providerLabel: "Ollama",
          model: "local-model",
          mode: "local_only",
          local: true,
        },
      },
      { type: "finish-step" },
      { type: "finish", finishReason: "stop" },
      { type: "abort" },
      { type: "error", errorText: "Safe error." },
    ]) {
      expect(quantStreamChunkSchema.safeParse(chunk).success).toBe(true);
    }
    expect(
      quantStreamChunkSchema.safeParse({ type: "unknown-chunk" }).success,
    ).toBe(false);
  });

  it("validates strict chart context, tool receipts, plan cards and data parts at trust boundaries", () => {
    const chartContext = {
      symbol: "BTC-USD",
      timeframe: "1h",
      rangePreset: "1M",
    };
    expect(quantChartContextSchema.parse(chartContext)).toEqual(chartContext);
    for (const invalid of [
      { ...chartContext, extra: true },
      { ...chartContext, symbol: "btc usd" },
      { ...chartContext, timeframe: "3m" },
      { ...chartContext, rangePreset: "1Y" },
      { symbol: "BTC-USD" },
    ]) {
      expect(quantChartContextSchema.safeParse(invalid).success).toBe(false);
    }

    const runId = "44444444-4444-4444-8444-444444444444";
    const citation: QuantToolCitation = {
      sourceId: "coinbase",
      sourceLabel: "Coinbase",
      url: null,
      asOf: "2026-12-26T10:00:00.000Z",
      freshness: "live",
      gap: null,
    };
    const receipt: QuantToolReceipt = {
      schemaVersion: 1,
      runId,
      step: 0,
      toolCallId: "call_1",
      toolName: "chart_context",
      toolClass: "auto",
      status: "success",
      argsHash: "a".repeat(64),
      argsSummary: "{}",
      durationMs: 12,
      sources: [citation],
      gaps: [],
      error: null,
    };
    expect(quantToolReceiptSchema.parse(receipt)).toEqual(receipt);
    for (const invalid of [
      { ...receipt, runId: "not-a-uuid" },
      { ...receipt, argsHash: "short" },
      { ...receipt, status: "ok" },
      { ...receipt, toolName: "bad tool" },
      { ...receipt, sources: Array.from({ length: 9 }, () => citation) },
      { ...receipt, extra: "field" },
      { ...receipt, error: { code: "not_a_code", message: "x" } },
    ]) {
      expect(quantToolReceiptSchema.safeParse(invalid).success).toBe(false);
    }
    expect(QUANT_TOOL_ERROR_CODES).toContain("forbidden_tool");

    const planCard: QuantPlanCard = {
      schemaVersion: 1,
      runId,
      planId: `plan-${runId}`,
      title: "Read-only research plan",
      summary: "1 tool call: 1 succeeded, 0 blocked, 0 failed.",
      status: "completed",
      steps: [
        {
          id: "step-1",
          title: "chart_context (auto)",
          toolName: "chart_context",
          status: "completed",
          detail: "1 source, 12 ms",
        },
      ],
      sources: [citation],
      createdAt: "2026-12-26T10:00:00.000Z",
    };
    expect(quantPlanCardSchema.parse(planCard)).toEqual(planCard);
    expect(
      quantPlanCardSchema.safeParse({ ...planCard, status: "done" }).success,
    ).toBe(false);
    expect(
      quantPlanCardSchema.safeParse({ ...planCard, extra: true }).success,
    ).toBe(false);

    const receiptPart = {
      type: "data-quant-tool-receipt" as const,
      id: "quant-receipt-1",
      data: receipt,
    };
    const planPart = {
      type: "data-quant-plan-card" as const,
      id: `quant-plan-${runId}`,
      data: planCard,
    };
    const assistantWithData: QuantMessage = {
      id: ASSISTANT_ID,
      role: "assistant",
      metadata: {
        createdAt: "2026-12-26T10:00:00.000Z",
        runId,
        status: "complete",
      },
      parts: [
        {
          type: "data-quant-provider",
          id: `quant-provider-${ASSISTANT_ID}`,
          data: {
            provider: "deepseek",
            providerLabel: "DeepSeek",
            model: "deepseek-flash",
            mode: "explicit",
            local: false,
          },
        },
        receiptPart,
        planPart,
        { type: "text", text: "Grounded answer." },
      ],
    };
    expect(quantMessageSchema.parse(assistantWithData)).toEqual(
      assistantWithData,
    );
    expect(QUANT_MESSAGE_DATA_SCHEMAS["quant-tool-receipt"]).toBe(
      quantToolReceiptSchema,
    );
    expect(
      quantMessageSchema.safeParse({
        ...assistantWithData,
        parts: [{ ...receiptPart, data: { ...receipt, argsHash: "bad" } }],
      }).success,
    ).toBe(false);
    expect(
      quantMessageSchema.safeParse({
        ...assistantWithData,
        parts: [{ type: "data-quant-plan-card", id: "x", data: { status: "x" } }],
      }).success,
    ).toBe(false);

    for (const chunk of [
      { type: "data-quant-tool-receipt", id: "quant-receipt-1", data: receipt },
      {
        type: "data-quant-plan-card",
        id: `quant-plan-${runId}`,
        data: planCard,
        transient: true,
      },
    ]) {
      expect(quantStreamChunkSchema.safeParse(chunk).success).toBe(true);
    }
    expect(
      quantStreamChunkSchema.safeParse({
        type: "data-quant-tool-receipt",
        id: "quant-receipt-1",
        data: { ...receipt, status: "invalid" },
      }).success,
    ).toBe(false);

    const withChartContext = {
      message: {
        id: USER_ID,
        role: "user",
        parts: [{ type: "text", text: "What is the active chart?" }],
      },
      selection: { mode: "auto" },
      chartContext,
    };
    expect(quantChatRequestSchema.parse(withChartContext)).toEqual(
      withChartContext,
    );
    expect(
      quantChatRequestSchema.safeParse({
        ...withChartContext,
        chartContext: { ...chartContext, extra: true },
      }).success,
    ).toBe(false);
  });

  it("validates chart annotation documents, data parts and stream chunks strictly", () => {
    const document: QuantChartAnnotations = {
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
        {
          id: "qann-fvg-0123456789ab",
          kind: "fvg" as const,
          label: "Unfilled bullish FVG 100.00-101.00",
          direction: "bullish",
          points: [
            { timestampMs: 1_798_000_000_000, price: "101.00" },
            { timestampMs: 1_798_360_000_000, price: "100.00" },
          ],
          zone: {
            low: "100.00",
            high: "101.00",
            fromTimestampMs: 1_798_000_000_000,
            toTimestampMs: 1_798_360_000_000,
          },
          style: {
            color: "#26a69a",
            lineWidth: 1,
            lineStyle: "solid",
            fillColor: "#26a69a",
            fillOpacity: 0.2,
          },
          facts: [],
          source: {
            sourceId: "coinbase",
            sourceLabel: "Coinbase",
            asOf: null,
            freshness: "live",
          },
        },
      ],
      limits: { maxAnnotations: 10, maxPointsPerAnnotation: 4 },
    };
    expect(quantChartAnnotationsSchema.parse(document)).toEqual(document);
    expect(quantChartAnnotationSchema.parse(document.annotations[0])).toEqual(
      document.annotations[0],
    );
    for (const invalid of [
      { ...document, extra: true },
      { ...document, schemaVersion: 2 },
      { ...document, preset: "unknown" },
      { ...document, limits: { maxAnnotations: 12, maxPointsPerAnnotation: 4 } },
      {
        ...document,
        annotations: [
          { ...document.annotations[0], id: "unstable-id" },
        ],
      },
      {
        ...document,
        annotations: [
          { ...document.annotations[0], label: "" },
        ],
      },
      {
        ...document,
        annotations: [
          {
            ...document.annotations[0],
            points: [{ timestampMs: -1, price: "120.00" }],
          },
        ],
      },
      {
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
      },
      {
        ...document,
        annotations: [
          {
            ...document.annotations[1],
            zone: {
              low: "102.00",
              high: "101.00",
              fromTimestampMs: 1,
              toTimestampMs: 2,
            },
          },
        ],
      },
    ]) {
      expect(quantChartAnnotationsSchema.safeParse(invalid).success).toBe(false);
    }

    const part = {
      type: "data-quant-chart-annotations" as const,
      id: "quant-annotations-call_1",
      data: document,
    };
    const message: QuantMessage = {
      id: ASSISTANT_ID,
      role: "assistant",
      metadata: {
        createdAt: "2026-12-26T10:00:00.000Z",
        status: "complete",
      },
      parts: [
        {
          type: "data-quant-provider",
          id: `quant-provider-${ASSISTANT_ID}`,
          data: {
            provider: "deepseek",
            providerLabel: "DeepSeek",
            model: "deepseek-flash",
            mode: "explicit",
            local: false,
          },
        },
        part,
        { type: "text", text: "Chart structure explained." },
      ],
    };
    expect(quantMessageSchema.parse(message)).toEqual(message);
    expect(
      quantMessageSchema.safeParse({
        ...message,
        parts: [
          {
            ...part,
            data: {
              ...document,
              annotations: [{ ...document.annotations[0], id: "bad" }],
            },
          },
        ],
      }).success,
    ).toBe(false);
    expect(QUANT_MESSAGE_DATA_SCHEMAS["quant-chart-annotations"]).toBe(
      quantChartAnnotationsSchema,
    );
    expect(
      quantStreamChunkSchema.safeParse({
        ...part,
        transient: true,
      }).success,
    ).toBe(true);
    expect(
      quantStreamChunkSchema.safeParse({
        ...part,
        data: { ...document, annotations: "bad" },
      }).success,
    ).toBe(false);
  });
});
