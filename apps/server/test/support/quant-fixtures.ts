/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type {
  AppendQuantMessageInput,
  CreateQuantThreadInput,
  QuantChatStore,
  QuantMessageRecord,
  QuantThreadRecord,
} from "@chartheart/db";
import type {
  QuantModelFactory,
  QuantModelFactoryInput,
} from "../../src/quant/models.js";

export interface MemoryQuantChatStore extends QuantChatStore {
  snapshotThreads(): readonly QuantThreadRecord[];
  snapshotMessages(threadId?: string): readonly QuantMessageRecord[];
  seedMessage(input: Omit<AppendQuantMessageInput, "now" | "updatedBy"> & {
    readonly now?: string;
  }): QuantMessageRecord;
  seedThread(record: QuantThreadRecord): void;
}

export function createMemoryQuantChatStore(): MemoryQuantChatStore {
  const threads = new Map<string, QuantThreadRecord>();
  const messages = new Map<string, QuantMessageRecord[]>();

  const cloneMessage = (record: QuantMessageRecord): QuantMessageRecord => ({
    ...record,
    document: structuredClone(record.document),
  });

  const append = (
    input: Omit<AppendQuantMessageInput, "now" | "updatedBy"> & {
      readonly now: string;
      readonly updatedBy?: string;
    },
  ): QuantMessageRecord => {
    const thread = threads.get(input.threadId);
    if (thread === undefined || thread.operatorEmail !== input.operatorEmail) {
      throw new Error("quant_thread_not_found");
    }
    const existing = messages.get(input.threadId) ?? [];
    if (existing.some((entry) => entry.id === input.id)) {
      throw new Error("duplicate_quant_message");
    }
    const record: QuantMessageRecord = {
      id: input.id,
      threadId: input.threadId,
      messageIndex: existing.length,
      role: input.role,
      document: structuredClone(input.document),
      createdAt: input.now,
      updatedAt: input.now,
    };
    existing.push(record);
    messages.set(input.threadId, existing);
    threads.set(input.threadId, {
      ...thread,
      updatedAt: input.now,
      updatedBy: input.updatedBy ?? thread.updatedBy,
    });
    return cloneMessage(record);
  };

  return {
    async getLatestThread(operatorEmail: string) {
      const candidates = [...threads.values()]
        .filter((thread) => thread.operatorEmail === operatorEmail)
        .sort(
          (left, right) =>
            right.updatedAt.localeCompare(left.updatedAt) ||
            right.createdAt.localeCompare(left.createdAt) ||
            right.id.localeCompare(left.id),
        );
      const latest = candidates[0];
      return latest === undefined ? null : { ...latest };
    },
    async getThread(operatorEmail: string, threadId: string) {
      const thread = threads.get(threadId);
      if (thread === undefined || thread.operatorEmail !== operatorEmail) {
        return null;
      }
      return { ...thread };
    },
    async createThread(input: CreateQuantThreadInput) {
      if (threads.has(input.id)) {
        throw new Error("duplicate_quant_thread");
      }
      const record: QuantThreadRecord = {
        id: input.id,
        operatorEmail: input.operatorEmail,
        title: input.title,
        createdAt: input.now,
        updatedAt: input.now,
        updatedBy: input.updatedBy,
      };
      threads.set(record.id, record);
      messages.set(record.id, []);
      return { ...record };
    },
    async listMessages(operatorEmail: string, threadId: string) {
      const thread = threads.get(threadId);
      if (thread === undefined || thread.operatorEmail !== operatorEmail) {
        return [];
      }
      return (messages.get(threadId) ?? [])
        .slice()
        .sort((left, right) => left.messageIndex - right.messageIndex)
        .map(cloneMessage);
    },
    async appendMessage(input: AppendQuantMessageInput) {
      return append(input);
    },
    snapshotThreads() {
      return [...threads.values()].map((thread) => ({ ...thread }));
    },
    snapshotMessages(threadId?: string) {
      if (threadId !== undefined) {
        return (messages.get(threadId) ?? []).map(cloneMessage);
      }
      return [...messages.values()].flatMap((entries) =>
        entries.map(cloneMessage),
      );
    },
    seedMessage(input) {
      return append({
        ...input,
        now: input.now ?? "2026-12-25T10:00:00.000Z",
      });
    },
    seedThread(record) {
      threads.set(record.id, { ...record });
      if (!messages.has(record.id)) {
        messages.set(record.id, []);
      }
    },
  };
}

export interface StubModelCall {
  readonly input: QuantModelFactoryInput;
  readonly apiKeyPresent: boolean;
  readonly prompts: unknown[];
  readonly toolNames: string[][];
}

export interface StubToolCall {
  readonly toolCallId?: string;
  readonly toolName: string;
  readonly input: unknown;
}

export interface StubTurn {
  readonly text?: string;
  readonly toolCalls?: readonly StubToolCall[];
  readonly delayMs?: number;
}

