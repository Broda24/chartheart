export const QUANT_CHAT_SCHEMA_VERSION = 1;
export const MAX_QUANT_MESSAGE_CHARS = 8000;

export const AI_PROVIDER_IDS = [
  "deepseek",
  "opencode_go",
  "openai_compatible",
  "ollama",
  "vllm",
] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

export const QUANT_SELECTION_MODES = [
  "auto",
  "local_only",
  "explicit",
] as const;
export type QuantSelectionMode = (typeof QUANT_SELECTION_MODES)[number];

export type QuantModelSelection =
  | { readonly mode: "auto" }
  | { readonly mode: "local_only" }
  | {
      readonly mode: "explicit";
      readonly provider: AiProviderId;
      readonly model: string;
    };

export interface QuantProviderMeta {
  readonly provider: AiProviderId;
  readonly providerLabel: string;
  readonly model: string;
  readonly mode: QuantSelectionMode;
  readonly local: boolean;
}

export type QuantMessageStatus = "streaming" | "complete" | "error" | "aborted";

export interface QuantMessageUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
}

export interface QuantMessageMetadata {
  readonly createdAt: string;
  readonly completedAt?: string | null;
  readonly status?: QuantMessageStatus;
  readonly provider?: AiProviderId | null;
  readonly providerLabel?: string | null;
  readonly model?: string | null;
  readonly mode?: QuantSelectionMode | null;
  readonly local?: boolean | null;
  readonly error?: string | null;
  readonly finishReason?: string | null;
  readonly usage?: QuantMessageUsage | null;
}

export type QuantMessagePart =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "data-quant-provider";
      readonly id: string;
      readonly data: QuantProviderMeta;
    };

export interface QuantMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly metadata?: QuantMessageMetadata;
  readonly parts: readonly QuantMessagePart[];
}

