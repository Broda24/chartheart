import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import { ApiError } from "../api";
import {
  createQuantThread,
  fetchQuantChat,
  streamQuantChat,
  type QuantUserMessageRequest,
} from "./quant-api";
import {
  MAX_QUANT_MESSAGE_CHARS,
  describeQuantSelection,
  parseSelectionKey,
  quantMessageChartAnnotations,
  quantMessagePlanCard,
  quantMessageProviderMeta,
  quantMessageText,
  quantMessageToolReceipts,
  selectionKey,
  type QuantChartAnnotations,
  type QuantChartContext,
  type QuantChatBootstrap,
  type QuantMessage,
  type QuantMessageMetadata,
  type QuantModelCatalog,
  type QuantModelSelection,
  type QuantPlanCard,
  type QuantStreamChunk,
  type QuantToolCitation,
  type QuantToolReceipt,
} from "./quant-types";

const SELECTION_STORAGE_KEY = "chartheart-quant-selection";

type PanelLoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly bootstrap: QuantChatBootstrap };

function createUuid(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // Fall back to a deterministic-format UUID below.
  }
  const hex = "0123456789abcdef";
  let result = "";
  for (let index = 0; index < 36; index += 1) {
    if (index === 8 || index === 13 || index === 18 || index === 23) {
      result += "-";
    } else if (index === 14) {
      result += "4";
    } else if (index === 19) {
      result += ((Math.random() * 4 + 8) | 0).toString(16);
    } else {
      result += hex[(Math.random() * 16) | 0] ?? "0";
    }
  }
  return result;
}

function readStoredSelection(): QuantModelSelection {
  if (typeof window === "undefined") {
    return { mode: "auto" };
  }
  try {
    const raw = window.localStorage.getItem(SELECTION_STORAGE_KEY);
    if (raw === null) {
      return { mode: "auto" };
    }
    return parseSelectionKey(raw) ?? { mode: "auto" };
  } catch {
    return { mode: "auto" };
  }
}

function persistSelection(selection: QuantModelSelection): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(SELECTION_STORAGE_KEY, selectionKey(selection));
  } catch {
    // Selection persistence is optional when storage is unavailable.
  }
}

function describeLoadError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "network_error") {
      return "Cannot reach the Chartheart API. Check that the app service and Postgres are running, then retry.";
    }
    return error.message;
  }
  return "Could not load Quant chat from the Chartheart API.";
}

function mergeMetadata(
  current: QuantMessageMetadata | undefined,
  update: QuantMessageMetadata,
): QuantMessageMetadata {
  return {
    ...(current ?? {}),
    ...update,
  };
}

function withAssistantUpdate(
  messages: readonly QuantMessage[],
  assistantId: string,
  updater: (message: QuantMessage) => QuantMessage,
): QuantMessage[] {
  return messages.map((message) =>
    message.id === assistantId ? updater(message) : message,
  );
}

function stateLabel(mode: string): string {
  if (mode === "auto") {
    return "Auto";
  }
  if (mode === "local_only") {
    return "Local-only";
  }
  return "Explicit";
}