export interface DeterministicQuantStubOptions {
  readonly chunks?: readonly string[];
  readonly delayMs?: number;
  readonly failWith?: (input: QuantModelFactoryInput) => Error | null;
  readonly turns?: readonly StubTurn[];
}

export interface DeterministicQuantStub {
  readonly factory: QuantModelFactory;
  readonly calls: StubModelCall[];
}

export function createDeterministicQuantStub(
  options: DeterministicQuantStubOptions = {},
): DeterministicQuantStub {
  const calls: StubModelCall[] = [];
  const chunks = options.chunks ?? ["Stub ", "Quant ", "response."];
  return {
    calls,
    factory: {
      createModel(input) {
        const call: StubModelCall = {
          input,
          apiKeyPresent:
            input.apiKey !== null && input.apiKey.length > 0,
          prompts: [],
          toolNames: [],
        };
        calls.push(call);
        const recordToolNames = (doOptions: {
          readonly tools?: ReadonlyArray<{ readonly name: string }>;
        }): void => {
          call.toolNames.push((doOptions.tools ?? []).map((entry) => entry.name));
        };
        const model = new MockLanguageModelV4({
          provider: input.provider,
          modelId: input.model,
          doGenerate: async (doOptions) => {
            call.prompts.push(doOptions.prompt);
            recordToolNames(doOptions);
            const failure = options.failWith?.(input) ?? null;
            if (failure !== null) {
              throw failure;
            }
            return {
              content: [{ type: "text", text: chunks.join("") }],
              finishReason: { unified: "stop", raw: undefined },
              usage: {
                inputTokens: {
                  total: 4,
                  noCache: 4,
                  cacheRead: undefined,
                  cacheWrite: undefined,
                },
                outputTokens: {
                  total: 4,
                  text: 4,
                  reasoning: undefined,
                },
              },
              warnings: [],
            };
          },
          doStream: async (doOptions) => {
            const turnIndex = call.prompts.length;
            call.prompts.push(doOptions.prompt);
            recordToolNames(doOptions);
            const failure = options.failWith?.(input) ?? null;
            if (failure !== null) {
              throw failure;
            }
            if (options.turns !== undefined) {
              const turn =
                options.turns[Math.min(turnIndex, options.turns.length - 1)] ??
                {};
              const toolCalls = (turn.toolCalls ?? []).map((entry, index) => ({
                type: "tool-call" as const,
                toolCallId: entry.toolCallId ?? `call_stub_${String(turnIndex)}_${String(index + 1)}`,
                toolName: entry.toolName,
                input: JSON.stringify(entry.input ?? {}),
              }));
              const textChunks =
                turn.text !== undefined && turn.text.length > 0
                  ? [
                      { type: "text-start" as const, id: "text-1" },
                      { type: "text-delta" as const, id: "text-1", delta: turn.text },
                      { type: "text-end" as const, id: "text-1" },
                    ]
                  : [];
              const streamChunks = [
                ...textChunks,
                ...toolCalls,
                {
                  type: "finish" as const,
                  finishReason: {
                    unified:
                      toolCalls.length > 0
                        ? ("tool-calls" as const)
                        : ("stop" as const),
                    raw: undefined,
                  },
                  logprobs: undefined,
                  usage: {
                    inputTokens: {
                      total: 5,
                      noCache: 5,
                      cacheRead: undefined,
                      cacheWrite: undefined,
                    },
                    outputTokens: {
                      total: 7,
                      noCache: 7,
                      text: 7,
                      reasoning: undefined,
                    },
                  },
                },
              ];
              return {
                stream: simulateReadableStream({
                  chunks: streamChunks,
                  chunkDelayInMs: turn.delayMs ?? options.delayMs ?? 0,
                  initialDelayInMs:
                    (turn.delayMs ?? options.delayMs) === undefined ? null : 0,
                }),
              };
            }
            const streamChunks = [
              { type: "text-start" as const, id: "text-1" },
              ...chunks.map((delta) => ({
                type: "text-delta" as const,
                id: "text-1",
                delta,
              })),
              { type: "text-end" as const, id: "text-1" },
              {
                type: "finish" as const,
                finishReason: { unified: "stop" as const, raw: undefined },
                logprobs: undefined,
                usage: {
                  inputTokens: {
                    total: 5,
                    noCache: 5,
                    cacheRead: undefined,
                    cacheWrite: undefined,
                  },
                  outputTokens: {
                    total: 7,
                    text: 7,
                    reasoning: undefined,
                  },
                },
              },
            ];
            return {
              stream: simulateReadableStream({
                chunks: streamChunks,
                chunkDelayInMs: options.delayMs ?? 0,
                initialDelayInMs: options.delayMs === undefined ? null : 0,
              }),
            };
          },
        });
        return model;
      },
    },
  };
}