export interface QuantThread {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface QuantModelOption {
  readonly key: string;
  readonly provider: AiProviderId;
  readonly providerLabel: string;
  readonly model: string;
  readonly local: boolean;
  readonly configured: boolean;
  readonly available: boolean;
  readonly source: "curated" | "discovered";
}

export interface QuantModelCatalogProvider {
  readonly id: AiProviderId;
  readonly name: string;
  readonly local: boolean;
  readonly state: string;
  readonly configured: boolean;
  readonly available: boolean;
  readonly models: readonly string[];
  readonly gaps: readonly string[];
}

export interface QuantModelCatalog {
  readonly providers: readonly QuantModelCatalogProvider[];
  readonly models: readonly QuantModelOption[];
  readonly auto: QuantModelOption | null;
  readonly localOnly: QuantModelOption | null;
}

export interface QuantChatBootstrap {
  readonly schemaVersion: number;
  readonly thread: QuantThread | null;
  readonly messages: readonly QuantMessage[];
  readonly invalidMessageCount: number;
  readonly catalog: QuantModelCatalog;
}

export type QuantStreamChunk =
  | {
      readonly type: "start";
      readonly messageId?: string;
      readonly messageMetadata?: QuantMessageMetadata;
    }
  | { readonly type: "start-step" }
  | { readonly type: "finish-step" }
  | { readonly type: "reset-step" }
  | { readonly type: "text-start"; readonly id: string }
  | { readonly type: "text-delta"; readonly id: string; readonly delta: string }
  | { readonly type: "text-end"; readonly id: string }
  | {
      readonly type: "data-quant-provider";
      readonly id: string;
      readonly data: QuantProviderMeta;
    }
  | {
      readonly type: "message-metadata";
      readonly messageMetadata: QuantMessageMetadata;
    }
  | {
      readonly type: "finish";
      readonly finishReason?: string;
      readonly messageMetadata?: QuantMessageMetadata;
    }
  | { readonly type: "abort"; readonly reason?: string }
  | { readonly type: "error"; readonly errorText: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function parseStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((entry) => isString(entry))) {
    return null;
  }
  return [...value];
}

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isModelId(value: unknown): value is string {
  return typeof value === "string" && MODEL_ID_PATTERN.test(value);
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function isAiProviderId(value: unknown): value is AiProviderId {
  return (
    typeof value === "string" &&
    (AI_PROVIDER_IDS as readonly string[]).includes(value)
  );
}

function isSelectionMode(value: unknown): value is QuantSelectionMode {
  return (
    typeof value === "string" &&
    (QUANT_SELECTION_MODES as readonly string[]).includes(value)
  );
}

export function parseQuantProviderMeta(value: unknown): QuantProviderMeta | null {
  if (
    !isRecord(value) ||
    !isAiProviderId(value.provider) ||
    !isString(value.providerLabel) ||
    value.providerLabel.length === 0 ||
    !isModelId(value.model) ||
    !isSelectionMode(value.mode) ||
    typeof value.local !== "boolean"
  ) {
    return null;
  }
  return {
    provider: value.provider,
    providerLabel: value.providerLabel,
    model: value.model,
    mode: value.mode,
    local: value.local,
  };
}

function parseUsage(value: unknown): QuantMessageUsage | null {
  if (!isRecord(value)) {
    return null;
  }
  const input = value.inputTokens;
  const output = value.outputTokens;
  if (input !== null && typeof input !== "number") {
    return null;
  }
  if (output !== null && typeof output !== "number") {
    return null;
  }
  return { inputTokens: input, outputTokens: output };
}

export function parseQuantMessageMetadata(
  value: unknown,
): QuantMessageMetadata | null {
  if (!isRecord(value) || !isString(value.createdAt)) {
    return null;
  }
  const metadata: {
    createdAt: string;
    completedAt?: string | null;
    status?: QuantMessageStatus;
    provider?: AiProviderId | null;
    providerLabel?: string | null;
    model?: string | null;
    mode?: QuantSelectionMode | null;
    local?: boolean | null;
    error?: string | null;
    finishReason?: string | null;
    usage?: QuantMessageUsage | null;
  } = { createdAt: value.createdAt };
  if (value.completedAt !== undefined) {
    if (value.completedAt !== null && !isString(value.completedAt)) {
      return null;
    }
    metadata.completedAt = value.completedAt;
  }
  if (value.status !== undefined) {
    if (
      value.status !== "streaming" &&
      value.status !== "complete" &&
      value.status !== "error" &&
      value.status !== "aborted"
    ) {
      return null;
    }
    metadata.status = value.status;
  }
  if (value.provider !== undefined) {
    if (value.provider !== null && !isAiProviderId(value.provider)) {
      return null;
    }
    metadata.provider = value.provider;
  }
  if (value.providerLabel !== undefined) {
    if (value.providerLabel !== null && !isString(value.providerLabel)) {
      return null;
    }
    metadata.providerLabel = value.providerLabel;
  }
  if (value.model !== undefined) {
    if (value.model !== null && !isModelId(value.model)) {
      return null;
    }
    metadata.model = value.model;
  }
  if (value.mode !== undefined) {
    if (value.mode !== null && !isSelectionMode(value.mode)) {
      return null;
    }
    metadata.mode = value.mode;
  }
  if (value.local !== undefined) {
    if (value.local !== null && typeof value.local !== "boolean") {
      return null;
    }
    metadata.local = value.local;
  }
  if (value.error !== undefined) {
    if (value.error !== null && !isString(value.error)) {
      return null;
    }
    metadata.error = value.error;
  }
  if (value.finishReason !== undefined) {
    if (value.finishReason !== null && !isString(value.finishReason)) {
      return null;
    }
    metadata.finishReason = value.finishReason;
  }
  if (value.usage !== undefined) {
    if (value.usage !== null) {
      const usage = parseUsage(value.usage);
      if (usage === null) {
        return null;
      }
      metadata.usage = usage;
    } else {
      metadata.usage = null;
    }
  }
  return metadata;
}

function parseMessagePart(value: unknown): QuantMessagePart | null {
  if (!isRecord(value)) {
    return null;
  }
  if (value.type === "text" && isString(value.text)) {
    return { type: "text", text: value.text };
  }
  if (
    value.type === "data-quant-provider" &&
    isString(value.id) &&
    value.id.length > 0
  ) {
    const data = parseQuantProviderMeta(value.data);
    if (data === null) {
      return null;
    }
    return { type: "data-quant-provider", id: value.id, data };
  }
  return null;
}

export function parseQuantMessage(value: unknown): QuantMessage | null {
  if (
    !isRecord(value) ||
    !isUuid(value.id) ||
    (value.role !== "user" && value.role !== "assistant") ||
    !Array.isArray(value.parts) ||
    value.parts.length === 0
  ) {
    return null;
  }
  const parts: QuantMessagePart[] = [];
  for (const rawPart of value.parts) {
    const part = parseMessagePart(rawPart);
    if (part === null) {
      return null;
    }
    parts.push(part);
  }
  const metadata =
    value.metadata === undefined
      ? null
      : parseQuantMessageMetadata(value.metadata);
  if (value.metadata !== undefined && metadata === null) {
    return null;
  }
  return {
    id: value.id,
    role: value.role,
    ...(metadata === null ? {} : { metadata }),
    parts,
  };
}

function parseThread(value: unknown): QuantThread | null {
  if (
    !isRecord(value) ||
    !isUuid(value.id) ||
    !isString(value.title) ||
    value.title.length === 0 ||
    !isString(value.createdAt) ||
    !isString(value.updatedAt)
  ) {
    return null;
  }
  return {
    id: value.id,
    title: value.title,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function parseModelOption(value: unknown): QuantModelOption | null {
  if (
    !isRecord(value) ||
    !isString(value.key) ||
    !isAiProviderId(value.provider) ||
    !isString(value.providerLabel) ||
    !isModelId(value.model) ||
    typeof value.local !== "boolean" ||
    typeof value.configured !== "boolean" ||
    typeof value.available !== "boolean" ||
    (value.source !== "curated" && value.source !== "discovered")
  ) {
    return null;
  }
  return {
    key: value.key,
    provider: value.provider,
    providerLabel: value.providerLabel,
    model: value.model,
    local: value.local,
    configured: value.configured,
    available: value.available,
    source: value.source,
  };
}

function parseCatalogProvider(value: unknown): QuantModelCatalogProvider | null {
  if (
    !isRecord(value) ||
    !isAiProviderId(value.id) ||
    !isString(value.name) ||
    typeof value.local !== "boolean" ||
    !isString(value.state) ||
    typeof value.configured !== "boolean" ||
    typeof value.available !== "boolean"
  ) {
    return null;
  }
  const models = parseStringArray(value.models);
  const gaps = parseStringArray(value.gaps);
  if (models === null || gaps === null) {
    return null;
  }
  return {
    id: value.id,
    name: value.name,
    local: value.local,
    state: value.state,
    configured: value.configured,
    available: value.available,
    models,
    gaps,
  };
}

function parseCatalog(value: unknown): QuantModelCatalog | null {
  if (
    !isRecord(value) ||
    !Array.isArray(value.providers) ||
    !Array.isArray(value.models)
  ) {
    return null;
  }
  const providers: QuantModelCatalogProvider[] = [];
  for (const entry of value.providers) {
    const parsed = parseCatalogProvider(entry);
    if (parsed === null) {
      return null;
    }
    providers.push(parsed);
  }
  const models: QuantModelOption[] = [];
  for (const entry of value.models) {
    const parsed = parseModelOption(entry);
    if (parsed === null) {
      return null;
    }
    models.push(parsed);
  }
  const auto =
    value.auto === null || value.auto === undefined
      ? null
      : parseModelOption(value.auto);
  const localOnly =
    value.localOnly === null || value.localOnly === undefined
      ? null
      : parseModelOption(value.localOnly);
  if (
    (value.auto !== null && value.auto !== undefined && auto === null) ||
    (value.localOnly !== null &&
      value.localOnly !== undefined &&
      localOnly === null)
  ) {
    return null;
  }
  return { providers, models, auto, localOnly };
}

export function parseQuantChatBootstrap(
  value: unknown,
): QuantChatBootstrap | null {
  if (
    !isRecord(value) ||
    value.schemaVersion !== QUANT_CHAT_SCHEMA_VERSION ||
    !Array.isArray(value.messages) ||
    typeof value.invalidMessageCount !== "number"
  ) {
    return null;
  }
  const thread =
    value.thread === null || value.thread === undefined
      ? null
      : parseThread(value.thread);
  if (value.thread !== null && value.thread !== undefined && thread === null) {
    return null;
  }
  const messages: QuantMessage[] = [];
  for (const entry of value.messages) {
    const parsed = parseQuantMessage(entry);
    if (parsed === null) {
      return null;
    }
    messages.push(parsed);
  }
  const catalog = parseCatalog(value.catalog);
  if (catalog === null) {
    return null;
  }
  return {
    schemaVersion: QUANT_CHAT_SCHEMA_VERSION,
    thread,
    messages,
    invalidMessageCount: value.invalidMessageCount,
    catalog,
  };
}

export function parseQuantThreadCreateResponse(
  value: unknown,
): { readonly thread: QuantThread } | null {
  if (!isRecord(value)) {
    return null;
  }
  const thread = parseThread(value.thread);
  return thread === null ? null : { thread };
}

export function parseQuantStreamChunk(value: unknown): QuantStreamChunk | null {
  if (!isRecord(value) || !isString(value.type)) {
    return null;
  }
  switch (value.type) {
    case "start": {
      if (value.messageId !== undefined && !isUuid(value.messageId)) {
        return null;
      }
      let metadata: QuantMessageMetadata | undefined;
      if (value.messageMetadata !== undefined) {
        const parsed = parseQuantMessageMetadata(value.messageMetadata);
        if (parsed === null) {
          return null;
        }
        metadata = parsed;
      }
      return {
        type: "start",
        ...(isString(value.messageId) ? { messageId: value.messageId } : {}),
        ...(metadata === undefined ? {} : { messageMetadata: metadata }),
      };
    }
    case "start-step":
      return { type: "start-step" };
    case "finish-step":
      return { type: "finish-step" };
    case "reset-step":
      return { type: "reset-step" };
    case "text-start":
      return isString(value.id) ? { type: "text-start", id: value.id } : null;
    case "text-delta":
      return isString(value.id) && isString(value.delta)
        ? { type: "text-delta", id: value.id, delta: value.delta }
        : null;
    case "text-end":
      return isString(value.id) ? { type: "text-end", id: value.id } : null;
    case "data-quant-provider": {
      if (!isString(value.id) || value.id.length === 0) {
        return null;
      }
      const data = parseQuantProviderMeta(value.data);
      return data === null
        ? null
        : { type: "data-quant-provider", id: value.id, data };
    }
    case "message-metadata": {
      const metadata = parseQuantMessageMetadata(value.messageMetadata);
      return metadata === null
        ? null
        : { type: "message-metadata", messageMetadata: metadata };
    }
    case "finish": {
      let metadata: QuantMessageMetadata | undefined;
      if (value.messageMetadata !== undefined) {
        const parsed = parseQuantMessageMetadata(value.messageMetadata);
        if (parsed === null) {
          return null;
        }
        metadata = parsed;
      }
      if (value.finishReason !== undefined && !isString(value.finishReason)) {
        return null;
      }
      return {
        type: "finish",
        ...(isString(value.finishReason)
          ? { finishReason: value.finishReason }
          : {}),
        ...(metadata === undefined ? {} : { messageMetadata: metadata }),
      };
    }
    case "abort":
      return {
        type: "abort",
        ...(isString(value.reason) ? { reason: value.reason } : {}),
      };
    case "error":
      return isString(value.errorText) && value.errorText.length > 0
        ? { type: "error", errorText: value.errorText }
        : null;
    default:
      return null;
  }
}

export function parseQuantSseData(raw: string): QuantStreamChunk | "done" | null {
  const dataLines = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trimStart());
  if (dataLines.length === 0) {
    return null;
  }
  const payload = dataLines.join("\n");
  if (payload.trim() === "[DONE]") {
    return "done";
  }
  try {
    return parseQuantStreamChunk(JSON.parse(payload) as unknown);
  } catch {
    return null;
  }
}

export function selectionKey(selection: QuantModelSelection): string {
  return selection.mode === "explicit"
    ? `explicit:${selection.provider}:${selection.model}`
    : selection.mode;
}

export function parseSelectionKey(key: string): QuantModelSelection | null {
  if (key === "auto") {
    return { mode: "auto" };
  }
  if (key === "local_only") {
    return { mode: "local_only" };
  }
  if (key.startsWith("explicit:")) {
    const rest = key.slice("explicit:".length);
    const separator = rest.indexOf(":");
    if (separator <= 0) {
      return null;
    }
    const provider = rest.slice(0, separator);
    const model = rest.slice(separator + 1);
    if (!isAiProviderId(provider) || !isModelId(model)) {
      return null;
    }
    return { mode: "explicit", provider, model };
  }
  return null;
}

export function describeQuantSelection(
  selection: QuantModelSelection,
  catalog: QuantModelCatalog | null,
): string {
  if (selection.mode === "auto") {
    const auto = catalog?.auto ?? null;
    return auto === null
      ? "Auto · no provider"
      : `Auto · ${auto.providerLabel} ${auto.model}`;
  }
  if (selection.mode === "local_only") {
    const local = catalog?.localOnly ?? null;
    return local === null
      ? "Local-only · unavailable"
      : `Local-only · ${local.providerLabel} ${local.model}`;
  }
  const option = catalog?.models.find(
    (entry) =>
      entry.provider === selection.provider && entry.model === selection.model,
  );
  return `${option?.providerLabel ?? selection.provider} · ${selection.model}`;
}

export function quantMessageText(message: QuantMessage): string {
  return message.parts
    .filter(
      (part): part is { readonly type: "text"; readonly text: string } =>
        part.type === "text",
    )
    .map((part) => part.text)
    .join("");
}

export function quantMessageProviderMeta(
  message: QuantMessage,
): QuantProviderMeta | null {
  for (const part of message.parts) {
    if (part.type === "data-quant-provider") {
      return part.data;
    }
  }
  const metadata = message.metadata;
  if (
    metadata?.provider !== undefined &&
    metadata.provider !== null &&
    metadata.providerLabel !== undefined &&
    metadata.providerLabel !== null &&
    metadata.model !== undefined &&
    metadata.model !== null &&
    metadata.mode !== undefined &&
    metadata.mode !== null &&
    metadata.local !== undefined &&
    metadata.local !== null
  ) {
    return {
      provider: metadata.provider,
      providerLabel: metadata.providerLabel,
      model: metadata.model,
      mode: metadata.mode,
      local: metadata.local,
    };
  }
  return null;
}
