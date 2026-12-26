import { z } from "zod";
import { DATA_FRESHNESS_STATES } from "./freshness.js";

const AI_PROVIDER_IDS = [
  "deepseek",
  "opencode_go",
  "openai_compatible",
  "ollama",
  "vllm",
] as const;

const aiProviderIdSchema = z.enum(AI_PROVIDER_IDS);

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const modelIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(MODEL_ID_PATTERN, "Expected a valid model id");

const QUANT_SELECTION_MODES = ["auto", "local_only", "explicit"] as const;

const quantModelSelectionSchema = z.discriminatedUnion("mode", [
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
export type DailyBriefModelSelection = z.infer<
  typeof quantModelSelectionSchema
>;

const quantToolGapSchema = z
  .object({
    code: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z][a-z0-9_]*$/, "Expected a lowercase gap code"),
    sourceId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/, "Expected a safe source id")
      .nullable(),
    message: z.string().min(1).max(400),
  })
  .strict();

export const DAILY_BRIEF_PATH = "/api/quant/daily-brief";
export const DAILY_BRIEF_GENERATE_PATH = "/api/quant/daily-brief/generate";
export const DAILY_BRIEF_SCHEMA_VERSION = 1;

export const MAX_DAILY_BRIEF_TITLE_CHARS = 140;
export const MAX_DAILY_BRIEF_MARKDOWN_CHARS = 16_000;
export const MAX_DAILY_BRIEF_CITATIONS = 24;
export const MAX_DAILY_BRIEF_GAPS = 24;

export const DAILY_BRIEF_ACTIONS = ["generate", "regenerate"] as const;
export type DailyBriefAction = (typeof DAILY_BRIEF_ACTIONS)[number];

export const DAILY_BRIEF_STATUSES = ["unavailable", "empty", "ready"] as const;
export type DailyBriefStatus = (typeof DAILY_BRIEF_STATUSES)[number];

export const DAILY_BRIEF_OUTCOMES = [
  "created",
  "replaced",
  "existing",
] as const;
export type DailyBriefOutcome = (typeof DAILY_BRIEF_OUTCOMES)[number];

export const DAILY_BRIEF_PROMPT_INPUT_START =
  "===CHARTHEART_DAILY_BRIEF_SNAPSHOT_V1===";
export const DAILY_BRIEF_PROMPT_INPUT_END =
  "===END_CHARTHEART_DAILY_BRIEF_SNAPSHOT_V1===";

const hexHashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const prefixedHexHashSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

const rawHtmlPattern = /<\/?[A-Za-z!][^>]*>/;
const unsafeMarkdownLinkPattern =
  /\]\(\s*(?:javascript|data|vbscript|file):/i;

export function containsForbiddenControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f)
    ) {
      return true;
    }
  }
  return false;
}

export function containsRawHtml(value: string): boolean {
  return rawHtmlPattern.test(value);
}

export function containsUnsafeMarkdownLink(value: string): boolean {
  return unsafeMarkdownLinkPattern.test(value);
}

export const dailyBriefCitationIdSchema = z
  .string()
  .regex(/^C[1-9][0-9]?$/, "Expected a citation id like C1");

const dailyBriefCitationUrlSchema = z
  .string()
  .min(1)
  .max(2_048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "https:" || url.protocol === "http:") &&
        url.username === "" &&
        url.password === ""
      );
    } catch {
      return false;
    }
  }, "Expected an http(s) URL");

export const dailyBriefCitationSchema = z
  .object({
    id: dailyBriefCitationIdSchema,
    sourceId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/, "Expected a safe source id"),
    sourceLabel: z.string().min(1).max(160),
    url: dailyBriefCitationUrlSchema.nullable(),
    asOf: z.iso.datetime().nullable(),
    freshness: z.enum(DATA_FRESHNESS_STATES).nullable(),
    gap: z.string().min(1).max(280).nullable(),
  })
  .strict();
export type DailyBriefCitation = z.infer<typeof dailyBriefCitationSchema>;

export const dailyBriefMarkdownSchema = z
  .string()
  .min(1)
  .max(MAX_DAILY_BRIEF_MARKDOWN_CHARS)
  .refine(
    (value) => !containsForbiddenControlCharacters(value),
    "Markdown must not contain control characters",
  )
  .refine(
    (value) => !containsRawHtml(value),
    "Markdown must not contain raw HTML",
  )
  .refine(
    (value) => !containsUnsafeMarkdownLink(value),
    "Markdown links must use http or https",
  );