export function QuantPanel({
  csrfToken,
  context,
  onChartAnnotations,
  onClose,
  onRefreshSession,
  onNavigate,
}: {
  readonly csrfToken?: string;
  readonly context: QuantChartContext;
  readonly onChartAnnotations?: (document: QuantChartAnnotations) => void;
  readonly onClose: () => void;
  readonly onRefreshSession?: () => Promise<void>;
  readonly onNavigate?: (to: string) => void;
}): ReactElement {
  const [loadState, setLoadState] = useState<PanelLoadState>({
    kind: "loading",
  });
  const [thread, setThread] = useState<{
    readonly id: string;
    readonly title: string;
    readonly createdAt: string;
    readonly updatedAt: string;
  } | null>(null);
  const [messages, setMessages] = useState<readonly QuantMessage[]>([]);
  const [catalog, setCatalog] = useState<QuantModelCatalog | null>(null);
  const [invalidMessageCount, setInvalidMessageCount] = useState(0);
  const [selection, setSelection] = useState<QuantModelSelection>(
    readStoredSelection,
  );
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [creatingThread, setCreatingThread] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const activeAssistantIdRef = useRef<string | null>(null);
  const activeTextPartIdRef = useRef<string | null>(null);
  const receivedStartRef = useRef(false);
  const mountedRef = useRef(true);
  const onChartAnnotationsRef = useRef(onChartAnnotations);
  onChartAnnotationsRef.current = onChartAnnotations;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const applyBootstrap = useCallback((bootstrap: QuantChatBootstrap) => {
    setLoadState({ kind: "ready", bootstrap });
    setThread(bootstrap.thread);
    setMessages(bootstrap.messages);
    setCatalog(bootstrap.catalog);
    setInvalidMessageCount(bootstrap.invalidMessageCount);
  }, []);

  const load = useCallback(async (): Promise<void> => {
    setLoadState({ kind: "loading" });
    setError(null);
    try {
      const bootstrap = await fetchQuantChat();
      if (!mountedRef.current) {
        return;
      }
      applyBootstrap(bootstrap);
    } catch (loadError) {
      if (!mountedRef.current) {
        return;
      }
      if (
        loadError instanceof ApiError &&
        loadError.code === "unauthenticated"
      ) {
        await onRefreshSession?.();
        return;
      }
      setLoadState({
        kind: "error",
        message: describeLoadError(loadError),
      });
    }
  }, [applyBootstrap, onRefreshSession]);

  useEffect(() => {
    void load();
  }, [load]);

  const unavailable =
    loadState.kind === "ready" &&
    (catalog === null || catalog.models.length === 0);

  const selectionLabel = useMemo(
    () => describeQuantSelection(selection, catalog),
    [selection, catalog],
  );

  const openSettings = (event: React.MouseEvent<HTMLAnchorElement>): void => {
    if (onNavigate === undefined) {
      return;
    }
    event.preventDefault();
    onNavigate("/settings");
  };

  const handleChunk = useCallback((chunk: QuantStreamChunk): void => {
    if (!mountedRef.current) {
      return;
    }
    switch (chunk.type) {
      case "start": {
        receivedStartRef.current = true;
        const assistantId = chunk.messageId ?? createUuid();
        activeAssistantIdRef.current = assistantId;
        activeTextPartIdRef.current = null;
        const metadata: QuantMessageMetadata = {
          createdAt: chunk.messageMetadata?.createdAt ?? new Date().toISOString(),
          ...(chunk.messageMetadata ?? {}),
          status: "streaming",
        };
        setMessages((current) => [
          ...current,
          {
            id: assistantId,
            role: "assistant",
            metadata,
            parts: [],
          },
        ]);
        return;
      }
      case "data-quant-provider": {
        const assistantId = activeAssistantIdRef.current;
        if (assistantId === null) {
          return;
        }
        setMessages((current) =>
          withAssistantUpdate(current, assistantId, (message) => {
            const withoutExisting = message.parts.filter(
              (part) => part.type !== "data-quant-provider",
            );
            return {
              ...message,
              parts: [
                {
                  type: "data-quant-provider",
                  id: chunk.id,
                  data: chunk.data,
                },
                ...withoutExisting,
              ],
            };
          }),
        );
        return;
      }
      case "data-quant-tool-receipt": {
        const assistantId = activeAssistantIdRef.current;
        if (assistantId === null) {
          return;
        }
        setMessages((current) =>
          withAssistantUpdate(current, assistantId, (message) => {
            const withoutExisting = message.parts.filter(
              (part) =>
                !(part.type === "data-quant-tool-receipt" && part.id === chunk.id),
            );
            const nextParts = [
              ...withoutExisting,
              {
                type: "data-quant-tool-receipt" as const,
                id: chunk.id,
                data: chunk.data,
              },
            ];
            return { ...message, parts: nextParts.slice(0, 64) };
          }),
        );
        return;
      }
      case "data-quant-plan-card": {
        const assistantId = activeAssistantIdRef.current;
        if (assistantId === null) {
          return;
        }
        setMessages((current) =>
          withAssistantUpdate(current, assistantId, (message) => {
            const withoutExisting = message.parts.filter(
              (part) =>
                !(part.type === "data-quant-plan-card" && part.id === chunk.id),
            );
            const nextParts = [
              ...withoutExisting,
              {
                type: "data-quant-plan-card" as const,
                id: chunk.id,
                data: chunk.data,
              },
            ];
            return { ...message, parts: nextParts.slice(0, 64) };
          }),
        );
        return;
      }
      case "data-quant-chart-annotations": {
        const assistantId = activeAssistantIdRef.current;
        if (assistantId === null) {
          return;
        }
        setMessages((current) =>
          withAssistantUpdate(current, assistantId, (message) => {
            const withoutExisting = message.parts.filter(
              (part) =>
                !(
                  part.type === "data-quant-chart-annotations" &&
                  part.id === chunk.id
                ),
            );
            const nextParts = [
              ...withoutExisting,
              {
                type: "data-quant-chart-annotations" as const,
                id: chunk.id,
                data: chunk.data,
              },
            ];
            return { ...message, parts: nextParts.slice(0, 64) };
          }),
        );
        onChartAnnotationsRef.current?.(chunk.data);
        return;
      }
      case "text-start": {
        const assistantId = activeAssistantIdRef.current;
        if (assistantId === null) {
          return;
        }
        activeTextPartIdRef.current = chunk.id;
        setMessages((current) =>
          withAssistantUpdate(current, assistantId, (message) => ({
            ...message,
            parts: [...message.parts, { type: "text", text: "" }],
          })),
        );
        return;
      }
      case "text-delta": {
        const assistantId = activeAssistantIdRef.current;
        if (assistantId === null) {
          return;
        }
        setMessages((current) =>
          withAssistantUpdate(current, assistantId, (message) => {
            const parts = [...message.parts];
            for (let index = parts.length - 1; index >= 0; index -= 1) {
              const part = parts[index];
              if (part?.type === "text") {
                parts[index] = { type: "text", text: part.text + chunk.delta };
                return { ...message, parts };
              }
            }
            parts.push({ type: "text", text: chunk.delta });
            return { ...message, parts };
          }),
        );
        return;
      }
      case "message-metadata": {
        const assistantId = activeAssistantIdRef.current;
        if (assistantId === null) {
          return;
        }
        setMessages((current) =>
          withAssistantUpdate(current, assistantId, (message) => ({
            ...message,
            metadata: mergeMetadata(
              message.metadata,
              chunk.messageMetadata,
            ),
          })),
        );
        return;
      }
      case "finish": {
        const assistantId = activeAssistantIdRef.current;
        if (assistantId === null) {
          return;
        }
        setMessages((current) =>
          withAssistantUpdate(current, assistantId, (message) => ({
            ...message,
            metadata: {
              ...(message.metadata ?? {
                createdAt: new Date().toISOString(),
              }),
              ...(chunk.messageMetadata ?? {}),
              status: "complete",
              ...(chunk.finishReason === undefined
                ? {}
                : { finishReason: chunk.finishReason }),
            },
          })),
        );
        return;
      }
      case "abort": {
        const assistantId = activeAssistantIdRef.current;
        if (assistantId === null) {
          return;
        }
        setMessages((current) =>
          withAssistantUpdate(current, assistantId, (message) => ({
            ...message,
            metadata: {
              ...(message.metadata ?? {
                createdAt: new Date().toISOString(),
              }),
              status: "aborted",
              error:
                chunk.reason ??
                "The response was interrupted before completion.",
            },
          })),
        );
        return;
      }
      case "error": {
        const assistantId = activeAssistantIdRef.current;
        if (assistantId === null) {
          return;
        }
        setMessages((current) =>
          withAssistantUpdate(current, assistantId, (message) => ({
            ...message,
            metadata: {
              ...(message.metadata ?? {
                createdAt: new Date().toISOString(),
              }),
              status: "error",
              error: chunk.errorText,
            },
          })),
        );
        return;
      }
      case "start-step":
      case "finish-step":
      case "reset-step":
      case "text-end":
        return;
    }
  }, []);

  const sendMessage = useCallback(
    async (text: string): Promise<void> => {
      const trimmed = text.trim();
      if (
        trimmed.length === 0 ||
        streaming ||
        unavailable ||
        loadState.kind !== "ready"
      ) {
        return;
      }
      if (trimmed.length > MAX_QUANT_MESSAGE_CHARS) {
        setError(
          `Quant messages are limited to ${String(MAX_QUANT_MESSAGE_CHARS)} characters.`,
        );
        return;
      }
      if (csrfToken === undefined || csrfToken.length === 0) {
        setError(
          "Session CSRF token is unavailable; sign in again to send a Quant message.",
        );
        return;
      }
      const userMessageId = createUuid();
      const createdAt = new Date().toISOString();
      const userMessage: QuantMessage = {
        id: userMessageId,
        role: "user",
        metadata: { createdAt, status: "complete" },
        parts: [{ type: "text", text: trimmed }],
      };
      const messageRequest: QuantUserMessageRequest = {
        id: userMessageId,
        role: "user",
        parts: [{ type: "text", text: trimmed }],
      };
      setMessages((current) => [...current, userMessage]);
      setDraft("");
      setError(null);
      setNotice(null);
      setStreaming(true);
      receivedStartRef.current = false;
      activeAssistantIdRef.current = null;
      activeTextPartIdRef.current = null;
      const abortController = new AbortController();
      abortRef.current = abortController;
      let streamStarted = false;
      try {
        await streamQuantChat({
          csrfToken,
          threadId: thread?.id ?? null,
          message: messageRequest,
          selection,
          chartContext: context,
          signal: abortController.signal,
          onChunk: (chunk) => {
            if (chunk.type === "start") {
              streamStarted = true;
            }
            handleChunk(chunk);
          },
        });
        if (mountedRef.current) {
          persistSelection(selection);
          // Reload the bootstrap so server-generated thread/message IDs and
          // final persisted metadata match the screen after a turn.
          try {
            const synced = await fetchQuantChat();
            if (mountedRef.current) {
              applyBootstrap(synced);
            }
          } catch {
            // The streamed message remains visible; reload will resync later.
          }
        }
      } catch (sendError) {
        if (!mountedRef.current) {
          return;
        }
        if (
          sendError instanceof DOMException &&
          sendError.name === "AbortError"
        ) {
          if (activeAssistantIdRef.current !== null) {
            const assistantId = activeAssistantIdRef.current;
            setMessages((current) =>
              withAssistantUpdate(current, assistantId, (message) => ({
                ...message,
                metadata: {
                  ...(message.metadata ?? { createdAt }),
                  status: "aborted",
                  error: "The response was interrupted before completion.",
                },
              })),
            );
          }
          return;
        }
        if (
          sendError instanceof ApiError &&
          sendError.code === "unauthenticated"
        ) {
          await onRefreshSession?.();
          return;
        }
        const message = describeLoadError(sendError);
        if (!streamStarted && !receivedStartRef.current) {
          setMessages((current) =>
            current.filter((entry) => entry.id !== userMessageId),
          );
          setDraft(trimmed);
        } else if (activeAssistantIdRef.current !== null) {
          const assistantId = activeAssistantIdRef.current;
          setMessages((current) =>
            withAssistantUpdate(current, assistantId, (entry) => ({
              ...entry,
              metadata: {
                ...(entry.metadata ?? { createdAt }),
                status: "error",
                error: message,
              },
            })),
          );
        }
        setError(message);
      } finally {
        if (mountedRef.current) {
          setStreaming(false);
        }
        if (abortRef.current === abortController) {
          abortRef.current = null;
        }
        textareaRef.current?.focus();
      }
    },
    [
      applyBootstrap,
      context,
      csrfToken,
      handleChunk,
      loadState.kind,
      onRefreshSession,
      selection,
      streaming,
      thread,
      unavailable,
    ],
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void sendMessage(draft);
  };

  const handleComposerKeyDown = (
    event: KeyboardEvent<HTMLTextAreaElement>,
  ): void => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void sendMessage(draft);
    }
  };

  const handleStop = (): void => {
    abortRef.current?.abort();
  };

  const handleNewThread = async (): Promise<void> => {
    if (
      streaming ||
      creatingThread ||
      csrfToken === undefined ||
      csrfToken.length === 0
    ) {
      return;
    }
    setCreatingThread(true);
    setError(null);
    setNotice(null);
    try {
      const created = await createQuantThread(csrfToken);
      if (!mountedRef.current) {
        return;
      }
      setThread(created);
      setMessages([]);
    } catch (createError) {
      if (!mountedRef.current) {
        return;
      }
      if (
        createError instanceof ApiError &&
        createError.code === "unauthenticated"
      ) {
        await onRefreshSession?.();
        return;
      }
      setError(describeLoadError(createError));
    } finally {
      if (mountedRef.current) {
        setCreatingThread(false);
      }
    }
  };

  const handleSelectionChange = (value: string): void => {
    const parsed = parseSelectionKey(value);
    if (parsed === null) {
      return;
    }
    setSelection(parsed);
    persistSelection(parsed);
  };

  const panelState =
    loadState.kind === "loading"
      ? "loading"
      : loadState.kind === "error"
        ? "error"
        : unavailable
          ? "unavailable"
          : messages.length === 0 && !streaming
            ? "empty"
            : "thread";

  const availableModels = catalog?.models ?? [];
  const providersWithModels = useMemo(() => {
    const groups = new Map<string, { label: string; options: typeof availableModels }>();
    for (const option of availableModels) {
      const existing = groups.get(option.provider);
      if (existing === undefined) {
        groups.set(option.provider, {
          label: option.providerLabel,
          options: [option],
        });
      } else {
        groups.set(option.provider, {
          label: existing.label,
          options: [...existing.options, option],
        });
      }
    }
    return [...groups.entries()];
  }, [availableModels]);

  return (
    <aside
      id="quant-panel"
      className="quant-panel"
      aria-label="Quant chat panel"
      data-testid="quant-panel"
      data-state={panelState}
      data-streaming={String(streaming)}
      data-model={selection.mode === "explicit" ? selection.model : ""}
      data-provider={selection.mode === "explicit" ? selection.provider : ""}
    >
      <header className="quant-panel-head">
        <div className="quant-panel-title">
          <span className="quant-orb" aria-hidden="true">
            ✦
          </span>
          <div>
            <h2>Quant</h2>
            <span className="quant-panel-subtitle">BYOK research chat</span>
          </div>
        </div>
        <div className="quant-panel-head-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void handleNewThread()}
            disabled={
              streaming ||
              creatingThread ||
              csrfToken === undefined ||
              csrfToken.length === 0 ||
              loadState.kind !== "ready"
            }
            data-testid="quant-new-thread"
          >
            {creatingThread ? "Creating…" : "New"}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            aria-label="Close Quant panel"
            data-testid="quant-panel-close"
          >
            Close
          </button>
        </div>
      </header>

      {loadState.kind === "ready" ? (
        <div className="quant-model-row">
          <label className="quant-model-label" htmlFor="quant-model-select">
            Model
          </label>
          <select
            id="quant-model-select"
            className="quant-model-select"
            aria-label="Quant model"
            data-testid="quant-model-pill"
            data-selection-mode={selection.mode}
            value={selectionKey(selection)}
            onChange={(event) => handleSelectionChange(event.target.value)}
            disabled={streaming || loadState.kind !== "ready"}
            title={selectionLabel}
          >
            <option value="auto" disabled={catalog?.auto === null}>
              {catalog?.auto
                ? `Auto · ${catalog.auto.providerLabel} ${catalog.auto.model}`
                : "Auto · unavailable"}
            </option>
            <option value="local_only">
              {catalog?.localOnly
                ? `Local-only · ${catalog.localOnly.providerLabel} ${catalog.localOnly.model}`
                : "Local-only · unavailable"}
            </option>
            {providersWithModels.map(([provider, group]) => (
              <optgroup key={provider} label={group.label}>
                {group.options.map((option) => (
                  <option
                    key={option.key}
                    value={selectionKey({
                      mode: "explicit",
                      provider: option.provider,
                      model: option.model,
                    })}
                    disabled={!option.available}
                  >
                    {option.providerLabel} · {option.model}
                    {option.local ? " · local" : ""}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <span
            className={
              selection.mode === "local_only"
                ? "badge quant-local-badge"
                : "badge"
            }
            data-testid="quant-selection-summary"
            title={selectionLabel}
          >
            {selection.mode === "local_only"
              ? "Local-only · no cloud fallback"
              : stateLabel(selection.mode)}
          </span>
        </div>
      ) : null}

      {invalidMessageCount > 0 ? (
        <p className="quant-notice small" role="status" data-testid="quant-invalid-messages">
          {String(invalidMessageCount)} persisted Quant{" "}
          {invalidMessageCount === 1 ? "message" : "messages"} failed validation
          and {invalidMessageCount === 1 ? "was" : "were"} skipped.
        </p>
      ) : null}

      {notice === null ? null : (
        <p className="quant-notice small" role="status">
          {notice}
        </p>
      )}

      <div className="quant-panel-body">
        {loadState.kind === "loading" ? (
          <div className="quant-state" role="status" aria-live="polite">
            <span className="spinner" aria-hidden="true" />
            <h3>Loading Quant chat…</h3>
            <p className="muted small">
              Checking persisted chat state and configured AI providers.
            </p>
          </div>
        ) : loadState.kind === "error" ? (
          <div className="quant-state" role="alert" data-testid="quant-load-error">
            <span className="badge badge-down">Unavailable</span>
            <h3>Quant could not load</h3>
            <p className="small">{loadState.message}</p>
            <p className="hint">
              Dependency: Chartheart API and Postgres Quant chat store.
            </p>
            <div className="quant-state-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void load()}
                data-testid="quant-retry"
              >
                Retry
              </button>
              <a
                href="/settings"
                className="btn btn-sm"
                onClick={openSettings}
              >
                Settings
              </a>
            </div>
          </div>
        ) : unavailable ? (
          <div
            className="quant-state"
            role="status"
            data-testid="quant-unavailable"
          >
            <span className="badge badge-warn">Unavailable</span>
            <h3>No AI provider is ready</h3>
            <p className="small">
              Configure a DeepSeek, OpenCode Go, Ollama, vLLM or
              OpenAI-compatible provider in Settings and run Test connection to
              discover models. Quant chat never falls back to an unconfigured
              provider.
            </p>
            <p className="hint">
              Missing dependency: configured BYOK AI provider with models.
            </p>
            <div className="quant-state-actions">
              <a
                href="/settings"
                className="btn btn-primary btn-sm"
                onClick={openSettings}
                data-testid="quant-settings-link"
              >
                Open Settings
              </a>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void load()}
              >
                Refresh providers
              </button>
            </div>
          </div>
        ) : messages.length === 0 && !streaming ? (
          <div className="quant-welcome" data-testid="quant-welcome">
            <div className="quant-hero-mark" aria-hidden="true">
              ✦
            </div>
            <h3>Where do we start?</h3>
            <p className="muted small">
              Your chart-native research assistant. I read only this chat and
              the selected BYOK model; no settings, audit data or other chats
              are sent as context.
            </p>
            <div className="quant-context-chips">
              <span className="quant-chip">
                {context.symbol} · {context.timeframe}
              </span>
              <span className="quant-chip">{context.rangePreset} range</span>
              <span className="quant-chip">{selectionLabel}</span>
            </div>
            <div className="quant-suggestions">
              {[
                "Explain this chart's structure",
                "Mark liquidity zones and order blocks",
                "Draft an RSI mean-reversion strategy",
              ].map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="quant-suggestion"
                  onClick={() => setDraft(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
            <p className="quant-welcome-foot small muted">
              BYOK models · No order execution · Secrets stay server-side
            </p>
          </div>
        ) : (
          <div
            className="quant-thread"
            role="log"
            aria-live="polite"
            aria-label="Quant chat thread"
            data-testid="quant-thread"
          >
            {messages.map((message) =>
              message.role === "user" ? (
                <article
                  key={message.id}
                  className="quant-message quant-message-user"
                  data-testid="quant-user-message"
                  data-message-id={message.id}
                  data-message-role="user"
                >
                  <header className="quant-message-head">
                    <span className="quant-message-role">You</span>
                  </header>
                  <p className="quant-message-text">
                    {quantMessageText(message)}
                  </p>
                </article>
              ) : (
                <QuantAssistantMessage
                  key={message.id}
                  message={message}
                  streaming={
                    streaming && activeAssistantIdRef.current === message.id
                  }
                />
              ),
            )}
          </div>
        )}

        {error === null ? null : (
          <p
            className="alert alert-error quant-error"
            role="alert"
            data-testid="quant-error"
          >
            {error}
          </p>
        )}
      </div>

      <form
        className="quant-composer"
        onSubmit={handleSubmit}
        data-testid="quant-composer"
      >
        <label className="sr-only" htmlFor="quant-composer-input">
          Ask Quant
        </label>
        <textarea
          ref={textareaRef}
          id="quant-composer-input"
          className="quant-composer-input"
          aria-label="Ask Quant"
          rows={2}
          placeholder={
            unavailable
              ? "Configure an AI provider in Settings to chat with Quant…"
              : "Ask about this setup, mark zones, or build a strategy…"
          }
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleComposerKeyDown}
          disabled={
            loadState.kind !== "ready" || unavailable || streaming
          }
          maxLength={MAX_QUANT_MESSAGE_CHARS}
        />
        <div className="quant-composer-row">
          <span className="quant-composer-hint small muted">
            {streaming
              ? "Streaming response…"
              : csrfToken === undefined
                ? "Sign in again to send messages"
                : "Enter ↵ to send · Shift+Enter newline"}
          </span>
          {streaming ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={handleStop}
              data-testid="quant-stop"
            >
              Stop
            </button>
          ) : null}
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={
              streaming ||
              draft.trim().length === 0 ||
              loadState.kind !== "ready" ||
              unavailable ||
              csrfToken === undefined
            }
            data-testid="quant-send"
          >
            Send
          </button>
        </div>
      </form>
    </aside>
  );
}

function toolClassLabel(toolClass: string): string {
  switch (toolClass) {
    case "auto":
      return "Read-only";
    case "approval":
      return "Approval";
    case "forbidden":
      return "Forbidden";
    default:
      return "Unknown";
  }
}

function receiptStatusLabel(status: string): string {
  switch (status) {
    case "success":
      return "Succeeded";
    case "blocked":
      return "Blocked";
    case "error":
      return "Failed";
    default:
      return status;
  }
}

function planStatusLabel(status: string): string {
  switch (status) {
    case "planned":
      return "Planned";
    case "in_progress":
      return "In progress";
    case "completed":
      return "Completed";
    case "blocked":
      return "Blocked";
    default:
      return status;
  }
}

function formatDurationMs(durationMs: number): string {
  if (durationMs < 1000) {
    return `${String(durationMs)} ms`;
  }
  return `${(durationMs / 1000).toFixed(1)} s`;
}

function QuantCitationList({
  citations,
  testId,
}: {
  readonly citations: readonly QuantToolCitation[];
  readonly testId: string;
}): ReactElement | null {
  if (citations.length === 0) {
    return null;
  }
  return (
    <ul className="quant-citation-list" aria-label="Sources">
      {citations.map((citation, index) => (
        <li
          key={`${citation.sourceId}-${citation.asOf ?? ""}-${String(index)}`}
          className="quant-citation"
          data-testid={testId}
          data-source-id={citation.sourceId}
          data-source-label={citation.sourceLabel}
          data-freshness={citation.freshness ?? ""}
          data-as-of={citation.asOf ?? ""}
        >
          <span className="quant-citation-label">
            {citation.url === null ? (
              citation.sourceLabel
            ) : (
              <a
                href={citation.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {citation.sourceLabel}
              </a>
            )}
          </span>
          <span className="quant-citation-meta">
            {citation.sourceId}
            {citation.freshness === null
              ? ""
              : ` · ${citation.freshness}`}
            {citation.asOf === null ? "" : ` · ${citation.asOf}`}
          </span>
          {citation.gap === null ? null : (
            <span className="quant-citation-gap">{citation.gap}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

function QuantToolReceiptItem({
  receipt,
}: {
  readonly receipt: QuantToolReceipt;
}): ReactElement {
  return (
    <li
      className="quant-tool-receipt"
      data-testid="quant-tool-receipt"
      data-tool-call-id={receipt.toolCallId}
      data-tool-name={receipt.toolName}
      data-tool-class={receipt.toolClass}
      data-tool-status={receipt.status}
      data-duration-ms={String(receipt.durationMs)}
    >
      <div className="quant-tool-receipt-head">
        <span className="quant-tool-name">{receipt.toolName}</span>
        <span className="badge">{toolClassLabel(receipt.toolClass)}</span>
        <span
          className={
            receipt.status === "success"
              ? "badge quant-tool-status-success"
              : receipt.status === "blocked"
                ? "badge quant-tool-status-blocked"
                : "badge badge-down"
          }
        >
          {receiptStatusLabel(receipt.status)}
        </span>
        <span className="quant-tool-duration small muted">
          {formatDurationMs(receipt.durationMs)}
        </span>
      </div>
      <p className="quant-tool-args small muted" data-testid="quant-tool-receipt-args">
        {receipt.argsSummary}
      </p>
      {receipt.error === null ? null : (
        <p
          className="quant-tool-error small"
          data-testid="quant-tool-receipt-error"
        >
          {receipt.error.code}: {receipt.error.message}
        </p>
      )}
      {receipt.gaps.length === 0 ? null : (
        <ul className="quant-gap-list" aria-label="Tool gaps">
          {receipt.gaps.map((gap, index) => (
            <li
              key={`${gap.code}-${String(index)}`}
              data-testid="quant-tool-gap"
              data-gap-code={gap.code}
            >
              {gap.message}
            </li>
          ))}
        </ul>
      )}
      <QuantCitationList
        citations={receipt.sources}
        testId="quant-tool-citation"
      />
    </li>
  );
}

function QuantToolReceipts({
  receipts,
}: {
  readonly receipts: readonly QuantToolReceipt[];
}): ReactElement | null {
  if (receipts.length === 0) {
    return null;
  }
  return (
    <section
      className="quant-receipts"
      aria-label="Tool receipts"
      data-testid="quant-tool-receipts"
    >
      <h3 className="quant-section-title">Tool receipts</h3>
      <ul className="quant-receipt-list">
        {receipts.map((receipt) => (
          <QuantToolReceiptItem
            key={`${receipt.toolCallId}-${receipt.toolName}`}
            receipt={receipt}
          />
        ))}
      </ul>
    </section>
  );
}

function QuantPlanCardView({
  planCard,
}: {
  readonly planCard: QuantPlanCard;
}): ReactElement {
  return (
    <section
      className="quant-plan-card"
      aria-label="Plan card"
      data-testid="quant-plan-card"
      data-plan-id={planCard.planId}
      data-plan-status={planCard.status}
    >
      <div className="quant-plan-head">
        <h3 className="quant-section-title">{planCard.title}</h3>
        <span className="badge">{planStatusLabel(planCard.status)}</span>
      </div>
      <p className="quant-plan-summary small muted">{planCard.summary}</p>
      <ol className="quant-plan-steps">
        {planCard.steps.map((step) => (
          <li
            key={step.id}
            className="quant-plan-step"
            data-testid="quant-plan-step"
            data-step-status={step.status}
            data-tool-name={step.toolName ?? ""}
          >
            <span className="quant-plan-step-title">{step.title}</span>
            <span className="quant-plan-step-status small muted">
              {step.status}
            </span>
            {step.detail === null ? null : (
              <span className="quant-plan-step-detail small muted">
                {step.detail}
              </span>
            )}
          </li>
        ))}
      </ol>
      <QuantCitationList citations={planCard.sources} testId="quant-plan-citation" />
    </section>
  );
}

export function QuantAssistantMessage({
  message,
  streaming,
}: {
  readonly message: QuantMessage;
  readonly streaming: boolean;
}): ReactElement {
  const meta = quantMessageProviderMeta(message);
  const metadata = message.metadata;
  const text = quantMessageText(message);
  const receipts = quantMessageToolReceipts(message);
  const planCard = quantMessagePlanCard(message);
  const annotationDocuments = quantMessageChartAnnotations(message);
  const status = metadata?.status ?? (streaming ? "streaming" : "complete");
  const errorText = metadata?.error ?? null;
  return (
    <article
      className="quant-message quant-message-assistant"
      data-testid="quant-assistant-message"
      data-message-id={message.id}
      data-message-role="assistant"
      data-message-status={status}
      data-provider={meta?.provider ?? metadata?.provider ?? ""}
      data-model={meta?.model ?? metadata?.model ?? ""}
      data-local={String(meta?.local ?? metadata?.local ?? false)}
      data-selection-mode={meta?.mode ?? metadata?.mode ?? ""}
      data-streaming={String(streaming || status === "streaming")}
      data-receipt-count={String(receipts.length)}
    >
      <header className="quant-message-head">
        <span className="quant-message-role">Quant</span>
        {meta === null ? null : (
          <span
            className="quant-assistant-meta"
            data-testid="quant-assistant-meta"
            data-provider={meta.provider}
            data-model={meta.model}
            data-local={String(meta.local)}
            data-selection-mode={meta.mode}
          >
            <span className="badge">{meta.providerLabel}</span>
            <span className="badge mono">{meta.model}</span>
            {meta.local ? (
              <span className="badge quant-local-badge">Local-only</span>
            ) : null}
            <span className="badge">{stateLabel(meta.mode)}</span>
          </span>
        )}
      </header>
      {text.length > 0 ? (
        <p className="quant-message-text">{text}</p>
      ) : streaming || status === "streaming" ? (
        <p className="quant-message-text quant-streaming-text">
          Thinking
          <span className="quant-streaming-indicator" aria-hidden="true">
            …
          </span>
        </p>
      ) : null}
      {annotationDocuments.map((document, index) => (
        <section
          key={`${document.generatedAt}-${String(index)}`}
          className="quant-annotation-summary"
          data-testid="quant-chart-annotations"
          data-annotation-count={String(document.annotations.length)}
          data-symbol={document.symbol}
          data-timeframe={document.timeframe}
        >
          <h3 className="quant-section-title">Chart overlays (ephemeral)</h3>
          <p className="small muted">
            {document.annotations.length} validated overlay
            {document.annotations.length === 1 ? "" : "s"} computed for{" "}
            {document.symbol} {document.timeframe} {document.rangePreset}. Shown
            on the active chart only; not saved to the workspace.
          </p>
          <p className="small muted">
            {document.annotations.map((annotation) => annotation.label).join(" · ")}
          </p>
        </section>
      ))}
      {planCard === null ? null : <QuantPlanCardView planCard={planCard} />}
      <QuantToolReceipts receipts={receipts} />
      {streaming || status === "streaming" ? (
        <span
          className="quant-streaming-indicator small"
          role="status"
          aria-live="polite"
          data-testid="quant-streaming"
        >
          Streaming…
        </span>
      ) : null}
      {errorText !== null && status !== "complete" ? (
        <p
          className="alert alert-error quant-message-error"
          role="alert"
          data-testid="quant-message-error"
        >
          {errorText}
        </p>
      ) : null}
    </article>
  );
}
