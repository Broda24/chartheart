import { z } from "zod";
import {
  PROVIDER_STATES,
  modelIdSchema,
  providerIdSchema,
  type ProviderId,
} from "./providers.js";

export const QUANT_CHAT_PATH = "/api/quant/chat";
export const QUANT_CHAT_THREADS_PATH = "/api/quant/chat/threads";
export const QUANT_CHAT_SCHEMA_VERSION = 1;

export const MAX_QUANT_MESSAGE_CHARS = 8_000;
export const MAX_QUANT_MESSAGES_PER_THREAD = 500;
export const MAX_QUANT_DISCOVERED_MODELS = 256;

export const AI_PROVIDER_IDS = [
  "deepseek",
  "opencode_go",
  "openai_compatible",
  "ollama",
  "vllm",
] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export const AI_LOCAL_PROVIDER_IDS = ["ollama", "vllm"] as const;
export type AiLocalProviderId = (typeof AI_LOCAL_PROVIDER_IDS)[number];

export const AUTO_AI_PROVIDER_PRIORITY = [
  "deepseek",
  "opencode_go",
  "ollama",
  "vllm",
  "openai_compatible",
] as const satisfies readonly AiProviderId[];

export const LOCAL_AI_PROVIDER_PRIORITY = [
  "ollama",
  "vllm",
] as const satisfies readonly AiLocalProviderId[];

export const DEFAULT_AI_BASE_URLS: Readonly<
  Partial<Record<AiProviderId, string>>
> = {
  deepseek: "https://api.deepseek.com",
  opencode_go: "https://opencode.ai/inference/go/openai/v1",
};

export const DEFAULT_AI_MODEL_IDS: Readonly<
  Record<AiProviderId, readonly string[]>
> = {
  deepseek: ["deepseek-flash", "deepseek-v4-pro"],
  opencode_go: ["deepseek-v4.1-flash", "deepseek-v4-pro", "kimi-k3"],
  openai_compatible: [],
  ollama: [],
  vllm: [],
};

export function isAiProviderId(value: string): value is AiProviderId {
  return (AI_PROVIDER_IDS as readonly string[]).includes(value);
}

export function isLocalAiProvider(
  provider: ProviderId | AiProviderId,
): provider is AiLocalProviderId {
  return (AI_LOCAL_PROVIDER_IDS as readonly string[]).includes(provider);
}

export function aiProviderLabel(provider: ProviderId | AiProviderId): string {
  switch (provider) {
    case "deepseek":
      return "DeepSeek";
    case "opencode_go":
      return "OpenCode Go";
    case "openai_compatible":
      return "OpenAI-compatible";
    case "ollama":
      return "Ollama";
    case "vllm":
      return "vLLM";
    default:
      return provider;
  }
}

export function defaultAiBaseUrl(provider: AiProviderId): string | null {
  return DEFAULT_AI_BASE_URLS[provider] ?? null;
}

export function normalizeModelIds(
  values: readonly unknown[],
  limit = MAX_QUANT_DISCOVERED_MODELS,
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || !modelIdSchema.safeParse(value).success) {
      continue;
    }
    if (seen.has(value)) {
      continue;
    }
    seen.add(value);
    result.push(value);
    if (result.length >= limit) {
      break;
    }
  }
  return result;
}

export const aiProviderIdSchema = z.enum(AI_PROVIDER_IDS);

export const QUANT_SELECTION_MODES = [
  "auto",
  "local_only",
  "explicit",
] as const;
export type QuantSelectionMode = (typeof QUANT_SELECTION_MODES)[number];

export const quantModelSelectionSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("auto") }).strict(),
  z.object({ mode: z.literal("local_only") }).strict(),
  z
    .object({
      mode: z.literal("explicit"),
      provider: aiProviderIdSchema,
      model: modelIdSchema,
    })
    .strict(),
]);
export type QuantModelSelection = z.infer<typeof quantModelSelectionSchema>;

export const quantProviderMetaSchema = z
  .object({
    provider: aiProviderIdSchema,
    providerLabel: z.string().min(1).max(80),
    model: modelIdSchema,
    mode: z.enum(QUANT_SELECTION_MODES),
    local: z.boolean(),
  })
  .strict();
export type QuantProviderMeta = z.infer<typeof quantProviderMetaSchema>;

export const quantTextPartSchema = z
  .object({
    type: z.literal("text"),
    text: z.string().max(128_000),
  })
  .strict();

export const quantProviderDataPartSchema = z
  .object({
    type: z.literal("data-quant-provider"),
    id: z.string().min(1).max(160),
    data: quantProviderMetaSchema,
  })
  .strict();

export const quantMessagePartSchema = z.union([
  quantTextPartSchema,
  quantProviderDataPartSchema,
]);

export const QUANT_MESSAGE_STATUSES = [
  "streaming",
  "complete",
  "error",
  "aborted",
] as const;
export type QuantMessageStatus = (typeof QUANT_MESSAGE_STATUSES)[number];

export const quantMessageUsageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type QuantMessageUsage = z.infer<typeof quantMessageUsageSchema>;

export const quantMessageMetadataSchema = z
  .object({
    createdAt: z.iso.datetime(),
    completedAt: z.iso.datetime().nullable().optional(),
    status: z.enum(QUANT_MESSAGE_STATUSES).optional(),
    provider: aiProviderIdSchema.nullable().optional(),
    providerLabel: z.string().min(1).max(80).nullable().optional(),
    model: modelIdSchema.nullable().optional(),
    mode: z.enum(QUANT_SELECTION_MODES).nullable().optional(),
    local: z.boolean().nullable().optional(),
    error: z.string().min(1).max(500).nullable().optional(),
    finishReason: z.string().min(1).max(64).nullable().optional(),
    usage: quantMessageUsageSchema.nullable().optional(),
  })
  .strict();
