import {
  DAILY_BRIEF_GENERATE_PATH,
  DAILY_BRIEF_PATH,
  type DailyBriefAction,
  type DailyBriefModelSelection,
} from "@chartheart/shared/daily-brief";
import { ApiError, requestJson } from "./api";
import {
  parseDailyBriefCurrentResponse,
  parseDailyBriefGenerateResponse,
  type DailyBriefCurrentResponse,
  type DailyBriefGenerateResponse,
} from "./daily-brief";

export async function fetchDailyBrief(): Promise<DailyBriefCurrentResponse> {
  const body = await requestJson(DAILY_BRIEF_PATH, { method: "GET" });
  const parsed = parseDailyBriefCurrentResponse(body);
  if (parsed === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected AI Daily Brief response.",
    );
  }
  return parsed;
}

export async function generateDailyBrief(
  csrfToken: string,
  action: DailyBriefAction,
  selection?: DailyBriefModelSelection,
): Promise<DailyBriefGenerateResponse> {
  const body = await requestJson(DAILY_BRIEF_GENERATE_PATH, {
    method: "POST",
    headers: { "x-csrf-token": csrfToken },
    body: JSON.stringify({
      action,
      ...(selection === undefined ? {} : { selection }),
    }),
  });
  const parsed = parseDailyBriefGenerateResponse(body);
  if (parsed === null) {
    throw new ApiError(
      0,
      "invalid_response",
      "The Chartheart API returned an unexpected AI Daily Brief response.",
    );
  }
  return parsed;
}
