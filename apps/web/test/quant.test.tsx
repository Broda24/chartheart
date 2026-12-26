import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuantPanel, QuantAssistantMessage } from "../src/quant/QuantPanel";
import {
  parseQuantChatBootstrap,
  parseQuantSseData,
  parseQuantStreamChunk,
  parseSelectionKey,
  quantMessageProviderMeta,
  quantMessageText,
  selectionKey,
  type QuantMessage,
} from "../src/quant/quant-types";

const ASSISTANT_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const THREAD_ID = "33333333-3333-4333-8333-333333333333";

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
});