export type QuantMessageMetadata = z.infer<typeof quantMessageMetadataSchema>;

export const quantMessageSchema = z
  .object({
    id: z.uuid(),
    role: z.enum(["user", "assistant"]),
    metadata: quantMessageMetadataSchema.optional(),
    parts: z.array(quantMessagePartSchema).min(1).max(64),
  })
  .strict();
export type QuantMessage = z.infer<typeof quantMessageSchema>;

export const quantUserMessageInputSchema = z
  .object({
    id: z.uuid(),
    role: z.literal("user"),
    parts: z
      .array(quantTextPartSchema)
      .length(1)
      .refine(
        (parts) =>
          parts[0] !== undefined &&
          parts[0].text.trim().length > 0 &&
          parts[0].text.length <= MAX_QUANT_MESSAGE_CHARS,
        "Enter a message of 1 to 8000 characters.",
      ),
  })
  .strict();
export type QuantUserMessageInput = z.infer<
  typeof quantUserMessageInputSchema
>;

export const quantChatRequestSchema = z
  .object({
    threadId: z.uuid().nullable().optional(),
    message: quantUserMessageInputSchema,
    selection: quantModelSelectionSchema,
  })
  .strict();
export type QuantChatRequest = z.infer<typeof quantChatRequestSchema>;

export const quantThreadSchema = z
  .object({
    id: z.uuid(),
    title: z.string().min(1).max(120),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .strict();
export type QuantThread = z.infer<typeof quantThreadSchema>;

export const quantThreadCreateResponseSchema = z
  .object({
    thread: quantThreadSchema,
  })
  .strict();
export type QuantThreadCreateResponse = z.infer<
  typeof quantThreadCreateResponseSchema
>;

export const quantModelOptionSchema = z
  .object({
    key: z.string().min(1).max(220),
    provider: aiProviderIdSchema,
    providerLabel: z.string().min(1).max(80),
    model: modelIdSchema,
    local: z.boolean(),
    configured: z.boolean(),
    available: z.boolean(),
    source: z.enum(["curated", "discovered"]),
  })
  .strict();
export type QuantModelOption = z.infer<typeof quantModelOptionSchema>;

export const quantModelCatalogProviderSchema = z
  .object({
    id: aiProviderIdSchema,
    name: z.string().min(1).max(80),
    local: z.boolean(),
    state: z.enum(PROVIDER_STATES),
    configured: z.boolean(),
    available: z.boolean(),
    models: z.array(modelIdSchema).max(MAX_QUANT_DISCOVERED_MODELS),
    gaps: z.array(z.string().min(1)).max(32),
  })
  .strict();
export type QuantModelCatalogProvider = z.infer<
  typeof quantModelCatalogProviderSchema
>;

export const quantModelCatalogSchema = z
  .object({
    providers: z.array(quantModelCatalogProviderSchema).max(16),
    models: z.array(quantModelOptionSchema).max(512),
    auto: quantModelOptionSchema.nullable(),
    localOnly: quantModelOptionSchema.nullable(),
  })
  .strict();
export type QuantModelCatalog = z.infer<typeof quantModelCatalogSchema>;

export const quantChatBootstrapSchema = z
  .object({
    schemaVersion: z.literal(QUANT_CHAT_SCHEMA_VERSION),
    thread: quantThreadSchema.nullable(),
    messages: z.array(quantMessageSchema).max(MAX_QUANT_MESSAGES_PER_THREAD),
    invalidMessageCount: z.number().int().nonnegative(),
    catalog: quantModelCatalogSchema,
  })
  .strict();
export type QuantChatBootstrap = z.infer<typeof quantChatBootstrapSchema>;

export const QUANT_STREAM_CHUNK_TYPES = [
  "start",
  "start-step",
  "finish-step",
  "reset-step",
  "finish",
  "abort",
  "error",
  "text-start",
  "text-delta",
  "text-end",
  "data-quant-provider",
  "message-metadata",
] as const;

/**
 * Validated subset of AI SDK UI message stream chunks used by the Quant chat.
 * Unknown future chunk types are rejected at the client trust boundary.
 */
export const quantStreamChunkSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("start"),
      messageId: z.uuid().optional(),
      messageMetadata: quantMessageMetadataSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("start-step"),
    })
    .strict(),
  z
    .object({
      type: z.literal("finish-step"),
      runningToolResults: z.unknown().optional(),
      lateToolCallIds: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("reset-step"),
    })
    .strict(),
  z
    .object({
      type: z.literal("text-start"),
      id: z.string().min(1).max(160),
      providerMetadata: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("text-delta"),
      id: z.string().min(1).max(160),
      delta: z.string().max(128_000),
      providerMetadata: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("text-end"),
      id: z.string().min(1).max(160),
      citations: z.unknown().optional(),
      providerMetadata: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("data-quant-provider"),
      id: z.string().min(1).max(160),
      data: quantProviderMetaSchema,
      transient: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("message-metadata"),
      messageMetadata: quantMessageMetadataSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("finish"),
      finishReason: z.string().min(1).max(64).optional(),
      messageMetadata: quantMessageMetadataSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("abort"),
      reason: z.string().min(1).max(500).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("error"),
      errorText: z.string().min(1).max(500),
    })
    .strict(),
]);
export type QuantStreamChunk = z.infer<typeof quantStreamChunkSchema>;

export const QUANT_MESSAGE_DATA_SCHEMAS = {
  "quant-provider": quantProviderMetaSchema,
} as const;

export { providerIdSchema };
export type { ProviderId };