export const dailyBriefTitleSchema = z
  .string()
  .min(1)
  .max(MAX_DAILY_BRIEF_TITLE_CHARS)
  .refine(
    (value) => !containsForbiddenControlCharacters(value) && !value.includes("\n"),
    "Title must be a single safe line",
  )
  .refine(
    (value) => !containsRawHtml(value),
    "Title must not contain raw HTML",
  );

export const dailyBriefSnapshotSchema = z
  .object({
    snapshotHash: hexHashSchema,
    snapshotId: prefixedHexHashSchema,
    macroSnapshotId: prefixedHexHashSchema,
    macroSnapshotHash: hexHashSchema,
    macroComputedAt: z.iso.datetime(),
    macroRuleSetVersion: z.string().min(1).max(40),
    macroStatus: z.enum(["complete", "partial", "unavailable"]),
    macroScore: z.number().int().min(0).max(100).nullable(),
    macroLabel: z.enum(["Risk-on", "Neutral", "Risk-off"]).nullable(),
    marketSnapshotHash: hexHashSchema,
    marketTileCount: z.number().int().min(0).max(6),
    marketReadyTileCount: z.number().int().min(0).max(6),
    marketGapTileCount: z.number().int().min(0).max(6),
  })
  .strict()
  .superRefine((snapshot, context) => {
    if (snapshot.snapshotId !== `sha256:${snapshot.snapshotHash}`) {
      context.addIssue({
        code: "custom",
        path: ["snapshotId"],
        message: "Snapshot id must match the snapshot hash",
      });
    }
    if (snapshot.macroSnapshotId !== `sha256:${snapshot.macroSnapshotHash}`) {
      context.addIssue({
        code: "custom",
        path: ["macroSnapshotId"],
        message: "Macro snapshot id must match the macro snapshot hash",
      });
    }
    if (
      snapshot.marketTileCount !==
        snapshot.marketReadyTileCount + snapshot.marketGapTileCount ||
      snapshot.marketReadyTileCount + snapshot.marketGapTileCount >
        snapshot.marketTileCount
    ) {
      context.addIssue({
        code: "custom",
        path: ["marketTileCount"],
        message: "Market tile counts must be consistent",
      });
    }
  });
export type DailyBriefSnapshot = z.infer<typeof dailyBriefSnapshotSchema>;

export const dailyBriefToolRunSchema = z
  .object({
    toolName: z.enum(["macro_regime", "market_snapshot"]),
    status: z.enum(["success", "error"]),
    durationMs: z.number().int().min(0).max(3_600_000),
    citationCount: z.number().int().min(0).max(MAX_DAILY_BRIEF_CITATIONS),
    gapCount: z.number().int().min(0).max(MAX_DAILY_BRIEF_GAPS),
  })
  .strict();
export type DailyBriefToolRun = z.infer<typeof dailyBriefToolRunSchema>;

export const dailyBriefUsageSchema = z
  .object({
    inputTokens: z.number().int().min(0).max(100_000_000).nullable(),
    outputTokens: z.number().int().min(0).max(100_000_000).nullable(),
  })
  .strict();
export type DailyBriefUsage = z.infer<typeof dailyBriefUsageSchema>;

export const dailyBriefRunSchema = z
  .object({
    runId: z.uuid(),
    provider: aiProviderIdSchema,
    providerLabel: z.string().min(1).max(80),
    model: modelIdSchema,
    mode: z.enum(QUANT_SELECTION_MODES),
    local: z.boolean(),
    durationMs: z.number().int().min(0).max(3_600_000),
    usage: dailyBriefUsageSchema,
    toolCalls: z.array(dailyBriefToolRunSchema).min(2).max(4),
  })
  .strict();
export type DailyBriefRun = z.infer<typeof dailyBriefRunSchema>;

