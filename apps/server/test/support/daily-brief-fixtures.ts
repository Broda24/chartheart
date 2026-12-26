/* eslint-disable @typescript-eslint/require-await -- synchronous in-memory test doubles */
import { MockLanguageModelV4 } from "ai/test";
import type {
  QuantDailyBriefRecord,
  QuantDailyBriefSaveResult,
  QuantDailyBriefStore,
  SaveQuantDailyBriefInput,
} from "@chartheart/db";
import type {
  QuantModelFactory,
  QuantModelFactoryInput,
} from "../../src/quant/models.js";

export interface MemoryQuantDailyBriefStore extends QuantDailyBriefStore {
  snapshotRecords(): readonly QuantDailyBriefRecord[];
  saveCount(): number;
}

export function createMemoryQuantDailyBriefStore(
  initial: readonly QuantDailyBriefRecord[] = [],
): MemoryQuantDailyBriefStore {
  const records = new Map<string, QuantDailyBriefRecord>();
  for (const record of initial) {
    records.set(record.snapshotHash, structuredClone(record));
  }
  let saves = 0;
  return {
    async getBySnapshotHash(snapshotHash) {
      const record = records.get(snapshotHash);
      return record === undefined ? null : structuredClone(record);
    },
    async save(input: SaveQuantDailyBriefInput) {
      saves += 1;
      const existing = records.get(input.snapshotHash);
      const record: QuantDailyBriefRecord = {
        snapshotHash: input.snapshotHash,
        runId: input.runId,
        snapshot: structuredClone(input.snapshot),
        revision: existing === undefined ? 1 : existing.revision + 1,
        provider: input.provider,
        providerLabel: input.providerLabel,
        model: input.model,
        mode: input.mode,
        local: input.local,
        status: input.status,
        title: input.title,
        markdown: input.markdown,
        citations: structuredClone(input.citations),
        gaps: structuredClone(input.gaps),
        toolCalls: structuredClone(input.toolCalls),
        durationMs: input.durationMs,
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
        createdAt: existing === undefined ? input.now : existing.createdAt,
        updatedAt: input.now,
        replacedAt: existing === undefined ? null : input.now,
        updatedBy: input.updatedBy,
      };
      records.set(input.snapshotHash, record);
      const result: QuantDailyBriefSaveResult = {
        record: structuredClone(record),
        outcome: existing === undefined ? "created" : "replaced",
      };
      return result;
    },
    snapshotRecords() {
      return [...records.values()].map((record) => structuredClone(record));
    },
    saveCount() {
      return saves;
    },
  };
}

export interface DailyBriefStubCall {
  readonly input: QuantModelFactoryInput;
  readonly prompts: unknown[];
}

export type DailyBriefStubResponse =
  | { readonly text: string }
  | { readonly error: Error }
  | {
      readonly delayMs: number;
      readonly text: string;
    };

export interface DailyBriefModelStub {
  readonly factory: QuantModelFactory;
  readonly calls: DailyBriefStubCall[];
}

export function createDailyBriefModelStub(
  responses: readonly DailyBriefStubResponse[],
): DailyBriefModelStub {
  const calls: DailyBriefStubCall[] = [];
  let responseIndex = 0;
  return {
    calls,
    factory: {
      createModel(input) {
        const call: DailyBriefStubCall = { input, prompts: [] };
        calls.push(call);
        return new MockLanguageModelV4({
          provider: input.provider,
          modelId: input.model,
          doGenerate: async (options) => {
            call.prompts.push(options.prompt);
            const response =
              responses[Math.min(responseIndex, responses.length - 1)] ?? {
                error: new Error("No stub response configured"),
              };
            responseIndex += 1;
            if ("error" in response) {
              throw response.error;
            }
            if ("delayMs" in response) {
              await new Promise((resolve) =>
                setTimeout(resolve, response.delayMs),
              );
            }
            return {
              content: [{ type: "text", text: response.text }],
              finishReason: { unified: "stop", raw: undefined },
              usage: {
                inputTokens: {
                  total: 12,
                  noCache: 12,
                  cacheRead: undefined,
                  cacheWrite: undefined,
                },
                outputTokens: {
                  total: 8,
                  text: 8,
                  reasoning: undefined,
                },
              },
              warnings: [],
            };
          },
        });
      },
    },
  };
}
