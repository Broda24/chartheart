import {
  dailyBriefCurrentResponseSchema,
  dailyBriefGenerateResponseSchema,
  type DailyBriefCurrentResponse,
  type DailyBriefGenerateResponse,
} from "@chartheart/shared/daily-brief";

export type {
  DailyBrief,
  DailyBriefCitation,
  DailyBriefCurrentResponse,
  DailyBriefGenerateResponse,
  DailyBriefOutcome,
  DailyBriefSnapshot,
} from "@chartheart/shared/daily-brief";

export function parseDailyBriefCurrentResponse(
  value: unknown,
): DailyBriefCurrentResponse | null {
  const parsed = dailyBriefCurrentResponseSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function parseDailyBriefGenerateResponse(
  value: unknown,
): DailyBriefGenerateResponse | null {
  const parsed = dailyBriefGenerateResponseSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