export const dailyBriefSchema = z
  .object({
    schemaVersion: z.literal(DAILY_BRIEF_SCHEMA_VERSION),
    snapshot: dailyBriefSnapshotSchema,
    revision: z.number().int().min(1).max(1_000_000),
    status: z.literal("ready"),
    title: dailyBriefTitleSchema,
    markdown: dailyBriefMarkdownSchema,
    citations: z.array(dailyBriefCitationSchema).max(MAX_DAILY_BRIEF_CITATIONS),
    gaps: z.array(quantToolGapSchema).max(MAX_DAILY_BRIEF_GAPS),
    run: dailyBriefRunSchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    replacedAt: z.iso.datetime().nullable(),
  })
  .strict()
  .superRefine((brief, context) => {
    if (Date.parse(brief.updatedAt) < Date.parse(brief.createdAt)) {
      context.addIssue({
        code: "custom",
        path: ["updatedAt"],
        message: "Updated timestamp cannot precede creation",
      });
    }
    if (brief.replacedAt !== null) {
      const replacedAt = Date.parse(brief.replacedAt);
      if (replacedAt < Date.parse(brief.createdAt)) {
        context.addIssue({
          code: "custom",
          path: ["replacedAt"],
          message: "Replaced timestamp cannot precede creation",
        });
      }
    }
    const citationIds = new Set(brief.citations.map((entry) => entry.id));
    if (citationIds.size !== brief.citations.length) {
      context.addIssue({
        code: "custom",
        path: ["citations"],
        message: "Citation ids must be unique",
      });
    }
  });
export type DailyBrief = z.infer<typeof dailyBriefSchema>;

export const dailyBriefModelOutputSchema = z
  .object({
    title: dailyBriefTitleSchema,
    markdown: dailyBriefMarkdownSchema,
    citationIds: z
      .array(dailyBriefCitationIdSchema)
      .max(MAX_DAILY_BRIEF_CITATIONS)
      .refine(
        (values) => new Set(values).size === values.length,
        "Citation ids must be unique",
      ),
  })
  .strict();
export type DailyBriefModelOutput = z.infer<
  typeof dailyBriefModelOutputSchema
>;

export const dailyBriefGenerateRequestSchema = z
  .object({
    action: z.enum(DAILY_BRIEF_ACTIONS).optional(),
    selection: quantModelSelectionSchema.optional(),
  })
  .strict();
export type DailyBriefGenerateRequest = z.infer<
  typeof dailyBriefGenerateRequestSchema
>;

export const dailyBriefCurrentResponseSchema = z.discriminatedUnion("status", [
  z
    .object({
      schemaVersion: z.literal(DAILY_BRIEF_SCHEMA_VERSION),
      status: z.literal("unavailable"),
      reason: z.string().min(1).max(400),
      snapshot: z.null(),
      brief: z.null(),
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(DAILY_BRIEF_SCHEMA_VERSION),
      status: z.literal("empty"),
      reason: z.null(),
      snapshot: dailyBriefSnapshotSchema,
      brief: z.null(),
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(DAILY_BRIEF_SCHEMA_VERSION),
      status: z.literal("ready"),
      reason: z.null(),
      snapshot: dailyBriefSnapshotSchema,
      brief: dailyBriefSchema,
    })
    .strict()
    .superRefine((response, context) => {
      if (response.brief.snapshot.snapshotHash !== response.snapshot.snapshotHash) {
        context.addIssue({
          code: "custom",
          path: ["brief", "snapshot", "snapshotHash"],
          message: "Brief must belong to the current snapshot",
        });
      }
    }),
]);
export type DailyBriefCurrentResponse = z.infer<
  typeof dailyBriefCurrentResponseSchema
>;

export const dailyBriefGenerateResponseSchema = z
  .object({
    schemaVersion: z.literal(DAILY_BRIEF_SCHEMA_VERSION),
    status: z.literal("ready"),
    outcome: z.enum(DAILY_BRIEF_OUTCOMES),
    snapshot: dailyBriefSnapshotSchema,
    brief: dailyBriefSchema,
  })
  .strict()
  .superRefine((response, context) => {
    if (response.brief.snapshot.snapshotHash !== response.snapshot.snapshotHash) {
      context.addIssue({
        code: "custom",
        path: ["brief", "snapshot", "snapshotHash"],
        message: "Brief must belong to the current snapshot",
      });
    }
    if (response.outcome === "existing" && response.brief.revision < 1) {
      context.addIssue({
        code: "custom",
        path: ["outcome"],
        message: "Existing brief outcome requires a persisted brief",
      });
    }
  });
export type DailyBriefGenerateResponse = z.infer<
  typeof dailyBriefGenerateResponseSchema
>;
